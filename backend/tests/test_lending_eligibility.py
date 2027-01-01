"""Loan eligibility (T-ELG): the server's rule engine over savings, loans, pledges and cash."""

import uuid
from dataclasses import replace
from datetime import date, timedelta
from decimal import Decimal

import pytest
from django.utils import timezone

from apps.contributions.models import Cycle, Obligation
from apps.ledger.services import LedgerAccount, Line, TransactionKind, post
from apps.lending.eligibility import Facts, assess, facts_for, free_savings_minor
from apps.lending.models import GuarantorPledge
from apps.lending.states import Actor, LoanState
from apps.lending.transitions import transition
from tests.lending_world import LendingWorld

ON = date(2026, 12, 8)
BASE = Facts(
    savings_minor=100_000,
    pledged_for_others_minor=0,
    owed_principal_minor=0,
    applied_principal_minor=0,
    applied_own_cover_minor=0,
    open_loans=0,
    arrears_minor=0,
    late_installments=0,
    cash_minor=1_000_000,
    approved_undisbursed_minor=0,
    multiplier=Decimal("3.0"),
    max_active_loans=1,
    max_term_months=12,
    block_if_arrears=True,
    reserve_type="percent",
    reserve_rate_bp=1000,
    reserve_fixed_minor=0,
    rate_bp=150,
    interest_method="reducing",
)


# T-ELG-01: limit = multiplier x savings; own savings cover first, guarantors the rest.
def test_limit_and_cover():
    e = assess(BASE, on=ON, amount_minor=250_000, term_months=6)
    assert (e.limit_minor, e.max_minor, e.reasons) == (300_000, 300_000, ())
    assert (e.own_cover_minor, e.needs_guarantee_minor) == (100_000, 150_000)
    small = assess(BASE, on=ON, amount_minor=60_000, term_months=6)
    assert (small.own_cover_minor, small.needs_guarantee_minor) == (60_000, 0)
    over = assess(BASE, on=ON, amount_minor=300_001, term_months=6)
    assert over.reasons == ("above_limit",)
    assert over.max_minor == 300_000  # the request is too big, not the member blocked


def test_fractional_multiplier_rounds_down():
    e = assess(replace(BASE, multiplier=Decimal("2.5"), savings_minor=33_333), on=ON)
    assert e.limit_minor == 83_332  # 83,332.5 rounded down: never lend above the rule


# T-ELG-02: the cap counts everything already owed or applied for (D-M3-05).
def test_cap_counts_owed_and_applied_principal():
    f = replace(BASE, owed_principal_minor=120_000, applied_principal_minor=50_000, open_loans=0)
    assert assess(f, on=ON).limit_minor == 130_000
    full = replace(BASE, owed_principal_minor=300_000)
    assert assess(full, on=ON).reasons == ("no_limit",)


# T-ELG-03: locked savings (D-M3-02/03).
def test_free_savings_subtract_pledges_and_own_lock():
    f = replace(BASE, pledged_for_others_minor=30_000, owed_principal_minor=50_000)
    assert free_savings_minor(f) == 20_000
    e = assess(f, on=ON, amount_minor=100_000, term_months=3)
    assert (e.locked_minor, e.own_cover_minor, e.needs_guarantee_minor) == (80_000, 20_000, 80_000)
    # Owing more than one's savings locks all of them, never below zero.
    assert free_savings_minor(replace(BASE, owed_principal_minor=500_000)) == 0


# T-ELG-04: liquidity = cash - reserve - approved but undisbursed (D-M3-06).
@pytest.mark.parametrize(
    ("changes", "available"),
    [
        ({}, 900_000),  # 10% of 1,000,000 kept back
        ({"reserve_rate_bp": 0}, 1_000_000),
        ({"reserve_type": "fixed", "reserve_fixed_minor": 250_000}, 750_000),
        ({"approved_undisbursed_minor": 850_000}, 50_000),
        ({"cash_minor": 0}, 0),
        ({"cash_minor": -5}, 0),
        ({"cash_minor": 333_335}, 300_001),  # reserve 33,333.5 rounds half up to 33,334
    ],
)
def test_available_to_lend(changes, available):
    assert assess(replace(BASE, **changes), on=ON).available_to_lend_minor == available


def test_liquidity_limits_the_max_and_the_request():
    f = replace(BASE, approved_undisbursed_minor=850_000)
    e = assess(f, on=ON, amount_minor=60_000, term_months=6)
    assert (e.max_minor, e.reasons) == (50_000, ("insufficient_liquidity",))
    dry = assess(replace(BASE, cash_minor=0), on=ON)
    assert (dry.max_minor, dry.reasons) == (0, ("insufficient_liquidity",))


# T-ELG-05: arrears, late installments and the active-loan limit block, no override (D-M3-07).
@pytest.mark.parametrize(
    ("changes", "reason"),
    [
        ({"arrears_minor": 1}, "arrears"),
        ({"late_installments": 1, "open_loans": 0}, "late_installment"),
        ({"open_loans": 1}, "max_active_loans"),
    ],
)
def test_blocking_reasons(changes, reason):
    e = assess(replace(BASE, **changes), on=ON, amount_minor=50_000, term_months=6)
    assert reason in e.reasons
    assert e.max_minor == 0


def test_arrears_do_not_block_when_the_chama_turns_the_rule_off():
    f = replace(BASE, arrears_minor=5_000, block_if_arrears=False)
    assert assess(f, on=ON).reasons == ()
    # A late installment blocks regardless of the rule (D-M3-28).
    late = replace(f, late_installments=1)
    assert assess(late, on=ON).reasons == ("late_installment",)


def test_more_active_loans_when_the_rule_allows():
    assert assess(replace(BASE, open_loans=1, max_active_loans=2), on=ON).reasons == ()


def test_term_and_amount_validation_and_the_quote():
    assert "term_out_of_range" in assess(BASE, on=ON, amount_minor=1, term_months=13).reasons
    assert "term_out_of_range" in assess(BASE, on=ON, amount_minor=1, term_months=0).reasons
    assert "invalid_amount" in assess(BASE, on=ON, amount_minor=0, term_months=3).reasons
    quote = assess(
        replace(BASE, savings_minor=400_000), on=ON, amount_minor=1_000_000, term_months=6
    ).quote
    assert quote is not None
    # The golden reducing-balance example (tests/test_lending_amortization.py).
    assert (quote.first_installment_minor, quote.total_interest_minor) == (175_525, 53_151)
    assert quote.total_repayable_minor == 1_053_151
    assert assess(BASE, on=ON).quote is None


def test_no_savings_means_no_limit():
    e = assess(replace(BASE, savings_minor=0), on=ON, amount_minor=1_000, term_months=1)
    assert e.limit_minor == 0
    assert "no_limit" in e.reasons


# T-ELG-06: the facts come from the ledger, loans, pledges and contributions.
@pytest.fixture
def w(db) -> LendingWorld:
    return LendingWorld()


def _save(w: LendingWorld, member: uuid.UUID, amount: int, key: str) -> None:
    post(
        w.chama.id,
        TransactionKind.RECEIPT,
        key,
        [
            Line(LedgerAccount.CASH_MPESA, amount),
            Line(LedgerAccount.MEMBER_SAVINGS, -amount, member),
        ],
        member_id=member,
    )


def test_facts_from_the_database(w):
    with w.ctx():
        _save(w, w.alice, 200_000, "s1")
        _save(w, w.bob, 800_000, "s2")
        f = facts_for(w.alice, ON)
        assert (f.savings_minor, f.cash_minor, f.open_loans) == (200_000, 1_000_000, 0)
        assert f.multiplier == Decimal("3.0")

        # Alice applies; her own cover locks her savings and the application counts.
        loan = w.loan(w.alice, principal_minor=300_000, own_cover_minor=200_000)
        GuarantorPledge.objects.create(
            chama=w.chama,
            loan_id=loan.id,
            borrower_member_id=w.alice,
            guarantor_member_id=w.bob,
            requested_minor=100_000,
            pledged_minor=100_000,
            status="pledged",
            expires_at=timezone.now() + timedelta(days=7),
        )
        alice = facts_for(w.alice, ON)
        assert (alice.applied_principal_minor, alice.applied_own_cover_minor) == (300_000, 200_000)
        assert alice.open_loans == 1
        assert free_savings_minor(alice) == 0
        bob = facts_for(w.bob, ON)
        assert bob.pledged_for_others_minor == 100_000
        assert free_savings_minor(bob) == 700_000
        # Re-checking the loan itself leaves it out.
        again = facts_for(w.alice, ON, exclude_loan_id=loan.id)
        assert (again.applied_principal_minor, again.open_loans) == (0, 0)

        # Chair-approved loans hold back cash for everyone.
        transition(loan.id, LoanState.GUARANTORS_APPROVED, actor=Actor.SYSTEM)
        transition(
            loan.id, LoanState.TREASURER_REVIEW, actor=Actor.TREASURER_STEP, member_id=w.treasurer
        )
        transition(loan.id, LoanState.CHAIR_APPROVED, actor=Actor.CHAIR_STEP, member_id=w.chair)
        assert facts_for(w.bob, ON).approved_undisbursed_minor == 300_000
        assert facts_for(w.alice, ON, exclude_loan_id=loan.id).approved_undisbursed_minor == 0


def test_arrears_come_from_contributions(w):
    with w.ctx():
        cycle = Cycle.objects.create(
            chama=w.chama,
            frequency="monthly",
            period_start=date(2026, 11, 1),
            period_end=date(2026, 11, 30),
            due_date=date(2026, 11, 5),
            grace_until=date(2026, 11, 8),
            amount_minor=100_000,
        )
        Obligation.objects.create(
            chama=w.chama,
            member_id=w.carol,
            kind="contribution",
            cycle_id=cycle.id,
            due_date=cycle.due_date,
            grace_until=cycle.grace_until,
            amount_minor=100_000,
            paid_minor=40_000,
        )
        assert facts_for(w.carol, date(2026, 11, 8)).arrears_minor == 0  # still in grace
        assert facts_for(w.carol, date(2026, 11, 9)).arrears_minor == 60_000
