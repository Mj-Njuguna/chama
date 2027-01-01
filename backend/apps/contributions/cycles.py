"""Cycle and obligation generation from the constitution (internal).

Business dates are Africa/Nairobi. A cycle is one period: an ISO week starting Monday, a
calendar month, or N days (frequency ``days``: the periods start on ``cycle_start_date`` and every
``cycle_days`` days after it; each period's first day is its due date). For weeks and months the
due date is the constitution's ``due_day`` in the period (weekday 0-6, or day of month 1-28).
Grace ends ``grace_days`` after the due date. A cycle is created once its due date is at most
``CYCLE_LEAD_DAYS`` away (at most N days for every-N-days schedules) and its grace has not already
ended, so pre-due reminders always have a cycle to remind about, and every active member gets one
contribution obligation in it. Generation is idempotent (unique period per chama, unique
obligation per cycle and member).

A schedule change applies from the next cycle (owner, 2027-01-01): a new period never starts on or
before the last day of an existing cycle, so the cycle already open keeps its dates and amount and
periods never overlap. Switching between weekly and monthly can leave a short gap before the
first period of the new schedule.

A member's JOINING cycle is the one whose period contains the day they joined (D-UI-12, owner
2027-01-01). They owe it, even when they join after its grace ended, but it is fine-free and not
late until the period ends: its obligation has ``joining`` set and ``grace_until`` at the later
of the cycle's grace day and the period's last day. From their first full cycle on, the usual
rules apply, including to that first contribution if it is still unpaid. Accepting an invitation
creates the joining cycle's obligation at once (``add_joining_obligations``), so a payment made
the same day pays it.
"""

import uuid
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from django.conf import settings
from django.db import transaction
from django.db.models import Max, Q

from apps.contributions.models import Cycle, Obligation, ObligationKind
from apps.organizations.services import active_member_join_dates, rules_for_chama

CYCLE_LEAD_DAYS = 7


def today() -> date:
    """Today in Africa/Nairobi."""
    return datetime.now(ZoneInfo(settings.BUSINESS_TIME_ZONE)).date()


@dataclass(frozen=True)
class Period:
    start: date
    end: date  # last day of the period
    due_date: date


def _month_start(day: date, months_ahead: int = 0) -> date:
    index = day.year * 12 + day.month - 1 + months_ahead
    return date(index // 12, index % 12 + 1, 1)


def periods_around(
    day: date,
    frequency: str,
    due_day: int,
    *,
    every_days: int = 7,
    start: date | None = None,
) -> list[Period]:
    """The period containing ``day`` and the next one (for every N days, none before ``start``)."""
    if frequency == "days":
        if start is None:
            return []
        index = (day - start).days // every_days
        starts = [start + timedelta(days=every_days * k) for k in (index, index + 1) if k >= 0]
        return [Period(s, s + timedelta(days=every_days - 1), s) for s in starts]
    if frequency == "weekly":
        start = day - timedelta(days=day.weekday())
        starts = [start, start + timedelta(days=7)]
        return [Period(s, s + timedelta(days=6), s + timedelta(days=due_day)) for s in starts]
    starts = [_month_start(day), _month_start(day, 1)]
    return [
        Period(s, _month_start(s, 1) - timedelta(days=1), s.replace(day=due_day)) for s in starts
    ]


@dataclass(frozen=True)
class Generated:
    cycles: int
    obligations: int


def ensure_cycles(chama_id: uuid.UUID, on: date | None = None) -> Generated:
    """Create the cycles due within ``CYCLE_LEAD_DAYS`` of ``on`` (Nairobi today by default)
    and the missing obligations of every open cycle. Runs in the chama's context."""
    on = on or today()
    rules = rules_for_chama(chama_id)
    amount = int(rules["contribution_amount_minor"])
    cycles = obligations = 0
    frequency = rules["contribution_frequency"]
    lead = min(CYCLE_LEAD_DAYS, rules["cycle_days"]) if frequency == "days" else CYCLE_LEAD_DAYS
    with transaction.atomic():
        if amount > 0:
            last_end = Cycle.objects.aggregate(last=Max("period_end"))["last"]
            for period in periods_around(
                on,
                frequency,
                rules["due_day"],
                every_days=rules["cycle_days"],
                start=rules["cycle_start_date"],
            ):
                if last_end is not None and period.start <= last_end:
                    continue  # exists already, or overlaps a cycle of the previous schedule
                if period.due_date - timedelta(days=lead) > on:
                    continue  # not yet
                if period.due_date + timedelta(days=rules["grace_days"]) < on:
                    continue  # already over (a chama that starts mid-period is not fined)
                cycle, created = Cycle.objects.get_or_create(
                    chama_id=chama_id,
                    period_start=period.start,
                    defaults={
                        "frequency": frequency,
                        "period_end": period.end,
                        "due_date": period.due_date,
                        "grace_until": period.due_date + timedelta(days=rules["grace_days"]),
                        "amount_minor": amount,
                    },
                )
                if created:
                    from apps.notifications.services import publish_feed_event

                    publish_feed_event(
                        chama_id,
                        "cycle_opened",
                        {
                            "cycle_id": str(cycle.id),
                            "due_date": cycle.due_date.isoformat(),
                            "amount_minor": cycle.amount_minor,
                        },
                        key=f"cycle:{cycle.id}:opened",
                    )
                cycles += created
        members = active_member_join_dates()
        for cycle in Cycle.objects.filter(status="open", grace_until__gte=on):
            obligations += _add_obligations(chama_id, cycle, members)
    return Generated(cycles, obligations)


def add_joining_obligations(
    chama_id: uuid.UUID, member_id: uuid.UUID, on: date | None = None
) -> int:
    """For a member who just joined: their joining cycle's obligation (even when that cycle's
    grace has ended) and the obligations of the other cycles still open for payment. Runs in the
    chama's context, in the caller's transaction. Returns how many obligations it created."""
    on = on or today()
    joined = active_member_join_dates()
    if member_id not in joined:
        return 0
    member = {member_id: joined[member_id]}
    reachable = Q(grace_until__gte=on)
    if joined[member_id] is not None:
        reachable |= Q(period_start__lte=joined[member_id], period_end__gte=joined[member_id])
    created = 0
    with transaction.atomic():
        for cycle in Cycle.objects.filter(reachable, status="open"):
            created += _add_obligations(chama_id, cycle, member)
    return created


def _add_obligations(
    chama_id: uuid.UUID, cycle: Cycle, members: dict[uuid.UUID, date | None]
) -> int:
    """The missing contribution obligations of ``cycle`` for ``members`` (member -> join date).
    A member who joined inside the cycle's period gets it as their joining cycle."""
    have = set(
        Obligation.objects.filter(
            cycle_id=cycle.id, kind=ObligationKind.CONTRIBUTION, member_id__in=list(members)
        ).values_list("member_id", flat=True)
    )
    new = []
    for member, joined_on in members.items():
        if member in have:
            continue
        joining = joined_on is not None and cycle.period_start <= joined_on <= cycle.period_end
        new.append(
            Obligation(
                chama_id=chama_id,
                member_id=member,
                kind=ObligationKind.CONTRIBUTION,
                cycle_id=cycle.id,
                due_date=cycle.due_date,
                grace_until=max(cycle.grace_until, cycle.period_end)
                if joining
                else cycle.grace_until,
                joining=joining,
                amount_minor=cycle.amount_minor,
            )
        )
    Obligation.objects.bulk_create(new, ignore_conflicts=True)
    return len(new)
