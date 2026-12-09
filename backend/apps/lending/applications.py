"""Loan applications and guarantor pledges (internal to ``lending``).

Lock order, everywhere (D-M3-19): the loan rows first, then membership rows in id order
(``organizations.services.lock_members``). A member's row guards decisions over their savings,
so two loans can never pledge or cover the same savings twice.

Every function runs in the caller's chama context and transaction; ``now`` is passed in so jobs
and tests control time. Business dates are Africa/Nairobi.
"""

import uuid
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo

from django.conf import settings
from django.db import transaction
from django.db.models import Sum
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.lending.eligibility import assess, facts_for, free_savings_minor
from apps.lending.events import GuarantorRequested
from apps.lending.models import (
    ACTIVE_PLEDGE_STATUSES,
    GuarantorPledge,
    Loan,
    PledgeStatus,
)
from apps.lending.states import Actor, LoanState
from apps.lending.transitions import transition
from apps.organizations.services import lock_members, rules_for_chama
from core.api_errors import ApiError, state_conflict
from core.events import publish
from core.tenancy import current_chama_id

COLLECTING = (LoanState.SUBMITTED, LoanState.GUARANTORS_APPROVED)


def business_date(now: datetime) -> date:
    return timezone.localtime(now, ZoneInfo(settings.BUSINESS_TIME_ZONE)).date()


@dataclass(frozen=True)
class GuarantorAsk:
    member_id: uuid.UUID
    requested_minor: int


def _chama() -> uuid.UUID:
    chama_id = current_chama_id()
    if chama_id is None:
        raise RuntimeError("lending needs a chama context")
    return chama_id


def _not_found() -> ApiError:
    return ApiError("not_found", "No such loan or guarantor request.", status_code=404)


def _check_asks(borrower: uuid.UUID, asks: list[GuarantorAsk], need: int) -> None:
    errors: list[str] = []
    ids = [a.member_id for a in asks]
    if len(set(ids)) != len(ids):
        errors.append("duplicate_guarantor")
    if borrower in ids:
        errors.append("borrower_cannot_guarantee")
    if any(a.requested_minor <= 0 for a in asks):
        errors.append("invalid_amount")
    if need == 0 and asks:
        errors.append("not_needed")
    elif sum(a.requested_minor for a in asks) < need:
        errors.append("not_enough_cover")
    if errors:
        raise ValidationError({"guarantors": errors})


def _ask(loan: Loan, asks: list[GuarantorAsk], now: datetime) -> None:
    """Create guarantor requests (caller holds the locks and has checked the asks)."""
    days = rules_for_chama(loan.chama_id)["guarantor_request_days"]
    for ask in asks:
        pledge = GuarantorPledge.objects.create(
            chama_id=loan.chama_id,
            loan_id=loan.id,
            borrower_member_id=loan.member_id,
            guarantor_member_id=ask.member_id,
            requested_minor=ask.requested_minor,
            expires_at=now + timedelta(days=days),
        )
        publish(
            GuarantorRequested(
                chama_id=loan.chama_id,
                pledge_id=pledge.id,
                loan_id=loan.id,
                guarantor_member_id=ask.member_id,
                borrower_member_id=loan.member_id,
                requested_minor=ask.requested_minor,
            )
        )


def _lock_loan(loan_id: uuid.UUID) -> Loan:
    loan = Loan.objects.select_for_update().filter(id=loan_id).first()
    if loan is None:
        raise _not_found()
    return loan


def pledged_total(loan_id: uuid.UUID) -> int:
    total = GuarantorPledge.objects.filter(loan_id=loan_id, status=PledgeStatus.PLEDGED).aggregate(
        total=Sum("pledged_minor")
    )["total"]
    return int(total or 0)


def _settle_cover(loan: Loan, now: datetime) -> Loan:
    """Move the loan between SUBMITTED and GUARANTORS_APPROVED to match its pledged cover."""
    covered = pledged_total(loan.id) >= loan.guarantee_minor
    if loan.state == LoanState.SUBMITTED and covered:
        return transition(loan.id, LoanState.GUARANTORS_APPROVED, actor=Actor.SYSTEM)
    if loan.state == LoanState.GUARANTORS_APPROVED and not covered:
        loan = transition(
            loan.id, LoanState.SUBMITTED, actor=Actor.SYSTEM, reason="guarantor cover dropped"
        )
        return _open_resubmit_window(loan, now)
    return loan


def _open_resubmit_window(loan: Loan, now: datetime) -> Loan:
    """A guarantor fell away: the borrower may replace them within ``resubmit_days`` (D-M3-11)."""
    if loan.resubmit_deadline is None:
        days = rules_for_chama(loan.chama_id)["resubmit_days"]
        loan.resubmit_deadline = now + timedelta(days=days)
        Loan.objects.filter(id=loan.id).update(resubmit_deadline=loan.resubmit_deadline)
    return loan


def submit(
    *,
    member_id: uuid.UUID,
    amount_minor: int,
    term_months: int,
    purpose: str,
    guarantors: list[GuarantorAsk],
    now: datetime,
) -> Loan:
    """Apply for a loan. Terms are snapshotted now (D-M3-18). Without guarantors needed the loan
    moves straight on to the treasurer's review."""
    chama_id = _chama()
    purpose = purpose.strip()
    if not purpose:
        raise ValidationError({"purpose": ["required"]})
    with transaction.atomic():
        lock_members([member_id])
        on = business_date(now)
        verdict = assess(
            facts_for(member_id, on), on=on, amount_minor=amount_minor, term_months=term_months
        )
        if verdict.reasons:
            raise state_conflict("not_eligible", "This loan is not possible now.")
        _check_asks(member_id, guarantors, verdict.needs_guarantee_minor)
        if lock_members([a.member_id for a in guarantors]) != sorted(
            a.member_id for a in guarantors
        ):
            raise ValidationError({"guarantors": ["not_an_active_member"]})
        rules = rules_for_chama(chama_id)
        loan = Loan.objects.create(
            chama_id=chama_id,
            member_id=member_id,
            principal_minor=amount_minor,
            term_months=term_months,
            purpose=purpose[:200],
            interest_method=rules["interest_method"],
            rate_bp=rules["interest_rate_bp"],
            loan_multiplier=rules["loan_multiplier"],
            max_term_months=rules["max_loan_months"],
            own_cover_minor=verdict.own_cover_minor,
            guarantee_minor=verdict.needs_guarantee_minor,
            submitted_at=now,
        )
        _ask(loan, guarantors, now)
        return _settle_cover(loan, now)


def request_guarantors(
    loan_id: uuid.UUID, *, borrower_id: uuid.UUID, guarantors: list[GuarantorAsk], now: datetime
) -> Loan:
    """Replace a guarantor who declined, expired or withdrew (D-M3-11)."""
    with transaction.atomic():
        loan = _lock_loan(loan_id)
        if loan.member_id != borrower_id:
            raise state_conflict("not_borrower", "Only the borrower can do this.")
        if loan.state != LoanState.SUBMITTED:
            raise state_conflict("illegal_transition", "This loan is not collecting guarantors.")
        active = list(
            GuarantorPledge.objects.filter(loan_id=loan.id, status__in=ACTIVE_PLEDGE_STATUSES)
        )
        taken = {p.guarantor_member_id for p in active}
        open_cover = sum(p.pledged_minor or p.requested_minor for p in active)
        if not guarantors:
            raise ValidationError({"guarantors": ["required"]})
        if taken & {a.member_id for a in guarantors}:
            raise ValidationError({"guarantors": ["duplicate_guarantor"]})
        _check_asks(loan.member_id, guarantors, max(0, loan.guarantee_minor - open_cover))
        if lock_members([a.member_id for a in guarantors]) != sorted(
            a.member_id for a in guarantors
        ):
            raise ValidationError({"guarantors": ["not_an_active_member"]})
        _ask(loan, guarantors, now)
        return loan


def change_amount(
    loan_id: uuid.UUID,
    *,
    borrower_id: uuid.UUID,
    amount_minor: int,
    guarantors: list[GuarantorAsk],
    now: datetime,
) -> Loan:
    """Change the amount before official approval: every earlier pledge is invalidated and
    guarantors are asked again for the new amount (D-M3-14)."""
    with transaction.atomic():
        loan = _lock_loan(loan_id)
        if loan.member_id != borrower_id:
            raise state_conflict("not_borrower", "Only the borrower can do this.")
        if loan.state not in COLLECTING:
            raise state_conflict("illegal_transition", "This loan can no longer be changed.")
        lock_members([loan.member_id])
        on = business_date(now)
        verdict = assess(
            facts_for(loan.member_id, on, exclude_loan_id=loan.id),
            on=on,
            amount_minor=amount_minor,
            term_months=loan.term_months,
        )
        if verdict.reasons:
            raise state_conflict("not_eligible", "This loan is not possible now.")
        _check_asks(loan.member_id, guarantors, verdict.needs_guarantee_minor)
        if lock_members([a.member_id for a in guarantors]) != sorted(
            a.member_id for a in guarantors
        ):
            raise ValidationError({"guarantors": ["not_an_active_member"]})
        GuarantorPledge.objects.filter(loan_id=loan.id, status__in=ACTIVE_PLEDGE_STATUSES).update(
            status=PledgeStatus.INVALIDATED,
            closed_at=now,
            otp_challenge_id=None,
            otp_amount_minor=None,
            otp_sent_at=None,
        )
        if loan.state == LoanState.GUARANTORS_APPROVED:
            loan = transition(
                loan.id, LoanState.SUBMITTED, actor=Actor.SYSTEM, reason="amount changed"
            )
        Loan.objects.filter(id=loan.id).update(
            principal_minor=amount_minor,
            own_cover_minor=verdict.own_cover_minor,
            guarantee_minor=verdict.needs_guarantee_minor,
            resubmit_deadline=None,
        )
        loan.refresh_from_db()
        _ask(loan, guarantors, now)
        return _settle_cover(loan, now)


# ---------------------------------------------------------------- the guarantor's side


def _lock_pledge(pledge_id: uuid.UUID, guarantor_id: uuid.UUID) -> tuple[Loan, GuarantorPledge]:
    """Lock the loan, then the pledge (loan first, like every other path)."""
    loan_id = (
        GuarantorPledge.objects.filter(id=pledge_id, guarantor_member_id=guarantor_id)
        .values_list("loan_id", flat=True)
        .first()
    )
    if loan_id is None:
        raise _not_found()
    loan = _lock_loan(loan_id)
    pledge = GuarantorPledge.objects.select_for_update().get(id=pledge_id)
    return loan, pledge


def _open_request(loan: Loan, pledge: GuarantorPledge, now: datetime) -> None:
    if pledge.status != PledgeStatus.REQUESTED or loan.state != LoanState.SUBMITTED:
        raise state_conflict("pledge_not_open", "This guarantor request is no longer open.")
    if pledge.expires_at <= now:
        raise state_conflict("pledge_not_open", "This guarantor request has expired.")


def bind_code(
    pledge_id: uuid.UUID,
    *,
    guarantor_id: uuid.UUID,
    amount_minor: int,
    challenge_id: uuid.UUID,
    now: datetime,
) -> None:
    """Bind a confirmation code just sent to the guarantor to this pledge and amount."""
    with transaction.atomic():
        loan, pledge = _lock_pledge(pledge_id, guarantor_id)
        _open_request(loan, pledge, now)
        if not 0 < amount_minor <= pledge.requested_minor:
            raise ValidationError({"amount_minor": ["out_of_range"]})
        pledge.otp_challenge_id = challenge_id
        pledge.otp_amount_minor = amount_minor
        pledge.otp_sent_at = now
        pledge.save(update_fields=["otp_challenge_id", "otp_amount_minor", "otp_sent_at"])


def confirm(
    pledge_id: uuid.UUID, *, guarantor_id: uuid.UUID, challenge_id: uuid.UUID, now: datetime
) -> GuarantorPledge:
    """Pledge the amount bound to ``challenge_id``. The API has already verified (and used up)
    the code for this guarantor. The guarantor's free savings are checked under their row lock,
    so two loans can never pledge the same savings (D-M3-19)."""
    with transaction.atomic():
        loan, pledge = _lock_pledge(pledge_id, guarantor_id)
        _open_request(loan, pledge, now)
        if (
            pledge.otp_challenge_id != challenge_id
            or pledge.otp_amount_minor is None
            or pledge.otp_sent_at is None
            or now - pledge.otp_sent_at > timedelta(seconds=settings.OTP_TTL_SECONDS)
        ):
            raise state_conflict("code_not_for_this_pledge", "Request a new code for this pledge.")
        lock_members([guarantor_id])
        free = free_savings_minor(facts_for(guarantor_id, business_date(now)))
        amount = pledge.otp_amount_minor
        if amount > free:
            raise state_conflict("insufficient_free_savings", "Not enough free savings.")
        pledge.status = PledgeStatus.PLEDGED
        pledge.pledged_minor = amount
        pledge.responded_at = now
        pledge.otp_challenge_id = None
        pledge.otp_amount_minor = None
        pledge.otp_sent_at = None
        pledge.save()
        _settle_cover(loan, now)
        return pledge


def decline(pledge_id: uuid.UUID, *, guarantor_id: uuid.UUID, now: datetime) -> GuarantorPledge:
    with transaction.atomic():
        loan, pledge = _lock_pledge(pledge_id, guarantor_id)
        _open_request(loan, pledge, now)
        pledge.status = PledgeStatus.DECLINED
        pledge.responded_at = pledge.closed_at = now
        pledge.otp_challenge_id = pledge.otp_amount_minor = pledge.otp_sent_at = None
        pledge.save()
        _open_resubmit_window(loan, now)
        return pledge


def withdraw(pledge_id: uuid.UUID, *, guarantor_id: uuid.UUID, now: datetime) -> GuarantorPledge:
    """Withdraw a pledge, only before an official has approved the loan (D-M3-13)."""
    with transaction.atomic():
        loan, pledge = _lock_pledge(pledge_id, guarantor_id)
        if pledge.status not in ACTIVE_PLEDGE_STATUSES or loan.state not in COLLECTING:
            raise state_conflict("pledge_not_open", "This pledge can no longer be withdrawn.")
        pledge.status = PledgeStatus.WITHDRAWN
        pledge.closed_at = now
        pledge.otp_challenge_id = pledge.otp_amount_minor = pledge.otp_sent_at = None
        pledge.save()
        loan = _settle_cover(loan, now)
        _open_resubmit_window(loan, now)
        return pledge


def expire(now: datetime) -> int:
    """Daily job, per chama: expire unanswered requests, open the replacement window, and cancel
    loans whose window has passed. Returns how many rows changed."""
    changed = 0
    with transaction.atomic():
        for loan_id in (
            GuarantorPledge.objects.filter(status=PledgeStatus.REQUESTED, expires_at__lte=now)
            .values_list("loan_id", flat=True)
            .distinct()
            .order_by("loan_id")
        ):
            loan = _lock_loan(loan_id)
            changed += GuarantorPledge.objects.filter(
                loan_id=loan.id, status=PledgeStatus.REQUESTED, expires_at__lte=now
            ).update(
                status=PledgeStatus.EXPIRED,
                closed_at=now,
                otp_challenge_id=None,
                otp_amount_minor=None,
                otp_sent_at=None,
            )
            if loan.state == LoanState.SUBMITTED:
                _open_resubmit_window(loan, now)
        for loan_id in (
            Loan.objects.filter(state=LoanState.SUBMITTED, resubmit_deadline__lte=now)
            .order_by("id")
            .values_list("id", flat=True)
        ):
            loan = _lock_loan(loan_id)
            if loan.state != LoanState.SUBMITTED:
                continue
            transition(
                loan.id, LoanState.CANCELLED, actor=Actor.SYSTEM, reason="guarantors not replaced"
            )
            changed += 1
    return changed
