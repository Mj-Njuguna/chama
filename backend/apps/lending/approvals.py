"""Official sign-off and disbursement (internal to ``lending``).

Capacity is re-checked at each official approval and again at disbursement (D-M3-04/06): the
borrower's eligibility without this loan, the cash available, and every guarantor's savings
still covering their pledge. A failed re-check refuses the action; an official may then reject
the loan with a reason (D-M3-25).

The disbursement is RECORDED, never made: in one transaction the loan becomes DISBURSED, the
ledger gets Dr loans_receivable / Cr cash, and the repayment schedule is built once, by one
deterministic function, under an idempotency key (D-M3-16, ADR-0001).
"""

import uuid
from collections.abc import Sequence
from datetime import date, datetime

from django.db import transaction
from rest_framework.exceptions import ValidationError

from apps.ledger.services import LedgerAccount, Line, TransactionKind, post
from apps.lending.amortization import Installment as ScheduleRow
from apps.lending.amortization import schedule
from apps.lending.applications import business_date
from apps.lending.eligibility import BLOCKING, assess, facts_for, own_lock_minor
from apps.lending.models import (
    DisbursementChannel,
    GuarantorPledge,
    Installment,
    Loan,
    PledgeStatus,
    ScheduleReason,
    ScheduleVersion,
)
from apps.lending.states import Actor, LoanState
from apps.lending.transitions import transition
from apps.organizations.services import lock_members
from core.api_errors import ApiError, state_conflict

_CASH_ACCOUNT = {
    DisbursementChannel.MPESA: LedgerAccount.CASH_MPESA,
    DisbursementChannel.BANK: LedgerAccount.CASH_BANK,
}
# Reasons a re-check fails on; amount and term were fixed at submission.
_RECHECK = BLOCKING | {"above_limit", "insufficient_liquidity", "no_limit"}


def _lock(loan_id: uuid.UUID) -> Loan:
    loan = Loan.objects.select_for_update().filter(id=loan_id).first()
    if loan is None:
        raise ApiError("not_found", "No such loan.", status_code=404)
    return loan


def recheck(loan: Loan, on: date) -> list[str]:
    """Why this loan could not go ahead now (empty = it can). Caller holds the loan lock."""
    pledges = list(
        GuarantorPledge.objects.filter(loan_id=loan.id, status=PledgeStatus.PLEDGED).values_list(
            "guarantor_member_id", "pledged_minor"
        )
    )
    lock_members([loan.member_id, *(g for g, _ in pledges)])
    verdict = assess(
        facts_for(loan.member_id, on, exclude_loan_id=loan.id),
        on=on,
        amount_minor=loan.principal_minor,
        term_months=loan.term_months,
    )
    problems = [r for r in verdict.reasons if r in _RECHECK]
    for guarantor, _amount in pledges:
        f = facts_for(guarantor, on)
        if f.savings_minor - f.pledged_for_others_minor - own_lock_minor(f) < 0:
            problems.append("guarantor_capacity")
            break
    return problems


def _refuse_if(problems: list[str]) -> None:
    if problems:
        raise state_conflict(
            "recheck_failed", "This loan no longer passes the checks: " + ", ".join(problems)
        )


def approve(
    loan_id: uuid.UUID, *, member_id: uuid.UUID, now: datetime, expected_version: int | None
) -> Loan:
    """The treasurer's review or the chair's approval, whichever is next."""
    with transaction.atomic():
        loan = _lock(loan_id)
        if loan.state == LoanState.GUARANTORS_APPROVED:
            to, actor = LoanState.TREASURER_REVIEW, Actor.TREASURER_STEP
        elif loan.state == LoanState.TREASURER_REVIEW:
            to, actor = LoanState.CHAIR_APPROVED, Actor.CHAIR_STEP
        else:
            raise state_conflict("illegal_transition", "This loan is not waiting for approval.")
        _refuse_if(recheck(loan, business_date(now)))
        return transition(
            loan.id, to, actor=actor, member_id=member_id, expected_version=expected_version
        )


def reject(
    loan_id: uuid.UUID,
    *,
    member_id: uuid.UUID,
    reason: str,
    expected_version: int | None,
) -> Loan:
    """Reject at the current step. Final: a new application is needed (D-M3-12)."""
    with transaction.atomic():
        loan = _lock(loan_id)
        actor = {
            LoanState.GUARANTORS_APPROVED: Actor.TREASURER_STEP,
            LoanState.TREASURER_REVIEW: Actor.CHAIR_STEP,
            LoanState.CHAIR_APPROVED: Actor.OFFICIAL,
        }.get(LoanState(loan.state))
        if actor is None:
            raise state_conflict("illegal_transition", "This loan cannot be rejected now.")
        return transition(
            loan.id,
            LoanState.REJECTED,
            actor=actor,
            member_id=member_id,
            reason=reason,
            expected_version=expected_version,
        )


def disburse(
    loan_id: uuid.UUID,
    *,
    member_id: uuid.UUID,
    channel: str,
    reference: str,
    disbursed_on: date,
    now: datetime,
    expected_version: int | None = None,
) -> Loan:
    """Record that the treasurer sent the money (outside the platform)."""
    reference = reference.strip()
    if channel not in _CASH_ACCOUNT:
        raise ValidationError({"channel": ["invalid_choice"]})
    if not reference or len(reference) > 64:
        raise ValidationError({"reference": ["required"]})
    if disbursed_on > business_date(now):
        raise ValidationError({"disbursed_on": ["in_the_future"]})
    with transaction.atomic():
        loan = _lock(loan_id)
        if loan.state != LoanState.CHAIR_APPROVED:
            raise state_conflict("illegal_transition", "This loan is not waiting for money.")
        _refuse_if(recheck(loan, business_date(now)))
        loan = transition(
            loan.id,
            LoanState.DISBURSED,
            actor=Actor.DISBURSE_STEP,
            member_id=member_id,
            expected_version=expected_version,
            fields={
                "disbursed_on": disbursed_on,
                "disbursed_at": now,
                "disbursement_channel": channel,
                "disbursement_reference": reference,
            },
        )
        post(
            loan.chama_id,
            TransactionKind.LOAN_DISBURSED,
            f"loan:{loan.id}:disburse",
            [
                Line(LedgerAccount.LOANS_RECEIVABLE, loan.principal_minor, loan.member_id),
                Line(_CASH_ACCOUNT[DisbursementChannel(channel)], -loan.principal_minor),
            ],
            member_id=loan.member_id,
            memo="loan disbursed",
        )
        build_schedule(
            loan,
            version=1,
            reason=ScheduleReason.DISBURSEMENT,
            source_key=f"loan:{loan.id}:schedule:1",
            balance_minor=loan.principal_minor,
            dates_from=disbursed_on,
            created_by=member_id,
        )
        return loan


def build_schedule(
    loan: Loan,
    *,
    version: int,
    reason: str,
    source_key: str,
    balance_minor: int,
    dates_from: date,
    created_by: uuid.UUID | None,
    rows: Sequence[ScheduleRow] | None = None,
) -> ScheduleVersion:
    """Write one schedule version and its installments (the one deterministic function).
    ``rows`` comes from ``amortization.reschedule`` for a prepayment; otherwise the full
    schedule is computed from ``dates_from``."""
    sv = ScheduleVersion.objects.create(
        chama_id=loan.chama_id,
        loan_id=loan.id,
        version=version,
        reason=reason,
        source_key=source_key,
        balance_minor=balance_minor,
        rate_bp=loan.rate_bp,
        interest_method=loan.interest_method,
        created_by_member_id=created_by,
    )
    if rows is None:
        rows = schedule(
            principal_minor=balance_minor,
            rate_bp=loan.rate_bp,
            term_months=loan.term_months,
            method=loan.interest_method,
            disbursed_on=dates_from,
        )
    Installment.objects.bulk_create(
        Installment(
            chama_id=loan.chama_id,
            loan_id=loan.id,
            schedule_version=version,
            seq=row.seq,
            due_date=row.due_date,
            principal_minor=row.principal_minor,
            interest_minor=row.interest_minor,
        )
        for row in rows
    )
    return sv
