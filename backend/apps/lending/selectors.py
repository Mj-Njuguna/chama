"""Read models for the loans API (internal to ``lending``). Plain dicts shaped for the app.

Every read runs in the caller's chama context (RLS). ``me`` is the caller's membership id.
"""

import uuid
from collections import defaultdict
from datetime import date, datetime
from typing import Any

from django.db.models import Sum

from apps.ledger.services import LedgerAccount, account_balance, balances_by_member
from apps.lending.eligibility import reserve_for
from apps.lending.models import (
    ACTIVE_PLEDGE_STATUSES,
    GuarantorPledge,
    Installment,
    InstallmentStatus,
    Loan,
    LoanApproval,
    LoanDefault,
    PledgeStatus,
)
from apps.lending.states import LoanState, Official, Step, step_holders
from apps.organizations.services import active_officials, member_names, rules_for_chama

S = LoanState
_STEP_AT = {
    S.GUARANTORS_APPROVED: Step.TREASURER_REVIEW,
    S.TREASURER_REVIEW: Step.CHAIR_APPROVAL,
    S.CHAIR_APPROVED: Step.DISBURSEMENT,
}
_OTHER = {Step.TREASURER_REVIEW: Step.CHAIR_APPROVAL, Step.CHAIR_APPROVAL: Step.TREASURER_REVIEW}
_ROLE_OF_STEP = {
    Step.TREASURER_REVIEW: "treasurer",
    Step.CHAIR_APPROVAL: "chair",
    Step.DISBURSEMENT: "treasurer",
}


class _Context:
    """What every loan view needs once per request: officials, names, rules."""

    def __init__(self, chama_id: uuid.UUID, me: uuid.UUID) -> None:
        self.me = me
        self.officials = [Official(o.member_id, o.role) for o in active_officials()]
        self.roles = {o.member_id: o.role for o in self.officials}
        self.rules = rules_for_chama(chama_id)
        self.checker: uuid.UUID | None = self.rules["alternate_checker_member_id"]
        self._names: dict[uuid.UUID, str] = {}

    def names(self, ids: set[uuid.UUID]) -> dict[uuid.UUID, str]:
        missing = [i for i in ids if i not in self._names]
        if missing:
            self._names.update(member_names(missing))
        return self._names


def _signing(ctx: _Context, loan: Loan, guarantors: set[uuid.UUID]) -> dict[str, Any]:
    """Who signs next, and what the caller can do about it."""
    step = _STEP_AT.get(LoanState(loan.state))
    if step is None:
        return {"waiting_on": None, "my_action": None, "cannot_sign_reason": None}
    other = _OTHER.get(step)
    other_signer = (
        LoanApproval.objects.filter(loan_id=loan.id, step=other)
        .values_list("member_id", flat=True)
        .first()
        if other
        else None
    )
    holders = step_holders(
        step,
        officials=ctx.officials,
        borrower_id=loan.member_id,
        guarantor_ids=frozenset(guarantors),
        other_step_approver_id=other_signer,
        alternate_checker_id=ctx.checker,
    )
    first = holders[0] if holders else None
    names = ctx.names({first} if first else set())
    role = ctx.roles.get(first, "alternate_checker") if first else None
    waiting = {
        "step": step.value,
        "role": role,
        "member_name": names.get(first) if first else None,
        "is_substitute": role != _ROLE_OF_STEP[step],
    }
    action = None
    reason = None
    if ctx.me in holders:
        action = "disburse" if step is Step.DISBURSEMENT else "approve"
    elif ctx.me in ctx.roles or ctx.me == ctx.checker:
        if ctx.me == loan.member_id:
            reason = "own_loan"
        elif step is not Step.DISBURSEMENT and ctx.me in guarantors:
            reason = "guarantor"
        elif ctx.me == other_signer:
            reason = "signed_other_step"
        else:
            reason = "not_your_step"
    return {
        "waiting_on": waiting if holders else None,
        "my_action": action,
        "cannot_sign_reason": reason,
    }


def _installment_status(i: Installment, today: date) -> str:
    if i.status == InstallmentStatus.PAID:
        return "paid"
    if i.due_date < today:
        return "overdue"
    if i.due_date == today:
        return "due"
    return "upcoming"


def _current_schedule(loan_id: uuid.UUID) -> list[Installment]:
    return list(
        Installment.objects.filter(loan_id=loan_id)
        .exclude(status=InstallmentStatus.SUPERSEDED)
        .order_by("seq")
    )


def summary(ctx: _Context, loan: Loan, today: date) -> dict[str, Any]:
    pledges = list(GuarantorPledge.objects.filter(loan_id=loan.id))
    active_guarantors = {
        p.guarantor_member_id for p in pledges if p.status in ACTIVE_PLEDGE_STATUSES
    }
    pledged = sum(p.pledged_minor or 0 for p in pledges if p.status == PledgeStatus.PLEDGED)
    covered = loan.own_cover_minor + min(pledged, loan.guarantee_minor)
    rows = _current_schedule(loan.id)
    unpaid = [r for r in rows if r.status == InstallmentStatus.OPEN]
    paid_principal = sum(r.paid_principal_minor for r in rows)
    nxt = unpaid[0] if unpaid else None
    names = ctx.names({loan.member_id})
    my_part = (
        "borrower"
        if ctx.me == loan.member_id
        else "guarantor"
        if ctx.me in {p.guarantor_member_id for p in pledges}
        else None
    )
    disbursed = loan.disbursed_on is not None
    return {
        "loan_id": loan.id,
        "borrower_member_id": loan.member_id,
        "borrower_name": names.get(loan.member_id, ""),
        "principal_minor": loan.principal_minor,
        "term_months": loan.term_months,
        "state": loan.state,
        "version": loan.version,
        "submitted_at": loan.submitted_at,
        "cover_percent": min(100, covered * 100 // loan.principal_minor),
        "my_part": my_part,
        **_signing(ctx, loan, active_guarantors),
        "outstanding_principal_minor": loan.principal_minor - paid_principal if disbursed else 0,
        "next_installment": (
            {
                "due_date": nxt.due_date,
                "amount_minor": nxt.principal_due_minor + nxt.interest_due_minor,
            }
            if nxt
            else None
        ),
        "installments_paid": sum(1 for r in rows if r.status == InstallmentStatus.PAID),
        "installments_total": len(rows),
        "repaid_percent": paid_principal * 100 // loan.principal_minor if disbursed else 0,
        "rejection_reason": loan.closed_reason if loan.state == S.REJECTED else None,
    }


def _steps(loan: Loan, ctx: _Context) -> list[dict[str, Any]]:
    signed = {
        a.step: a for a in LoanApproval.objects.filter(loan_id=loan.id).order_by("created_at")
    }
    names = ctx.names({a.member_id for a in signed.values()})
    order = ["submitted", "guarantors", *(s.value for s in Step)]
    reached = {
        "submitted": True,
        "guarantors": loan.state not in (S.SUBMITTED, S.CANCELLED) or bool(signed),
    }
    current = {
        S.SUBMITTED: "guarantors",
        S.GUARANTORS_APPROVED: Step.TREASURER_REVIEW.value,
        S.TREASURER_REVIEW: Step.CHAIR_APPROVAL.value,
        S.CHAIR_APPROVED: Step.DISBURSEMENT.value,
    }.get(LoanState(loan.state))
    out = []
    for key in order:
        at: datetime | None
        by: str | None
        approval = signed.get(key)
        if approval is not None:
            status = "rejected" if approval.decision == "rejected" else "done"
            at, by = approval.created_at, names.get(approval.member_id)
        elif reached.get(key):
            status, at, by = "done", loan.submitted_at if key == "submitted" else None, None
        else:
            status, at, by = ("current" if key == current else "pending"), None, None
        out.append({"step": key, "status": status, "at": at, "by_name": by})
    return out


def detail(ctx: _Context, loan: Loan, today: date) -> dict[str, Any]:
    base = summary(ctx, loan, today)
    pledges = list(GuarantorPledge.objects.filter(loan_id=loan.id).order_by("created_at"))
    names = ctx.names({p.guarantor_member_id for p in pledges})
    rows = _current_schedule(loan.id)
    return {
        **base,
        "purpose": loan.purpose,
        "interest_method": loan.interest_method,
        "rate_bp": loan.rate_bp,
        "own_cover_minor": loan.own_cover_minor,
        "guarantee_minor": loan.guarantee_minor,
        "installment_minor": rows[0].principal_minor + rows[0].interest_minor if rows else None,
        "total_interest_minor": sum(r.interest_minor for r in rows),
        "interest_paid_minor": sum(r.paid_interest_minor for r in rows),
        "pledges": [
            {
                "pledge_id": p.id,
                "guarantor_member_id": p.guarantor_member_id,
                "guarantor_name": names.get(p.guarantor_member_id, ""),
                "requested_minor": p.requested_minor,
                "pledged_minor": p.pledged_minor,
                "status": p.status,
                "responded_at": p.responded_at,
                "expires_at": p.expires_at,
            }
            for p in pledges
        ],
        "steps": _steps(loan, ctx),
        "disbursement": (
            {
                "channel": loan.disbursement_channel,
                "reference": loan.disbursement_reference,
                "disbursed_on": loan.disbursed_on,
            }
            if loan.disbursed_on
            else None
        ),
        "schedule": [
            {
                "installment_id": r.id,
                "seq": r.seq,
                "due_date": r.due_date,
                "principal_minor": r.principal_minor,
                "interest_minor": r.interest_minor,
                "amount_minor": r.principal_minor + r.interest_minor,
                "paid_minor": r.paid_principal_minor + r.paid_interest_minor,
                "status": _installment_status(r, today),
            }
            for r in rows
        ],
        "can_cancel": ctx.me == loan.member_id
        and loan.state in (S.SUBMITTED, S.GUARANTORS_APPROVED, S.TREASURER_REVIEW),
    }


def sees_all_loans(ctx: "_Context") -> bool:
    """Officials and the alternate checker see every loan; members only their own and the
    ones they guarantee."""
    return ctx.me in ctx.roles or ctx.me == ctx.checker


def _visible_to_member(me: uuid.UUID) -> Any:
    from django.db.models import Q

    guaranteed = GuarantorPledge.objects.filter(guarantor_member_id=me).values("loan_id")
    return Q(member_id=me) | Q(id__in=guaranteed)


def can_see(chama_id: uuid.UUID, me: uuid.UUID, loan: Loan) -> bool:
    ctx = _Context(chama_id, me)
    return sees_all_loans(ctx) or Loan.objects.filter(_visible_to_member(me), id=loan.id).exists()


def loans(
    chama_id: uuid.UUID, me: uuid.UUID, *, mine: bool, states: list[str], today: date
) -> list[dict[str, Any]]:
    ctx = _Context(chama_id, me)
    rows = Loan.objects.all().order_by("-submitted_at")
    if not sees_all_loans(ctx):
        rows = rows.filter(_visible_to_member(me))
    if mine:
        rows = rows.filter(member_id=me)
    if states:
        rows = rows.filter(state__in=states)
    return [summary(ctx, loan, today) for loan in rows[:200]]


def loan_detail(chama_id: uuid.UUID, me: uuid.UUID, loan: Loan, today: date) -> dict[str, Any]:
    return detail(_Context(chama_id, me), loan, today)


def guarantor_requests(chama_id: uuid.UUID, me: uuid.UUID, now: Any) -> list[dict[str, Any]]:
    from apps.lending.applications import business_date
    from apps.lending.eligibility import facts_for, free_savings_minor

    pledges = list(GuarantorPledge.objects.filter(guarantor_member_id=me).order_by("-created_at"))
    loans_by_id = {
        loan.id: loan for loan in Loan.objects.filter(id__in={p.loan_id for p in pledges})
    }
    names = member_names(list({loan.member_id for loan in loans_by_id.values()}))
    free = free_savings_minor(facts_for(me, business_date(now))) if pledges else 0
    out = []
    for p in pledges[:100]:
        loan = loans_by_id[p.loan_id]
        out.append(
            {
                "request_id": p.id,
                "loan_id": loan.id,
                "borrower_name": names.get(loan.member_id, ""),
                "loan_principal_minor": loan.principal_minor,
                "term_months": loan.term_months,
                "borrower_own_cover_minor": loan.own_cover_minor,
                "requested_minor": p.requested_minor,
                "pledged_minor": p.pledged_minor,
                "status": p.status,
                "expires_at": p.expires_at,
                "max_pledge_minor": min(p.requested_minor, free),
                "can_withdraw": p.status in ACTIVE_PLEDGE_STATUSES
                and loan.state in (S.SUBMITTED, S.GUARANTORS_APPROVED),
            }
        )
    return out


AGING = (
    ("current", 0, 0),
    ("days_1_30", 1, 30),
    ("days_31_90", 31, 90),
    ("days_90_plus", 91, None),
)


def loan_book(chama_id: uuid.UUID, today: date) -> dict[str, Any]:
    """Officials' view: totals, arrears by age of the oldest late installment, attention list."""
    from apps.ledger.services import cash_balance

    rules = rules_for_chama(chama_id)
    active = list(Loan.objects.filter(state__in=[S.DISBURSED, S.REPAYING, S.DEFAULTED]))
    owed = balances_by_member(LedgerAccount.LOANS_RECEIVABLE)
    oldest: dict[uuid.UUID, date] = {}
    late_count: dict[uuid.UUID, int] = defaultdict(int)
    for i in Installment.objects.filter(
        status=InstallmentStatus.OPEN, due_date__lt=today, loan_id__in=[a.id for a in active]
    ).order_by("due_date"):
        oldest.setdefault(i.loan_id, i.due_date)
        late_count[i.loan_id] += 1
    paid = dict(
        Installment.objects.filter(loan_id__in=[a.id for a in active])
        .exclude(status=InstallmentStatus.SUPERSEDED)
        .values_list("loan_id")
        .annotate(total=Sum("paid_principal_minor"))
    )
    buckets = {name: 0 for name, _, _ in AGING}
    attention = []
    names = member_names(list({a.member_id for a in active}))
    cases = {
        c.loan_id: c
        for c in LoanDefault.objects.filter(loan_id__in=[a.id for a in active]).exclude(
            status="withdrawn"
        )
    }
    for loan in active:
        outstanding = loan.principal_minor - int(paid.get(loan.id) or 0)
        days = (today - oldest[loan.id]).days if loan.id in oldest else 0
        for name, low, high in AGING:
            if days >= low and (high is None or days <= high):
                buckets[name] += outstanding
                break
        case = cases.get(loan.id)
        if days >= rules["late_flag_days"] or loan.state == S.DEFAULTED:
            attention.append(
                {
                    "loan_id": loan.id,
                    "borrower_name": names.get(loan.member_id, ""),
                    "days_late": days,
                    "installments_late": late_count[loan.id],
                    "outstanding_principal_minor": outstanding,
                    "state": loan.state,
                    "default_eligible": days >= rules["default_eligible_days"],
                    "default_status": case.status if case else None,
                    "default_proposed_by_member_id": case.proposed_by_member_id if case else None,
                }
            )
    total = sum(buckets.values())
    cash = cash_balance()
    reserve = reserve_for(
        cash_minor=cash,
        reserve_type=rules["lending_reserve_type"],
        rate_bp=rules["lending_reserve_rate_bp"],
        fixed_minor=rules["lending_reserve_minor"],
    )
    approved = Loan.objects.filter(state=S.CHAIR_APPROVED).aggregate(t=Sum("principal_minor"))["t"]
    return {
        "outstanding_principal_minor": max(0, sum(owed.values())),
        "active_loans": len(active),
        "interest_earned_minor": -account_balance(LedgerAccount.INTEREST_INCOME),
        "available_to_lend_minor": max(0, cash - reserve - int(approved or 0)),
        "reserve_minor": reserve,
        "aging": [
            {
                "bucket": name,
                "principal_minor": buckets[name],
                "percent": buckets[name] * 100 // total if total else 0,
            }
            for name, _, _ in AGING
        ],
        "attention": sorted(attention, key=lambda a: -a["days_late"]),
    }
