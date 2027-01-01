"""A member's first contribution (D-UI-12, owner 2027-01-01): a new member owes the cycle they
join in, without a late fine and without counting as late until that cycle's period ends; from
their first full cycle on, the usual rules apply, to that first contribution too."""

import uuid
from datetime import UTC, date, datetime, timedelta

import pytest

from apps.accounts import sessions
from apps.accounts.models import User
from apps.accounts.sessions import DeviceInfo
from apps.contributions.cycles import add_joining_obligations, ensure_cycles, today
from apps.contributions.fines import assess_fines
from apps.contributions.models import Cycle, Obligation, ObligationKind
from apps.contributions.services import allocate, arrears
from apps.organizations.members import accept
from apps.organizations.models import Constitution, Membership, MembershipStatus
from core.tenancy import chama_context
from tests.test_contributions import World

D = date.fromisoformat


@pytest.fixture(autouse=True)
def _fakes(fake_senders):
    return fake_senders


def _join(w: World, phone: str, on: date) -> uuid.UUID:
    """An active member who joined on ``on`` (09:00 Nairobi)."""
    user = User.objects.filter(phone=phone).first() or User.objects.create_user(phone)
    joined = datetime(on.year, on.month, on.day, 6, 0, tzinfo=UTC)
    return Membership.objects.create(
        chama=w.chama, user=user, role="member", joined_at=joined, terms_version="v1"
    ).id


def _contributions(member: uuid.UUID) -> list[Obligation]:
    return list(
        Obligation.objects.filter(member_id=member, kind=ObligationKind.CONTRIBUTION).order_by(
            "due_date"
        )
    )


def test_joining_after_grace_owes_the_cycle_without_a_fine_and_a_payment_pays_it(db):
    w = World()
    with w.ctx():
        ensure_cycles(w.chama.id, D("2026-12-01"))  # December: due the 5th, grace to the 8th
        carol = _join(w, "+254712000391", D("2026-12-20"))
        assert add_joining_obligations(w.chama.id, carol, D("2026-12-20")) == 1
        [first] = _contributions(carol)
        assert (first.joining, first.due_date, first.grace_until) == (
            True,
            D("2026-12-05"),
            D("2026-12-31"),  # the period's last day, not the cycle's grace day
        )
        fined = {f.member_id for f in assess_fines(w.chama.id, D("2026-12-21"))}
        assert carol not in fined and w.alice in fined  # the others were late; Carol was not
        assert arrears(carol, D("2026-12-21")) == 0
        paid = allocate(
            w.chama.id,
            member_id=carol,
            amount_minor=100_000,
            source_key="payment:carol-1",
            debit_account="cash_mpesa",
        )
        assert (paid.contributions_minor, paid.savings_minor) == (100_000, 0)


def test_an_unpaid_first_contribution_is_late_once_the_first_full_cycle_starts(db):
    w = World()
    with w.ctx():
        ensure_cycles(w.chama.id, D("2026-12-01"))
        carol = _join(w, "+254712000392", D("2026-12-20"))
        add_joining_obligations(w.chama.id, carol, D("2026-12-20"))
        assert [f.member_id for f in assess_fines(w.chama.id, D("2026-12-31"))].count(carol) == 0
        fined = [f for f in assess_fines(w.chama.id, D("2027-01-01")) if f.member_id == carol]
        assert [f.amount_minor for f in fined] == [20_000]  # one normal fine
        assert arrears(carol, D("2027-01-01")) == 120_000
        assert assess_fines(w.chama.id, D("2027-01-02")) == []  # never fined twice


def test_joining_when_the_next_cycle_is_already_open_owes_both(db):
    w = World()
    with w.ctx():
        ensure_cycles(w.chama.id, D("2026-12-01"))
        ensure_cycles(w.chama.id, D("2026-12-29"))  # January opens 7 days before the 5th
        carol = _join(w, "+254712000393", D("2026-12-30"))
        assert add_joining_obligations(w.chama.id, carol, D("2026-12-30")) == 2
        december, january = _contributions(carol)
        assert (december.joining, december.grace_until) == (True, D("2026-12-31"))
        assert (january.joining, january.grace_until) == (False, D("2027-01-08"))


def test_the_nightly_job_marks_a_joining_cycle_that_opens_after_the_member_joined(db):
    w = World(due_day=28, grace_days=5)  # December opens on the 21st; grace to 2 January
    with w.ctx():
        carol = _join(w, "+254712000394", D("2026-12-10"))
        assert add_joining_obligations(w.chama.id, carol, D("2026-12-10")) == 0  # no cycle yet
        ensure_cycles(w.chama.id, D("2026-12-21"))
        [first] = _contributions(carol)
        assert (first.joining, first.grace_until) == (True, D("2027-01-02"))  # the later day
        others = Obligation.objects.exclude(member_id=carol)
        assert not others.filter(joining=True).exists()


def test_accepting_an_invitation_creates_the_joining_obligation_at_once(db):
    w = World()
    start = today().replace(day=1)
    with w.ctx():
        Constitution.objects.filter(chama=w.chama).update(due_day=1)
        cycle = Cycle.objects.create(
            chama=w.chama,
            frequency="monthly",
            period_start=start,
            period_end=(start + timedelta(days=32)).replace(day=1) - timedelta(days=1),
            due_date=start,
            grace_until=start,  # grace already over for everyone else
            amount_minor=100_000,
        )
        user = User.objects.create_user("+254712000395")
        Membership.objects.create(
            chama=w.chama, user=user, role="member", status=MembershipStatus.INVITED
        )
    pair = sessions.login(user.id, DeviceInfo("inst-join", "android"), None)
    membership = accept(
        sessions.authenticate_access(pair.access_token),
        w.chama.id,
        accept_terms=True,
        stk_opt_in=False,
    )
    with chama_context(w.chama.id):
        [first] = _contributions(membership.id)
        assert (first.cycle_id, first.joining, first.grace_until) == (
            cycle.id,
            True,
            cycle.period_end,
        )
