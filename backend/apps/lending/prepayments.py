"""Early repayment (D-M3-15, funding D-M3-30), internal to ``lending``.

The borrower applies their own savings (money paid in lands there as advance savings) to their
loan. Savings pledged for other people's loans can never be used.

- Full payoff = outstanding principal + interest already charged + interest accrued by days for
  the current period (D-M3-08). No penalty. The loan clears; installments whose interest never
  fell due are superseded.
- Partial prepayment: pays what is due first (charged interest, then principal of due
  installments), then reduces principal. The installments not yet due are superseded by a new
  schedule version over the SAME remaining due dates (``amortization.reschedule``), keyed for
  idempotency and audited by its schedule row.
"""

import uuid
from dataclasses import dataclass
from datetime import date, datetime

from django.db import transaction
from django.db.models import F, Max, Sum

from apps.ledger.services import LedgerAccount, Line, TransactionKind, member_balance, post
from apps.lending.amortization import accrued_interest, reschedule
from apps.lending.applications import business_date
from apps.lending.approvals import build_schedule
from apps.lending.models import (
    GuarantorPledge,
    Installment,
    InstallmentPayment,
    InstallmentStatus,
    Loan,
    PledgeStatus,
    ScheduleReason,
    ScheduleVersion,
)
from apps.lending.repayments import book_interest
from apps.lending.states import Actor, LoanState
from apps.lending.transitions import transition
from apps.organizations.services import lock_members
from core.api_errors import ApiError, state_conflict


@dataclass(frozen=True)
class PayoffQuote:
    principal_minor: int
    charged_interest_minor: int  # interest that fell due and is unpaid
    accrued_interest_minor: int  # this period, by days
    total_minor: int
    usable_savings_minor: int


def _open(loan: Loan) -> list[Installment]:
    return list(
        Installment.objects.filter(loan_id=loan.id, status=InstallmentStatus.OPEN).order_by("seq")
    )


def _period_start(loan: Loan, inst: Installment) -> date:
    previous = (
        Installment.objects.filter(loan_id=loan.id, due_date__lt=inst.due_date)
        .exclude(status=InstallmentStatus.SUPERSEDED)
        .aggregate(d=Max("due_date"))["d"]
    )
    start = previous or loan.disbursed_on
    if start is None:
        raise ValueError("only a disbursed loan has repayment periods")
    return start


def usable_savings(member_id: uuid.UUID) -> int:
    pledged = GuarantorPledge.objects.filter(
        guarantor_member_id=member_id, status=PledgeStatus.PLEDGED
    ).aggregate(t=Sum("pledged_minor"))["t"]
    return max(0, -member_balance(LedgerAccount.MEMBER_SAVINGS, member_id) - int(pledged or 0))


def payoff_quote(loan: Loan, on: date) -> PayoffQuote:
    rows = _open(loan)
    principal = sum(i.principal_due_minor for i in rows)
    # Interest that fell due counts even if the daily job has not charged it yet.
    charged = sum(
        i.interest_due_minor for i in rows if i.interest_booked_at is not None or i.due_date <= on
    )
    current = next((i for i in rows if i.interest_booked_at is None and i.due_date > on), None)
    accrued = 0
    if current is not None:
        start = _period_start(loan, current)
        if start <= on:
            accrued = accrued_interest(
                balance_minor=principal,
                rate_bp=loan.rate_bp,
                period_start=start,
                period_end=current.due_date,
                on=on,
            )
    return PayoffQuote(
        principal, charged, accrued, principal + charged + accrued, usable_savings(loan.member_id)
    )


def _pay(loan: Loan, inst: Installment, interest: int, principal: int, key: str) -> None:
    InstallmentPayment.objects.create(
        chama_id=loan.chama_id,
        installment_id=inst.id,
        source_key=key,
        principal_minor=principal,
        interest_minor=interest,
    )
    Installment.objects.filter(id=inst.id).update(
        paid_principal_minor=F("paid_principal_minor") + principal,
        paid_interest_minor=F("paid_interest_minor") + interest,
    )
    inst.refresh_from_db()
    if inst.principal_due_minor == 0 and inst.interest_due_minor == 0:
        Installment.objects.filter(id=inst.id).update(status=InstallmentStatus.PAID)


def prepay(
    loan_id: uuid.UUID,
    *,
    borrower_id: uuid.UUID,
    amount_minor: int | None,
    source_key: str,
    now: datetime,
) -> Loan:
    """Apply the borrower's savings to their loan. ``amount_minor=None`` pays it off in full."""
    on = business_date(now)
    with transaction.atomic():
        loan = Loan.objects.select_for_update().filter(id=loan_id).first()
        if loan is None:
            raise ApiError("not_found", "No such loan.", status_code=404)
        if loan.member_id != borrower_id:
            raise state_conflict("not_borrower", "Only the borrower can do this.")
        key = f"prepay:{loan.id}:{source_key}"
        if (
            ScheduleVersion.objects.filter(source_key=key).exists()
            or InstallmentPayment.objects.filter(
                source_key=key,
                installment_id__in=Installment.objects.filter(loan_id=loan.id).values("id"),
            ).exists()
        ):
            return loan  # the same request again: already applied
        if loan.state not in (LoanState.DISBURSED, LoanState.REPAYING):
            raise state_conflict("illegal_transition", "This loan cannot be prepaid now.")
        lock_members([loan.member_id])
        quote = payoff_quote(loan, on)
        full = amount_minor is None or amount_minor >= quote.total_minor
        amount = quote.total_minor if amount_minor is None or full else amount_minor
        if amount <= 0:
            from rest_framework.exceptions import ValidationError

            raise ValidationError({"amount_minor": ["out_of_range"]})
        if amount > quote.usable_savings_minor:
            raise state_conflict("insufficient_free_savings", "Not enough savings for this.")

        rows = _open(loan)
        for inst in rows:
            if inst.due_date <= on:
                book_interest(inst, now)
        interest_paid = principal_paid = 0
        pool = amount
        if full and quote.accrued_interest_minor:
            # Charge this period's interest up to today, on the first not-yet-due installment.
            current = next(i for i in rows if i.interest_booked_at is None and i.due_date > on)
            Installment.objects.filter(id=current.id).update(
                interest_minor=current.paid_interest_minor + quote.accrued_interest_minor
            )
            current.refresh_from_db()
            book_interest(current, now)
        for inst in rows:
            inst.refresh_from_db()
            due = inst.due_date <= on or full
            pay_i = min(pool, inst.interest_due_minor) if inst.interest_booked_at else 0
            pool -= pay_i
            pay_p = min(pool, inst.principal_due_minor) if due else 0
            pool -= pay_p
            if pay_i or pay_p:
                _pay(loan, inst, pay_i, pay_p, key)
            interest_paid += pay_i
            principal_paid += pay_p
        if full:
            Installment.objects.filter(
                loan_id=loan.id, status=InstallmentStatus.OPEN, interest_booked_at__isnull=True
            ).update(status=InstallmentStatus.SUPERSEDED)
        elif pool > 0:
            future = [
                i
                for i in Installment.objects.filter(
                    loan_id=loan.id, status=InstallmentStatus.OPEN, due_date__gt=on
                ).order_by("seq")
                if i.paid_principal_minor == 0 and i.paid_interest_minor == 0
            ]
            balance = sum(i.principal_minor for i in future)
            if not future or pool >= balance:
                raise state_conflict("recheck_failed", "Use a full payoff for this amount.")
            new_balance = balance - pool
            principal_paid += pool
            version = (
                ScheduleVersion.objects.filter(loan_id=loan.id).aggregate(v=Max("version"))["v"]
                or 0
            ) + 1
            Installment.objects.filter(id__in=[i.id for i in future]).update(
                status=InstallmentStatus.SUPERSEDED
            )
            rows_new = reschedule(
                balance_minor=new_balance,
                rate_bp=loan.rate_bp,
                method=loan.interest_method,
                due_dates=[i.due_date for i in future],
            )
            build_schedule(
                loan,
                version=version,
                reason=ScheduleReason.PREPAYMENT,
                source_key=key,
                balance_minor=new_balance,
                dates_from=on,
                created_by=borrower_id,
                rows=rows_new,
            )
            pool = 0
        post(
            loan.chama_id,
            TransactionKind.LOAN_REPAYMENT,
            key,
            [
                Line(LedgerAccount.MEMBER_SAVINGS, amount - pool, loan.member_id),
                *(
                    [Line(LedgerAccount.INTEREST_RECEIVABLE, -interest_paid, loan.member_id)]
                    if interest_paid
                    else []
                ),
                *(
                    [Line(LedgerAccount.LOANS_RECEIVABLE, -principal_paid, loan.member_id)]
                    if principal_paid
                    else []
                ),
            ],
            member_id=loan.member_id,
            memo="early repayment from savings",
        )
        if loan.state == LoanState.DISBURSED:
            loan = transition(loan.id, LoanState.REPAYING, actor=Actor.SYSTEM)
        if not Installment.objects.filter(loan_id=loan.id, status=InstallmentStatus.OPEN).exists():
            loan = transition(loan.id, LoanState.CLEARED, actor=Actor.SYSTEM, reason="paid early")
        return loan
