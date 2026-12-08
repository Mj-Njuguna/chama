"""Loan default and recovery (T-DEF, D-M3-09): two officials declare, never the system; notice
first; the borrower's savings first, then guarantors pro rata; two officials post; the rest
stays owed for the AGM; a fully recovered loan clears."""

import uuid
from datetime import date, datetime, timedelta

import pytest

from apps.ledger.services import LedgerAccount, Line, TransactionKind, member_balance, post
from apps.lending.applications import GuarantorAsk, bind_code, confirm, submit
from apps.lending.approvals import approve, disburse
from apps.lending.defaults import (
    approve_recovery,
    days_late,
    declare,
    pro_rata,
    propose,
    request_recovery,
)
from apps.lending.models import GuarantorPledge, Installment, Loan, LoanDefault, RecoveryShare
from apps.lending.repayments import book_due_interest
from apps.lending.states import LoanState
from core.api_errors import ApiError
from tests.lending_world import LendingWorld

S = LoanState
NOW = datetime.fromisoformat("2026-12-08T09:00:00+03:00")
LATE = datetime.fromisoformat("2027-05-15T09:00:00+03:00")  # first installment 127 days late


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


def _late_loan(w: LendingWorld) -> Loan:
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
    disburse(
        loan.id,
        member_id=w.treasurer,
        channel="mpesa",
        reference="QX1",
        disbursed_on=date(2026, 12, 8),
        now=NOW,
    )
    book_due_interest(date(2027, 5, 15), LATE)
    return loan


def _reason(exc: pytest.ExceptionInfo[ApiError]) -> str:
    return str(exc.value.extra.get("reason"))


def test_pro_rata_adds_up_and_respects_caps():
    a, b, c = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    assert pro_rata(100, [(a, 1), (b, 1), (c, 1)]) == [1, 1, 1]  # capped by each pledge
    shares = pro_rata(100, [(a, 300), (b, 300), (c, 300)])
    assert sum(shares) == 100 and max(shares) - min(shares) <= 1
    assert pro_rata(1_000, [(a, 700), (b, 300)]) == [700, 300]
    assert pro_rata(10, [(a, 700), (b, 300)]) == [7, 3]
    assert pro_rata(0, [(a, 5)]) == [0]
    assert pro_rata(5, []) == []


# T-DEF-01: proposed by one official once eligible; declared by another; nothing posts yet.
def test_two_officials_declare_and_nothing_moves_until_recovery(w):
    with w.ctx():
        loan = _late_loan(w)
        assert days_late(loan.id, LATE) == 127
        early = datetime.fromisoformat("2027-03-01T09:00:00+03:00")  # 52 days late
        with pytest.raises(ApiError) as too_soon:
            propose(loan.id, member_id=w.chair, reason="no payments", now=early)
        assert _reason(too_soon) == "not_eligible"
        with pytest.raises(ApiError) as borrower:
            propose(loan.id, member_id=w.alice, reason="x", now=LATE)
        assert _reason(borrower) == "borrower_cannot_approve"
        case = propose(loan.id, member_id=w.chair, reason="no payments since January", now=LATE)
        with pytest.raises(ApiError) as same:
            declare(case.id, member_id=w.chair, now=LATE)
        assert _reason(same) == "same_official"
        savings_before = member_balance(LedgerAccount.MEMBER_SAVINGS, w.bob)
        case = declare(case.id, member_id=w.secretary, now=LATE)
        loan.refresh_from_db()
        assert loan.state == S.DEFAULTED
        interest = sum(
            i.interest_minor
            for i in Installment.objects.filter(loan_id=loan.id, due_date__lte=date(2027, 5, 15))
        )
        assert (case.principal_due_minor, case.interest_due_minor) == (250_000, interest)
        assert (case.from_borrower_minor, case.from_guarantors_minor) == (100_000, 150_000)
        assert case.residual_minor == interest
        assert RecoveryShare.objects.get(default_id=case.id).amount_minor == 150_000
        assert member_balance(LedgerAccount.MEMBER_SAVINGS, w.bob) == savings_before
        assert case.notice_until == LATE + timedelta(days=7)


# T-DEF-02: after notice, a second official posts; interest first; the rest stays owed.
def test_recovery_after_notice_by_two_officials(w):
    with w.ctx():
        loan = _late_loan(w)
        case = propose(loan.id, member_id=w.chair, reason="late", now=LATE)
        case = declare(case.id, member_id=w.secretary, now=LATE)
        with pytest.raises(ApiError) as notice:
            request_recovery(case.id, member_id=w.treasurer, now=LATE + timedelta(days=6))
        assert _reason(notice) == "not_eligible"
        after = LATE + timedelta(days=7)
        request_recovery(case.id, member_id=w.treasurer, now=after)
        with pytest.raises(ApiError) as same:
            approve_recovery(case.id, member_id=w.treasurer, now=after)
        assert _reason(same) == "same_official"
        case = approve_recovery(case.id, member_id=w.chair, now=after)
        assert case.status == "recovered"
        assert member_balance(LedgerAccount.MEMBER_SAVINGS, w.alice) == 0
        assert member_balance(LedgerAccount.MEMBER_SAVINGS, w.bob) == -50_000
        assert member_balance(LedgerAccount.INTEREST_RECEIVABLE, w.alice) == 0
        assert member_balance(LedgerAccount.LOANS_RECEIVABLE, w.alice) == case.residual_minor
        pledge = GuarantorPledge.objects.get(loan_id=loan.id)
        assert (pledge.status, pledge.recovered_minor) == ("called", 150_000)
        loan.refresh_from_db()
        assert loan.state == S.DEFAULTED  # the residual waits for the AGM


# T-DEF-03: a guarantor official never signs; a fully recovered loan clears.
def test_full_recovery_clears_and_guarantors_never_sign(w):
    with w.ctx():
        loan = _late_loan(w)
        _save(w, w.alice, 400_000)  # the borrower's savings now cover everything
        case = propose(loan.id, member_id=w.chair, reason="late", now=LATE)
        case = declare(case.id, member_id=w.treasurer, now=LATE)
        assert (case.from_borrower_minor, case.from_guarantors_minor, case.residual_minor) == (
            case.principal_due_minor + case.interest_due_minor,
            0,
            0,
        )
        after = LATE + timedelta(days=7)
        request_recovery(case.id, member_id=w.secretary, now=after)
        approve_recovery(case.id, member_id=w.chair, now=after)
        loan.refresh_from_db()
        assert loan.state == S.CLEARED
        assert member_balance(LedgerAccount.LOANS_RECEIVABLE, w.alice) == 0
        statuses = set(Installment.objects.filter(loan_id=loan.id).values_list("status", flat=True))
        assert statuses <= {"paid", "superseded"}
        assert GuarantorPledge.objects.get(loan_id=loan.id).status == "released"


def test_a_guarantor_official_cannot_sign_a_default(w):
    with w.ctx():
        _save(w, w.secretary, 200_000)
        loan = submit(
            member_id=w.alice,
            amount_minor=250_000,
            term_months=6,
            purpose="stock",
            guarantors=[GuarantorAsk(w.secretary, 150_000)],
            now=NOW,
        )
        pledge = GuarantorPledge.objects.get(loan_id=loan.id)
        code = uuid.uuid4()
        bind_code(
            pledge.id, guarantor_id=w.secretary, amount_minor=150_000, challenge_id=code, now=NOW
        )
        confirm(pledge.id, guarantor_id=w.secretary, challenge_id=code, now=NOW)
        approve(loan.id, member_id=w.treasurer, now=NOW, expected_version=None)
        approve(loan.id, member_id=w.chair, now=NOW, expected_version=None)
        disburse(
            loan.id,
            member_id=w.treasurer,
            channel="mpesa",
            reference="Q",
            disbursed_on=date(2026, 12, 8),
            now=NOW,
        )
        with pytest.raises(ApiError) as guarantor:
            propose(loan.id, member_id=w.secretary, reason="late", now=LATE)
        assert _reason(guarantor) == "guarantor_cannot_approve"
        assert not LoanDefault.objects.filter(loan_id=loan.id).exists()


def test_default_over_http(client, w, redis_db, fake_senders, monkeypatch):
    from django.utils import timezone

    from tests.test_lending_api import Session

    with w.ctx():
        loan = _late_loan(w)
    monkeypatch.setattr(timezone, "now", lambda: LATE)
    chair, secretary = Session(client, w, w.chair).fresh_pin(), Session(client, w, w.secretary)
    proposed = chair.post(f"loans/{loan.id}/default", {"reason": "no payments since January"})
    assert (proposed.status_code, proposed.json()["status"]) == (200, "proposed"), proposed.json()
    again = chair.post(f"loans/{loan.id}/default/declare")
    assert again.json()["error"]["reason"] == "same_official"
    declared = secretary.fresh_pin().post(f"loans/{loan.id}/default/declare").json()
    assert (declared["status"], declared["from_guarantors_minor"]) == ("declared", 150_000)
    attention = chair.get("loan-book").json()["attention"]
    assert [(a["state"], a["default_status"]) for a in attention] == [("defaulted", "declared")]
    early = chair.post(f"loans/{loan.id}/default/recovery-request")
    assert early.json()["error"]["reason"] == "not_eligible"
