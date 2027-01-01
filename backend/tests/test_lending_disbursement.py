"""Approval re-checks, disbursement and repayment (T-DSB, T-RPY).

- capacity is re-checked at each approval and at disbursement (D-M3-04/06);
- disbursing posts Dr loans_receivable / Cr cash and builds schedule version 1 in the same
  transaction (D-M3-16); it cannot happen twice;
- payments arrive through ``contributions.allocate``: interest is booked before it is credited,
  installments fill oldest first, the loan goes REPAYING then CLEARED and its pledges release;
- the ledger balances throughout.
"""

import uuid
from datetime import date, datetime, timedelta

import pytest
from rest_framework.exceptions import ValidationError

from apps.contributions.services import allocate
from apps.ledger.services import (
    LedgerAccount,
    Line,
    TransactionKind,
    account_balance,
    cash_balance,
    member_balance,
    post,
)
from apps.lending.amortization import schedule
from apps.lending.applications import GuarantorAsk, bind_code, confirm, submit
from apps.lending.approvals import approve, disburse, reject
from apps.lending.models import (
    GuarantorPledge,
    Installment,
    InstallmentPayment,
    Loan,
    ScheduleVersion,
)
from apps.lending.repayments import book_due_interest
from apps.lending.services import due_installments
from apps.lending.states import LoanState
from core.api_errors import ApiError
from tests.lending_world import LendingWorld

S = LoanState
NOW = datetime.fromisoformat("2026-12-08T09:00:00+03:00")
TODAY = date(2026, 12, 8)


def _receipt(w: LendingWorld, member: uuid.UUID, amount: int, account: str) -> None:
    post(
        w.chama.id,
        TransactionKind.RECEIPT,
        f"r:{uuid.uuid4()}",
        [Line(LedgerAccount.CASH_MPESA, amount), Line(account, -amount, member)],
        member_id=member,
    )


@pytest.fixture
def w(db) -> LendingWorld:
    world = LendingWorld()
    with world.ctx():
        _receipt(world, world.alice, 100_000, LedgerAccount.MEMBER_SAVINGS)
        _receipt(world, world.bob, 200_000, LedgerAccount.MEMBER_SAVINGS)
        _receipt(world, world.chair, 700_000, LedgerAccount.MEMBER_SAVINGS)
    return world


def _approved(w: LendingWorld) -> Loan:
    """Alice borrows 250,000 over 6 months (100,000 own cover, Bob guarantees 150,000)."""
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
    approve(loan.id, member_id=w.treasurer, now=NOW, expected_version=1)
    return approve(loan.id, member_id=w.chair, now=NOW, expected_version=2)


def _disburse(w: LendingWorld, loan: Loan, **kw) -> Loan:
    args = {
        "member_id": w.treasurer,
        "channel": "mpesa",
        "reference": "QX12345",
        "disbursed_on": TODAY,
        "now": NOW,
    }
    return disburse(loan.id, **{**args, **kw})


# T-DSB-01: one transaction records the money, the ledger and the schedule.
def test_disbursement_posts_and_builds_the_schedule(w):
    with w.ctx():
        loan = _approved(w)
        assert loan.state == S.CHAIR_APPROVED
        cash_before = cash_balance()
        loan = _disburse(w, loan)
        assert (loan.state, loan.disbursement_reference, loan.disbursed_on) == (
            S.DISBURSED,
            "QX12345",
            TODAY,
        )
        assert cash_balance() == cash_before - 250_000
        assert member_balance(LedgerAccount.LOANS_RECEIVABLE, w.alice) == 250_000
        sv = ScheduleVersion.objects.get(loan_id=loan.id)
        assert (sv.version, sv.reason, sv.source_key) == (
            1,
            "disbursement",
            f"loan:{loan.id}:schedule:1",
        )
        rows = list(Installment.objects.filter(loan_id=loan.id).order_by("seq"))
        expected = schedule(
            principal_minor=250_000,
            rate_bp=150,
            term_months=6,
            method="reducing",
            disbursed_on=TODAY,
        )
        assert [(r.seq, r.due_date, r.principal_minor, r.interest_minor) for r in rows] == [
            (e.seq, e.due_date, e.principal_minor, e.interest_minor) for e in expected
        ]
        assert sum(r.principal_minor for r in rows) == 250_000
        assert rows[0].due_date == date(2027, 1, 8)


def test_disbursement_happens_once_and_only_by_the_treasurer(w):
    with w.ctx():
        loan = _approved(w)
        with pytest.raises(ApiError) as chair:
            _disburse(w, loan, member_id=w.chair)
        assert chair.value.extra["reason"] == "not_step_holder"
        _disburse(w, loan)
        with pytest.raises(ApiError) as again:
            _disburse(w, loan)
        assert again.value.extra["reason"] == "illegal_transition"
        assert ScheduleVersion.objects.filter(loan_id=loan.id).count() == 1


@pytest.mark.parametrize(
    ("changes", "field"),
    [
        ({"channel": "cash"}, "channel"),
        ({"reference": "  "}, "reference"),
        ({"disbursed_on": TODAY + timedelta(days=1)}, "disbursed_on"),
    ],
)
def test_disbursement_input_is_checked(w, changes, field):
    with w.ctx():
        loan = _approved(w)
        with pytest.raises(ValidationError) as bad:
            _disburse(w, loan, **changes)
        assert field in bad.value.detail


# T-DSB-02: the re-check at disbursement refuses, and an official may then reject.
def test_a_failed_recheck_blocks_then_an_official_rejects(w):
    with w.ctx():
        loan = _approved(w)
        # The cash leaves for another reason: nothing is left to lend.
        post(
            w.chama.id,
            TransactionKind.EXPENSE,
            "expense:1",
            [Line(LedgerAccount.EXPENSES, 900_000), Line(LedgerAccount.CASH_MPESA, -900_000)],
        )
        with pytest.raises(ApiError) as blocked:
            _disburse(w, loan)
        assert blocked.value.extra["reason"] == "recheck_failed"
        done = reject(loan.id, member_id=w.secretary, reason="no cash", expected_version=None)
        assert done.state == S.REJECTED
        assert GuarantorPledge.objects.get(loan_id=loan.id).status == "released"


def test_the_recheck_also_runs_at_approval(w):
    with w.ctx():
        loan = submit(
            member_id=w.alice,
            amount_minor=90_000,
            term_months=3,
            purpose="fees",
            guarantors=[],
            now=NOW,
        )
        # Alice falls behind on a contribution after applying.
        from apps.contributions.models import Cycle, Obligation

        cycle = Cycle.objects.create(
            chama=w.chama,
            frequency="monthly",
            period_start=date(2026, 11, 1),
            period_end=date(2026, 11, 30),
            due_date=date(2026, 11, 5),
            grace_until=date(2026, 11, 8),
            amount_minor=100_000,
        )
        Obligation.objects.create(
            chama=w.chama,
            member_id=w.alice,
            kind="contribution",
            cycle_id=cycle.id,
            due_date=cycle.due_date,
            grace_until=cycle.grace_until,
            amount_minor=100_000,
        )
        with pytest.raises(ApiError) as blocked:
            approve(loan.id, member_id=w.treasurer, now=NOW, expected_version=None)
        assert blocked.value.extra["reason"] == "recheck_failed"
        assert "arrears" in str(blocked.value.detail)


# T-RPY-01: repayments through allocation, interest booked before it is credited.
def test_repayment_through_allocation_until_cleared(w):
    with w.ctx():
        loan = _disburse(w, _approved(w))
        rows = list(Installment.objects.filter(loan_id=loan.id).order_by("seq"))
        first = rows[0]
        assert due_installments(w.alice, date(2027, 1, 7)) == []
        due = due_installments(w.alice, date(2027, 1, 8))
        assert [(d.installment_id, d.interest_due_minor) for d in due] == [
            (first.id, first.interest_minor)
        ]
        # Paying before the daily job ran: interest is booked inside the payment.
        total_first = first.principal_minor + first.interest_minor
        result = _pay_on(w, date(2027, 1, 8), total_first, "pay:1")
        assert result.loans_minor == total_first
        first.refresh_from_db()
        assert (first.status, first.interest_booked_at is not None) == ("paid", True)
        loan.refresh_from_db()
        assert loan.state == S.REPAYING
        assert account_balance(LedgerAccount.INTEREST_INCOME) == -first.interest_minor
        assert member_balance(LedgerAccount.INTEREST_RECEIVABLE, w.alice) == 0
        # A repeat of the same payment changes nothing.
        _pay_on(w, date(2027, 1, 8), total_first, "pay:1")
        assert InstallmentPayment.objects.filter(installment_id=first.id).count() == 1
        # The daily job books interest for the rest as they fall due; then pay them all.
        assert book_due_interest(date(2027, 6, 8), NOW) == 5
        assert book_due_interest(date(2027, 6, 8), NOW) == 0
        rest = sum(r.principal_minor + r.interest_minor for r in rows[1:])
        _pay_on(w, date(2027, 6, 8), rest, "pay:2")
        loan.refresh_from_db()
        assert loan.state == S.CLEARED
        assert member_balance(LedgerAccount.LOANS_RECEIVABLE, w.alice) == 0
        assert member_balance(LedgerAccount.INTEREST_RECEIVABLE, w.alice) == 0
        interest = sum(r.interest_minor for r in rows)
        assert account_balance(LedgerAccount.INTEREST_INCOME) == -interest
        assert GuarantorPledge.objects.get(loan_id=loan.id).status == "released"


def test_a_partial_payment_pays_interest_first(w):
    with w.ctx():
        loan = _disburse(w, _approved(w))
        first = Installment.objects.get(loan_id=loan.id, seq=1)
        _pay_on(w, date(2027, 1, 8), first.interest_minor + 1_000, "pay:p")
        first.refresh_from_db()
        assert (first.paid_interest_minor, first.paid_principal_minor, first.status) == (
            first.interest_minor,
            1_000,
            "open",
        )


def _pay_on(w: LendingWorld, on: date, amount: int, key: str):
    from unittest import mock

    from apps.lending import services

    real = services.due_installments
    with mock.patch.object(services, "due_installments", lambda member_id: real(member_id, on)):
        return allocate(
            w.chama.id,
            member_id=w.alice,
            amount_minor=amount,
            source_key=key,
            debit_account="cash_mpesa",
        )


# The daily jobs fan out per chama and run in that chama's context.
def test_lending_jobs(w, monkeypatch):
    from apps.lending import tasks

    sent: list[dict[str, str]] = []
    monkeypatch.setattr(
        tasks.book_interest, "apply_async", lambda kwargs, countdown: sent.append(kwargs)
    )
    assert tasks.dispatch("book_interest") >= 1
    assert {"chama_id": str(w.chama.id)} in sent
    with pytest.raises(ValueError):
        tasks.dispatch("nope")
    with w.ctx():
        loan = _disburse(w, _approved(w))
    assert tasks.book_interest(chama_id=str(w.chama.id)) == 0  # nothing due yet
    assert tasks.expire_requests(chama_id=str(w.chama.id)) == 0
    with w.ctx():
        assert (
            Installment.objects.filter(loan_id=loan.id, interest_booked_at__isnull=False).count()
            == 0
        )
