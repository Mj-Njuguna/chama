"""Year-end shareout: close and post (owner, 2026-12-13). Two officials sign the plan's hash with
their PIN; the server refuses to post when the recomputed plan differs; posting is idempotent and
one transaction. Closing cycles is irreversible and freezes them; a loss year cannot be posted."""

import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from django.db import IntegrityError, transaction
from django.db.models import Sum

from apps.contributions.models import Cycle, CycleStatus, Obligation, ObligationStatus
from apps.contributions.services import close_finished_cycles
from apps.ledger.models import LedgerEntry, LedgerTransaction
from apps.ledger.services import LedgerAccount, Line, account_balance, member_balance, post
from apps.lending.models import Loan
from apps.reports import shareout_post
from apps.reports.models import Shareout, ShareoutSignature
from apps.reports.shareout_post import create_shareout, plan_hash, sign_shareout
from core.api_errors import ApiError
from tests.lending_world import LendingWorld
from tests.test_contributions import World, _fine
from tests.test_ledger import TODAY
from tests.test_lending_prepayments import _disbursed
from tests.test_lending_prepayments import _save as _lending_save
from tests.test_shareout_preview import _income_and_costs, _owed, _save

pytestmark = pytest.mark.django_db

NAIROBI = ZoneInfo("Africa/Nairobi")
# The period is "today"; the plan is made and signed "tomorrow" (a period must have ended).
TOMORROW = datetime.combine(TODAY + timedelta(days=1), datetime.min.time(), NAIROBI).replace(hour=9)


@pytest.fixture
def chama() -> World:
    return World(phone_prefix="+2547120012")


def _reason(call: Any) -> str:
    with pytest.raises(ApiError) as caught:
        call()
    return str(caught.value.extra.get("reason", caught.value.error_code))


def _create(w: Any, reserve: int = 0, start: date = TODAY, official: uuid.UUID | None = None):
    return create_shareout(w.chama.id, official or w.chair, start, TODAY, reserve, now=TOMORROW)


def _sign(w: Any, made: Any, official: uuid.UUID, hash_: str | None = None):
    return sign_shareout(
        w.chama.id, made.shareout_id, official, hash_ or made.plan_hash, now=TOMORROW
    )


def _books_balance() -> None:
    assert LedgerEntry.objects.aggregate(t=Sum("amount_minor"))["t"] == 0


def _shareout_txns() -> int:
    return LedgerTransaction.objects.filter(kind="shareout").count()


# ---------------------------------------------------------------- the happy path


def test_two_officials_sign_and_it_posts_once(chama):
    with chama.ctx():
        _save(chama, chama.alice, 2_000_00)
        _save(chama, chama.treasurer, 1_000_00)
        _income_and_costs(chama)  # profit 300 received, from bob's payment

        made = _create(chama, reserve=10)
        assert made.status == "pending" and made.plan_hash == plan_hash(made.plan)
        assert made.plan["profit_minor"] == 300_00 and made.plan["reserve_minor"] == 30_00

        first = _sign(chama, made, chama.chair)
        assert first.status == "pending" and len(first.signatures) == 1
        assert _shareout_txns() == 0  # one signature posts nothing

        done = _sign(chama, made, chama.treasurer)
        assert done.status == "posted" and len(done.signatures) == 2
        # Profit: 30 reserve, 270 split 2:1. Payouts: savings + share; savings then 0.
        assert account_balance(LedgerAccount.RESERVE) == -30_00
        assert account_balance(LedgerAccount.PROFIT_DISTRIBUTED) == 300_00
        assert member_balance(LedgerAccount.SHAREOUT_PAYABLE, chama.alice) == -2_180_00
        assert member_balance(LedgerAccount.SHAREOUT_PAYABLE, chama.treasurer) == -1_090_00
        assert member_balance(LedgerAccount.MEMBER_SAVINGS, chama.alice) == 0
        assert member_balance(LedgerAccount.MEMBER_SAVINGS, chama.treasurer) == 0
        _books_balance()

        posted = _shareout_txns()
        assert _reason(lambda: _sign(chama, made, chama.chair)) == "shareout_decided"
        assert _shareout_txns() == posted


def test_posting_again_changes_nothing(chama):
    """Idempotent: running the posting step a second time adds no entries."""
    with chama.ctx():
        _save(chama, chama.alice, 1_000_00)
        _income_and_costs(chama)
        made = _create(chama)
        _sign(chama, made, chama.chair)
        _sign(chama, made, chama.treasurer)
        entries = LedgerEntry.objects.count()
        row = Shareout.objects.get(id=made.shareout_id)
        row.status = "pending"  # as if the posting step ran again for the same plan
        with transaction.atomic():
            shareout_post._post(chama.chama.id, row, TOMORROW)
        assert LedgerEntry.objects.count() == entries


def test_one_official_cannot_sign_twice(chama):
    with chama.ctx():
        _save(chama, chama.alice, 1_000_00)
        made = _create(chama)
        _sign(chama, made, chama.chair)
        assert _reason(lambda: _sign(chama, made, chama.chair)) == "already_signed"
        assert ShareoutSignature.objects.filter(shareout_id=made.shareout_id).count() == 1
        assert Shareout.objects.get(id=made.shareout_id).status == "pending"
        with pytest.raises(IntegrityError), transaction.atomic():
            ShareoutSignature.objects.create(
                chama_id=chama.chama.id,
                shareout_id=made.shareout_id,
                member_id=chama.chair,
                plan_hash=made.plan_hash,
            )


def test_the_creator_counts_as_one_of_the_two_but_never_alone(chama):
    with chama.ctx():
        _save(chama, chama.alice, 1_000_00)
        made = _create(chama, official=chama.treasurer)
        assert _sign(chama, made, chama.treasurer).status == "pending"
        assert _sign(chama, made, chama.chair).status == "posted"


# ---------------------------------------------------------------- the hash safeguard


def test_changed_numbers_make_the_plan_stale_and_nothing_posts(chama):
    with chama.ctx():
        _save(chama, chama.alice, 1_000_00)
        made = _create(chama)
        _sign(chama, made, chama.chair)
        _save(chama, chama.alice, 500_00)  # savings at close changed after the plan was made
        assert _reason(lambda: _sign(chama, made, chama.treasurer)) == "plan_changed"
        assert Shareout.objects.get(id=made.shareout_id).status == "stale"
        assert _shareout_txns() == 0
        assert _reason(lambda: _sign(chama, made, chama.treasurer)) == "shareout_decided"


def test_a_hash_that_is_not_the_plans_is_refused(chama):
    with chama.ctx():
        _save(chama, chama.alice, 1_000_00)
        made = _create(chama)
        assert _reason(lambda: _sign(chama, made, chama.chair, "0" * 64)) == "plan_changed"
        assert Shareout.objects.get(id=made.shareout_id).status == "pending"
        assert not ShareoutSignature.objects.exists()


def test_signing_on_another_day_needs_a_new_plan(chama):
    """The plan is "as of" a day (loan payoffs accrue daily): a later day recomputes differently."""
    with chama.ctx():
        _save(chama, chama.alice, 1_000_00)
        made = _create(chama)
        later = TOMORROW + timedelta(days=1)
        with pytest.raises(ApiError) as stale:
            sign_shareout(chama.chama.id, made.shareout_id, chama.chair, made.plan_hash, now=later)
        assert stale.value.extra["reason"] == "plan_changed"


def test_a_new_plan_replaces_a_pending_one(chama):
    with chama.ctx():
        _save(chama, chama.alice, 1_000_00)
        old = _create(chama)
        new = _create(chama, reserve=5)
        assert Shareout.objects.get(id=old.shareout_id).status == "stale"
        assert new.status == "pending"


# ---------------------------------------------------------------- refusals


def test_a_loss_year_cannot_be_posted(chama):
    with chama.ctx():
        _save(chama, chama.alice, 1_000_00)
        post(
            chama.chama.id,
            "expense",
            f"test:{uuid.uuid4()}",
            [Line(LedgerAccount.EXPENSES, 80_00), Line(LedgerAccount.CASH_BANK, -80_00)],
        )
        assert _reason(lambda: _create(chama)) == "shareout_loss"
        assert not Shareout.objects.exists()


def test_the_period_must_have_ended(chama):
    with chama.ctx():
        with pytest.raises(ApiError) as early:
            create_shareout(chama.chama.id, chama.chair, TODAY, TODAY, 0, now=datetime.now(UTC))
        assert early.value.extra["reason"] == "period_not_ended"


def test_a_posted_period_cannot_be_shared_out_again(chama):
    with chama.ctx():
        _save(chama, chama.alice, 1_000_00)
        made = _create(chama)
        _sign(chama, made, chama.chair)
        _sign(chama, made, chama.treasurer)
        assert _reason(lambda: _create(chama)) == "shareout_overlap"


def test_a_single_official_chama_cannot_create_one(chama):
    with chama.ctx():
        from apps.organizations.models import Membership

        Membership.objects.filter(id=chama.treasurer).update(role="member")
        assert _reason(lambda: _create(chama)) == "needs_second_official"


# ---------------------------------------------------------------- closing cycles


def _cycle(w: World, start: date) -> Cycle:
    return Cycle.objects.create(
        chama_id=w.chama.id,
        period_start=start,
        frequency="monthly",
        due_date=start + timedelta(days=1),
        grace_until=start + timedelta(days=2),
        amount_minor=100_000,
    )


def test_open_cycles_block_the_shareout_until_closed(chama):
    with chama.ctx():
        start = TODAY - timedelta(days=10)
        cycle = _cycle(chama, start)
        unpaid = Obligation.objects.create(
            chama_id=chama.chama.id,
            member_id=chama.alice,
            kind="contribution",
            cycle_id=cycle.id,
            due_date=cycle.due_date,
            grace_until=cycle.grace_until,
            amount_minor=cycle.amount_minor,
        )
        assert _reason(lambda: _create(chama, start=start)) == "cycles_open"

        [closed] = close_finished_cycles(chama.chama.id, TODAY, chama.chair)
        assert (closed.cycle_id, closed.unpaid_minor, closed.members_in_arrears) == (
            cycle.id,
            100_000,
            1,
        )
        cycle.refresh_from_db()
        assert (cycle.status, cycle.closed_by_member_id) == (CycleStatus.CLOSED, chama.chair)
        unpaid.refresh_from_db()
        assert unpaid.status == ObligationStatus.OPEN  # unpaid stays owed, as arrears
        assert _create(chama, start=start).status == "pending"


def test_closing_is_irreversible_and_freezes_the_cycle(chama):
    with chama.ctx():
        cycle = _cycle(chama, TODAY - timedelta(days=10))
        close_finished_cycles(chama.chama.id, TODAY, chama.chair)
        rows = Cycle.objects.filter(id=cycle.id)
        for change in (
            {"status": "open", "closed_at": None, "closed_by_member_id": None},
            {"amount_minor": 1},
        ):
            with pytest.raises(IntegrityError, match="contrib_cycle_closed"), transaction.atomic():
                rows.update(**change)
        with pytest.raises(IntegrityError, match="contrib_cycle_closed"), transaction.atomic():
            Obligation.objects.create(
                chama_id=chama.chama.id,
                member_id=chama.bob,
                kind="contribution",
                cycle_id=cycle.id,
                due_date=cycle.due_date,
                grace_until=cycle.grace_until,
                amount_minor=cycle.amount_minor,
            )
        assert close_finished_cycles(chama.chama.id, TODAY, chama.chair) == []  # nothing left


def test_a_cycle_still_in_grace_is_not_closed(chama):
    with chama.ctx():
        cycle = _cycle(chama, TODAY - timedelta(days=1))  # grace ends tomorrow
        assert close_finished_cycles(chama.chama.id, TODAY + timedelta(days=5), chama.chair) == []
        cycle.refresh_from_db()
        assert cycle.status == CycleStatus.OPEN


def test_closing_assesses_the_late_fines_first(chama):
    with chama.ctx():
        cycle = _cycle(chama, TODAY - timedelta(days=10))
        Obligation.objects.create(
            chama_id=chama.chama.id,
            member_id=chama.bob,
            kind="contribution",
            cycle_id=cycle.id,
            due_date=cycle.due_date,
            grace_until=cycle.grace_until,
            amount_minor=cycle.amount_minor,
        )
        close_finished_cycles(chama.chama.id, TODAY, chama.chair)
        assert Obligation.objects.filter(kind="fine", member_id=chama.bob).exists()


# ---------------------------------------------------------------- rounding and deductions


def test_the_rounding_remainder_goes_to_the_reserve_and_the_books_balance(chama):
    with chama.ctx():
        for member in (chama.alice, chama.treasurer, chama.chair):
            _save(chama, member, 1_000_00)
        _owed(chama, chama.bob, fine=100, interest=0)
        post(
            chama.chama.id,
            "allocation",
            f"test:{uuid.uuid4()}",
            [
                Line(LedgerAccount.CASH_BANK, 100),
                Line(LedgerAccount.FINES_RECEIVABLE, -100, chama.bob),
            ],
        )
        made = _create(chama)
        assert [
            m["profit_share_minor"] for m in made.plan["members"] if m["profit_share_minor"]
        ] == [
            33,
            33,
            33,
        ]
        assert made.plan["reserve_minor"] == 1
        _sign(chama, made, chama.chair)
        _sign(chama, made, chama.treasurer)
        assert account_balance(LedgerAccount.RESERVE) == -1
        assert account_balance(LedgerAccount.PROFIT_DISTRIBUTED) == 100
        _books_balance()


def test_fines_are_deducted_and_what_the_payout_cannot_cover_stays_owed(chama):
    with chama.ctx():
        fine = _fine(chama, chama.bob)  # a KES 200 fine (and an unpaid contribution)
        _save(chama, chama.bob, 150_00)
        _save(chama, chama.alice, 1_000_00)
        made = _create(chama)
        bob = next(m for m in made.plan["members"] if m["member_id"] == str(chama.bob))
        assert (bob["fines_deducted_minor"], bob["payout_minor"], bob["still_owed_minor"]) == (
            150_00,
            0,
            50_00,
        )
        _sign(chama, made, chama.chair)
        _sign(chama, made, chama.treasurer)
        fine.refresh_from_db()
        assert (fine.paid_minor, fine.status) == (150_00, ObligationStatus.OPEN)
        assert member_balance(LedgerAccount.FINES_RECEIVABLE, chama.bob) == 50_00
        assert member_balance(LedgerAccount.MEMBER_SAVINGS, chama.bob) == 0
        assert member_balance(LedgerAccount.SHAREOUT_PAYABLE, chama.bob) == 0
        _books_balance()


def test_loans_are_repaid_from_the_payout_and_pledged_savings_stay():
    w = LendingWorld(phone_prefix="+2547130012")
    with w.ctx():
        for member, amount in ((w.alice, 100_000), (w.bob, 200_000), (w.chair, 700_000)):
            _lending_save(w, member, amount)
        loan = _disbursed(w)  # alice borrows 250,000; bob pledges 150,000 of his 200,000
        made = create_shareout(w.chama.id, w.chair, TODAY, TODAY, 0, now=TOMORROW)
        rows = {m["member_id"]: m for m in made.plan["members"]}
        alice, bob = rows[str(w.alice)], rows[str(w.bob)]
        # Alice: her 100,000 savings go to the loan (a partial repayment); nothing paid out.
        assert alice["loans_deducted_minor"] == 100_000 and alice["payout_minor"] == 0
        assert alice["still_owed_minor"] > 0
        # Bob: only the unpledged 50,000 is paid out; 150,000 stays for the pledge.
        assert (bob["savings_paid_out_minor"], bob["savings_kept_minor"]) == (50_000, 150_000)
        assert bob["payout_minor"] == 50_000

        sign_shareout(w.chama.id, made.shareout_id, w.chair, made.plan_hash, now=TOMORROW)
        done = sign_shareout(
            w.chama.id, made.shareout_id, w.treasurer, made.plan_hash, now=TOMORROW
        )
        assert done.status == "posted"
        assert member_balance(LedgerAccount.MEMBER_SAVINGS, w.alice) == 0
        assert member_balance(LedgerAccount.MEMBER_SAVINGS, w.bob) == -150_000
        assert member_balance(LedgerAccount.SHAREOUT_PAYABLE, w.bob) == -50_000
        loan.refresh_from_db()
        assert loan.state in ("disbursed", "repaying")  # partly repaid, still open
        assert member_balance(LedgerAccount.LOANS_RECEIVABLE, w.alice) < 250_000
        assert Loan.objects.filter(id=loan.id).exists()
        _books_balance()


# ---------------------------------------------------------------- over HTTP


def test_members_cannot_and_officials_need_a_fresh_pin(client, fake_senders):
    from tests.test_ledger import CHAIR_PHONE, _call, _fresh_pin
    from tests.test_shareout_preview import _http

    world = _http(client)
    body = {"start": TODAY.isoformat(), "end": TODAY.isoformat()}
    assert (
        _call(client, "post", "/api/v1/chama/shareouts", world["member"], body).status_code == 403
    )
    stale = _call(client, "post", "/api/v1/chama/shareouts", world["chair"], body)
    assert stale.status_code == 403
    assert stale.json()["error"]["code"] in ("step_up_required", "pin_not_set")
    _fresh_pin(client, world["chair"], CHAIR_PHONE)
    early = _call(client, "post", "/api/v1/chama/shareouts", world["chair"], body)
    assert early.status_code == 409  # today has not ended (and this chama has one official)
    assert _call(client, "get", "/api/v1/chama/shareouts", world["chair"]).json() == {
        "shareouts": []
    }
    closed = _call(
        client, "post", "/api/v1/chama/cycles/close", world["chair"], {"through": TODAY.isoformat()}
    )
    assert closed.status_code == 200 and closed.json() == {"closed": []}
    assert (
        _call(
            client, "post", "/api/v1/chama/cycles/close", world["member"], {"through": "2026-01-01"}
        ).status_code
        == 403
    )
