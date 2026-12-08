"""Loan schedule maths (internal to ``lending``).

Pure functions: no database, no clock. The same terms always give the same schedule, so a
schedule built inside the disbursement transaction can be rebuilt and compared at any time.

Rules:
- Money is integer minor units. Rates are per month in basis points (150 = 1.5% a month).
- One rounding rule: ``Decimal`` maths, rounded half up to a whole minor unit, at the point a
  money amount is produced. Rounding remainders are posted on the LAST installment, never
  dropped, so the principal parts always sum to the principal.
- Reducing balance: equal installments; each period's interest is the principal outstanding at
  the start of the period times the period rate.
- Flat: interest on the original principal for the whole term, rounded once, spread evenly.
- Due dates are monthly from the disbursement date (a Nairobi business date), clamped to the end
  of shorter months without drifting (31 Jan -> 28 Feb -> 31 Mar).
"""

from __future__ import annotations

import calendar
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import date
from decimal import ROUND_HALF_UP, Decimal, localcontext

METHODS = ("reducing", "flat")
MAX_RATE_BP = 10_000
_BP = Decimal(10_000)


@dataclass(frozen=True)
class Installment:
    seq: int
    due_date: date
    principal_minor: int
    interest_minor: int

    @property
    def total_minor(self) -> int:
        return self.principal_minor + self.interest_minor


def _round(value: Decimal) -> int:
    return int(value.quantize(Decimal(1), rounding=ROUND_HALF_UP))


def _add_months(start: date, months: int) -> date:
    month_index = start.month - 1 + months
    year = start.year + month_index // 12
    month = month_index % 12 + 1
    day = min(start.day, calendar.monthrange(year, month)[1])
    return date(year, month, day)


def due_dates(disbursed_on: date, count: int) -> list[date]:
    """Monthly due dates after ``disbursed_on``, each counted from the original day."""
    if count < 1:
        raise ValueError("count must be at least 1")
    return [_add_months(disbursed_on, k) for k in range(1, count + 1)]


def _check(principal_minor: int, rate_bp: int, method: str) -> None:
    if principal_minor <= 0:
        raise ValueError("principal must be positive")
    if not 0 <= rate_bp <= MAX_RATE_BP:
        raise ValueError("rate must be 0 to 10000 basis points")
    if method not in METHODS:
        raise ValueError(f"unknown interest method {method!r}")


def _reducing(principal_minor: int, rate_bp: int, dates: Sequence[date]) -> tuple[Installment, ...]:
    count = len(dates)
    with localcontext() as ctx:
        ctx.prec = 50
        rate = Decimal(rate_bp) / _BP
        if rate_bp == 0:
            payment = principal_minor // count
        else:
            factor = (1 + rate) ** -count
            payment = _round(Decimal(principal_minor) * rate / (1 - factor))
        items = []
        balance = principal_minor
        for seq, due in enumerate(dates, start=1):
            interest = _round(Decimal(balance) * rate)
            # The last installment takes whatever is left, so rounding is never dropped.
            principal = balance if seq == count else min(max(payment - interest, 0), balance)
            items.append(Installment(seq, due, principal, interest))
            balance -= principal
    return tuple(items)


def _flat(principal_minor: int, rate_bp: int, dates: Sequence[date]) -> tuple[Installment, ...]:
    count = len(dates)
    with localcontext() as ctx:
        ctx.prec = 50
        total_interest = _round(Decimal(principal_minor) * Decimal(rate_bp) / _BP * count)
    principal_each, interest_each = principal_minor // count, total_interest // count
    items = []
    for seq, due in enumerate(dates, start=1):
        if seq == count:
            principal = principal_minor - principal_each * (count - 1)
            interest = total_interest - interest_each * (count - 1)
        else:
            principal, interest = principal_each, interest_each
        items.append(Installment(seq, due, principal, interest))
    return tuple(items)


def _build(
    principal_minor: int, rate_bp: int, method: str, dates: Sequence[date]
) -> tuple[Installment, ...]:
    _check(principal_minor, rate_bp, method)
    if not dates:
        raise ValueError("a schedule needs at least one due date")
    if method == "reducing":
        return _reducing(principal_minor, rate_bp, dates)
    return _flat(principal_minor, rate_bp, dates)


def schedule(
    *, principal_minor: int, rate_bp: int, term_months: int, method: str, disbursed_on: date
) -> tuple[Installment, ...]:
    """The repayment schedule of a newly disbursed loan."""
    if term_months < 1:
        raise ValueError("term must be at least one month")
    return _build(principal_minor, rate_bp, method, due_dates(disbursed_on, term_months))


def reschedule(
    *, balance_minor: int, rate_bp: int, method: str, due_dates: Sequence[date]
) -> tuple[Installment, ...]:
    """A new schedule version after a partial prepayment: the remaining balance spread over the
    SAME remaining due dates (decision D-M3-15). ``seq`` restarts at 1 within the version."""
    return _build(balance_minor, rate_bp, method, due_dates)


def accrued_interest(
    *, balance_minor: int, rate_bp: int, period_start: date, period_end: date, on: date
) -> int:
    """Interest accrued on ``balance_minor`` from ``period_start`` to ``on``, prorated by days
    within the period (used for an early payoff, decision D-M3-08)."""
    if not period_start <= on <= period_end or period_start >= period_end:
        raise ValueError("the payoff date must fall inside the period")
    if balance_minor < 0 or not 0 <= rate_bp <= MAX_RATE_BP:
        raise ValueError("invalid balance or rate")
    elapsed = (on - period_start).days
    length = (period_end - period_start).days
    with localcontext() as ctx:
        ctx.prec = 50
        return _round(Decimal(balance_minor) * Decimal(rate_bp) / _BP * elapsed / length)
