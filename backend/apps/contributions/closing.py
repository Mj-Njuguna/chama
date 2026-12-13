"""Closing contribution cycles (owner, 2026-12-13). Internal; exposed through services.

The rule:

- An official closes cycles, with a fresh PIN, once a cycle's grace has ended (Nairobi
  ``today > grace_until``). One call closes every open cycle whose grace ended on or before
  ``through``, oldest first.
- Before closing, the late fines for those cycles are assessed (``assess_fines`` is idempotent),
  so closing never skips a fine the nightly job would have issued.
- Closing is **irreversible**: a database trigger refuses ``closed -> open`` and any change to a
  closed cycle's terms (period, due date, grace, amount).
- A closed cycle takes **no new postings into it**: no new contribution obligations (a trigger
  refuses the insert; the daily generation only touches open cycles anyway).
- Unpaid contributions in a closed cycle stay **open obligations, shown as arrears**. A member can
  still pay them: payments clear them oldest first, as before.

A year-end shareout can only be created once every cycle in its period is closed.
"""

import uuid
from dataclasses import dataclass
from datetime import date, timedelta

from django.db import transaction
from django.db.models import Sum
from django.utils import timezone

from apps.contributions.cycles import today
from apps.contributions.fines import assess_fines
from apps.contributions.models import (
    Cycle,
    CycleStatus,
    Obligation,
    ObligationKind,
    ObligationStatus,
)


@dataclass(frozen=True)
class ClosedCycle:
    cycle_id: uuid.UUID
    period_start: date
    due_date: date
    expected_minor: int
    paid_minor: int
    waived_minor: int
    unpaid_minor: int  # stays open: arrears
    members_in_arrears: int


def _summary(cycle: Cycle) -> ClosedCycle:
    rows = Obligation.objects.filter(cycle_id=cycle.id, kind=ObligationKind.CONTRIBUTION)
    totals = rows.aggregate(
        expected=Sum("amount_minor"), paid=Sum("paid_minor"), waived=Sum("waived_minor")
    )
    expected, paid, waived = (int(totals[k] or 0) for k in ("expected", "paid", "waived"))
    open_rows = rows.filter(status=ObligationStatus.OPEN)
    return ClosedCycle(
        cycle.id,
        cycle.period_start,
        cycle.due_date,
        expected,
        paid,
        waived,
        expected - paid - waived,
        open_rows.values("member_id").distinct().count(),
    )


def close_finished_cycles(
    chama_id: uuid.UUID, through: date, official: uuid.UUID
) -> list[ClosedCycle]:
    """Close every open cycle whose grace ended on or before ``through`` (and before today).
    Returns the cycles closed by this call; an empty list when there was nothing to close."""
    on = today()
    last_grace = min(through, on - timedelta(days=1))
    with transaction.atomic():
        cycles = list(
            Cycle.objects.select_for_update()
            .filter(status=CycleStatus.OPEN, grace_until__lte=last_grace)
            .order_by("period_start", "id")
        )
        if not cycles:
            return []
        assess_fines(chama_id, on)
        now = timezone.now()
        closed = []
        for cycle in cycles:
            cycle.status = CycleStatus.CLOSED
            cycle.closed_at = now
            cycle.closed_by_member_id = official
            cycle.save(update_fields=["status", "closed_at", "closed_by_member_id"])
            closed.append(_summary(cycle))
    return closed
