"""Expenses: two-signature expense logging (W4.1, D-M4-03). Internal to the ledger.

- One official records an expense (category, source account, amount, date, note). Nothing is
  posted yet. A chama with fewer than two active officials cannot record one: nobody could
  approve it.
- A DIFFERENT official approves or rejects it, with a fresh PIN (``record_expense``). The
  database refuses a decider equal to the recorder (``ledger_expense_two_people*``).
- Approval posts ``expense:<id>`` in the same transaction: Dr ``expenses`` / Cr the source cash
  account (M-Pesa, bank or cash on hand). Rejection is final and posts nothing.
- A record only (D-M4-02): the money moved outside the platform. No amount limit beyond a
  technical upper bound; no receipt photos.

The expense row is locked (``SELECT ... FOR UPDATE``) around every decision, so two officials
deciding at once produce one decision; the second gets ``expense_decided``.
"""

import uuid
from dataclasses import dataclass
from datetime import date, datetime
from zoneinfo import ZoneInfo

from django.conf import settings
from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.ledger.models import (
    Expense,
    ExpenseCategory,
    ExpenseSource,
    ExpenseStatus,
    LedgerAccount,
    TransactionKind,
)
from apps.ledger.services import Line, post
from apps.organizations.services import active_officials
from core.api_errors import state_conflict

# Technical upper bound for one expense: KES 10,000,000 (D-M4-03 sets no approval limit).
EXPENSE_MAX_MINOR = 1_000_000_000

_CASH = {
    ExpenseSource.MPESA: LedgerAccount.CASH_MPESA,
    ExpenseSource.BANK: LedgerAccount.CASH_BANK,
    ExpenseSource.CASH: LedgerAccount.CASH_ON_HAND,
}


@dataclass(frozen=True)
class ExpenseView:
    expense_id: uuid.UUID
    category: str
    paid_from: str
    amount_minor: int
    spent_on: date
    note: str
    status: str
    recorded_by_member_id: uuid.UUID
    approved_by_member_id: uuid.UUID | None
    rejected_by_member_id: uuid.UUID | None
    created_at: datetime
    decided_at: datetime | None


def _view(e: Expense) -> ExpenseView:
    return ExpenseView(
        expense_id=e.id,
        category=e.category,
        paid_from=e.paid_from,
        amount_minor=e.amount_minor,
        spent_on=e.spent_on,
        note=e.note,
        status=e.status,
        recorded_by_member_id=e.recorded_by_member_id,
        approved_by_member_id=e.approved_by_member_id,
        rejected_by_member_id=e.rejected_by_member_id,
        created_at=e.created_at,
        decided_at=e.decided_at,
    )


def _today() -> date:
    return timezone.localtime(timezone.now(), ZoneInfo(settings.BUSINESS_TIME_ZONE)).date()


def _decided() -> Exception:
    return state_conflict("expense_decided", "This expense was already approved or rejected.")


def _same_official() -> Exception:
    return state_conflict(
        "same_official", "A different official must decide: not the one who recorded it."
    )


def record_expense(
    *,
    chama_id: uuid.UUID,
    recorded_by_member_id: uuid.UUID,
    category: str,
    paid_from: str,
    amount_minor: int,
    spent_on: date,
    note: str = "",
) -> ExpenseView:
    """Record a pending expense. Raises ValidationError or a state conflict."""
    note = note.strip()
    errors: dict[str, list[str]] = {}
    if category not in ExpenseCategory.values:
        errors["category"] = ["invalid_choice"]
    if paid_from not in ExpenseSource.values:
        errors["paid_from"] = ["invalid_choice"]
    if not 0 < amount_minor <= EXPENSE_MAX_MINOR:
        errors["amount_minor"] = ["out_of_range"]
    if spent_on > _today():
        errors["spent_on"] = ["in_future"]
    if category == ExpenseCategory.OTHER and not note:
        errors["note"] = ["required_for_other"]
    if errors:
        raise ValidationError(errors)
    if len(active_officials()) < 2:
        raise state_conflict(
            "needs_second_official",
            "Expenses need two officials: one records, a different one approves. "
            "Add another official first.",
        )
    expense = Expense.objects.create(
        chama_id=chama_id,
        category=category,
        paid_from=paid_from,
        amount_minor=amount_minor,
        spent_on=spent_on,
        note=note[:200],
        recorded_by_member_id=recorded_by_member_id,
    )
    return _view(expense)


def approve_expense(chama_id: uuid.UUID, expense_id: uuid.UUID, approver: uuid.UUID) -> ExpenseView:
    """Approve a pending expense and post it, in one transaction. Raises LookupError (no such
    expense in this chama) or a state conflict."""
    with transaction.atomic():
        expense = Expense.objects.select_for_update().filter(id=expense_id).first()
        if expense is None:
            raise LookupError(expense_id)
        if expense.status != ExpenseStatus.PENDING:
            raise _decided()
        if approver == expense.recorded_by_member_id:
            raise _same_official()
        post(
            chama_id,
            TransactionKind.EXPENSE,
            f"expense:{expense.id}",
            [
                Line(LedgerAccount.EXPENSES, expense.amount_minor),
                Line(_CASH[ExpenseSource(expense.paid_from)], -expense.amount_minor),
            ],
            memo=f"expense: {expense.category}",
        )
        expense.status = ExpenseStatus.APPROVED
        expense.approved_by_member_id = approver
        expense.decided_at = timezone.now()
        expense.save(update_fields=["status", "approved_by_member_id", "decided_at"])
    return _view(expense)


def reject_expense(chama_id: uuid.UUID, expense_id: uuid.UUID, rejecter: uuid.UUID) -> ExpenseView:
    """Reject a pending expense. Final; nothing is posted. The recorder cannot reject (withdraw)
    their own: a different official decides either way."""
    with transaction.atomic():
        expense = Expense.objects.select_for_update().filter(id=expense_id).first()
        if expense is None:
            raise LookupError(expense_id)
        if expense.status != ExpenseStatus.PENDING:
            raise _decided()
        if rejecter == expense.recorded_by_member_id:
            raise _same_official()
        expense.status = ExpenseStatus.REJECTED
        expense.rejected_by_member_id = rejecter
        expense.decided_at = timezone.now()
        expense.save(update_fields=["status", "rejected_by_member_id", "decided_at"])
    return _view(expense)


def expenses(status: str | None = None) -> list[ExpenseView]:
    """The current chama's expenses, newest first (at most 100), optionally by status."""
    rows = Expense.objects.order_by("-created_at", "-id")
    if status:
        rows = rows.filter(status=status)
    return [_view(e) for e in rows[:100]]
