"""Late fines and two-official fine waivers (internal).

Assessment: on the first Nairobi day after a contribution's grace ends (the nightly job runs just
after midnight), a contribution with a balance gets ONE fine, per the constitution: a flat amount,
or a percentage of the unpaid balance (rounded half up to the cent). The fine is a new
obligation and a ledger posting Dr ``fines_receivable`` / Cr ``fine_income`` keyed
``fine:{fine_id}``. Claims use ``FOR UPDATE SKIP LOCKED`` and the one-fine-per-contribution
constraint, so a rerun or a concurrent run never fines twice.

Waivers: one official requests (reason), a DIFFERENT official approves; neither can be the fined
member. Approval posts Dr ``fine_income`` / Cr ``fines_receivable`` for the fine's open balance
(``waiver:{id}``) and marks the fine waived. Both steps need a fresh server PIN (policy).
A rejection is final for that request; a new request may follow, up to
:data:`WAIVER_REQUESTS_PER_FINE` requests per fine in all. Each waiver shows the fine's earlier
rejected requests, so the deciding official sees them. A waiver cannot be withdrawn (a gap).
"""

import uuid
from dataclasses import dataclass
from datetime import date, datetime
from decimal import ROUND_HALF_UP, Decimal
from typing import Any

from django.db import IntegrityError, transaction
from django.db.models import F
from django.utils import timezone

from apps.contributions.cycles import today
from apps.contributions.models import (
    FineWaiver,
    Obligation,
    ObligationKind,
    ObligationStatus,
    WaiverStatus,
)
from apps.ledger.services import LedgerAccount, Line, TransactionKind, post
from apps.organizations.services import rules_for_chama
from core.api_errors import ApiError, state_conflict

#: Waiver requests allowed per fine, counting rejected ones (owner decision, 2026-12-13).
WAIVER_REQUESTS_PER_FINE = 3


def fine_amount(rules: dict[str, Any], balance_minor: int) -> int:
    """Flat amount, or the percentage of the unpaid balance rounded half up to the cent."""
    penalty = str(rules["penalty_type"])
    if penalty == "flat":
        return int(rules["penalty_flat_minor"])
    if penalty == "percent":
        rate = Decimal(int(rules["penalty_rate_bp"])) / Decimal(10000)
        return int((Decimal(balance_minor) * rate).quantize(Decimal(1), rounding=ROUND_HALF_UP))
    return 0


@dataclass(frozen=True)
class FineIssued:
    fine_id: uuid.UUID
    member_id: uuid.UUID
    amount_minor: int


def assess_fines(chama_id: uuid.UUID, on: date | None = None) -> list[FineIssued]:
    """Fine every contribution whose grace ended before ``on`` and still has a balance."""
    on = on or today()
    rules = rules_for_chama(chama_id)
    issued: list[FineIssued] = []
    with transaction.atomic():
        late = (
            Obligation.objects.select_for_update(skip_locked=True)
            .filter(
                kind=ObligationKind.CONTRIBUTION,
                status=ObligationStatus.OPEN,
                grace_until__lt=on,
            )
            .exclude(
                id__in=Obligation.objects.filter(kind=ObligationKind.FINE).values(
                    "fined_obligation_id"
                )
            )
            .order_by("due_date", "id")
        )
        for row in late:
            amount = fine_amount(rules, row.balance_minor)
            if amount <= 0:
                continue
            try:
                with transaction.atomic():
                    fine = Obligation.objects.create(
                        chama_id=chama_id,
                        member_id=row.member_id,
                        kind=ObligationKind.FINE,
                        fined_obligation_id=row.id,
                        due_date=on,
                        grace_until=on,
                        amount_minor=amount,
                    )
                    post(
                        chama_id,
                        TransactionKind.FINE_ASSESSED,
                        f"fine:{fine.id}",
                        [
                            Line(LedgerAccount.FINES_RECEIVABLE, amount, row.member_id),
                            Line(LedgerAccount.FINE_INCOME, -amount),
                        ],
                        member_id=row.member_id,
                        memo="late contribution",
                    )
            except IntegrityError:  # fined concurrently: nothing to do
                continue
            issued.append(FineIssued(fine.id, row.member_id, amount))
    return issued


# ---------------------------------------------------------------- waivers


@dataclass(frozen=True)
class EarlierRejection:
    """An earlier request for the same fine that was rejected."""

    waiver_id: uuid.UUID
    reason: str
    rejected_by_member_id: uuid.UUID | None
    decided_at: datetime | None


@dataclass(frozen=True)
class WaiverView:
    waiver_id: uuid.UUID
    obligation_id: uuid.UUID
    member_id: uuid.UUID
    reason: str
    status: str
    requested_by_member_id: uuid.UUID
    approved_by_member_id: uuid.UUID | None
    rejected_by_member_id: uuid.UUID | None
    amount_minor: int
    created_at: datetime
    decided_at: datetime | None
    # Rejected requests for the same fine made before this one, oldest first.
    earlier_rejections: tuple[EarlierRejection, ...] = ()


def _earlier(rows: list[FineWaiver]) -> dict[uuid.UUID, tuple[EarlierRejection, ...]]:
    """Per waiver id: the fine's rejected requests created before it (one query)."""
    rejected = list(
        FineWaiver.objects.filter(
            obligation_id__in={w.obligation_id for w in rows}, status=WaiverStatus.REJECTED
        ).order_by("created_at", "id")
    )
    return {
        w.id: tuple(
            EarlierRejection(r.id, r.reason, r.rejected_by_member_id, r.decided_at)
            for r in rejected
            if r.obligation_id == w.obligation_id and (r.created_at, r.id) < (w.created_at, w.id)
        )
        for w in rows
    }


def _views(rows: list[FineWaiver]) -> list[WaiverView]:
    earlier = _earlier(rows)
    return [_view(w, earlier.get(w.id, ())) for w in rows]


def _view(w: FineWaiver, earlier: tuple[EarlierRejection, ...] = ()) -> WaiverView:
    return WaiverView(
        w.id,
        w.obligation_id,
        w.member_id,
        w.reason,
        w.status,
        w.requested_by_member_id,
        w.approved_by_member_id,
        w.rejected_by_member_id,
        w.amount_minor or 0,
        w.created_at,
        w.decided_at,
        earlier,
    )


def _not_found() -> ApiError:
    return ApiError("not_found", "No such fine or waiver.", status_code=404)


def request_waiver(
    chama_id: uuid.UUID, obligation_id: uuid.UUID, requested_by: uuid.UUID, reason: str
) -> WaiverView:
    with transaction.atomic():
        fine = (
            Obligation.objects.select_for_update()
            .filter(id=obligation_id, kind=ObligationKind.FINE)
            .first()
        )
        if fine is None:
            raise _not_found()
        if fine.status != ObligationStatus.OPEN or fine.balance_minor <= 0:
            raise state_conflict("fine_not_open", "This fine is already paid or waived.")
        if FineWaiver.objects.filter(obligation_id=fine.id, status=WaiverStatus.PENDING).exists():
            raise state_conflict("waiver_pending", "A waiver for this fine is already pending.")
        # The fine's row lock serialises requests, so the count cannot race.
        if FineWaiver.objects.filter(obligation_id=fine.id).count() >= WAIVER_REQUESTS_PER_FINE:
            raise state_conflict(
                "waiver_limit",
                f"This fine has had {WAIVER_REQUESTS_PER_FINE} waiver requests. "
                "No more can be made.",
            )
        waiver = FineWaiver.objects.create(
            chama_id=chama_id,
            obligation_id=fine.id,
            member_id=fine.member_id,
            reason=reason[:200],
            requested_by_member_id=requested_by,
            amount_minor=fine.balance_minor,
        )
    return _views([waiver])[0]


def approve_waiver(chama_id: uuid.UUID, waiver_id: uuid.UUID, approver: uuid.UUID) -> WaiverView:
    with transaction.atomic():
        waiver = FineWaiver.objects.select_for_update().filter(id=waiver_id).first()
        if waiver is None:
            raise _not_found()
        if waiver.status != WaiverStatus.PENDING:
            raise state_conflict("waiver_decided", "This waiver was already decided.")
        if approver in (waiver.requested_by_member_id, waiver.member_id):
            raise state_conflict(
                "same_official",
                "A different official must approve: not the requester or the fined member.",
            )
        fine = Obligation.objects.select_for_update().get(id=waiver.obligation_id)
        amount = fine.balance_minor
        if amount > 0:
            post(
                chama_id,
                TransactionKind.FINE_WAIVED,
                f"waiver:{waiver.id}",
                [
                    Line(LedgerAccount.FINE_INCOME, amount),
                    Line(LedgerAccount.FINES_RECEIVABLE, -amount, fine.member_id),
                ],
                member_id=fine.member_id,
                memo="fine waived",
            )
            Obligation.objects.filter(id=fine.id).update(
                waived_minor=F("waived_minor") + amount, status=ObligationStatus.WAIVED
            )
        waiver.status = WaiverStatus.APPROVED
        waiver.approved_by_member_id = approver
        waiver.amount_minor = amount
        waiver.decided_at = timezone.now()
        waiver.save(update_fields=["status", "approved_by_member_id", "amount_minor", "decided_at"])
        if amount > 0:
            from apps.notifications.services import publish_feed_event

            publish_feed_event(
                chama_id,
                "fine_waived",
                {"member_id": str(fine.member_id), "amount_minor": amount},
                key=f"waiver:{waiver.id}",
            )
    return _views([waiver])[0]


def reject_waiver(chama_id: uuid.UUID, waiver_id: uuid.UUID, rejecter: uuid.UUID) -> WaiverView:
    """Reject a pending waiver. Final: the fine stays open and nothing is posted. The same
    maker-checker rule as approval: never the requester nor the fined member."""
    with transaction.atomic():
        waiver = FineWaiver.objects.select_for_update().filter(id=waiver_id).first()
        if waiver is None:
            raise _not_found()
        if waiver.status != WaiverStatus.PENDING:
            raise state_conflict("waiver_decided", "This waiver was already decided.")
        if rejecter in (waiver.requested_by_member_id, waiver.member_id):
            raise state_conflict(
                "same_official",
                "A different official must decide: not the requester or the fined member.",
            )
        waiver.status = WaiverStatus.REJECTED
        waiver.rejected_by_member_id = rejecter
        waiver.decided_at = timezone.now()
        waiver.save(update_fields=["status", "rejected_by_member_id", "decided_at"])
    return _views([waiver])[0]


def waivers(status: str | None = None) -> list[WaiverView]:
    rows = FineWaiver.objects.order_by("-created_at", "-id")
    if status:
        rows = rows.filter(status=status)
    return _views(list(rows[:100]))


def pending_waiver_count() -> int:
    return FineWaiver.objects.filter(status=WaiverStatus.PENDING).count()
