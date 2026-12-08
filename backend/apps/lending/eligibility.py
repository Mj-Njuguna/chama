"""Loan eligibility (internal to ``lending``). The server decides; the app only displays.

Rules (decisions D-M3-01..07):
- Savings are the member's ``member_savings`` balance. Part of them is locked: what the member
  has pledged for others, and their own savings up to the principal they still owe (own loans
  and open applications). The rest is free.
- Limit: ``multiplier x savings`` minus all principal the member already owes or has applied
  for. ``max_active_loans`` caps how many loans may be open at once.
- The borrower's free savings cover the loan first; guarantors cover only the rest.
- Liquidity: cash minus the lending reserve minus approved loans not yet disbursed.
- Late contributions or fines block when ``block_if_arrears`` is on; a late installment on an
  existing loan always blocks (D-M3-28). Officials cannot override.

``assess`` is pure (``Facts`` in, ``Eligibility`` out); ``facts_for`` reads the database.
"""

import uuid
from dataclasses import dataclass
from datetime import date
from decimal import ROUND_FLOOR, ROUND_HALF_UP, Decimal

from django.db.models import Sum

from apps.contributions.services import arrears
from apps.ledger.services import LedgerAccount, cash_balance, member_balance
from apps.lending.amortization import schedule
from apps.lending.models import (
    GuarantorPledge,
    Installment,
    InstallmentStatus,
    Loan,
    PledgeStatus,
)
from apps.lending.states import TERMINAL, LoanState
from apps.organizations.services import rules_for_chama
from core.tenancy import current_chama_id

# Loans that are open but not yet money owed in the ledger.
UNDISBURSED = (
    LoanState.SUBMITTED,
    LoanState.GUARANTORS_APPROVED,
    LoanState.TREASURER_REVIEW,
    LoanState.CHAIR_APPROVED,
)
OPEN_STATES = tuple(s for s in LoanState if s not in TERMINAL)


@dataclass(frozen=True)
class Facts:
    """Everything eligibility depends on, as plain numbers (minor units)."""

    savings_minor: int
    pledged_for_others_minor: int
    owed_principal_minor: int  # disbursed loans, from the ledger
    applied_principal_minor: int  # own open applications not yet disbursed
    applied_own_cover_minor: int  # the part of those applications the member's savings cover
    open_loans: int
    arrears_minor: int
    late_installments: int
    cash_minor: int
    approved_undisbursed_minor: int  # all members' chair-approved loans
    multiplier: Decimal
    max_active_loans: int
    max_term_months: int
    block_if_arrears: bool
    reserve_type: str
    reserve_rate_bp: int
    reserve_fixed_minor: int
    rate_bp: int
    interest_method: str


@dataclass(frozen=True)
class Quote:
    first_installment_minor: int
    total_interest_minor: int
    total_repayable_minor: int


@dataclass(frozen=True)
class Eligibility:
    max_minor: int  # largest loan possible now; 0 when blocked
    limit_minor: int  # multiplier limit left, before liquidity
    savings_minor: int
    locked_minor: int
    free_savings_minor: int
    available_to_lend_minor: int
    own_cover_minor: int  # for the requested amount
    needs_guarantee_minor: int
    reasons: tuple[str, ...]  # why the request (or any loan) is blocked; empty = eligible
    quote: Quote | None


def _round_half_up(value: Decimal) -> int:
    return int(value.quantize(Decimal(1), rounding=ROUND_HALF_UP))


def reserve_for(*, cash_minor: int, reserve_type: str, rate_bp: int, fixed_minor: int) -> int:
    """Cash the chama never lends (D-M3-06): a fixed amount, or a share rounded half up."""
    if reserve_type == "fixed":
        return fixed_minor
    return _round_half_up(Decimal(max(cash_minor, 0)) * rate_bp / 10000)


def reserve_minor(f: Facts) -> int:
    return reserve_for(
        cash_minor=f.cash_minor,
        reserve_type=f.reserve_type,
        rate_bp=f.reserve_rate_bp,
        fixed_minor=f.reserve_fixed_minor,
    )


def own_lock_minor(f: Facts) -> int:
    """Own savings locked by the member's own debt: up to what they owe and have applied for."""
    return max(0, min(f.savings_minor, f.owed_principal_minor + f.applied_own_cover_minor))


def free_savings_minor(f: Facts) -> int:
    """Savings neither pledged for others nor locked by the member's own loans (D-M3-02)."""
    return max(0, f.savings_minor - f.pledged_for_others_minor - own_lock_minor(f))


# Reasons that block any loan, whatever the amount.
BLOCKING = frozenset({"arrears", "late_installment", "max_active_loans"})


def assess(
    f: Facts,
    *,
    on: date,
    amount_minor: int | None = None,
    term_months: int | None = None,
) -> Eligibility:
    """``on`` is today's Nairobi date (the quote's nominal disbursement date)."""
    reasons: list[str] = []
    if f.arrears_minor > 0 and f.block_if_arrears:
        reasons.append("arrears")
    if f.late_installments > 0:
        reasons.append("late_installment")
    if f.open_loans >= f.max_active_loans:
        reasons.append("max_active_loans")

    cap = int((f.multiplier * f.savings_minor).to_integral_value(rounding=ROUND_FLOOR))
    limit = max(0, cap - f.owed_principal_minor - f.applied_principal_minor)
    available = max(0, f.cash_minor - reserve_minor(f) - f.approved_undisbursed_minor)
    if limit == 0:
        reasons.append("no_limit")
    if available == 0:
        reasons.append("insufficient_liquidity")
    free = free_savings_minor(f)

    own = need = 0
    quote = None
    if amount_minor is not None:
        if amount_minor <= 0:
            reasons.append("invalid_amount")
        else:
            if amount_minor > limit and limit > 0:
                reasons.append("above_limit")
            if amount_minor > available and available > 0:
                reasons.append("insufficient_liquidity")
            own = min(amount_minor, free)
            need = amount_minor - own
    if term_months is not None and not 1 <= term_months <= f.max_term_months:
        reasons.append("term_out_of_range")
    if (
        amount_minor is not None
        and amount_minor > 0
        and term_months is not None
        and 1 <= term_months <= f.max_term_months
    ):
        rows = schedule(
            principal_minor=amount_minor,
            rate_bp=f.rate_bp,
            term_months=term_months,
            method=f.interest_method,
            disbursed_on=on,
        )
        interest = sum(r.interest_minor for r in rows)
        quote = Quote(rows[0].total_minor, interest, amount_minor + interest)

    unique = tuple(dict.fromkeys(reasons))
    return Eligibility(
        max_minor=0 if BLOCKING & set(unique) else min(limit, available),
        limit_minor=limit,
        savings_minor=f.savings_minor,
        locked_minor=max(0, f.savings_minor - free),
        free_savings_minor=free,
        available_to_lend_minor=available,
        own_cover_minor=own,
        needs_guarantee_minor=need,
        reasons=unique,
        quote=quote,
    )


def facts_for(member_id: uuid.UUID, on: date, *, exclude_loan_id: uuid.UUID | None = None) -> Facts:
    """Read the facts for ``member_id`` in the current chama (RLS) and transaction.

    ``exclude_loan_id`` leaves one loan out (re-checking an application against everything
    else at approval and at disbursement, D-M3-04)."""
    chama_id = current_chama_id()
    if chama_id is None:
        raise RuntimeError("eligibility needs a chama context")
    rules = rules_for_chama(chama_id)
    own_open = Loan.objects.filter(member_id=member_id, state__in=OPEN_STATES)
    others = Loan.objects.all()
    if exclude_loan_id is not None:
        own_open = own_open.exclude(id=exclude_loan_id)
        others = others.exclude(id=exclude_loan_id)
    applied = own_open.filter(state__in=UNDISBURSED).aggregate(
        principal=Sum("principal_minor"), cover=Sum("own_cover_minor")
    )
    pledged = GuarantorPledge.objects.filter(
        guarantor_member_id=member_id, status=PledgeStatus.PLEDGED
    ).aggregate(total=Sum("pledged_minor"))["total"]
    late = Installment.objects.filter(
        loan_id__in=own_open.values("id"),
        status=InstallmentStatus.OPEN,
        due_date__lt=on,
    ).count()
    approved = others.filter(state=LoanState.CHAIR_APPROVED).aggregate(
        total=Sum("principal_minor")
    )["total"]
    return Facts(
        savings_minor=-member_balance(LedgerAccount.MEMBER_SAVINGS, member_id),
        pledged_for_others_minor=int(pledged or 0),
        owed_principal_minor=max(0, member_balance(LedgerAccount.LOANS_RECEIVABLE, member_id)),
        applied_principal_minor=int(applied["principal"] or 0),
        applied_own_cover_minor=int(applied["cover"] or 0),
        open_loans=own_open.count(),
        arrears_minor=arrears(member_id, on),
        late_installments=late,
        cash_minor=cash_balance(),
        approved_undisbursed_minor=int(approved or 0),
        multiplier=Decimal(rules["loan_multiplier"]),
        max_active_loans=rules["max_active_loans"],
        max_term_months=rules["max_loan_months"],
        block_if_arrears=rules["block_if_arrears"],
        reserve_type=rules["lending_reserve_type"],
        reserve_rate_bp=rules["lending_reserve_rate_bp"],
        reserve_fixed_minor=rules["lending_reserve_minor"],
        rate_bp=rules["interest_rate_bp"],
        interest_method=rules["interest_method"],
    )
