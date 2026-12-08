"""Early repayment from savings (T-RPY-PRE, D-M3-15/30): full payoff with interest accrued by
days and no penalty; partial prepayment re-spreads the rest over the same due dates as a new
schedule version; idempotent; never uses savings pledged for others."""

import uuid
from datetime import date, datetime

import pytest

from apps.ledger.services import (
    LedgerAccount,
    Line,
    TransactionKind,
    account_balance,
    member_balance,
    post,
)
from apps.lending.applications import GuarantorAsk, bind_code, confirm, submit
from apps.lending.approvals import approve, disburse
from apps.lending.models import GuarantorPledge, Installment, Loan, ScheduleVersion
from apps.lending.prepayments import payoff_quote, prepay
from apps.lending.states import LoanState
from core.api_errors import ApiError
from tests.lending_world import LendingWorld

S = LoanState
NOW = datetime.fromisoformat("2026-12-08T09:00:00+03:00")
MID = datetime.fromisoformat("2026-12-23T09:00:00+03:00")  # 15 of 31 days into period 1


def _save(w: LendingWorld, member: uuid.UUID, amount: int) -> None:
    post(
        w.chama.id,
        TransactionKind.RECEIPT,
        f"s:{uuid.uuid4()}",
        [
            Line(LedgerAccount.CASH_MPESA, amount),
            Line(LedgerAccount.MEMBER_SAVINGS, -amount, member),
        ],
        member_id=member,
    )


@pytest.fixture
def w(db) -> LendingWorld:
    world = LendingWorld()
    with world.ctx():
        _save(world, world.alice, 100_000)
        _save(world, world.bob, 200_000)
        _save(world, world.chair, 700_000)
    return world


def _disbursed(w: LendingWorld) -> Loan:
    loan = submit(
        member_id=w.alice,
        amount_minor=250_000,
        term_months=6,
        purpose="stock",
        guarantors=[GuarantorAsk(w.bob, 150_000)],
        now=NOW,
    )
    pledge = GuarantorPledge.objects.get(loan_id=loan.id)
    code = uuid.uuid4()
    bind_code(pledge.id, guarantor_id=w.bob, amount_minor=150_000, challenge_id=code, now=NOW)
    confirm(pledge.id, guarantor_id=w.bob, challenge_id=code, now=NOW)
    approve(loan.id, member_id=w.treasurer, now=NOW, expected_version=None)
    approve(loan.id, member_id=w.chair, now=NOW, expected_version=None)
    return disburse(
        loan.id,
        member_id=w.treasurer,
        channel="mpesa",
        reference="QX1",
        disbursed_on=date(2026, 12, 8),
        now=NOW,
    )


def test_full_payoff_charges_interest_by_days_and_clears(w):
    with w.ctx():
        loan = _disbursed(w)
        _save(w, w.alice, 200_000)  # money paid in lands as advance savings
        quote = payoff_quote(loan, date(2026, 12, 23))
        # 250,000 x 1.5% = 3,750 for the month; 15 of 31 days = 1,814.5 -> 1,815 (half up).
        assert (
            quote.principal_minor,
            quote.charged_interest_minor,
            quote.accrued_interest_minor,
        ) == (
            250_000,
            0,
            1_815,
        )
        loan = prepay(loan.id, borrower_id=w.alice, amount_minor=None, source_key="r1", now=MID)
        assert loan.state == S.CLEARED
        assert member_balance(LedgerAccount.LOANS_RECEIVABLE, w.alice) == 0
        assert member_balance(LedgerAccount.INTEREST_RECEIVABLE, w.alice) == 0
        assert account_balance(LedgerAccount.INTEREST_INCOME) == -1_815
        assert member_balance(LedgerAccount.MEMBER_SAVINGS, w.alice) == -(300_000 - 251_815)
        statuses = set(Installment.objects.filter(loan_id=loan.id).values_list("status", flat=True))
        assert statuses == {"paid", "superseded"}
        assert GuarantorPledge.objects.get(loan_id=loan.id).status == "released"
        # The same request again changes nothing.
        prepay(loan.id, borrower_id=w.alice, amount_minor=None, source_key="r1", now=MID)


def test_partial_prepayment_builds_a_new_schedule_on_the_same_dates(w):
    with w.ctx():
        loan = _disbursed(w)
        old_dates = list(
            Installment.objects.filter(loan_id=loan.id)
            .order_by("seq")
            .values_list("due_date", flat=True)
        )
        loan = prepay(loan.id, borrower_id=w.alice, amount_minor=100_000, source_key="p1", now=MID)
        assert loan.state == S.REPAYING
        sv = ScheduleVersion.objects.get(loan_id=loan.id, version=2)
        assert (sv.reason, sv.balance_minor) == ("prepayment", 150_000)
        new = list(Installment.objects.filter(loan_id=loan.id, schedule_version=2).order_by("seq"))
        assert [i.due_date for i in new] == old_dates
        assert sum(i.principal_minor for i in new) == 150_000
        assert set(
            Installment.objects.filter(loan_id=loan.id, schedule_version=1).values_list(
                "status", flat=True
            )
        ) == {"superseded"}
        assert member_balance(LedgerAccount.LOANS_RECEIVABLE, w.alice) == 150_000
        # Idempotent: the same request again builds nothing.
        prepay(loan.id, borrower_id=w.alice, amount_minor=100_000, source_key="p1", now=MID)
        assert ScheduleVersion.objects.filter(loan_id=loan.id).count() == 2


def test_prepayment_rules(w):
    with w.ctx():
        loan = _disbursed(w)
        with pytest.raises(ApiError) as other:
            prepay(loan.id, borrower_id=w.bob, amount_minor=1_000, source_key="x", now=MID)
        assert other.value.extra["reason"] == "not_borrower"
        with pytest.raises(ApiError) as short:  # 100,000 saved; the payoff is 251,815
            prepay(loan.id, borrower_id=w.alice, amount_minor=None, source_key="x", now=MID)
        assert short.value.extra["reason"] == "insufficient_free_savings"
        # Bob's savings pledged for Alice cannot fund Bob's own prepayment of anything.
        from apps.lending.prepayments import usable_savings

        assert usable_savings(w.bob) == 50_000


def test_payoff_over_http(client, w, redis_db, fake_senders, monkeypatch):
    from django.utils import timezone

    from tests.test_lending_api import Session

    with w.ctx():
        loan = _disbursed(w)
        _save(w, w.alice, 200_000)
    monkeypatch.setattr(timezone, "now", lambda: MID)
    alice = Session(client, w, w.alice).fresh_pin()
    assert alice.get(f"loans/{loan.id}/payoff").json()["total_minor"] == 251_815
    assert Session(client, w, w.bob).get(f"loans/{loan.id}/payoff").status_code == 404
    paid = alice.post(f"loans/{loan.id}/prepay", {"request_id": str(uuid.uuid4())})
    assert (paid.status_code, paid.json()["state"]) == (200, "cleared"), paid.json()
