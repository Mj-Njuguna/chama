"""Loan schedule maths (T-AMO). Money is integer minor units; one rounding rule, half up.

Rates are per month in basis points (150 = 1.5% a month), as in the chama constitution.
"""

from datetime import date

import pytest

from apps.lending.amortization import (
    Installment,
    accrued_interest,
    due_dates,
    reschedule,
    schedule,
)

KES_10K = 1_000_000  # KES 10,000.00 in minor units


def _rows(items: tuple[Installment, ...]) -> list[tuple[int, int]]:
    return [(i.principal_minor, i.interest_minor) for i in items]


# T-AMO-01: reducing balance matches a hand-checked schedule.
def test_reducing_balance_schedule_matches_the_worked_example() -> None:
    items = schedule(
        principal_minor=KES_10K,
        rate_bp=150,
        term_months=6,
        method="reducing",
        disbursed_on=date(2026, 1, 15),
    )
    # Equal installments of 175,525; interest on the balance at the start of each month.
    assert _rows(items) == [
        (160_525, 15_000),
        (162_933, 12_592),
        (165_377, 10_148),
        (167_858, 7_667),
        (170_375, 5_150),
        (172_932, 2_594),  # rounding remainder lands on the last installment
    ]
    assert [i.total_minor for i in items] == [175_525] * 5 + [175_526]
    assert [i.seq for i in items] == [1, 2, 3, 4, 5, 6]


# T-AMO-02: flat interest is charged on the original principal and spread evenly.
def test_flat_schedule_spreads_principal_and_interest_with_remainders_last() -> None:
    items = schedule(
        principal_minor=KES_10K,
        rate_bp=150,
        term_months=6,
        method="flat",
        disbursed_on=date(2026, 1, 15),
    )
    assert _rows(items) == [(166_666, 15_000)] * 5 + [(166_670, 15_000)]


def test_flat_interest_is_rounded_once_and_the_remainder_goes_last() -> None:
    # 100,001 x 1% x 3 = 3,000.03 -> 3,000 total interest; 1,000 each.
    items = schedule(
        principal_minor=100_001,
        rate_bp=100,
        term_months=3,
        method="flat",
        disbursed_on=date(2026, 1, 1),
    )
    assert _rows(items) == [(33_333, 1_000), (33_333, 1_000), (33_335, 1_000)]

    # 100,000 x 0.7% x 3 = 2,100 total -> 700 each, nothing left over; 7 months: 4,900 / 7.
    items = schedule(
        principal_minor=100_000,
        rate_bp=70,
        term_months=7,
        method="flat",
        disbursed_on=date(2026, 1, 1),
    )
    assert sum(i.interest_minor for i in items) == 4_900
    assert sum(i.principal_minor for i in items) == 100_000


# T-AMO-03: for any terms, installments sum to principal plus interest, no part is negative,
# and the interest of each reducing installment is the rounded interest on its opening balance.
@pytest.mark.parametrize("method", ["reducing", "flat"])
@pytest.mark.parametrize("rate_bp", [0, 1, 50, 125, 150, 333, 1000, 10000])
@pytest.mark.parametrize("term_months", [1, 2, 3, 7, 12, 25, 60])
@pytest.mark.parametrize("principal_minor", [1, 7, 99, 100_000, 1_234_567, 50_000_000])
def test_installments_always_sum_to_principal_plus_interest(
    method: str, rate_bp: int, term_months: int, principal_minor: int
) -> None:
    items = schedule(
        principal_minor=principal_minor,
        rate_bp=rate_bp,
        term_months=term_months,
        method=method,
        disbursed_on=date(2026, 3, 31),
    )
    assert len(items) == term_months
    assert all(i.principal_minor >= 0 and i.interest_minor >= 0 for i in items)
    assert sum(i.principal_minor for i in items) == principal_minor
    total_interest = sum(i.interest_minor for i in items)
    assert sum(i.total_minor for i in items) == principal_minor + total_interest
    if rate_bp == 0:
        assert total_interest == 0
    if method == "reducing":
        balance = principal_minor
        for item in items:
            # half-up rounding of balance x rate, in integers
            assert item.interest_minor == (balance * rate_bp * 2 + 10_000) // 20_000
            balance -= item.principal_minor
        assert balance == 0


def test_zero_rate_reducing_is_principal_only_with_the_remainder_last() -> None:
    items = schedule(
        principal_minor=100,
        rate_bp=0,
        term_months=3,
        method="reducing",
        disbursed_on=date(2026, 1, 1),
    )
    assert _rows(items) == [(33, 0), (33, 0), (34, 0)]


# T-AMO-04: monthly due dates from the disbursement date, clamped to month end, never drifting.
def test_due_dates_clamp_to_month_end_without_drifting() -> None:
    assert due_dates(date(2026, 1, 31), 4) == [
        date(2026, 2, 28),
        date(2026, 3, 31),
        date(2026, 4, 30),
        date(2026, 5, 31),
    ]


# T-AMO-05: leap years and the year boundary.
def test_due_dates_handle_leap_years_and_new_year() -> None:
    assert due_dates(date(2027, 12, 30), 3) == [
        date(2028, 1, 30),
        date(2028, 2, 29),
        date(2028, 3, 30),
    ]
    assert due_dates(date(2026, 11, 29), 3) == [
        date(2026, 12, 29),
        date(2027, 1, 29),
        date(2027, 2, 28),
    ]


def test_schedule_uses_the_due_dates() -> None:
    items = schedule(
        principal_minor=KES_10K,
        rate_bp=150,
        term_months=3,
        method="reducing",
        disbursed_on=date(2026, 1, 31),
    )
    assert [i.due_date for i in items] == [date(2026, 2, 28), date(2026, 3, 31), date(2026, 4, 30)]


# T-AMO-06: interest accrued to a payoff date is prorated by days within the current period.
def test_accrued_interest_is_prorated_by_days_in_the_period() -> None:
    # 839,475 x 1.5% x 14/28 = 6,296.06 -> 6,296
    assert (
        accrued_interest(
            balance_minor=839_475,
            rate_bp=150,
            period_start=date(2026, 2, 15),
            period_end=date(2026, 3, 15),
            on=date(2026, 3, 1),
        )
        == 6_296
    )


def test_accrued_interest_is_zero_at_period_start_and_full_at_period_end() -> None:
    def accrued(on: date) -> int:
        return accrued_interest(
            balance_minor=839_475,
            rate_bp=150,
            period_start=date(2026, 2, 15),
            period_end=date(2026, 3, 15),
            on=on,
        )

    assert accrued(date(2026, 2, 15)) == 0
    assert accrued(date(2026, 3, 15)) == 12_592  # same as a full month


def test_accrued_interest_refuses_dates_outside_the_period() -> None:
    with pytest.raises(ValueError):
        accrued_interest(
            balance_minor=1_000,
            rate_bp=150,
            period_start=date(2026, 2, 15),
            period_end=date(2026, 3, 15),
            on=date(2026, 3, 16),
        )


# T-AMO-07: a partial prepayment re-spreads the new balance over the SAME remaining due dates.
def test_reschedule_keeps_the_remaining_due_dates() -> None:
    remaining = [date(2026, 4, 15), date(2026, 5, 15), date(2026, 6, 15), date(2026, 7, 15)]
    items = reschedule(balance_minor=500_000, rate_bp=150, method="reducing", due_dates=remaining)
    assert [i.due_date for i in items] == remaining
    assert [i.seq for i in items] == [1, 2, 3, 4]
    assert sum(i.principal_minor for i in items) == 500_000
    assert items[0].interest_minor == 7_500  # 500,000 x 1.5%


# T-AMO-08: the function is deterministic and refuses bad input.
def test_schedule_is_deterministic() -> None:
    def build() -> tuple[Installment, ...]:
        return schedule(
            principal_minor=1_234_567,
            rate_bp=333,
            term_months=11,
            method="reducing",
            disbursed_on=date(2026, 8, 31),
        )

    assert build() == build()


@pytest.mark.parametrize(
    "kwargs",
    [
        {"principal_minor": 0},
        {"principal_minor": -5},
        {"term_months": 0},
        {"rate_bp": -1},
        {"rate_bp": 10_001},
        {"method": "compound"},
    ],
)
def test_schedule_rejects_invalid_terms(kwargs: dict[str, object]) -> None:
    base: dict[str, object] = {
        "principal_minor": KES_10K,
        "rate_bp": 150,
        "term_months": 6,
        "method": "reducing",
        "disbursed_on": date(2026, 1, 15),
    }
    with pytest.raises(ValueError):
        schedule(**{**base, **kwargs})  # type: ignore[arg-type]


def test_reschedule_needs_at_least_one_due_date() -> None:
    with pytest.raises(ValueError):
        reschedule(balance_minor=1_000, rate_bp=150, method="reducing", due_dates=[])
