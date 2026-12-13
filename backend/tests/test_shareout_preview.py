"""W4.3 shareout PREVIEW (D-M4-04..07): profit for the period, reserve, time-weighted split with
the rounding remainder kept, deductions that never push a payout below 0, a loss reported, and
nothing posted."""

import uuid
from datetime import UTC, date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

import pytest

from apps.contributions.models import Cycle, CycleStatus
from apps.ledger.models import LedgerTransaction
from apps.ledger.services import LedgerAccount, Line, MemberMovement, post
from apps.reports.shareout import preview, savings_weights, split_profit
from tests.test_contributions import World
from tests.test_ledger import CHAIR_PHONE, MEMBER_PHONE, TODAY, _call, _login

pytestmark = pytest.mark.django_db

NAIROBI = ZoneInfo("Africa/Nairobi")
A, B, C = (uuid.UUID(int=n) for n in (1, 2, 3))


def _at(day: date, hour: int = 12) -> datetime:
    return datetime(day.year, day.month, day.day, hour, tzinfo=NAIROBI).astimezone(UTC)


# ---------------------------------------------------------------- time weighting (pure)


def test_savings_held_all_period_weigh_every_day():
    start, end = date(2026, 1, 1), date(2026, 1, 10)
    weights = savings_weights([MemberMovement(A, _at(date(2025, 12, 1)), -1_000)], start, end)
    assert weights == {A: 10_000}


def test_a_deposit_counts_from_its_own_day_and_a_withdrawal_from_its_day():
    start, end = date(2026, 1, 1), date(2026, 1, 10)
    movements = [
        MemberMovement(A, _at(date(2026, 1, 6)), -1_000),  # 5 days: 6th..10th
        MemberMovement(B, _at(date(2025, 12, 31)), -1_000),  # all 10 days...
        MemberMovement(B, _at(date(2026, 1, 3)), 600),  # ...then 400 from the 3rd: 2*1000 + 8*400
    ]
    assert savings_weights(movements, start, end) == {A: 5_000, B: 5_200}


def test_days_follow_nairobi_midnight_not_utc():
    start, end = date(2026, 1, 2), date(2026, 1, 3)
    # 00:30 in Nairobi on the 2nd is still the 1st in UTC: it counts from the 2nd.
    early = datetime(2026, 1, 2, 0, 30, tzinfo=NAIROBI).astimezone(UTC)
    assert savings_weights([MemberMovement(A, early, -100)], start, end) == {A: 200}


def test_a_negative_savings_day_weighs_nothing():
    start, end = date(2026, 1, 1), date(2026, 1, 2)
    movements = [MemberMovement(A, _at(date(2026, 1, 1)), 50)]  # a debit: savings -50
    assert savings_weights(movements, start, end) == {A: 0}


def test_split_rounds_down_and_keeps_the_remainder():
    shares, remainder = split_profit(100, {A: 2, B: 1})
    assert shares == {A: 66, B: 33} and remainder == 1
    shares, remainder = split_profit(10, {A: 1, B: 1, C: 1})
    assert sum(shares.values()) + remainder == 10 and remainder == 1


def test_nothing_to_split_or_nobody_to_split_with():
    assert split_profit(0, {A: 5}) == ({A: 0}, 0)
    assert split_profit(-50, {A: 5}) == ({A: 0}, 0)
    assert split_profit(70, {A: 0}) == ({A: 0}, 70)  # no weights: it all stays in the reserve


# ---------------------------------------------------------------- preview over real postings


@pytest.fixture
def chama() -> World:
    return World(phone_prefix="+2547120011")


def _save(w: World, member: uuid.UUID, amount: int) -> None:
    post(
        w.chama.id,
        "receipt",
        f"test-save:{uuid.uuid4()}",
        [
            Line(LedgerAccount.CASH_BANK, amount),
            Line(LedgerAccount.MEMBER_SAVINGS, -amount, member),
        ],
    )


def _book(w: World, debit: Line, credit: Line, kind: str = "fine_assessed") -> None:
    post(w.chama.id, kind, f"test:{uuid.uuid4()}", [debit, credit])


def _owed(w: World, member: uuid.UUID, fine: int = 200_00, interest: int = 150_00) -> None:
    """A fine and loan interest charged to ``member`` and still unpaid."""
    _book(
        w,
        Line(LedgerAccount.FINES_RECEIVABLE, fine, member),
        Line(LedgerAccount.FINE_INCOME, -fine),
    )
    if interest:
        _book(
            w,
            Line(LedgerAccount.INTEREST_RECEIVABLE, interest, member),
            Line(LedgerAccount.INTEREST_INCOME, -interest),
            "interest_charged",
        )


def _paid(w: World, member: uuid.UUID, fine: int = 200_00, interest: int = 150_00) -> None:
    """``member`` pays their fine and interest (a payment allocated to them)."""
    post(
        w.chama.id,
        "allocation",
        f"test:{uuid.uuid4()}",
        [
            Line(LedgerAccount.CASH_BANK, fine + interest),
            Line(LedgerAccount.FINES_RECEIVABLE, -fine, member),
            Line(LedgerAccount.INTEREST_RECEIVABLE, -interest, member),
        ],
    )


def _income_and_costs(w: World, payer: uuid.UUID | None = None) -> None:
    """Fines 200 and interest 150 charged and RECEIVED, expenses 50: profit 300."""
    payer = payer or w.bob
    _owed(w, payer)
    _paid(w, payer)
    _book(w, Line(LedgerAccount.EXPENSES, 50_00), Line(LedgerAccount.CASH_BANK, -50_00), "expense")


def test_profit_reserve_split_and_payouts(chama):
    with chama.ctx():
        _save(chama, chama.alice, 2_000_00)
        _save(chama, chama.treasurer, 1_000_00)
        _income_and_costs(chama)
        txns = LedgerTransaction.objects.count()

        result = preview(TODAY, TODAY, reserve_percent=10)

        assert (result.interest_income_minor, result.fine_income_minor, result.expenses_minor) == (
            150_00,
            200_00,
            50_00,
        )
        assert (result.interest_received_minor, result.fines_received_minor) == (150_00, 200_00)
        assert result.profit_minor == 300_00 and result.loss_minor == 0
        # 10% reserve (3,000) then 27,000 split 2:1 by weight (a one-day period: savings).
        rows = {r.member_id: r for r in result.members}
        assert rows[chama.alice].profit_share_minor == 180_00
        assert rows[chama.treasurer].profit_share_minor == 90_00
        assert result.reserve_minor == 30_00 and result.rounding_remainder_minor == 0
        assert result.distributed_profit_minor + result.reserve_minor == result.profit_minor
        assert rows[chama.alice].payout_minor == 2_180_00
        assert rows[chama.alice].average_savings_minor == 2_000_00
        assert LedgerTransaction.objects.count() == txns  # a preview posts nothing


def test_the_rounding_remainder_goes_to_the_reserve(chama):
    with chama.ctx():
        for member in (chama.alice, chama.treasurer, chama.chair):
            _save(chama, member, 1_000_00)
        _owed(chama, chama.bob, fine=100, interest=0)
        _paid(chama, chama.bob, fine=100, interest=0)
        result = preview(TODAY, TODAY)
        assert [r.profit_share_minor for r in result.members] == [33, 33, 33]
        assert (result.rounding_remainder_minor, result.reserve_minor) == (1, 1)
        assert result.distributed_profit_minor + result.reserve_minor == result.profit_minor


def test_deductions_larger_than_the_payout_leave_zero_and_the_rest_stays_owed(chama):
    with chama.ctx():
        _save(chama, chama.bob, 100_00)
        _income_and_costs(chama, payer=chama.alice)  # profit 300, received from alice
        _owed(chama, chama.bob)  # bob owes a 200 fine and 150 interest
        _book(
            chama,
            Line(LedgerAccount.LOANS_RECEIVABLE, 1_000_00, chama.bob),
            Line(LedgerAccount.CASH_BANK, -1_000_00),
            "loan_disbursed",
        )
        bob = next(r for r in preview(TODAY, TODAY).members if r.member_id == chama.bob)
        # savings 100 + all the profit (300, the only saver) = 400; owes 1,000 + 150 + 200 = 1,350.
        assert (bob.loan_principal_minor, bob.loan_interest_minor, bob.fines_minor) == (
            1_000_00,
            150_00,
            200_00,
        )
        assert bob.payout_minor == 0 and bob.uncovered_minor == 950_00


def test_interest_and_fines_charged_but_unpaid_are_not_profit(chama):
    with chama.ctx():
        _save(chama, chama.alice, 1_000_00)
        _owed(chama, chama.bob)  # charged 350, nothing received
        _paid(chama, chama.bob, fine=50_00, interest=0)  # 50 of the fine received
        result = preview(TODAY, TODAY)
        assert (result.fine_income_minor, result.interest_income_minor) == (200_00, 150_00)
        assert (result.fines_received_minor, result.interest_received_minor) == (50_00, 0)
        assert result.profit_minor == 50_00
        assert result.distributed_profit_minor + result.reserve_minor == 50_00


def test_a_waiver_or_an_opening_balance_is_not_money_received(chama):
    with chama.ctx():
        _save(chama, chama.alice, 1_000_00)
        _book(
            chama,
            Line(LedgerAccount.FINES_RECEIVABLE, 300_00, chama.bob),
            Line(LedgerAccount.OPENING_EQUITY, -300_00),
            "opening_balance",
        )
        _owed(chama, chama.bob, fine=100_00, interest=0)
        _book(
            chama,
            Line(LedgerAccount.FINE_INCOME, 100_00),
            Line(LedgerAccount.FINES_RECEIVABLE, -100_00, chama.bob),
            "fine_waived",
        )
        assert preview(TODAY, TODAY).profit_minor == 0


def test_a_loss_is_reported_and_nobody_gets_a_profit_share(chama):
    with chama.ctx():
        _save(chama, chama.alice, 1_000_00)
        _book(
            chama,
            Line(LedgerAccount.EXPENSES, 80_00),
            Line(LedgerAccount.CASH_BANK, -80_00),
            "expense",
        )
        result = preview(TODAY, TODAY, reserve_percent=20)
        assert (result.profit_minor, result.loss_minor, result.reserve_minor) == (-80_00, 80_00, 0)
        assert result.members[0].profit_share_minor == 0
        assert result.members[0].payout_minor == 1_000_00


def test_an_empty_period_is_all_zero(chama):
    with chama.ctx():
        result = preview(TODAY - timedelta(days=30), TODAY)
        assert result.members == [] and result.profit_minor == 0 and result.total_payout_minor == 0


def test_postings_after_the_period_are_left_out(chama):
    with chama.ctx():
        _save(chama, chama.alice, 1_000_00)
        _income_and_costs(chama)
        result = preview(TODAY - timedelta(days=10), TODAY - timedelta(days=1))
        assert result.members == [] and result.profit_minor == 0 and result.cash_minor == 0


def test_cash_at_close_and_cycles_not_closed_are_shown(chama):
    with chama.ctx():
        _save(chama, chama.alice, 1_000_00)
        first = TODAY.replace(day=1)
        Cycle.objects.create(
            chama_id=chama.chama.id,
            period_start=first,
            frequency="monthly",
            due_date=first,
            grace_until=first,
            amount_minor=100,
        )
        result = preview(first, TODAY)
        assert result.cash_minor == 1_000_00
        assert result.open_cycles == [first]
        Cycle.objects.filter(period_start=first).update(
            status=CycleStatus.CLOSED, closed_at=_at(TODAY), closed_by_member_id=chama.chair
        )
        assert preview(first, TODAY).open_cycles == []


# ---------------------------------------------------------------- over HTTP


def _http(client: Any) -> dict[str, Any]:
    from tests.test_ledger import _member

    chair = _login(CHAIR_PHONE, "install-shareout-chair")
    created = _call(client, "post", "/api/v1/chamas", chair, {"name": "Umoja Savers"})
    chama_id = uuid.UUID(created.json()["chama_id"])
    _member(chama_id, MEMBER_PHONE)
    member = _login(MEMBER_PHONE, "install-shareout-member")
    _call(client, "post", "/api/v1/auth/switch-chama", member, {"chama_id": str(chama_id)})
    return {"chair": chair, "member": member}


def _url(start: date, end: date, reserve: int | None = None) -> str:
    extra = "" if reserve is None else f"&reserve_percent={reserve}"
    return f"/api/v1/chama/shareout/preview?start={start.isoformat()}&end={end.isoformat()}{extra}"


def test_officials_preview_over_http_and_members_cannot(client):
    world = _http(client)
    ok = _call(client, "get", _url(TODAY - timedelta(days=364), TODAY, 5), world["chair"])
    assert ok.status_code == 200, ok.content
    body = ok.json()
    assert (body["days"], body["reserve_percent"], body["write_offs_minor"]) == (365, 5, 0)
    assert _call(client, "get", _url(TODAY, TODAY), world["member"]).status_code == 403


@pytest.mark.parametrize(
    ("start", "end", "reserve", "field"),
    [
        (TODAY, TODAY - timedelta(days=1), None, "end"),
        (TODAY, TODAY + timedelta(days=1), None, "end"),
        (TODAY - timedelta(days=400), TODAY, None, "end"),
        (TODAY, TODAY, 101, "reserve_percent"),
    ],
)
def test_bad_periods_are_validation_errors(client, start, end, reserve, field):
    world = _http(client)
    refused = _call(client, "get", _url(start, end, reserve), world["chair"])
    assert refused.status_code == 400
    assert field in str(refused.json())
