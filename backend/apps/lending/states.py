"""Loan states, the allowed transitions, and who may take each one (internal to ``lending``).

Pure rules with no database. The service that changes a loan's state (row lock, audit record)
must call ``check_transition`` and, for the two review steps, ``check_approver``.

State names follow the source plan. Each name marks a point the loan has REACHED:
``GUARANTORS_APPROVED`` waits for the treasurer review, ``TREASURER_REVIEW`` (review done) waits
for the chair, ``CHAIR_APPROVED`` waits for the disbursement to be recorded. Each official
signature is therefore one edge, and no state can be skipped.

Maker-checker (decisions D-M1-12, D-M3-17): the two review steps need two different people;
neither may be the borrower or a guarantor on the loan. If the official who normally holds a
step is excluded, the secretary substitutes, then the chama's designated alternate checker. If
nobody is eligible the loan blocks; one person never approves alone.

Disbursement (D-M3-26) is recorded by the treasurer only. It is a record, not an approval, so
only the borrower is excluded: if the treasurer is the borrower, the secretary substitutes, then
the alternate checker.
"""

from __future__ import annotations

import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from enum import StrEnum


class LoanState(StrEnum):
    SUBMITTED = "submitted"
    GUARANTORS_APPROVED = "guarantors_approved"
    TREASURER_REVIEW = "treasurer_review"
    CHAIR_APPROVED = "chair_approved"
    DISBURSED = "disbursed"
    REPAYING = "repaying"
    CLEARED = "cleared"
    REJECTED = "rejected"
    CANCELLED = "cancelled"
    DEFAULTED = "defaulted"


class Actor(StrEnum):
    """Who may take an edge. Officials' identities are checked separately."""

    SYSTEM = "system"
    BORROWER = "borrower"
    BORROWER_OR_SYSTEM = "borrower_or_system"
    TREASURER_STEP = "treasurer_step"  # whoever holds the treasurer review (see step_holders)
    CHAIR_STEP = "chair_step"  # whoever holds the chair approval
    DISBURSE_STEP = "disburse_step"  # whoever records the disbursement (treasurer, D-M3-26)
    OFFICIAL = "official"  # any official who is not the borrower
    DEFAULT_DECLARATION = "default_declaration"  # two officials, through the default flow


S = LoanState

EDGES: dict[tuple[LoanState, LoanState], Actor] = {
    # Guarantor cover complete; or expired after a failed guarantor (14 days) / borrower cancels.
    (S.SUBMITTED, S.GUARANTORS_APPROVED): Actor.SYSTEM,
    (S.SUBMITTED, S.CANCELLED): Actor.BORROWER_OR_SYSTEM,
    # A pledge withdrawn before official approval, or the amount changed: back to collecting.
    (S.GUARANTORS_APPROVED, S.SUBMITTED): Actor.SYSTEM,
    (S.GUARANTORS_APPROVED, S.TREASURER_REVIEW): Actor.TREASURER_STEP,
    (S.GUARANTORS_APPROVED, S.REJECTED): Actor.TREASURER_STEP,
    (S.GUARANTORS_APPROVED, S.CANCELLED): Actor.BORROWER,
    (S.TREASURER_REVIEW, S.CHAIR_APPROVED): Actor.CHAIR_STEP,
    (S.TREASURER_REVIEW, S.REJECTED): Actor.CHAIR_STEP,
    (S.TREASURER_REVIEW, S.CANCELLED): Actor.BORROWER,
    # The treasurer records the disbursement (D-M3-26); a failed re-check at disbursement ends in
    # rejection by any official who is not the borrower (D-M3-25).
    (S.CHAIR_APPROVED, S.DISBURSED): Actor.DISBURSE_STEP,
    (S.CHAIR_APPROVED, S.REJECTED): Actor.OFFICIAL,
    (S.DISBURSED, S.REPAYING): Actor.SYSTEM,
    (S.DISBURSED, S.DEFAULTED): Actor.DEFAULT_DECLARATION,
    (S.REPAYING, S.CLEARED): Actor.SYSTEM,
    (S.REPAYING, S.DEFAULTED): Actor.DEFAULT_DECLARATION,
    # Recovery or late payments can still clear a defaulted loan.
    (S.DEFAULTED, S.CLEARED): Actor.SYSTEM,
}

TERMINAL = frozenset({S.CLEARED, S.REJECTED, S.CANCELLED})


class IllegalTransition(Exception):
    code = "illegal_transition"


def check_transition(src: LoanState, dst: LoanState, actor: Actor) -> None:
    allowed = EDGES.get((src, dst))
    if allowed is None:
        raise IllegalTransition(f"{src} -> {dst} is not allowed")
    if allowed is actor:
        return
    if allowed is Actor.BORROWER_OR_SYSTEM and actor in (Actor.BORROWER, Actor.SYSTEM):
        return
    raise IllegalTransition(f"{src} -> {dst} cannot be taken by {actor}")


class Step(StrEnum):
    TREASURER_REVIEW = "treasurer_review"
    CHAIR_APPROVAL = "chair_approval"
    DISBURSEMENT = "disbursement"


REVIEW_STEPS = frozenset({Step.TREASURER_REVIEW, Step.CHAIR_APPROVAL})

_STEP_ROLE = {
    Step.TREASURER_REVIEW: "treasurer",
    Step.CHAIR_APPROVAL: "chair",
    Step.DISBURSEMENT: "treasurer",
}


@dataclass(frozen=True)
class Official:
    member_id: uuid.UUID
    role: str  # chair | treasurer | secretary


class NotStepHolder(Exception):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


class NoEligibleApprover(Exception):
    code = "no_eligible_approver"


def step_holders(
    step: Step,
    *,
    officials: Sequence[Official],
    borrower_id: uuid.UUID,
    guarantor_ids: frozenset[uuid.UUID],
    other_step_approver_id: uuid.UUID | None,
    alternate_checker_id: uuid.UUID | None,
) -> tuple[uuid.UUID, ...]:
    """Who may sign ``step``: the role holder, else the secretary, else the alternate checker.

    For the disbursement only the borrower is excluded. Empty means nobody is eligible and the
    loan must block."""
    excluded = {borrower_id}
    if step in REVIEW_STEPS:
        excluded.update(guarantor_ids)
        if other_step_approver_id is not None:
            excluded.add(other_step_approver_id)
    for role in (_STEP_ROLE[step], "secretary"):
        found = tuple(
            o.member_id for o in officials if o.role == role and o.member_id not in excluded
        )
        if found:
            return found
    if alternate_checker_id is not None and alternate_checker_id not in excluded:
        return (alternate_checker_id,)
    return ()


def check_approver(
    step: Step,
    actor_id: uuid.UUID,
    *,
    officials: Sequence[Official],
    borrower_id: uuid.UUID,
    guarantor_ids: frozenset[uuid.UUID],
    other_step_approver_id: uuid.UUID | None,
    alternate_checker_id: uuid.UUID | None,
) -> None:
    """Raise unless ``actor_id`` may sign ``step``. Personal reasons are reported first."""
    if actor_id == borrower_id:
        raise NotStepHolder("borrower_cannot_approve")
    if step in REVIEW_STEPS:
        if actor_id in guarantor_ids:
            raise NotStepHolder("guarantor_cannot_approve")
        if actor_id == other_step_approver_id:
            raise NotStepHolder("already_signed_other_step")
    holders = step_holders(
        step,
        officials=officials,
        borrower_id=borrower_id,
        guarantor_ids=guarantor_ids,
        other_step_approver_id=other_step_approver_id,
        alternate_checker_id=alternate_checker_id,
    )
    if not holders:
        raise NoEligibleApprover("no eligible approver for this step")
    if actor_id not in holders:
        raise NotStepHolder("not_step_holder")
