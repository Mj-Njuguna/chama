"""Public interface of the ``contributions`` module.

Contribution schedules, cycles and obligations, payment allocation and automated late fines.

Boundary rules:
- Other modules may import ONLY ``apps.contributions.services`` and
  ``apps.contributions.events``.
- Everything else in this package (models, selectors, providers, views) is internal.
- Functions here take and return plain values or small dataclasses, never querysets or model
  instances of this module, so callers can't couple to its tables.

Every function runs in the caller's chama context (RLS) and transaction.
"""

import uuid
from dataclasses import dataclass
from datetime import date, datetime

from django.db.models import Q

from apps.contributions.allocation import AllocationResult
from apps.contributions.allocation import allocate as _allocate
from apps.contributions.fines import pending_waiver_count
from apps.contributions.models import Cycle, CycleStatus, FineWaiver
from apps.contributions.summaries import (
    CollectionSummary,
    MemberCycle,
    MemberDue,
    MemberLate,
    arrears_minor,
    collection_summary,
    late_by_member,
    member_cycle,
    members_with_balance_due,
)
from apps.ledger.services import LedgerAccount, transactions_for_member

# The contract name for the split of one payment.
Allocation = AllocationResult

__all__ = [
    "Allocation",
    "CollectionSummary",
    "MemberCycle",
    "MemberDue",
    "MemberLate",
    "StatementEntry",
    "WaiverRecord",
    "allocate",
    "arrears",
    "collection_summary",
    "cycle_summary_for_member",
    "cycles_not_closed",
    "late_contributions_by_member",
    "members_with_balance_due",
    "pending_approvals_count",
    "statement_entries",
    "waivers_between",
]


def allocate(
    chama_id: uuid.UUID,
    *,
    member_id: uuid.UUID,
    amount_minor: int,
    source_key: str,
    debit_account: str,
) -> Allocation:
    """Split one payment for ``member_id``: fines, due loan installments, contributions (each
    oldest first), remainder to savings. ONE ledger transaction keyed ``alloc:{source_key}``.
    ``debit_account`` is ``cash_mpesa``, ``cash_bank``, ``cash_on_hand`` or ``unallocated``.
    Idempotent on ``source_key`` (returns the first split)."""
    return _allocate(
        chama_id,
        member_id=member_id,
        amount_minor=amount_minor,
        source_key=source_key,
        debit_account=debit_account,
    )


def cycle_summary_for_member(member_id: uuid.UUID, on: date | None = None) -> MemberCycle:
    """The member's status in the current cycle: paid | due | overdue | none."""
    return member_cycle(member_id, on)


def arrears(member_id: uuid.UUID, on: date | None = None) -> int:
    """Late amounts the member owes (minor units): contributions past grace plus open fines.
    Loan eligibility blocks on this when the chama's ``block_if_arrears`` rule is on."""
    return arrears_minor(member_id, on)


def late_contributions_by_member(on: date | None = None) -> list[MemberLate]:
    """Members behind on contributions (past their grace day, any cycle) or with an open fine:
    the amounts, how many cycles are late, and the oldest due date among them."""
    return late_by_member(on)


def pending_approvals_count() -> int:
    """Approvals waiting for an official (fine waivers; loans and expenses join later)."""
    return pending_waiver_count()


def cycles_not_closed(start: date, end: date) -> list[date]:
    """Period starts of the contribution cycles in ``[start, end]`` that are not closed, oldest
    first. A year-end shareout cannot close while any is open (D-M4-04)."""
    rows = Cycle.objects.filter(period_start__gte=start, period_start__lte=end).exclude(
        status=CycleStatus.CLOSED
    )
    return list(rows.order_by("period_start").values_list("period_start", flat=True))


# A member's statement: their savings, fines and loans. The sign makes "positive" mean what a
# member reads: savings grew, or they owe more.
STATEMENT_ACCOUNTS = {
    LedgerAccount.MEMBER_SAVINGS: -1,
    LedgerAccount.FINES_RECEIVABLE: 1,
    LedgerAccount.LOANS_RECEIVABLE: 1,
    LedgerAccount.INTEREST_RECEIVABLE: 1,
}


@dataclass(frozen=True)
class StatementEntry:
    transaction_id: uuid.UUID
    kind: str
    memo: str
    created_at: str
    account: str
    amount_minor: int


def statement_entries(
    member_id: uuid.UUID,
    *,
    limit: int = 100,
    since: datetime | None = None,
    before: datetime | None = None,
) -> list[StatementEntry]:
    """The member's statement lines, newest first: the app screen and the PDF use this one query."""
    entries = []
    for txn in transactions_for_member(member_id, limit=limit, since=since, before=before):
        for line in txn.lines:
            sign = STATEMENT_ACCOUNTS.get(LedgerAccount(line.ledger_account))
            if sign is None or line.member_id != member_id:
                continue
            entries.append(
                StatementEntry(
                    txn.transaction_id,
                    txn.kind,
                    txn.memo,
                    txn.created_at,
                    line.ledger_account,
                    sign * line.amount_minor,
                )
            )
    return entries


@dataclass(frozen=True)
class WaiverRecord:
    waiver_id: uuid.UUID
    member_id: uuid.UUID
    reason: str
    status: str
    amount_minor: int | None
    requested_by_member_id: uuid.UUID
    decided_by_member_id: uuid.UUID | None
    created_at: datetime


def waivers_between(since: datetime, before: datetime) -> list[WaiverRecord]:
    """Fine waivers requested or decided in ``[since, before)``, oldest first (audit report)."""
    rows = FineWaiver.objects.filter(
        Q(created_at__gte=since, created_at__lt=before)
        | Q(decided_at__gte=since, decided_at__lt=before)
    ).order_by("created_at", "id")
    return [
        WaiverRecord(
            w.id,
            w.member_id,
            w.reason,
            w.status,
            w.amount_minor,
            w.requested_by_member_id,
            w.approved_by_member_id or w.rejected_by_member_id,
            w.created_at,
        )
        for w in rows
    ]
