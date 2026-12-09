"""Loan default and recovery (D-M3-09), internal to ``lending``.

1. ``propose``: an official proposes once the oldest unpaid installment is at least
   ``default_eligible_days`` late. Never automatic.
2. ``declare``: a second official confirms. The loan becomes DEFAULTED; the recovery is computed
   (the borrower's own savings first, then guarantors pro rata to their pledges, capped by each
   pledge); guarantors get ``default_notice_days`` of notice. Nothing moves yet.
3. ``request_recovery`` (after the notice) and ``approve_recovery`` (a different official) post
   it: Dr member_savings of each payer / Cr interest_receivable then loans_receivable of the
   borrower. Whatever is left stays owed and goes to the AGM for write-off. A fully recovered
   loan is cleared.

Signers are officials, never the borrower or a guarantor of the loan, and the two signers of a
stage always differ (also enforced by the database).
"""

import uuid
from datetime import datetime, timedelta

from django.db import transaction
from django.db.models import F

from apps.ledger.services import LedgerAccount, Line, TransactionKind, member_balance, post
from apps.lending.applications import business_date
from apps.lending.events import LoanDefaulted
from apps.lending.models import (
    DefaultStatus,
    GuarantorPledge,
    Installment,
    InstallmentPayment,
    InstallmentStatus,
    Loan,
    LoanDefault,
    PledgeStatus,
    RecoveryShare,
)
from apps.lending.states import Actor, LoanState
from apps.lending.transitions import transition
from apps.organizations.services import active_officials, lock_members, rules_for_chama
from core.api_errors import ApiError, state_conflict
from core.events import publish


def _not_found() -> ApiError:
    return ApiError("not_found", "No such loan or default case.", status_code=404)


def _check_signer(loan: Loan, member_id: uuid.UUID, other: uuid.UUID | None) -> None:
    if member_id == loan.member_id:
        raise state_conflict("borrower_cannot_approve", "A borrower never signs their own default.")
    if member_id not in {o.member_id for o in active_officials()}:
        raise state_conflict("not_step_holder", "Only an official can do this.")
    if GuarantorPledge.objects.filter(
        loan_id=loan.id, guarantor_member_id=member_id, status=PledgeStatus.PLEDGED
    ).exists():
        raise state_conflict("guarantor_cannot_approve", "A guarantor of this loan cannot sign.")
    if member_id == other:
        raise state_conflict("same_official", "A different official must confirm.")


def days_late(loan_id: uuid.UUID, now: datetime) -> int:
    oldest = (
        Installment.objects.filter(
            loan_id=loan_id, status=InstallmentStatus.OPEN, due_date__lt=business_date(now)
        )
        .order_by("due_date")
        .values_list("due_date", flat=True)
        .first()
    )
    return (business_date(now) - oldest).days if oldest else 0


def _lock_case(default_id: uuid.UUID) -> tuple[Loan, LoanDefault]:
    loan_id = LoanDefault.objects.filter(id=default_id).values_list("loan_id", flat=True).first()
    if loan_id is None:
        raise _not_found()
    loan = Loan.objects.select_for_update().get(id=loan_id)
    return loan, LoanDefault.objects.select_for_update().get(id=default_id)


def propose(loan_id: uuid.UUID, *, member_id: uuid.UUID, reason: str, now: datetime) -> LoanDefault:
    reason = reason.strip()[:200]
    if not reason:
        from rest_framework.exceptions import ValidationError

        raise ValidationError({"reason": ["required"]})
    with transaction.atomic():
        loan = Loan.objects.select_for_update().filter(id=loan_id).first()
        if loan is None:
            raise _not_found()
        if loan.state not in (LoanState.DISBURSED, LoanState.REPAYING):
            raise state_conflict("illegal_transition", "This loan cannot be defaulted.")
        rules = rules_for_chama(loan.chama_id)
        if days_late(loan.id, now) < rules["default_eligible_days"]:
            raise state_conflict("not_eligible", "This loan is not late enough to default.")
        if (
            LoanDefault.objects.filter(loan_id=loan.id)
            .exclude(status=DefaultStatus.WITHDRAWN)
            .exists()
        ):
            raise state_conflict("illegal_transition", "A default is already open for this loan.")
        _check_signer(loan, member_id, None)
        return LoanDefault.objects.create(
            chama_id=loan.chama_id,
            loan_id=loan.id,
            borrower_member_id=loan.member_id,
            reason=reason,
            proposed_by_member_id=member_id,
        )


def _owed(loan: Loan) -> tuple[int, int]:
    """(principal, booked interest) still owed on the loan's current schedule."""
    principal = interest = 0
    for i in Installment.objects.filter(loan_id=loan.id, status=InstallmentStatus.OPEN):
        principal += i.principal_due_minor
        if i.interest_booked_at is not None:
            interest += i.interest_due_minor
    return principal, interest


def pro_rata(remaining: int, pledges: list[tuple[uuid.UUID, int]]) -> list[int]:
    """Split ``remaining`` over pledges in proportion to their amounts, each capped by its
    pledge. Floors first; the remainder goes one unit at a time to the largest pledges, so the
    shares add up exactly (never dropped) unless every pledge is exhausted."""
    total = sum(amount for _, amount in pledges)
    if total == 0 or remaining <= 0:
        return [0 for _ in pledges]
    target = min(remaining, total)
    shares = [target * amount // total for _, amount in pledges]
    left = target - sum(shares)
    order = sorted(range(len(pledges)), key=lambda k: (-pledges[k][1], str(pledges[k][0])))
    while left > 0:
        for k in order:
            if left and shares[k] < pledges[k][1]:
                shares[k] += 1
                left -= 1
    return shares


def declare(default_id: uuid.UUID, *, member_id: uuid.UUID, now: datetime) -> LoanDefault:
    with transaction.atomic():
        loan, case = _lock_case(default_id)
        if case.status != DefaultStatus.PROPOSED:
            raise state_conflict(
                "illegal_transition", "This default is not waiting to be declared."
            )
        _check_signer(loan, member_id, case.proposed_by_member_id)
        pledges = list(
            GuarantorPledge.objects.filter(loan_id=loan.id, status=PledgeStatus.PLEDGED).order_by(
                "guarantor_member_id"
            )
        )
        lock_members([loan.member_id, *(p.guarantor_member_id for p in pledges)])
        principal, interest = _owed(loan)
        savings = -member_balance(LedgerAccount.MEMBER_SAVINGS, loan.member_id)
        pledged_for_others = sum(
            amount or 0
            for amount in GuarantorPledge.objects.filter(
                guarantor_member_id=loan.member_id, status=PledgeStatus.PLEDGED
            ).values_list("pledged_minor", flat=True)
        )
        from_borrower = max(0, min(principal + interest, savings - pledged_for_others))
        shares = pro_rata(
            principal + interest - from_borrower,
            [(p.guarantor_member_id, p.pledged_minor or 0) for p in pledges],
        )
        transition(
            loan.id,
            LoanState.DEFAULTED,
            actor=Actor.DEFAULT_DECLARATION,
            member_id=member_id,
            reason=case.reason,
        )
        for pledge, share in zip(pledges, shares, strict=True):
            RecoveryShare.objects.create(
                chama_id=loan.chama_id,
                default_id=case.id,
                pledge_id=pledge.id,
                guarantor_member_id=pledge.guarantor_member_id,
                amount_minor=share,
            )
        days = rules_for_chama(loan.chama_id)["default_notice_days"]
        case.status = DefaultStatus.DECLARED
        case.declared_by_member_id = member_id
        case.declared_at = now
        case.notice_until = now + timedelta(days=days)
        case.principal_due_minor = principal
        case.interest_due_minor = interest
        case.from_borrower_minor = from_borrower
        case.from_guarantors_minor = sum(shares)
        case.residual_minor = principal + interest - from_borrower - sum(shares)
        case.save()
        publish(
            LoanDefaulted(
                chama_id=loan.chama_id,
                loan_id=loan.id,
                default_id=case.id,
                borrower_member_id=loan.member_id,
                guarantor_member_ids=tuple(p.guarantor_member_id for p in pledges),
            )
        )
        return case


def request_recovery(default_id: uuid.UUID, *, member_id: uuid.UUID, now: datetime) -> LoanDefault:
    with transaction.atomic():
        loan, case = _lock_case(default_id)
        if case.status != DefaultStatus.DECLARED:
            raise state_conflict("illegal_transition", "This default is not ready for recovery.")
        if case.notice_until is None or now < case.notice_until:
            raise state_conflict("not_eligible", "Guarantors are still within their notice.")
        _check_signer(loan, member_id, None)
        case.status = DefaultStatus.RECOVERY_REQUESTED
        case.recovery_requested_by_member_id = member_id
        case.save(update_fields=["status", "recovery_requested_by_member_id"])
        return case


def approve_recovery(default_id: uuid.UUID, *, member_id: uuid.UUID, now: datetime) -> LoanDefault:
    with transaction.atomic():
        loan, case = _lock_case(default_id)
        if case.status != DefaultStatus.RECOVERY_REQUESTED:
            raise state_conflict("illegal_transition", "No recovery is waiting for approval.")
        _check_signer(loan, member_id, case.recovery_requested_by_member_id)
        shares = list(
            RecoveryShare.objects.filter(default_id=case.id).order_by("guarantor_member_id")
        )
        lock_members([loan.member_id, *(s.guarantor_member_id for s in shares)])
        payers = [(loan.member_id, case.from_borrower_minor)] + [
            (s.guarantor_member_id, s.amount_minor) for s in shares
        ]
        for payer, amount in payers:
            if amount and -member_balance(LedgerAccount.MEMBER_SAVINGS, payer) < amount:
                raise state_conflict(
                    "recheck_failed", "A payer's savings no longer cover the share."
                )
        collected = sum(amount for _, amount in payers)
        _apply(loan, case, collected, payers)
        case.status = DefaultStatus.RECOVERED
        case.recovered_by_member_id = member_id
        case.recovered_at = now
        case.save(update_fields=["status", "recovered_by_member_id", "recovered_at"])
        GuarantorPledge.objects.filter(
            loan_id=loan.id,
            status=PledgeStatus.PLEDGED,
            id__in=[s.pledge_id for s in shares if s.amount_minor > 0],
        ).update(status=PledgeStatus.CALLED, closed_at=now)
        for share in shares:
            GuarantorPledge.objects.filter(id=share.pledge_id).update(
                recovered_minor=F("recovered_minor") + share.amount_minor
            )
        if not Installment.objects.filter(loan_id=loan.id, status=InstallmentStatus.OPEN).exists():
            transition(loan.id, LoanState.CLEARED, actor=Actor.SYSTEM, reason="recovered")
        return case


def _apply(
    loan: Loan, case: LoanDefault, collected: int, payers: list[tuple[uuid.UUID, int]]
) -> None:
    """Post the recovery and apply it to installments: booked interest first, then principal.
    Installments whose principal is repaid and whose interest never fell due are superseded:
    after a default, interest runs on outstanding principal only."""
    if collected == 0:
        return
    pool = collected
    interest_paid = principal_paid = 0
    key = f"default:{case.id}:recovery"
    for i in (
        Installment.objects.select_for_update()
        .filter(loan_id=loan.id, status=InstallmentStatus.OPEN)
        .order_by("seq")
    ):
        pay_interest = min(pool, i.interest_due_minor) if i.interest_booked_at else 0
        pool -= pay_interest
        pay_principal = min(pool, i.principal_due_minor)
        pool -= pay_principal
        if pay_interest or pay_principal:
            InstallmentPayment.objects.create(
                chama_id=loan.chama_id,
                installment_id=i.id,
                source_key=key,
                principal_minor=pay_principal,
                interest_minor=pay_interest,
            )
            Installment.objects.filter(id=i.id).update(
                paid_principal_minor=F("paid_principal_minor") + pay_principal,
                paid_interest_minor=F("paid_interest_minor") + pay_interest,
            )
        interest_paid += pay_interest
        principal_paid += pay_principal
        i.refresh_from_db()
        if i.principal_due_minor == 0:
            if i.interest_due_minor == 0:
                Installment.objects.filter(id=i.id).update(status=InstallmentStatus.PAID)
            elif i.interest_booked_at is None:
                Installment.objects.filter(id=i.id).update(status=InstallmentStatus.SUPERSEDED)
    lines = [
        Line(LedgerAccount.MEMBER_SAVINGS, amount, payer) for payer, amount in payers if amount
    ]
    if interest_paid:
        lines.append(Line(LedgerAccount.INTEREST_RECEIVABLE, -interest_paid, loan.member_id))
    if principal_paid:
        lines.append(Line(LedgerAccount.LOANS_RECEIVABLE, -principal_paid, loan.member_id))
    post(
        loan.chama_id,
        TransactionKind.LOAN_REPAYMENT,
        key,
        lines,
        member_id=loan.member_id,
        memo="default recovery",
    )
