"""Year-end shareout: close and post (owner, 2026-12-13). Internal to reports.

Flow:

1. An official **creates** a plan for a finished period (``end`` before today). Refused while any
   contribution cycle in the period is open (``cycles_open``), in a loss year (``shareout_loss``:
   posting is blocked and the loss is shown on the preview; loss-year sharing is a recorded gap),
   when a posted shareout overlaps the period (``shareout_overlap``), or when the chama has fewer
   than two active officials (``needs_second_official``). A new plan replaces any pending one.
2. The plan is the exact set of numbers that will be posted: the preview (profit from interest and
   fines actually received, reserve, time-weighted shares with the remainder to the reserve)
   plus what is deducted and paid out per member as of today (``as_of``). Its SHA-256 over a
   canonical JSON form is ``plan_hash``.
3. Two different officials **sign** that hash, each with a fresh PIN. Each signature recomputes
   the plan from the ledger; if the numbers differ from the signed hash the plan turns ``stale``
   and nothing is posted (``plan_changed``). One official cannot sign twice.
4. The second signature **posts** it, in the same database transaction, idempotently:

   - profit: Dr ``profit_distributed``, Cr each member's savings (their share), Cr ``reserve``
     (the reserve percentage plus the rounding remainder). The reserve carries forward and is
     never part of members' savings.
   - deductions, from the member's savings: open fines oldest first, then each repayable loan
     disbursed before the period ended, through lending's normal early-repayment rules (a full
     payoff when it covers it). Whatever the payout cannot cover stays owed.
   - payout: Dr the member's savings, Cr ``shareout_payable`` for that member: the money is paid
     outside the platform; the payable records that it is owed.

   Only savings held at the close of the period are paid out, never savings pledged for someone
   else's loan nor money saved after the period ended.
"""

import hashlib
import json
import uuid
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Any
from zoneinfo import ZoneInfo

from django.conf import settings
from django.db import connection, transaction
from django.utils import timezone

from apps.contributions.services import cycles_not_closed, settle_fines_from_savings
from apps.ledger.services import LedgerAccount, Line, TransactionKind, balances_by_member, post
from apps.lending.services import pledged_savings_by_member, repay_from_savings, repayable_loans
from apps.organizations.services import active_officials
from apps.reports.models import Shareout, ShareoutSignature, ShareoutStatus
from apps.reports.shareout import _start_of, preview
from core.api_errors import ApiError, state_conflict

PLAN_VERSION = 1
SIGNATURES_NEEDED = 2


@dataclass(frozen=True)
class SignatureView:
    member_id: uuid.UUID
    signed_at: datetime


@dataclass(frozen=True)
class ShareoutView:
    shareout_id: uuid.UUID
    period_start: date
    period_end: date
    reserve_percent: int
    status: str
    plan_hash: str
    plan: dict[str, Any]
    created_by_member_id: uuid.UUID
    created_at: datetime
    decided_at: datetime | None
    signatures: list[SignatureView]


def _business_date(now: datetime) -> date:
    return timezone.localtime(now, ZoneInfo(settings.BUSINESS_TIME_ZONE)).date()


def plan_hash(plan: dict[str, Any]) -> str:
    canonical = json.dumps(plan, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(canonical.encode("ascii")).hexdigest()


def build_plan(
    chama_id: uuid.UUID, start: date, end: date, reserve_percent: int, as_of: date
) -> dict[str, Any]:
    """The numbers a shareout would post today. Plain JSON values only (hashed as is)."""
    p = preview(start, end, reserve_percent)
    close = _start_of(end + timedelta(days=1))
    savings_now = {m: -b for m, b in balances_by_member(LedgerAccount.MEMBER_SAVINGS).items()}
    fines_now = balances_by_member(LedgerAccount.FINES_RECEIVABLE)
    pledged = pledged_savings_by_member()
    loans: dict[uuid.UUID, list[Any]] = defaultdict(list)
    for loan in repayable_loans(as_of):
        if loan.disbursed_at is not None and loan.disbursed_at < close:
            loans[loan.member_id].append(loan)

    members = []
    for row in sorted(p.members, key=lambda r: str(r.member_id)):
        m = row.member_id
        free_now = max(savings_now.get(m, 0) - pledged.get(m, 0), 0)
        savings_out = max(min(row.savings_minor, free_now), 0)
        available = savings_out + row.profit_share_minor
        fines_owed = max(min(row.fines_minor, fines_now.get(m, 0)), 0)
        fines_deducted = min(available, fines_owed)
        available -= fines_deducted
        loan_rows = []
        for loan in loans.get(m, []):
            if available >= loan.total_minor:
                deducted = loan.total_minor  # a full payoff
            else:
                deducted = min(available, loan.partial_cap_minor)
            available -= deducted
            loan_rows.append(
                {
                    "loan_id": str(loan.loan_id),
                    "payoff_minor": loan.total_minor,
                    "deducted_minor": deducted,
                }
            )
        loans_deducted = sum(r["deducted_minor"] for r in loan_rows)
        owed_at_close = row.fines_minor + row.loan_interest_minor + row.loan_principal_minor
        members.append(
            {
                "member_id": str(m),
                "savings_at_close_minor": row.savings_minor,
                "savings_paid_out_minor": savings_out,
                "savings_kept_minor": max(row.savings_minor, 0) - savings_out,
                "profit_share_minor": row.profit_share_minor,
                "fines_deducted_minor": fines_deducted,
                "loans": loan_rows,
                "loans_deducted_minor": loans_deducted,
                "payout_minor": available,
                "still_owed_minor": max(owed_at_close - fines_deducted - loans_deducted, 0),
            }
        )
    return {
        "version": PLAN_VERSION,
        "chama_id": str(chama_id),
        "start": start.isoformat(),
        "end": end.isoformat(),
        "as_of": as_of.isoformat(),
        "reserve_percent": reserve_percent,
        "interest_received_minor": p.interest_received_minor,
        "fines_received_minor": p.fines_received_minor,
        "expenses_minor": p.expenses_minor,
        "profit_minor": p.profit_minor,
        "reserve_minor": p.reserve_minor,
        "rounding_remainder_minor": p.rounding_remainder_minor,
        "distributed_profit_minor": p.distributed_profit_minor,
        "total_payout_minor": sum(r["payout_minor"] for r in members),
        "members": members,
    }


def _lock_shareouts(chama_id: uuid.UUID) -> None:
    """Serialise creating and posting shareouts for one chama (transaction-scoped)."""
    with connection.cursor() as cursor:
        cursor.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))", [f"so:{chama_id}"])


def _overlapping_posted(start: date, end: date, exclude: uuid.UUID | None = None) -> bool:
    rows = Shareout.objects.filter(
        status=ShareoutStatus.POSTED, period_start__lte=end, period_end__gte=start
    )
    if exclude is not None:
        rows = rows.exclude(id=exclude)
    return rows.exists()


def _view(s: Shareout) -> ShareoutView:
    signatures = [
        SignatureView(sig.member_id, sig.signed_at)
        for sig in ShareoutSignature.objects.filter(shareout_id=s.id).order_by("signed_at", "id")
    ]
    return ShareoutView(
        s.id,
        s.period_start,
        s.period_end,
        s.reserve_percent,
        s.status,
        s.plan_hash,
        s.plan,
        s.created_by_member_id,
        s.created_at,
        s.decided_at,
        signatures,
    )


def _not_found() -> ApiError:
    return ApiError("not_found", "No such shareout.", status_code=404)


def create_shareout(
    chama_id: uuid.UUID,
    official: uuid.UUID,
    start: date,
    end: date,
    reserve_percent: int,
    now: datetime | None = None,
) -> ShareoutView:
    """Inputs are validated by the caller (dates ordered, period length, reserve 0-100).
    ``now`` defaults to the current time (tests pass one)."""
    now = now or timezone.now()
    on = _business_date(now)
    if end >= on:
        raise state_conflict("period_not_ended", "The period must have ended before today.")
    if len(active_officials()) < SIGNATURES_NEEDED:
        raise state_conflict(
            "needs_second_official", "A shareout needs two officials to sign it off."
        )
    with transaction.atomic():
        _lock_shareouts(chama_id)
        if cycles_not_closed(start, end):
            raise state_conflict(
                "cycles_open", "Close every contribution cycle in this period first."
            )
        if _overlapping_posted(start, end):
            raise state_conflict(
                "shareout_overlap", "A shareout was already posted for this period."
            )
        if preview(start, end, reserve_percent).profit_minor < 0:
            raise state_conflict(
                "shareout_loss", "This period made a loss. A loss year cannot be shared out yet."
            )
        plan = build_plan(chama_id, start, end, reserve_percent, on)
        Shareout.objects.filter(status=ShareoutStatus.PENDING).update(
            status=ShareoutStatus.STALE, decided_at=now
        )
        shareout = Shareout.objects.create(
            chama_id=chama_id,
            period_start=start,
            period_end=end,
            reserve_percent=reserve_percent,
            plan=plan,
            plan_hash=plan_hash(plan),
            created_by_member_id=official,
        )
    return _view(shareout)


def sign_shareout(
    chama_id: uuid.UUID,
    shareout_id: uuid.UUID,
    official: uuid.UUID,
    signed_hash: str,
    now: datetime | None = None,
) -> ShareoutView:
    """One official signs the plan's hash; the second distinct signature posts it."""
    now = now or timezone.now()
    changed = False
    with transaction.atomic():
        _lock_shareouts(chama_id)
        shareout = Shareout.objects.select_for_update().filter(id=shareout_id).first()
        if shareout is None:
            raise _not_found()
        if shareout.status != ShareoutStatus.PENDING:
            raise state_conflict("shareout_decided", "This shareout is already posted or replaced.")
        if signed_hash != shareout.plan_hash:
            raise state_conflict("plan_changed", "That is not this shareout's plan. Reload it.")
        if ShareoutSignature.objects.filter(shareout_id=shareout.id, member_id=official).exists():
            raise state_conflict(
                "already_signed", "You signed this shareout. Another official must."
            )
        current = build_plan(
            chama_id,
            shareout.period_start,
            shareout.period_end,
            shareout.reserve_percent,
            _business_date(now),
        )
        if plan_hash(current) != shareout.plan_hash:
            shareout.status, shareout.decided_at = ShareoutStatus.STALE, now
            shareout.save(update_fields=["status", "decided_at"])
            changed = True
        else:
            ShareoutSignature.objects.create(
                chama_id=chama_id,
                shareout_id=shareout.id,
                member_id=official,
                plan_hash=shareout.plan_hash,
            )
            signers = ShareoutSignature.objects.filter(shareout_id=shareout.id).count()
            if signers >= SIGNATURES_NEEDED:
                _post(chama_id, shareout, now)
    if changed:
        raise state_conflict(
            "plan_changed", "The numbers changed since this plan was made. Make a new one."
        )
    return _view(shareout)


def _post(chama_id: uuid.UUID, shareout: Shareout, now: datetime) -> None:
    """Post a signed plan. Runs inside the signing transaction, under the chama's lock."""
    if cycles_not_closed(shareout.period_start, shareout.period_end):
        raise state_conflict("cycles_open", "Close every contribution cycle in this period first.")
    if _overlapping_posted(shareout.period_start, shareout.period_end, exclude=shareout.id):
        raise state_conflict("shareout_overlap", "A shareout was already posted for this period.")
    plan = shareout.plan
    if plan["profit_minor"] < 0:
        raise state_conflict("shareout_loss", "A loss year cannot be shared out yet.")
    key = f"shareout:{shareout.id}"
    members = plan["members"]

    shares = [
        Line(LedgerAccount.MEMBER_SAVINGS, -r["profit_share_minor"], uuid.UUID(r["member_id"]))
        for r in members
        if r["profit_share_minor"]
    ]
    distributed = plan["reserve_minor"] + sum(r["profit_share_minor"] for r in members)
    if distributed:
        post(
            chama_id,
            TransactionKind.SHAREOUT,
            f"{key}:profit",
            [
                Line(LedgerAccount.PROFIT_DISTRIBUTED, distributed),
                *shares,
                Line(LedgerAccount.RESERVE, -plan["reserve_minor"]),
            ],
            memo="shareout: profit",
        )
    for r in members:
        member = uuid.UUID(r["member_id"])
        if r["fines_deducted_minor"]:
            paid = settle_fines_from_savings(
                chama_id,
                member_id=member,
                amount_minor=r["fines_deducted_minor"],
                source_key=f"{key}:{member}",
            )
            if paid != r["fines_deducted_minor"]:
                raise state_conflict(
                    "plan_changed", "Fines changed while posting. Make a new plan."
                )
        for loan in r["loans"]:
            if loan["deducted_minor"]:
                repay_from_savings(
                    uuid.UUID(loan["loan_id"]),
                    borrower_id=member,
                    amount_minor=loan["deducted_minor"],
                    source_key=key,
                    now=now,
                )
    payouts = [r for r in members if r["payout_minor"]]
    if payouts:
        post(
            chama_id,
            TransactionKind.SHAREOUT,
            f"{key}:payout",
            [
                line
                for r in payouts
                for line in (
                    Line(
                        LedgerAccount.MEMBER_SAVINGS, r["payout_minor"], uuid.UUID(r["member_id"])
                    ),
                    Line(
                        LedgerAccount.SHAREOUT_PAYABLE,
                        -r["payout_minor"],
                        uuid.UUID(r["member_id"]),
                    ),
                )
            ],
            memo="shareout: payouts owed",
        )
    shareout.status, shareout.decided_at = ShareoutStatus.POSTED, now
    shareout.save(update_fields=["status", "decided_at"])


def shareouts(limit: int = 20) -> list[ShareoutView]:
    return [_view(s) for s in Shareout.objects.order_by("-created_at", "-id")[:limit]]


def shareout(shareout_id: uuid.UUID) -> ShareoutView:
    found = Shareout.objects.filter(id=shareout_id).first()
    if found is None:
        raise _not_found()
    return _view(found)
