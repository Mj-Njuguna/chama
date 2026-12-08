"""Installments falling due, interest booking and installment payments (internal to ``lending``).

- Interest is booked per installment when it falls due (D-M3-08): Dr interest_receivable /
  Cr interest_income, key ``installment:{id}:interest``. The daily job books it; a payment that
  arrives first books it in the same transaction, so the ledger never credits interest that was
  not charged.
- ``record_installment_payment`` is called by ``contributions.allocate`` inside its transaction
  and is idempotent on ``source_key``; the loan moves to REPAYING on its first payment and to
  CLEARED when nothing is left.
"""

import uuid
from datetime import date, datetime

from django.db import transaction
from django.db.models import F

from apps.ledger.services import LedgerAccount, Line, TransactionKind, post
from apps.lending.models import Installment, InstallmentPayment, InstallmentStatus, Loan
from apps.lending.states import Actor, LoanState
from apps.lending.transitions import transition

REPAYABLE = (LoanState.DISBURSED, LoanState.REPAYING, LoanState.DEFAULTED)


def book_interest(installment: Installment, now: datetime) -> bool:
    """Charge the installment's interest once. Returns True if it was booked now."""
    if installment.interest_booked_at is not None:
        return False
    if installment.interest_minor > 0:
        loan_member = Loan.objects.values_list("member_id", flat=True).get(id=installment.loan_id)
        post(
            installment.chama_id,
            TransactionKind.INTEREST_CHARGED,
            f"installment:{installment.id}:interest",
            [
                Line(LedgerAccount.INTEREST_RECEIVABLE, installment.interest_minor, loan_member),
                Line(LedgerAccount.INTEREST_INCOME, -installment.interest_minor),
            ],
            member_id=loan_member,
            memo="loan interest due",
        )
    Installment.objects.filter(id=installment.id).update(interest_booked_at=now)
    installment.interest_booked_at = now
    return True


def book_due_interest(on: date, now: datetime) -> int:
    """Daily job, per chama: book interest for every open installment due on or before ``on``."""
    booked = 0
    with transaction.atomic():
        for installment in (
            Installment.objects.select_for_update(skip_locked=True)
            .filter(
                status=InstallmentStatus.OPEN,
                interest_booked_at__isnull=True,
                due_date__lte=on,
                loan_id__in=Loan.objects.filter(state__in=REPAYABLE).values("id"),
            )
            .order_by("due_date", "id")
        ):
            booked += book_interest(installment, now)
    return booked


def open_installments_due(member_id: uuid.UUID, on: date) -> list[Installment]:
    """The member's unpaid installments due on or before ``on``, oldest first."""
    return list(
        Installment.objects.filter(
            status=InstallmentStatus.OPEN,
            due_date__lte=on,
            loan_id__in=Loan.objects.filter(member_id=member_id, state__in=REPAYABLE).values("id"),
        ).order_by("due_date", "loan_id", "seq")
    )


def record_payment(
    installment_id: uuid.UUID,
    *,
    interest_minor: int,
    principal_minor: int,
    source_key: str,
    now: datetime,
) -> bool:
    """Apply part of a payment to one installment. Returns False for a repeat ``source_key``."""
    if interest_minor < 0 or principal_minor < 0 or interest_minor + principal_minor <= 0:
        raise ValueError("an installment payment needs a positive amount")
    with transaction.atomic():
        loan_id = Installment.objects.values_list("loan_id", flat=True).get(id=installment_id)
        loan = Loan.objects.select_for_update().get(id=loan_id)  # loan first, then installment
        installment = Installment.objects.select_for_update().get(id=installment_id)
        if InstallmentPayment.objects.filter(
            installment_id=installment.id, source_key=source_key
        ).exists():
            return False
        if loan.state not in REPAYABLE or installment.status != InstallmentStatus.OPEN:
            raise ValueError("this installment is not open for payment")
        if (
            interest_minor > installment.interest_due_minor
            or principal_minor > installment.principal_due_minor
        ):
            raise ValueError("payment exceeds what the installment owes")
        book_interest(installment, now)
        InstallmentPayment.objects.create(
            chama_id=installment.chama_id,
            installment_id=installment.id,
            source_key=source_key,
            principal_minor=principal_minor,
            interest_minor=interest_minor,
        )
        Installment.objects.filter(id=installment.id).update(
            paid_principal_minor=F("paid_principal_minor") + principal_minor,
            paid_interest_minor=F("paid_interest_minor") + interest_minor,
        )
        installment.refresh_from_db()
        if installment.principal_due_minor == 0 and installment.interest_due_minor == 0:
            Installment.objects.filter(id=installment.id).update(status=InstallmentStatus.PAID)
        if loan.state == LoanState.DISBURSED:
            loan = transition(loan.id, LoanState.REPAYING, actor=Actor.SYSTEM)
        if not Installment.objects.filter(loan_id=loan.id, status=InstallmentStatus.OPEN).exists():
            transition(loan.id, LoanState.CLEARED, actor=Actor.SYSTEM, reason="fully repaid")
        return True
