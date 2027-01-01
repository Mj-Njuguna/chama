"""A demo chama to try the app by hand: ``manage.py seed_demo`` (dev and tests only).

It adds a treasurer, a secretary and ten members to a chama, links a fake paybill, then plays
three months of history and the current month through the real code paths: cycle generation,
C2B confirmations (allocation and ledger), late fines, a fine waiver, expenses signed by two
officials, and loans from application to repayment. Dates are relative to today in
Africa/Nairobi: the three monthly cycles before the current one are history.

Payment allocation pays the loan installments due TODAY, not on the payment's own date. The story
is ordered so each payment still lands where it would have on its date: the borrower pays the
contribution before the loan is disbursed, and only the first installment can be due by today.

Every demo account gets the same dev PIN. Sign-in codes appear in the dev outbox
(``GET /dev/otp-outbox?phone=...``).
"""

import secrets
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

from django.conf import settings
from django.utils import timezone

from apps.accounts import pin as pins
from apps.accounts import sessions
from apps.accounts.models import User
from apps.accounts.sessions import DeviceInfo, SessionIdentity
from apps.contributions.cycles import CYCLE_LEAD_DAYS, ensure_cycles
from apps.contributions.fines import assess_fines, request_waiver
from apps.contributions.models import Cycle, Obligation, ObligationKind, ObligationStatus
from apps.ledger.expenses import approve_expense, record_expense
from apps.lending.applications import GuarantorAsk, bind_code, business_date, confirm, submit
from apps.lending.approvals import approve, disburse
from apps.lending.eligibility import assess, facts_for
from apps.lending.models import GuarantorPledge, Installment, Loan
from apps.lending.repayments import book_due_interest
from apps.organizations.chamas import create_chama
from apps.organizations.constitution import update_rules
from apps.organizations.models import Chama, Membership
from apps.organizations.roles import Role
from apps.organizations.selectors import memberships_for_user
from apps.payments.linking import save_linking
from apps.payments.models import CallbackEvent, CallbackKind, Payment
from apps.payments.tasks import process_callback
from core.tenancy import chama_context

DEFAULT_PIN = "482915"
CHAMA_NAME = "Umoja Savers"
SHORTCODE = "600000"  # the fake gateway accepts any shortcode
GRACE_DAYS = 3

RULES: dict[str, object] = {
    "contribution_frequency": "monthly",
    "contribution_amount_minor": 2_000_00,
    "due_day": 1,
    "grace_days": GRACE_DAYS,
    "penalty_type": "flat",
    "penalty_flat_minor": 200_00,
    "penalty_rate_bp": 0,
    "loan_multiplier": Decimal("3.0"),
    "interest_method": "reducing",
    "interest_rate_bp": 150,
    "max_loan_months": 12,
    "payment_channel": "paybill",
}
CONTRIBUTION_KES = 2_000


class SeedError(Exception):
    """The chama cannot be seeded as asked."""


@dataclass(frozen=True)
class Person:
    key: str
    name: str
    phone: str  # E.164
    role: str
    opening_kes: int  # savings brought in before the first cycle
    pays_days_early: int  # how many days before the due date they usually pay
    pays_at_hour: int


CHAIR = Person("asha", "Asha Wanjiku", "+254712000001", Role.CHAIR, 30_000, 3, 8)
BOARD_AND_MEMBERS = (
    Person("peter", "Peter Otieno", "+254712000002", Role.TREASURER, 24_000, 5, 19),
    Person("grace", "Grace Muthoni", "+254712000003", Role.SECRETARY, 20_000, 4, 12),
    Person("brian", "Brian Kiprop", "+254712000004", Role.MEMBER, 22_000, 2, 18),
    Person("mercy", "Mercy Achieng", "+254712000005", Role.MEMBER, 15_000, 1, 7),
    Person("daniel", "Daniel Mwangi", "+254712000006", Role.MEMBER, 26_000, 3, 20),
    Person("faith", "Faith Njeri", "+254712000007", Role.MEMBER, 12_000, 2, 13),
    Person("kevin", "Kevin Omondi", "+254712000008", Role.MEMBER, 14_000, 1, 21),
    Person("joyce", "Joyce Wambui", "+254712000009", Role.MEMBER, 10_000, 4, 9),
    Person("samuel", "Samuel Kamau", "+254712000010", Role.MEMBER, 28_000, 5, 17),
    Person("esther", "Esther Nyambura", "+254712000011", Role.MEMBER, 18_000, 2, 10),
    Person("lucy", "Lucy Chebet", "+254712000012", Role.MEMBER, 16_000, 3, 16),
    Person("james", "James Mutua", "+254712000013", Role.MEMBER, 20_000, 4, 11),
)
EVERYONE = (CHAIR, *BOARD_AND_MEMBERS)
# Who has not paid the current cycle by today (Joyce has paid part of it).
UNPAID_NOW = {"asha", "mercy", "faith", "kevin", "joyce"}


@dataclass
class Seeded:
    chama_id: uuid.UUID
    chama_name: str
    pin: str
    people: list[tuple[str, str, str, str]] = field(default_factory=list)  # name, phone, role, code
    facts: dict[str, int] = field(default_factory=dict)


# ---------------------------------------------------------------- dates


def _nairobi() -> ZoneInfo:
    return ZoneInfo(settings.BUSINESS_TIME_ZONE)


def at(day: date, hour: int = 9, minute: int = 0) -> datetime:
    return datetime.combine(day, time(hour, minute), tzinfo=_nairobi())


def _month_start(day: date, months_ahead: int = 0) -> date:
    index = day.year * 12 + day.month - 1 + months_ahead
    return date(index // 12, index % 12 + 1, 1)


def due_dates(today: date) -> list[date]:
    """Due dates of the three history cycles, then the current cycle (monthly, on the 1st). The
    current cycle is the latest one open by today: cycles open ``CYCLE_LEAD_DAYS`` early."""
    current = _month_start(today)
    if _month_start(today, 1) - timedelta(days=CYCLE_LEAD_DAYS) <= today:
        current = _month_start(today, 1)
    return [_month_start(current, k) for k in (-3, -2, -1, 0)]


def local_phone(e164: str) -> str:
    return "0" + e164.removeprefix("+254")


# ---------------------------------------------------------------- accounts (no chama context)


def _user(person: Person) -> User:
    user: User = User.objects.filter(phone=person.phone).first() or User.objects.create_user(
        person.phone
    )
    if not user.display_name:
        user.display_name = person.name
        user.save(update_fields=["display_name"])
    return user


def _device() -> DeviceInfo:
    return DeviceInfo(f"seed-demo-{uuid.uuid4().hex[:8]}", "android", "seed_demo")


def _ensure_pin(user: User, pin: str) -> None:
    """Set the dev PIN the way the app does: a session with a fresh OTP step-up."""
    if pins.has_pin(user.id):
        return
    pair = sessions.login(user.id, _device(), None)
    sessions.mark_step_up(sessions.authenticate_access(pair.access_token), "otp", timezone.now())
    pins.set_first_pin(sessions.authenticate_access(pair.access_token), pin)
    sessions.logout(sessions.authenticate_access(pair.access_token))


def _chair_session(user: User, chama_id: uuid.UUID | None) -> SessionIdentity:
    pair = sessions.login(user.id, _device(), chama_id)
    now = timezone.now()
    for factor in ("otp", "pin"):
        sessions.mark_step_up(sessions.authenticate_access(pair.access_token), factor, now)
    return sessions.authenticate_access(pair.access_token)


def _target_chama(chair: User, chama_id: uuid.UUID | None) -> uuid.UUID:
    if chama_id is not None:
        if not Chama.objects.filter(id=chama_id).exists():
            raise SeedError(f"no chama {chama_id}")
        return chama_id
    chaired = [m.chama_id for m in memberships_for_user(chair.id) if m.role == Role.CHAIR]
    if Chama.objects.filter(id__in=chaired, name=CHAMA_NAME).exists():
        raise SeedError(
            f"{local_phone(CHAIR.phone)} already chairs a {CHAMA_NAME}: pass --chama <id> to "
            "fill that one"
        )
    identity = _chair_session(chair, None)
    created = create_chama(identity, CHAMA_NAME).chama_id
    sessions.logout(identity)
    return created


# ---------------------------------------------------------------- the story


class Story:
    """Runs dated events in time order inside one chama context."""

    def __init__(self, chama_id: uuid.UUID, members: dict[str, Membership]) -> None:
        self.chama_id = chama_id
        self.m = members
        self.events: list[tuple[datetime, int, Callable[[datetime], object]]] = []
        self.loans: dict[str, uuid.UUID] = {}

    def on(self, when: datetime, action: Callable[[datetime], object]) -> None:
        self.events.append((when, len(self.events), action))

    def run(self, now: datetime) -> None:
        for when, _, action in sorted(self.events, key=lambda e: (e[0], e[1])):
            if when > now:
                raise SeedError(f"an event was planned in the future ({when.isoformat()})")
            action(when)

    # ---- actions

    def pay(self, key: str | None, amount_minor: int, when: datetime, bill_ref: str = "") -> None:
        """A C2B confirmation into the paybill, through the real callback processing."""
        member = self.m[key] if key else None
        person = next((p for p in EVERYONE if p.key == key), None)
        phone, first_name = (person.phone, person.name.split()[0]) if person else ("000", "Wanjiru")
        receipt = "S" + secrets.token_hex(5).upper()[:9]
        body = {
            "TransactionType": "Pay Bill",
            "TransID": receipt,
            "TransTime": when.astimezone(_nairobi()).strftime("%Y%m%d%H%M%S"),
            "TransAmount": f"{Decimal(amount_minor) / 100:.2f}",
            "BusinessShortCode": SHORTCODE,
            "BillRefNumber": member.member_code if member else bill_ref,
            "InvoiceNumber": "",
            "OrgAccountBalance": "",
            "ThirdPartyTransID": "",
            "MSISDN": f"2547 *** {phone[-3:]}",
            "FirstName": first_name,
            "MiddleName": "",
            "LastName": "",
        }
        event = CallbackEvent.objects.create(
            chama_id=self.chama_id, kind=CallbackKind.C2B_CONFIRMATION, body=body
        )
        outcome = process_callback(chama_id=str(self.chama_id), event_id=str(event.id))
        if outcome != ("allocated" if member else "unallocated"):
            raise SeedError(f"payment {receipt} was {outcome}")

    def pays(self, key: str, amount_minor: int) -> Callable[[datetime], None]:
        return lambda when: self.pay(key, amount_minor, when)

    def contribution(self, key: str, when: datetime, kes: int = CONTRIBUTION_KES) -> None:
        self.on(when, self.pays(key, kes * 100))

    def open_cycle(self, due: date) -> None:
        opened = at(due - timedelta(days=CYCLE_LEAD_DAYS), 0, 0)
        self.on(opened, lambda w: ensure_cycles(self.chama_id, business_date(w)))

    def fines_after_grace(self, due: date) -> None:
        day = due + timedelta(days=GRACE_DAYS + 1)

        def act(when: datetime) -> None:
            assess_fines(self.chama_id, day)

        self.on(at(day, 0, 5), act)

    def apply(
        self, key: str, amount_minor: int, months: int, purpose: str, guarantor: str | None = None
    ) -> Callable[[datetime], None]:
        def act(when: datetime) -> None:
            member_id = self.m[key].id
            on = business_date(when)
            asks: list[GuarantorAsk] = []
            if guarantor is not None:
                need = assess(
                    facts_for(member_id, on), on=on, amount_minor=amount_minor, term_months=months
                ).needs_guarantee_minor
                if need > 0:
                    asks = [GuarantorAsk(self.m[guarantor].id, need)]
            loan = submit(
                member_id=member_id,
                amount_minor=amount_minor,
                term_months=months,
                purpose=purpose,
                guarantors=asks,
                now=when,
            )
            self.loans[key] = loan.id

        return act

    def pledge(self, borrower: str, guarantor: str) -> Callable[[datetime], None]:
        def act(when: datetime) -> None:
            pledge = GuarantorPledge.objects.get(
                loan_id=self.loans[borrower], guarantor_member_id=self.m[guarantor].id
            )
            # The API verifies the guarantor's code first; here the code is taken as verified.
            challenge = uuid.uuid4()
            bind_code(
                pledge.id,
                guarantor_id=pledge.guarantor_member_id,
                amount_minor=pledge.requested_minor,
                challenge_id=challenge,
                now=when,
            )
            confirm(
                pledge.id, guarantor_id=pledge.guarantor_member_id, challenge_id=challenge, now=when
            )

        return act

    def sign(self, borrower: str, official: str) -> Callable[[datetime], None]:
        def act(when: datetime) -> None:
            approve(
                self.loans[borrower], member_id=self.m[official].id, now=when, expected_version=None
            )

        return act

    def pay_out(self, borrower: str, treasurer: str) -> Callable[[datetime], None]:
        def act(when: datetime) -> None:
            disburse(
                self.loans[borrower],
                member_id=self.m[treasurer].id,
                channel="mpesa",
                reference="S" + secrets.token_hex(5).upper()[:9],
                disbursed_on=business_date(when),
                now=when,
            )

        return act

    def first_installment(self, borrower: str) -> Installment:
        installment: Installment = Installment.objects.filter(
            loan_id=self.loans[borrower]
        ).order_by("seq")[0]
        return installment


def _add_people(chama_id: uuid.UUID, users: dict[str, User], joined: datetime) -> None:
    for person in BOARD_AND_MEMBERS:
        Membership.objects.create(
            chama_id=chama_id,
            user=users[person.key],
            role=person.role,
            roster_name=person.name,
            joined_at=joined,
            terms_version=settings.INVITE_TERMS_VERSION,
            terms_accepted_at=joined,
            # Off, so the due-date STK job does not pay for them and change the story.
            scheduled_stk_opt_in=False,
        )


def _history(story: Story, dues: list[date]) -> None:
    d1, d2, d3, d4 = dues
    day = timedelta(days=1)

    # Savings brought in from the paper books, before the first cycle.
    for i, person in enumerate(EVERYONE):
        story.contribution(person.key, at(d1 - 14 * day, 10, i), kes=person.opening_kes)

    for k, due in enumerate((d1, d2, d3), start=1):
        story.open_cycle(due)
        story.fines_after_grace(due)
        for person in EVERYONE:
            if (k, person.key) in {(2, "kevin"), (3, "faith"), (3, "joyce"), (3, "mercy")}:
                continue
            story.contribution(
                person.key, at(due - person.pays_days_early * day, person.pays_at_hour)
            )

    # November: Kevin pays late, after his fine, and clears both.
    story.contribution("kevin", at(d2 + 8 * day, 18), kes=CONTRIBUTION_KES + 200)

    # December: Joyce pays half, is fined, then clears it; Faith misses it and asks for a waiver.
    story.contribution("joyce", at(d3 - 2 * day, 9), kes=CONTRIBUTION_KES // 2)
    story.contribution("joyce", at(d3 + 9 * day, 9), kes=CONTRIBUTION_KES // 2 + 200)

    def waiver(when: datetime) -> None:
        fine = Obligation.objects.get(
            member_id=story.m["faith"].id,
            kind=ObligationKind.FINE,
            status=ObligationStatus.OPEN,
        )
        request_waiver(
            story.chama_id,
            fine.id,
            story.m["peter"].id,
            "Faith was in hospital in December.",
        )

    story.on(at(d3 + 19 * day, 11), waiver)

    # Mercy pays December the day the cycle opens, then borrows with Daniel as guarantor.
    opened = d3 - CYCLE_LEAD_DAYS * day
    story.contribution("mercy", at(opened, 7))
    story.on(at(opened, 11), story.apply("mercy", 30_000_00, 6, "Stock for the salon", "daniel"))
    story.on(at(opened, 12), story.pledge("mercy", "daniel"))
    story.on(at(opened, 15), story.sign("mercy", "peter"))
    story.on(at(opened + day, 9), story.sign("mercy", "asha"))
    story.on(at(opened + day, 10), story.pay_out("mercy", "peter"))

    # An approved expense in the first cycle: the secretary records, the treasurer approves.
    def stationery(when: datetime) -> None:
        expense = record_expense(
            chama_id=story.chama_id,
            recorded_by_member_id=story.m["grace"].id,
            category="stationery",
            paid_from="mpesa",
            amount_minor=500_00,
            spent_on=business_date(when),
            note="Receipt book and pens",
        )
        approve_expense(story.chama_id, expense.expense_id, story.m["peter"].id)

    story.on(at(d1 + 14 * day, 16), stationery)
    story.open_cycle(d4)


def _current_cycle(story: Story, due: date, now: datetime) -> None:
    """Between the current cycle opening and now, in this order."""
    opened = at(due - timedelta(days=CYCLE_LEAD_DAYS), 0, 0)
    steps: list[Callable[[datetime], object]] = [
        story.pays(person.key, CONTRIBUTION_KES * 100)
        for person in EVERYONE
        if person.key not in UNPAID_NOW
    ]
    steps.append(lambda w: story.pay("joyce", CONTRIBUTION_KES * 50, w))

    def mercy_installment(when: datetime) -> None:
        installment = story.first_installment("mercy")
        if installment.due_date > business_date(when):
            return  # not due yet today: the loan waits for its first installment
        book_due_interest(business_date(when), when)
        story.pay("mercy", installment.principal_minor + installment.interest_minor, when)

    steps.append(mercy_installment)
    steps.append(story.apply("esther", 12_000_00, 6, "School fees for Term 1"))
    steps.append(story.sign("esther", "peter"))
    steps.append(story.apply("samuel", 20_000_00, 10, "A dairy cow"))
    steps.append(story.apply("lucy", 35_000_00, 12, "Stock for the shop", "brian"))

    def agm_venue(when: datetime) -> None:
        record_expense(
            chama_id=story.chama_id,
            recorded_by_member_id=story.m["peter"].id,
            category="meeting_costs",
            paid_from="mpesa",
            amount_minor=3_000_00,
            spent_on=business_date(when),
            note="AGM venue deposit",
        )

    steps.append(agm_venue)
    # Someone typed the month instead of a member code: it waits for an official to match it.
    steps.append(lambda w: story.pay(None, CONTRIBUTION_KES * 100, w, bill_ref="JAN"))

    span = now - opened
    for i, step in enumerate(steps, start=1):
        story.on(opened + span * i / (len(steps) + 1), step)


def seed(*, chama_id: uuid.UUID | None = None, pin: str = DEFAULT_PIN) -> Seeded:
    users = {person.key: _user(person) for person in EVERYONE}
    for user in users.values():
        _ensure_pin(user, pin)
    target = _target_chama(users["asha"], chama_id)

    with chama_context(target):
        members = list(Membership.objects.all())
        chairs = [m for m in members if m.role == Role.CHAIR]
        if (
            len(members) != 1
            or len(chairs) != 1
            or Cycle.objects.exists()
            or Payment.objects.exists()
        ):
            raise SeedError(
                "seed_demo fills a fresh chama: it must have only its chair, no cycles and no "
                "payments"
            )
        chair_user = User.objects.get(id=chairs[0].user_id)
    if chair_user.id != users["asha"].id:
        users["asha"] = chair_user  # an existing chama keeps its own chair

    identity = _chair_session(users["asha"], target)
    now = timezone.now()
    dues = due_dates(business_date(now))
    try:
        with chama_context(target):
            update_rules(identity, Role.CHAIR, dict(RULES))
            save_linking(
                identity,
                Role.CHAIR,
                target,
                channel="paybill",
                shortcode=SHORTCODE,
                environment="sandbox",
                consumer_key="demo-consumer-key",
                consumer_secret="demo-consumer-secret",  # noqa: S106  (fake gateway only)
                passkey="demo-passkey",
            )
            _add_people(target, users, at(dues[0] - timedelta(days=16), 10))
            members_by_key = {
                person.key: Membership.objects.get(user_id=users[person.key].id)
                for person in EVERYONE
            }
            story = Story(target, members_by_key)
            _history(story, dues)
            _current_cycle(story, dues[3], now)
            story.run(now)
            # What the daily jobs would have done by now.
            ensure_cycles(target)
            assess_fines(target)
            book_due_interest(business_date(now), now)
            result = _summary(target, pin, members_by_key, users)
    finally:
        sessions.logout(identity)
    return result


def _summary(
    chama_id: uuid.UUID, pin: str, members: dict[str, Membership], users: dict[str, User]
) -> Seeded:
    result = Seeded(chama_id, Chama.objects.get(id=chama_id).name, pin)
    for person in EVERYONE:
        m = members[person.key]
        name = users[person.key].display_name or person.name
        result.people.append((name, local_phone(users[person.key].phone), m.role, m.member_code))
    result.facts = {
        "cycles": Cycle.objects.count(),
        "payments": Payment.objects.count(),
        "fines": Obligation.objects.filter(kind=ObligationKind.FINE).count(),
        "loans": Loan.objects.count(),
    }
    return result
