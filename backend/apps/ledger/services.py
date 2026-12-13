"""Public interface of the ``ledger`` module.

Double-entry accounting: chart of accounts per chama, member sub-accounts, append-only journal,
manual receipts and (later) two-official expenses.

Other modules post business events as balanced transactions and read balances. Corrections are
new compensating transactions, never edits.

Plain values in, plain values out. Every call runs in the caller's chama context (RLS) and
transaction: a posting commits or rolls back with the business change that caused it.

Boundary rules:
- Other modules may import ONLY ``apps.ledger.services`` and ``apps.ledger.events``.
- Everything else in this package (models, selectors, providers, views) is internal.
"""

import uuid
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from datetime import datetime

from django.db import IntegrityError, transaction
from django.db.models import Q, Sum

from apps.ledger.models import (
    CASH_ACCOUNTS,
    PER_MEMBER_ACCOUNTS,
    Expense,
    LedgerAccount,
    LedgerEntry,
    LedgerTransaction,
    TransactionKind,
)

__all__ = [
    "CASH_ACCOUNTS",
    "CashTransaction",
    "ExpenseRecord",
    "LedgerAccount",
    "Line",
    "MemberMovement",
    "Posted",
    "TransactionKind",
    "UnbalancedPosting",
    "account_balance",
    "account_movement",
    "balances_by_member",
    "cash_balance",
    "cash_transactions",
    "expenses_between",
    "member_balance",
    "member_movements",
    "post",
    "posted",
    "reverse",
    "settled_minor",
    "transactions_for_member",
]

_KEY_CONSTRAINT = "ledger_txn_key_uniq"


class UnbalancedPosting(ValueError):
    """Lines that do not sum to zero, fewer than two, or a per-member line without a member
    (a programming error)."""


@dataclass(frozen=True)
class Line:
    """One entry: ``amount_minor`` positive for a debit, negative for a credit."""

    ledger_account: str
    amount_minor: int
    member_id: uuid.UUID | None = None


def post(
    chama_id: uuid.UUID,
    kind: str,
    key: str,
    lines: Sequence[Line],
    *,
    member_id: uuid.UUID | None = None,
    memo: str = "",
) -> bool:
    """Record one balanced transaction for the business event ``key``. Returns False, and
    records nothing, when that event was already posted (idempotent)."""
    kept = [line for line in lines if line.amount_minor != 0]
    if len(kept) < 2 or sum(line.amount_minor for line in kept) != 0:
        raise UnbalancedPosting(f"{key}: lines must balance and be at least two")
    for line in kept:
        if line.ledger_account in PER_MEMBER_ACCOUNTS and line.member_id is None:
            raise UnbalancedPosting(f"{key}: {line.ledger_account} needs a member")
    if LedgerTransaction.objects.filter(key=key).exists():
        return False
    try:
        with transaction.atomic():
            txn = LedgerTransaction.objects.create(
                chama_id=chama_id,
                kind=TransactionKind(kind),
                key=key,
                member_id=member_id,
                memo=memo[:200],
            )
            LedgerEntry.objects.bulk_create(
                LedgerEntry(
                    chama_id=chama_id,
                    transaction_id=txn.id,
                    ledger_account=LedgerAccount(line.ledger_account),
                    amount_minor=line.amount_minor,
                    member_id=line.member_id,
                )
                for line in kept
            )
    except IntegrityError as error:  # the same event posted concurrently: nothing to do
        diag = getattr(getattr(error, "__cause__", None), "diag", None)
        if getattr(diag, "constraint_name", None) == _KEY_CONSTRAINT:
            return False
        raise
    return True


def posted(key: str) -> bool:
    """Whether the business event ``key`` has been posted in the current chama."""
    return bool(LedgerTransaction.objects.filter(key=key).exists())


def reverse(chama_id: uuid.UUID, original_key: str, key: str, memo: str = "") -> bool:
    """Post the exact reverse of the transaction ``original_key`` (a compensating entry).
    Idempotent on ``key``; raises LookupError if the original is missing."""
    txn = LedgerTransaction.objects.filter(key=original_key).first()
    if txn is None:
        raise LookupError(original_key)
    lines = [
        Line(e.ledger_account, -e.amount_minor, e.member_id)
        for e in LedgerEntry.objects.filter(transaction_id=txn.id).order_by("id")
    ]
    return post(chama_id, TransactionKind.REVERSAL, key, lines, member_id=txn.member_id, memo=memo)


def account_balance(ledger_account: str) -> int:
    """The balance of ``ledger_account`` across the current chama, debit positive."""
    total = LedgerEntry.objects.filter(ledger_account=LedgerAccount(ledger_account)).aggregate(
        total=Sum("amount_minor")
    )["total"]
    return int(total or 0)


def cash_balance() -> int:
    """Money the chama holds in its own paybill, till and bank accounts (debit positive)."""
    total = LedgerEntry.objects.filter(ledger_account__in=CASH_ACCOUNTS).aggregate(
        total=Sum("amount_minor")
    )["total"]
    return int(total or 0)


def member_balance(ledger_account: str, member_id: uuid.UUID) -> int:
    """A member's balance on a per-member account, debit positive (savings are credits, so a
    member with savings has a negative ``member_savings`` balance)."""
    total = LedgerEntry.objects.filter(
        ledger_account=LedgerAccount(ledger_account), member_id=member_id
    ).aggregate(total=Sum("amount_minor"))["total"]
    return int(total or 0)


def balances_by_member(
    ledger_account: str,
    member_ids: Iterable[uuid.UUID] | None = None,
    *,
    before: datetime | None = None,
) -> dict[uuid.UUID, int]:
    """Per-member balances of ``ledger_account``, debit positive. Members with no entries are
    absent. ``before``: only entries posted before that instant (a balance at a past date)."""
    rows = LedgerEntry.objects.filter(ledger_account=LedgerAccount(ledger_account))
    if before is not None:
        rows = rows.filter(created_at__lt=before)
    if member_ids is not None:
        rows = rows.filter(member_id__in=set(member_ids))
    totals = rows.values("member_id").annotate(total=Sum("amount_minor")).order_by()
    return {r["member_id"]: int(r["total"]) for r in totals if r["member_id"] is not None}


def account_movement(ledger_account: str, since: datetime | None, before: datetime) -> int:
    """Net movement of ``ledger_account`` posted in ``[since, before)`` (``since`` None: from the
    start), debit positive. With ``since`` None it is the balance at ``before``."""
    rows = LedgerEntry.objects.filter(
        ledger_account=LedgerAccount(ledger_account), created_at__lt=before
    )
    if since is not None:
        rows = rows.filter(created_at__gte=since)
    return int(rows.aggregate(total=Sum("amount_minor"))["total"] or 0)


#: Transactions that settle what a member owes with money (a payment or receipt assigned to them,
#: a loan repayment, a deduction at shareout), as opposed to charging, waiving or opening it.
SETTLEMENT_KINDS = (
    TransactionKind.PAYMENT,
    TransactionKind.RECEIPT,
    TransactionKind.ALLOCATION,
    TransactionKind.LOAN_REPAYMENT,
    TransactionKind.SHAREOUT,
)


def settled_minor(ledger_account: str, since: datetime, before: datetime) -> int:
    """What was actually received against a receivable account in ``[since, before)``: the
    credits of settlement transactions (payments, repayments, shareout deductions), net of any
    debits they made. Charges, waivers and opening balances are not money received."""
    total = LedgerEntry.objects.filter(
        ledger_account=LedgerAccount(ledger_account),
        created_at__gte=since,
        created_at__lt=before,
        transaction__kind__in=[k.value for k in SETTLEMENT_KINDS],
    ).aggregate(total=Sum("amount_minor"))["total"]
    return -int(total or 0)


@dataclass(frozen=True)
class MemberMovement:
    member_id: uuid.UUID
    at: datetime  # when it was posted (UTC)
    amount_minor: int  # debit positive


def member_movements(ledger_account: str, before: datetime) -> list[MemberMovement]:
    """Every per-member entry of ``ledger_account`` posted before ``before``, oldest first: the
    input for balances over time (e.g. time-weighted savings)."""
    rows = (
        LedgerEntry.objects.filter(
            ledger_account=LedgerAccount(ledger_account),
            created_at__lt=before,
            member_id__isnull=False,
        )
        .order_by("created_at", "id")
        .values_list("member_id", "created_at", "amount_minor")
    )
    return [MemberMovement(m, at, int(amount)) for m, at, amount in rows if m is not None]


@dataclass(frozen=True)
class Posted:
    transaction_id: uuid.UUID
    kind: str
    key: str
    memo: str
    created_at: str
    lines: list[Line]


def transactions_for_member(
    member_id: uuid.UUID,
    limit: int = 50,
    *,
    since: datetime | None = None,
    before: datetime | None = None,
) -> list[Posted]:
    """The member's transactions, newest first, with the lines that touch any account.
    ``since`` / ``before``: only transactions posted in ``[since, before)``."""
    found = LedgerTransaction.objects.filter(
        id__in=LedgerEntry.objects.filter(member_id=member_id).values("transaction_id")
    )
    if since is not None:
        found = found.filter(created_at__gte=since)
    if before is not None:
        found = found.filter(created_at__lt=before)
    found = found.order_by("-created_at", "-id")[:limit]
    result = []
    for txn in found:
        lines = [
            Line(e.ledger_account, e.amount_minor, e.member_id)
            for e in LedgerEntry.objects.filter(transaction_id=txn.id).order_by("id")
        ]
        result.append(
            Posted(txn.id, txn.kind, txn.key, txn.memo, txn.created_at.isoformat(), lines)
        )
    return result


@dataclass(frozen=True)
class CashTransaction:
    transaction_id: uuid.UUID
    kind: str
    memo: str
    created_at: str
    member_id: uuid.UUID | None
    cash_minor: int  # money in (positive) or out (negative) of the chama's own accounts


def cash_transactions(
    limit: int = 100, *, since: datetime | None = None, before: datetime | None = None
) -> list[CashTransaction]:
    """The chama's cashbook: transactions that moved its cash accounts, newest first.
    ``since`` / ``before``: only those posted in ``[since, before)``."""
    entries = LedgerEntry.objects.filter(ledger_account__in=CASH_ACCOUNTS)
    if since is not None:
        entries = entries.filter(created_at__gte=since)
    if before is not None:
        entries = entries.filter(created_at__lt=before)
    totals = entries.values("transaction_id").annotate(cash=Sum("amount_minor")).order_by()
    cash_by_txn = {row["transaction_id"]: int(row["cash"]) for row in totals}
    rows = LedgerTransaction.objects.filter(id__in=list(cash_by_txn)).order_by(
        "-created_at", "-id"
    )[:limit]
    return [
        CashTransaction(
            t.id, t.kind, t.memo, t.created_at.isoformat(), t.member_id, cash_by_txn[t.id]
        )
        for t in rows
    ]


@dataclass(frozen=True)
class ExpenseRecord:
    expense_id: uuid.UUID
    category: str
    paid_from: str
    amount_minor: int
    spent_on: str
    note: str
    status: str
    recorded_by_member_id: uuid.UUID
    decided_by_member_id: uuid.UUID | None
    created_at: datetime


def expenses_between(since: datetime, before: datetime) -> list[ExpenseRecord]:
    """Expenses recorded or decided in ``[since, before)``, oldest first (audit report)."""
    rows = Expense.objects.filter(
        Q(created_at__gte=since, created_at__lt=before)
        | Q(decided_at__gte=since, decided_at__lt=before)
    ).order_by("created_at", "id")
    return [
        ExpenseRecord(
            e.id,
            e.category,
            e.paid_from,
            e.amount_minor,
            e.spent_on.isoformat(),
            e.note,
            e.status,
            e.recorded_by_member_id,
            e.approved_by_member_id or e.rejected_by_member_id,
            e.created_at,
        )
        for e in rows
    ]
