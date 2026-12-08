"""The one function that changes a loan's state (internal to ``lending``).

``transition`` locks the loan row, checks the edge and who is taking it (``states``), records the
signed step for official actions (``LoanApproval``), moves the loan one version on, writes the
audit row (``LoanTransition``) and publishes ``LoanStateChanged`` after commit. The database
refuses anything that slips past these checks (migration 0001_lending).
"""

import uuid
from datetime import datetime
from typing import Any

from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.lending.events import LoanStateChanged
from apps.lending.models import (
    ACTIVE_PLEDGE_STATUSES,
    ActorKind,
    Decision,
    GuarantorPledge,
    Loan,
    LoanApproval,
    LoanTransition,
    PledgeStatus,
)
from apps.lending.states import (
    TERMINAL,
    Actor,
    IllegalTransition,
    LoanState,
    NoEligibleApprover,
    NotStepHolder,
    Official,
    Step,
    check_approver,
    check_transition,
)
from apps.organizations.services import active_officials, rules_for_chama
from core.api_errors import ApiError, state_conflict
from core.events import publish

# Which signed step an official edge records.
_STEP_OF_ACTOR = {
    Actor.TREASURER_STEP: Step.TREASURER_REVIEW,
    Actor.CHAIR_STEP: Step.CHAIR_APPROVAL,
    Actor.DISBURSE_STEP: Step.DISBURSEMENT,
    # A failed re-check at disbursement: any official who is not the borrower (D-M3-25).
    Actor.OFFICIAL: Step.DISBURSEMENT,
}
_OTHER_REVIEW_STEP = {
    Step.TREASURER_REVIEW: Step.CHAIR_APPROVAL,
    Step.CHAIR_APPROVAL: Step.TREASURER_REVIEW,
}
# Fields an edge may set on the loan alongside its state.
_EDGE_FIELDS = frozenset(
    {
        "disbursed_on",
        "disbursed_at",
        "disbursement_channel",
        "disbursement_reference",
        "resubmit_deadline",
    }
)

_MESSAGES = {
    "borrower_cannot_approve": "A borrower never approves their own loan.",
    "guarantor_cannot_approve": "A guarantor of this loan cannot sign it.",
    "already_signed_other_step": "The same official cannot sign both review steps.",
    "not_step_holder": "This step is for another official.",
    "no_eligible_approver": (
        "No eligible official is left to sign this step. Name an alternate checker in the "
        "chama rules."
    ),
}


def _loan_not_found() -> ApiError:
    return ApiError("not_found", "No such loan.", status_code=404)


def _check_official(
    loan: Loan, actor: Actor, member_id: uuid.UUID | None
) -> tuple[Step, uuid.UUID]:
    """Raise unless ``member_id`` may take this official edge; return the step it signs."""
    if member_id is None:
        raise state_conflict("not_step_holder", _MESSAGES["not_step_holder"])
    step = _STEP_OF_ACTOR[actor]
    officials = [Official(o.member_id, o.role) for o in active_officials()]
    if actor is Actor.OFFICIAL:
        if member_id == loan.member_id:
            raise state_conflict("borrower_cannot_approve", _MESSAGES["borrower_cannot_approve"])
        if member_id not in {o.member_id for o in officials}:
            raise state_conflict("not_step_holder", _MESSAGES["not_step_holder"])
        return step, member_id
    guarantors = frozenset(
        GuarantorPledge.objects.filter(
            loan_id=loan.id, status__in=ACTIVE_PLEDGE_STATUSES
        ).values_list("guarantor_member_id", flat=True)
    )
    other = _OTHER_REVIEW_STEP.get(step)
    other_signer = (
        LoanApproval.objects.filter(loan_id=loan.id, step=other)
        .values_list("member_id", flat=True)
        .first()
        if other is not None
        else None
    )
    checker = rules_for_chama(loan.chama_id)["alternate_checker_member_id"]
    try:
        check_approver(
            step,
            member_id,
            officials=officials,
            borrower_id=loan.member_id,
            guarantor_ids=guarantors,
            other_step_approver_id=other_signer,
            alternate_checker_id=checker,
        )
    except (NotStepHolder, NoEligibleApprover) as exc:
        raise state_conflict(exc.code, _MESSAGES[exc.code]) from exc
    return step, member_id


def _release_pledges(loan_id: uuid.UUID, now: datetime) -> None:
    """A loan that closes (cleared, rejected, cancelled) stops locking guarantors' savings."""
    GuarantorPledge.objects.filter(loan_id=loan_id, status=PledgeStatus.REQUESTED).update(
        status=PledgeStatus.INVALIDATED,
        closed_at=now,
        otp_challenge_id=None,
        otp_amount_minor=None,
        otp_sent_at=None,
    )
    GuarantorPledge.objects.filter(loan_id=loan_id, status=PledgeStatus.PLEDGED).update(
        status=PledgeStatus.RELEASED, closed_at=now
    )


def transition(
    loan_id: uuid.UUID,
    to: LoanState,
    *,
    actor: Actor,
    member_id: uuid.UUID | None = None,
    reason: str = "",
    expected_version: int | None = None,
    fields: dict[str, Any] | None = None,
) -> Loan:
    """Move a loan one edge, in the caller's chama context and transaction.

    ``member_id`` is who acts (None only for the system). ``expected_version`` refuses the move
    if the loan changed since the caller read it. ``fields`` are the loan fields this edge sets
    (disbursement details, resubmission deadline).
    """
    fields = fields or {}
    unknown = set(fields) - _EDGE_FIELDS
    if unknown:
        raise ValueError(f"transition cannot set {sorted(unknown)}")
    reason = reason.strip()[:200]
    with transaction.atomic():
        loan = Loan.objects.select_for_update().filter(id=loan_id).first()
        if loan is None:
            raise _loan_not_found()
        if expected_version is not None and loan.version != expected_version:
            raise state_conflict("loan_changed", "This loan changed. Reload and try again.")
        src = LoanState(loan.state)
        try:
            check_transition(src, to, actor)
        except IllegalTransition as exc:
            raise state_conflict(
                "illegal_transition", f"A loan that is {src} cannot become {to}."
            ) from exc
        if to is LoanState.REJECTED and not reason:
            raise ValidationError({"reason": ["required"]})

        if actor is Actor.SYSTEM:
            if member_id is not None:
                raise ValueError("a system transition has no member")
            kind = ActorKind.SYSTEM
        elif actor is Actor.BORROWER:
            if member_id != loan.member_id:
                raise state_conflict("not_borrower", "Only the borrower can do this.")
            kind = ActorKind.BORROWER
        elif actor is Actor.DEFAULT_DECLARATION:
            # The default flow has already checked its two officials; record the confirmer.
            if member_id is None or member_id == loan.member_id:
                raise state_conflict("not_step_holder", _MESSAGES["not_step_holder"])
            kind = ActorKind.OFFICIAL
        else:
            step, signer = _check_official(loan, actor, member_id)
            LoanApproval.objects.create(
                chama_id=loan.chama_id,
                loan_id=loan.id,
                borrower_member_id=loan.member_id,
                step=step,
                member_id=signer,
                decision=Decision.REJECTED if to is LoanState.REJECTED else Decision.APPROVED,
                reason=reason,
            )
            kind = ActorKind.OFFICIAL

        now = timezone.now()
        for name, value in fields.items():
            setattr(loan, name, value)
        if to in TERMINAL:
            loan.closed_at = now
            if to is not LoanState.CLEARED:
                loan.closed_reason = reason
        loan.state = to
        loan.version += 1
        loan.save()
        if to in TERMINAL:
            _release_pledges(loan.id, now)
        LoanTransition.objects.create(
            chama_id=loan.chama_id,
            loan_id=loan.id,
            seq=loan.version,
            from_state=src,
            to_state=to,
            actor_kind=kind,
            actor_member_id=member_id,
            reason=reason,
        )
        publish(
            LoanStateChanged(
                chama_id=loan.chama_id,
                loan_id=loan.id,
                borrower_member_id=loan.member_id,
                from_state=src.value,
                to_state=to.value,
                actor_member_id=member_id,
                reason=reason,
            )
        )
    return loan
