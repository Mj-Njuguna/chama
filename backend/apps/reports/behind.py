"""Members behind on any cycle (officials): late contributions, open fines and late loan
installments, one row per member. The Home "members behind" count is the length of this list,
so the count and the list always agree."""

import uuid
from dataclasses import dataclass
from datetime import date
from zoneinfo import ZoneInfo

from django.conf import settings
from django.utils import timezone

from apps.contributions.services import late_contributions_by_member
from apps.lending.services import late_installments_by_member
from apps.organizations.services import member_names


@dataclass(frozen=True)
class MemberBehind:
    member_id: uuid.UUID
    name: str
    late_contributions_minor: int
    late_cycles: int
    open_fines_minor: int
    late_installments_minor: int
    total_minor: int
    oldest_due_date: date
    days_late: int


def today() -> date:
    return timezone.localtime(timezone.now(), ZoneInfo(settings.BUSINESS_TIME_ZONE)).date()


def members_behind(on: date | None = None) -> list[MemberBehind]:
    """Most owed first, then the longest late, then by name. Runs in the chama context."""
    on = on or today()
    contributions = {r.member_id: r for r in late_contributions_by_member(on)}
    installments = {r.member_id: r for r in late_installments_by_member(on)}
    ids = set(contributions) | set(installments)
    names = member_names(list(ids)) if ids else {}
    rows = []
    for member in ids:
        c, i = contributions.get(member), installments.get(member)
        late = c.late_contributions_minor if c else 0
        fines = c.open_fines_minor if c else 0
        loans = i.late_minor if i else 0
        oldest = min(r.oldest_due_date for r in (c, i) if r is not None)
        rows.append(
            MemberBehind(
                member_id=member,
                name=names.get(member, ""),
                late_contributions_minor=late,
                late_cycles=c.late_cycles if c else 0,
                open_fines_minor=fines,
                late_installments_minor=loans,
                total_minor=late + fines + loans,
                oldest_due_date=oldest,
                days_late=max(0, (on - oldest).days),
            )
        )
    rows.sort(key=lambda r: (-r.total_minor, -r.days_late, r.name.lower(), str(r.member_id)))
    return rows
