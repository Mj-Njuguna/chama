"""Manual receipts: money an official records by hand (internal): a bank slip, an M-Pesa code,
or cash handed to an official (its receipt-book number), posted to ``cash_on_hand``.

The receipt row and its ledger posting commit together. A receipt for a member goes through
the payment allocation in ``contributions`` (fines, due loan installments, contributions, then
savings). A receipt without a member lands in ``unallocated`` until an official assigns it in
the resolver (:func:`resolve_receipt`): a ``ReceiptAllocation`` row and the allocation from
``unallocated`` commit together. All rows are append-only: a mistake is corrected by a reversal.
"""

import re
import uuid
from dataclasses import dataclass
from datetime import date, datetime
from zoneinfo import ZoneInfo

from django.conf import settings
from django.db import IntegrityError, transaction
from rest_framework.exceptions import ValidationError

from apps.ledger.models import (
    LedgerAccount,
    Receipt,
    ReceiptAllocation,
    ReceiptChannel,
    TransactionKind,
)
from apps.ledger.services import Line, post
from apps.organizations.services import active_officials, is_active_member
from core.api_errors import state_conflict

_REFERENCE_CONSTRAINT = "ledger_receipt_reference_uniq"
_ALLOCATION_CONSTRAINT = "ledger_ralloc_receipt_uniq"
_REFERENCE = re.compile(r"^[A-Z0-9/-]{3,40}$")
# Upper bound for one receipt: KES 10,000,000.
RECEIPT_MAX_MINOR = 1_000_000_000

_CASH = {
    ReceiptChannel.BANK: LedgerAccount.CASH_BANK,
    ReceiptChannel.MPESA: LedgerAccount.CASH_MPESA,
    ReceiptChannel.CASH: LedgerAccount.CASH_ON_HAND,
}


@dataclass(frozen=True)
class ReceiptView:
    receipt_id: uuid.UUID
    channel: str
    reference: str
    amount_minor: int
    received_on: date
    member_id: uuid.UUID | None  # the member it belongs to: recorded with it, or resolved
    note: str
    recorded_by_member_id: uuid.UUID
    created_at: datetime
    status: str  # allocated | unallocated
    allocated_by_member_id: uuid.UUID | None  # the official who resolved it, if it was resolved
    # The recorder assigned it themselves because the chama had one official (audit note).
    single_official: bool = False


def normalize_reference(raw: str) -> str:
    return re.sub(r"\s+", "", raw).upper()


def _today() -> date:
    return datetime.now(ZoneInfo(settings.BUSINESS_TIME_ZONE)).date()


def record_receipt(
    *,
    chama_id: uuid.UUID,
    recorded_by_member_id: uuid.UUID,
    channel: str,
    reference: str,
    amount_minor: int,
    received_on: date,
    member_id: uuid.UUID | None,
    note: str = "",
) -> ReceiptView:
    """Record one receipt and post it. Raises ValidationError or a state conflict."""
    ref = normalize_reference(reference)
    errors: dict[str, list[str]] = {}
    if channel not in ReceiptChannel.values:
        errors["channel"] = ["invalid"]
    if not _REFERENCE.match(ref):
        errors["reference"] = ["invalid"]
    if not 0 < amount_minor <= RECEIPT_MAX_MINOR:
        errors["amount_minor"] = ["out_of_range"]
    if received_on > _today():
        errors["received_on"] = ["in_future"]
    if errors:
        raise ValidationError(errors)
    if member_id is not None and not is_active_member(member_id):
        raise state_conflict("member_not_active", "The member is not active in this chama.")

    cash = _CASH[ReceiptChannel(channel)]
    try:
        with transaction.atomic():
            receipt = Receipt.objects.create(
                chama_id=chama_id,
                channel=channel,
                reference=ref,
                amount_minor=amount_minor,
                received_on=received_on,
                member_id=member_id,
                note=note[:200],
                recorded_by_member_id=recorded_by_member_id,
            )
            if member_id is None:
                post(
                    chama_id,
                    TransactionKind.RECEIPT,
                    f"receipt:{receipt.id}",
                    [Line(cash, amount_minor), Line(LedgerAccount.UNALLOCATED, -amount_minor)],
                    memo=f"{channel} {ref}",
                )
            else:
                # Fines, due loan installments and contributions first, the rest to savings.
                from apps.contributions.services import allocate

                allocate(
                    chama_id,
                    member_id=member_id,
                    amount_minor=amount_minor,
                    source_key=f"receipt:{receipt.id}",
                    debit_account=cash,
                )
    except IntegrityError as error:
        if _constraint(error) == _REFERENCE_CONSTRAINT:
            raise state_conflict(
                "duplicate_receipt", "A receipt with this reference was already recorded."
            ) from error
        raise
    return _view(receipt)


def recent_receipts(limit: int = 50) -> list[ReceiptView]:
    rows = list(Receipt.objects.order_by("-created_at", "-id")[:limit])
    return _views(rows)


def unallocated_receipts(limit: int = 100) -> list[ReceiptView]:
    """Receipts recorded without a member and not yet resolved, oldest first."""
    resolved = ReceiptAllocation.objects.values_list("receipt_id", flat=True)
    rows = (
        Receipt.objects.filter(member_id__isnull=True)
        .exclude(id__in=resolved)
        .order_by("created_at", "id")[:limit]
    )
    return [_view(r, None) for r in rows]


def resolve_receipt(
    chama_id: uuid.UUID,
    receipt_id: uuid.UUID,
    member_id: uuid.UUID,
    allocated_by_member_id: uuid.UUID,
) -> ReceiptView:
    """Assign a receipt recorded without a member: the money moves out of ``unallocated`` through
    the payment allocation (fines, due installments, contributions, then savings). Repeating the
    same assignment is a no-op; any other member is a conflict. Raises LookupError if the receipt
    is not in this chama.

    Maker-checker: the official who recorded the receipt cannot assign it (``same_official``),
    unless the chama has a single active official; that assignment is kept with
    ``single_official`` set, as an audit note."""
    with transaction.atomic():
        receipt = Receipt.objects.filter(id=receipt_id).first()
        if receipt is None:
            raise LookupError(receipt_id)
        if receipt.member_id is not None:
            raise _already_allocated()
        existing = ReceiptAllocation.objects.filter(receipt_id=receipt.id).first()
        if existing is not None:
            return _same_or_conflict(receipt, existing, member_id)
        if not is_active_member(member_id):
            raise state_conflict("member_not_active", "The member is not active in this chama.")
        single_official = False
        if allocated_by_member_id == receipt.recorded_by_member_id:
            if len(active_officials()) >= 2:
                raise state_conflict(
                    "same_official",
                    "You recorded this receipt. Another official must assign it.",
                )
            single_official = True
        # Receipts are append-only (no row lock without UPDATE rights): the allocation row's
        # unique constraint is the lock. A concurrent resolver blocks on it, then loses here.
        try:
            with transaction.atomic():
                allocation = ReceiptAllocation.objects.create(
                    chama_id=chama_id,
                    receipt_id=receipt.id,
                    member_id=member_id,
                    allocated_by_member_id=allocated_by_member_id,
                    single_official=single_official,
                )
        except IntegrityError as error:
            if _constraint(error) != _ALLOCATION_CONSTRAINT:
                raise
            winner = ReceiptAllocation.objects.get(receipt_id=receipt.id)
            return _same_or_conflict(receipt, winner, member_id)
        from apps.contributions.services import allocate

        allocate(
            chama_id,
            member_id=member_id,
            amount_minor=receipt.amount_minor,
            source_key=f"receipt:{receipt.id}",
            debit_account=LedgerAccount.UNALLOCATED,
        )
    return _view(receipt, allocation)


def _already_allocated() -> Exception:
    return state_conflict("receipt_already_allocated", "This receipt already belongs to a member.")


def _same_or_conflict(
    receipt: Receipt, existing: ReceiptAllocation, member_id: uuid.UUID
) -> ReceiptView:
    if existing.member_id != member_id:
        raise _already_allocated()
    return _view(receipt, existing)


def _constraint(error: IntegrityError) -> str | None:
    diag = getattr(getattr(error, "__cause__", None), "diag", None)
    name = getattr(diag, "constraint_name", None)
    return name if isinstance(name, str) else None


def _views(rows: list[Receipt]) -> list[ReceiptView]:
    allocations = {
        a.receipt_id: a
        for a in ReceiptAllocation.objects.filter(receipt_id__in=[r.id for r in rows])
    }
    return [_view(r, allocations.get(r.id)) for r in rows]


def _view(r: Receipt, allocation: ReceiptAllocation | None = None) -> ReceiptView:
    member = r.member_id or (allocation.member_id if allocation else None)
    return ReceiptView(
        r.id,
        r.channel,
        r.reference,
        r.amount_minor,
        r.received_on,
        member,
        r.note,
        r.recorded_by_member_id,
        r.created_at,
        "allocated" if member else "unallocated",
        allocation.allocated_by_member_id if allocation else None,
        allocation.single_official if allocation else False,
    )
