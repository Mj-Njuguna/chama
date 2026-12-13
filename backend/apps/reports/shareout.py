"""Year-end shareout PREVIEW (W4.3, D-M4-04..07; all rules to confirm with a pilot treasurer).

Read-only: nothing is posted or closed here (posting: ``apps.reports.shareout_post``).

For a period ``[start, end]`` (Africa/Nairobi dates):

1. Profit = interest RECEIVED + fines RECEIVED - expenses posted in the period (owner,
   2026-12-13: interest or fines charged but unpaid are not distributable). "Received" is what
   settlement postings (payments, repayments, shareout deductions) took off the receivable in the
   period (``ledger.settled_minor``); charges, waivers and opening balances are not money.
   Write-offs are not recorded anywhere yet, so they count as 0. The charged figures are shown
   too.
2. Reserve = ``reserve_percent`` of a positive profit, rounded down.
3. The rest is split pro-rata by **time-weighted savings**: each member's weight is the sum of
   their closing savings balance on every day of the period. Shares are rounded down with exact
   integer arithmetic; the rounding remainder goes to the reserve (nothing is dropped).
4. A member's payout = savings at close + profit share - deductions (loan principal, loan
   interest and fines still owed at close). A payout is never below 0: whatever the deductions
   leave uncovered stays a receivable.
5. Profit of 0 or less: no profit shares. How to share a loss is not decided; the preview reports
   it (``loss_minor``) for the owner and the pilot treasurer.

Everything is integer KES minor units. Balances "at close" are the entries posted before the
first instant of the day after ``end`` (Nairobi).
"""

import uuid
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from django.conf import settings

from apps.contributions.services import cycles_not_closed
from apps.ledger.services import (
    LedgerAccount,
    MemberMovement,
    account_movement,
    balances_by_member,
    member_movements,
    settled_minor,
)
from apps.organizations.services import member_names

# A financial year, with room for one that was moved by a few weeks.
MAX_PERIOD_DAYS = 400


@dataclass(frozen=True)
class MemberShare:
    member_id: uuid.UUID
    name: str
    savings_minor: int  # at close
    average_savings_minor: int  # time-weighted, rounded down (shown; the weight is exact)
    profit_share_minor: int
    loan_principal_minor: int  # still owed at close
    loan_interest_minor: int
    fines_minor: int
    payout_minor: int  # never below 0
    uncovered_minor: int  # deductions the payout could not cover; they stay receivables


@dataclass(frozen=True)
class ShareoutPreview:
    start: date
    end: date
    days: int
    reserve_percent: int
    interest_income_minor: int  # charged in the period
    fine_income_minor: int  # charged in the period
    interest_received_minor: int  # counts as profit
    fines_received_minor: int  # counts as profit
    expenses_minor: int
    write_offs_minor: int
    profit_minor: int  # may be negative
    loss_minor: int  # -profit when profit < 0, else 0
    reserve_minor: int  # percentage of profit + the rounding remainder
    rounding_remainder_minor: int
    distributed_profit_minor: int
    total_savings_minor: int
    total_payout_minor: int
    total_uncovered_minor: int
    cash_minor: int  # the chama's cash accounts at close
    open_cycles: list[date] = field(default_factory=list)
    members: list[MemberShare] = field(default_factory=list)


def _start_of(day: date) -> datetime:
    """The first instant of a Nairobi calendar day."""
    return datetime.combine(day, time.min, tzinfo=ZoneInfo(settings.BUSINESS_TIME_ZONE))


def _nairobi_date(at: datetime) -> date:
    return at.astimezone(ZoneInfo(settings.BUSINESS_TIME_ZONE)).date()


def savings_weights(
    movements: list[MemberMovement], start: date, end: date
) -> dict[uuid.UUID, int]:
    """Sum over each day of ``[start, end]`` of the member's closing savings that day.

    ``movements`` are ``member_savings`` entries (credits negative) posted before the end of
    ``end``; savings = -balance, and a negative savings day counts as 0."""
    days = (end - start).days + 1
    opening: dict[uuid.UUID, int] = defaultdict(int)
    by_day: dict[uuid.UUID, dict[int, int]] = defaultdict(lambda: defaultdict(int))
    for m in movements:
        index = (_nairobi_date(m.at) - start).days
        if index < 0:
            opening[m.member_id] -= m.amount_minor
        elif index < days:
            by_day[m.member_id][index] -= m.amount_minor
    weights: dict[uuid.UUID, int] = {}
    for member in set(opening) | set(by_day):
        balance, weight, changes = opening[member], 0, by_day[member]
        for index in range(days):
            balance += changes.get(index, 0)
            weight += max(balance, 0)
        weights[member] = weight
    return weights


def split_profit(
    distributable: int, weights: dict[uuid.UUID, int]
) -> tuple[dict[uuid.UUID, int], int]:
    """Pro-rata shares rounded down, and the remainder. Exact integer arithmetic."""
    total = sum(weights.values())
    if distributable <= 0 or total <= 0:
        return {member: 0 for member in weights}, max(distributable, 0)
    shares = {member: distributable * weight // total for member, weight in weights.items()}
    return shares, distributable - sum(shares.values())


def preview(start: date, end: date, reserve_percent: int = 0) -> ShareoutPreview:
    """The shareout for ``[start, end]`` in the current chama. Validated by the caller."""
    since, close = _start_of(start), _start_of(end + timedelta(days=1))
    days = (end - start).days + 1

    interest_income = -account_movement(LedgerAccount.INTEREST_INCOME, since, close)
    fine_income = -account_movement(LedgerAccount.FINE_INCOME, since, close)
    interest_received = settled_minor(LedgerAccount.INTEREST_RECEIVABLE, since, close)
    fines_received = settled_minor(LedgerAccount.FINES_RECEIVABLE, since, close)
    expenses = account_movement(LedgerAccount.EXPENSES, since, close)
    write_offs = 0  # not recorded anywhere yet (an explicit official action, D-M4-07)
    profit = interest_received + fines_received - expenses - write_offs

    reserve = profit * reserve_percent // 100 if profit > 0 else 0
    weights = savings_weights(member_movements(LedgerAccount.MEMBER_SAVINGS, close), start, end)
    shares, remainder = split_profit(max(profit - reserve, 0), weights)

    savings = {
        m: -b for m, b in balances_by_member(LedgerAccount.MEMBER_SAVINGS, before=close).items()
    }
    principal = balances_by_member(LedgerAccount.LOANS_RECEIVABLE, before=close)
    interest = balances_by_member(LedgerAccount.INTEREST_RECEIVABLE, before=close)
    fines = balances_by_member(LedgerAccount.FINES_RECEIVABLE, before=close)
    cash = sum(
        account_movement(account, None, close)
        for account in (
            LedgerAccount.CASH_MPESA,
            LedgerAccount.CASH_BANK,
            LedgerAccount.CASH_ON_HAND,
        )
    )

    member_ids = sorted(
        {m for m, v in savings.items() if v}
        | {m for m, w in weights.items() if w}
        | {m for book in (principal, interest, fines) for m, v in book.items() if v},
        key=str,
    )
    names = member_names(member_ids) if member_ids else {}
    rows = []
    for m in member_ids:
        owed = max(principal.get(m, 0), 0) + max(interest.get(m, 0), 0) + max(fines.get(m, 0), 0)
        gross = savings.get(m, 0) + shares.get(m, 0)
        rows.append(
            MemberShare(
                member_id=m,
                name=names.get(m, ""),
                savings_minor=savings.get(m, 0),
                average_savings_minor=weights.get(m, 0) // days,
                profit_share_minor=shares.get(m, 0),
                loan_principal_minor=max(principal.get(m, 0), 0),
                loan_interest_minor=max(interest.get(m, 0), 0),
                fines_minor=max(fines.get(m, 0), 0),
                payout_minor=max(gross - owed, 0),
                uncovered_minor=max(owed - gross, 0),
            )
        )
    rows.sort(key=lambda r: (r.name.lower(), str(r.member_id)))
    distributed = sum(r.profit_share_minor for r in rows)
    return ShareoutPreview(
        start=start,
        end=end,
        days=days,
        reserve_percent=reserve_percent,
        interest_income_minor=interest_income,
        fine_income_minor=fine_income,
        interest_received_minor=interest_received,
        fines_received_minor=fines_received,
        expenses_minor=expenses,
        write_offs_minor=write_offs,
        profit_minor=profit,
        loss_minor=max(-profit, 0),
        reserve_minor=reserve + remainder,
        rounding_remainder_minor=remainder,
        distributed_profit_minor=distributed,
        total_savings_minor=sum(r.savings_minor for r in rows),
        total_payout_minor=sum(r.payout_minor for r in rows),
        total_uncovered_minor=sum(r.uncovered_minor for r in rows),
        cash_minor=cash,
        open_cycles=cycles_not_closed(start, end),
        members=rows,
    )
