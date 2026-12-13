"""Public interface of the ``lending`` module.

Table-banking loans: eligibility, guarantor pledges, the approval state machine,
amortization schedules and repayments.

Boundary rules:
- Other modules may import ONLY ``apps.lending.services`` and ``apps.lending.events``.
- Everything else in this package (models, selectors, providers, views) is internal.
- Functions here take and return plain values or small dataclasses, never querysets or model
  instances of this module, so callers can't couple to its tables.
"""

import uuid
from dataclasses import dataclass
from datetime import date, datetime


@dataclass(frozen=True)
class DueInstallment:
    """One loan installment that is due (or overdue) for a member, oldest first."""

    installment_id: uuid.UUID
    loan_id: uuid.UUID
    due_date: date
    interest_due_minor: int
    principal_due_minor: int


def due_installments(member_id: uuid.UUID, on: date | None = None) -> list[DueInstallment]:
    """The member's unpaid loan installments due by ``on`` (default today, Nairobi) in the
    current chama, oldest first."""
    from django.utils import timezone

    from apps.lending.applications import business_date
    from apps.lending.repayments import open_installments_due

    on = on or business_date(timezone.now())
    return [
        DueInstallment(
            installment_id=i.id,
            loan_id=i.loan_id,
            due_date=i.due_date,
            interest_due_minor=i.interest_due_minor,
            principal_due_minor=i.principal_due_minor,
        )
        for i in open_installments_due(member_id, on)
    ]


def record_installment_payment(
    installment_id: uuid.UUID, *, interest_minor: int, principal_minor: int, source_key: str
) -> None:
    """Record that a payment covered part of an installment (idempotent on ``source_key``).

    Called by ``contributions.services.allocate`` in the same transaction as its ledger posting
    (which credits interest_receivable and loans_receivable). Books the installment's interest
    first if the daily job has not yet, moves the loan to repaying, and clears it when nothing
    is left.
    """
    from django.utils import timezone

    from apps.lending.repayments import record_payment

    record_payment(
        installment_id,
        interest_minor=interest_minor,
        principal_minor=principal_minor,
        source_key=source_key,
        now=timezone.now(),
    )


@dataclass(frozen=True)
class LoanSignature:
    """One official's (or alternate checker's) decision on one loan step."""

    loan_id: uuid.UUID
    borrower_member_id: uuid.UUID
    step: str
    member_id: uuid.UUID  # who signed
    decision: str
    reason: str
    created_at: datetime


def loan_signatures(since: datetime, before: datetime) -> list[LoanSignature]:
    """Every loan step signed in ``[since, before)``, oldest first (audit report)."""
    from apps.lending.models import LoanApproval

    rows = LoanApproval.objects.filter(created_at__gte=since, created_at__lt=before).order_by(
        "created_at", "id"
    )
    return [
        LoanSignature(
            a.loan_id, a.borrower_member_id, a.step, a.member_id, a.decision, a.reason, a.created_at
        )
        for a in rows
    ]


@dataclass(frozen=True)
class LoanPayoff:
    """What it takes today to clear one repayable loan (year-end shareout deductions)."""

    loan_id: uuid.UUID
    member_id: uuid.UUID
    disbursed_at: datetime | None
    total_minor: int  # principal + interest charged + interest accrued by days (D-M3-08)
    # The most a PARTIAL repayment may be (below it the early-repayment rules reschedule; from
    # ``total_minor`` up it is a full payoff).
    partial_cap_minor: int


def repayable_loans(on: date) -> list[LoanPayoff]:
    """Every disbursed or repaying loan of the current chama with its payoff today, oldest first.
    Defaulted loans are not here: they are recovered through the default process."""
    from apps.lending.models import Loan
    from apps.lending.prepayments import payoff_quote
    from apps.lending.states import LoanState

    loans = Loan.objects.filter(state__in=[LoanState.DISBURSED, LoanState.REPAYING]).order_by(
        "disbursed_at", "id"
    )
    out = []
    for loan in loans:
        quote = payoff_quote(loan, on)
        if quote.total_minor > 0:
            cap = max(quote.principal_minor + quote.charged_interest_minor - 1, 0)
            out.append(
                LoanPayoff(loan.id, loan.member_id, loan.disbursed_at, quote.total_minor, cap)
            )
    return out


def repay_from_savings(
    loan_id: uuid.UUID, *, borrower_id: uuid.UUID, amount_minor: int, source_key: str, now: datetime
) -> None:
    """Apply the borrower's own savings to the loan through the normal early-repayment rules
    (``amount_minor`` at or above the payoff clears it). Idempotent per ``source_key``."""
    from apps.lending.prepayments import prepay

    prepay(
        loan_id,
        borrower_id=borrower_id,
        amount_minor=amount_minor,
        source_key=source_key,
        now=now,
    )


def pledged_savings_by_member() -> dict[uuid.UUID, int]:
    """Savings each member has pledged for other people's open loans (current chama). Pledged
    savings can never be paid out or used."""
    from django.db.models import Sum

    from apps.lending.models import GuarantorPledge, PledgeStatus

    rows = (
        GuarantorPledge.objects.filter(status=PledgeStatus.PLEDGED)
        .values("guarantor_member_id")
        .annotate(total=Sum("pledged_minor"))
    )
    return {r["guarantor_member_id"]: int(r["total"] or 0) for r in rows}
