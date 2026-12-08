"""Loan state machine and maker-checker rules (T-SM), the pure layer.

The database-backed ``transition()`` (row lock, audit row) builds on these and has its own tests.
"""

import itertools
import uuid

import pytest

from apps.lending.states import (
    EDGES,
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
    step_holders,
)

S = LoanState

MAIN_PATH = [
    S.SUBMITTED,
    S.GUARANTORS_APPROVED,
    S.TREASURER_REVIEW,
    S.CHAIR_APPROVED,
    S.DISBURSED,
    S.REPAYING,
    S.CLEARED,
]


# T-SM-01: every allowed edge, with the actor who may take it.
def test_the_allowed_edges_and_who_takes_them() -> None:
    assert EDGES == {
        (S.SUBMITTED, S.GUARANTORS_APPROVED): Actor.SYSTEM,
        (S.SUBMITTED, S.CANCELLED): Actor.BORROWER_OR_SYSTEM,
        (S.GUARANTORS_APPROVED, S.SUBMITTED): Actor.SYSTEM,
        (S.GUARANTORS_APPROVED, S.TREASURER_REVIEW): Actor.TREASURER_STEP,
        (S.GUARANTORS_APPROVED, S.REJECTED): Actor.TREASURER_STEP,
        (S.GUARANTORS_APPROVED, S.CANCELLED): Actor.BORROWER,
        (S.TREASURER_REVIEW, S.CHAIR_APPROVED): Actor.CHAIR_STEP,
        (S.TREASURER_REVIEW, S.REJECTED): Actor.CHAIR_STEP,
        (S.TREASURER_REVIEW, S.CANCELLED): Actor.BORROWER,
        (S.CHAIR_APPROVED, S.DISBURSED): Actor.DISBURSE_STEP,
        (S.CHAIR_APPROVED, S.REJECTED): Actor.OFFICIAL,
        (S.DISBURSED, S.REPAYING): Actor.SYSTEM,
        (S.DISBURSED, S.DEFAULTED): Actor.DEFAULT_DECLARATION,
        (S.REPAYING, S.CLEARED): Actor.SYSTEM,
        (S.REPAYING, S.DEFAULTED): Actor.DEFAULT_DECLARATION,
        (S.DEFAULTED, S.CLEARED): Actor.SYSTEM,
    }
    for (src, dst), actor in EDGES.items():
        check_transition(src, dst, actor)  # does not raise


# T-SM-02: anything not listed is refused, including staying put.
def test_every_unlisted_pair_is_refused() -> None:
    for src, dst in itertools.product(LoanState, LoanState):
        if (src, dst) in EDGES:
            continue
        for actor in Actor:
            with pytest.raises(IllegalTransition):
                check_transition(src, dst, actor)


# T-SM-03: terminal states have no way out.
def test_terminal_states_have_no_outgoing_edges() -> None:
    assert {S.CLEARED, S.REJECTED, S.CANCELLED} == TERMINAL
    assert not [edge for edge in EDGES if edge[0] in TERMINAL]


# T-SM-04: no state on the main path can be skipped.
def test_the_main_path_cannot_skip_a_state() -> None:
    for i, src in enumerate(MAIN_PATH):
        for dst in MAIN_PATH[i + 2 :]:
            assert (src, dst) not in EDGES, f"{src} -> {dst} skips a state"
    for src, dst in itertools.pairwise(MAIN_PATH):
        assert (src, dst) in EDGES


# T-SM-05: the right state change by the wrong actor is refused.
@pytest.mark.parametrize(
    ("src", "dst", "actor"),
    [
        (S.GUARANTORS_APPROVED, S.TREASURER_REVIEW, Actor.BORROWER),
        (S.GUARANTORS_APPROVED, S.TREASURER_REVIEW, Actor.CHAIR_STEP),
        (S.GUARANTORS_APPROVED, S.TREASURER_REVIEW, Actor.SYSTEM),
        (S.TREASURER_REVIEW, S.CHAIR_APPROVED, Actor.TREASURER_STEP),
        (S.CHAIR_APPROVED, S.DISBURSED, Actor.SYSTEM),
        (S.CHAIR_APPROVED, S.DISBURSED, Actor.OFFICIAL),
        (S.CHAIR_APPROVED, S.DISBURSED, Actor.CHAIR_STEP),
        (S.REPAYING, S.DEFAULTED, Actor.OFFICIAL),
        (S.REPAYING, S.DEFAULTED, Actor.SYSTEM),
        (S.SUBMITTED, S.GUARANTORS_APPROVED, Actor.BORROWER),
        (S.CHAIR_APPROVED, S.CANCELLED, Actor.BORROWER),
    ],
)
def test_the_wrong_actor_is_refused(src: LoanState, dst: LoanState, actor: Actor) -> None:
    with pytest.raises(IllegalTransition):
        check_transition(src, dst, actor)


def test_borrower_or_system_edge_accepts_either() -> None:
    check_transition(S.SUBMITTED, S.CANCELLED, Actor.BORROWER)
    check_transition(S.SUBMITTED, S.CANCELLED, Actor.SYSTEM)


# --- maker-checker: who holds each review step (D-M1-12, D-M3-17) ---------------------------


def _id() -> uuid.UUID:
    return uuid.uuid4()


CHAIR, TREASURER, SECRETARY, MEMBER, OTHER = (_id() for _ in range(5))
BOARD = (
    Official(CHAIR, "chair"),
    Official(TREASURER, "treasurer"),
    Official(SECRETARY, "secretary"),
)


def holders(step: Step, **kw: object) -> tuple[uuid.UUID, ...]:
    args: dict[str, object] = {
        "officials": BOARD,
        "borrower_id": MEMBER,
        "guarantor_ids": frozenset(),
        "other_step_approver_id": None,
        "alternate_checker_id": None,
    }
    return step_holders(step, **{**args, **kw})  # type: ignore[arg-type]


# T-SM-06: normally the treasurer reviews and the chair approves.
def test_treasurer_reviews_and_chair_approves() -> None:
    assert holders(Step.TREASURER_REVIEW) == (TREASURER,)
    assert holders(Step.CHAIR_APPROVAL) == (CHAIR,)


# T-SM-07: a borrower never approves; the secretary takes the step the borrower would hold.
def test_secretary_substitutes_for_a_borrower_official() -> None:
    assert holders(Step.TREASURER_REVIEW, borrower_id=TREASURER) == (SECRETARY,)
    assert holders(Step.CHAIR_APPROVAL, borrower_id=CHAIR) == (SECRETARY,)


# T-SM-08: an official who guarantees the loan cannot approve it either.
def test_a_guarantor_official_is_substituted() -> None:
    assert holders(Step.CHAIR_APPROVAL, guarantor_ids=frozenset({CHAIR})) == (SECRETARY,)


# T-SM-09: the two steps need two different people; the alternate checker steps in when the
# secretary already signed the other step.
def test_one_person_never_signs_both_steps() -> None:
    assert holders(Step.CHAIR_APPROVAL, borrower_id=CHAIR, other_step_approver_id=SECRETARY) == ()
    assert holders(
        Step.CHAIR_APPROVAL,
        borrower_id=CHAIR,
        other_step_approver_id=SECRETARY,
        alternate_checker_id=OTHER,
    ) == (OTHER,)
    assert (
        holders(
            Step.CHAIR_APPROVAL,
            borrower_id=CHAIR,
            other_step_approver_id=SECRETARY,
            alternate_checker_id=SECRETARY,
        )
        == ()
    )


def test_the_alternate_checker_is_never_the_borrower_or_a_guarantor() -> None:
    small = (Official(CHAIR, "chair"), Official(TREASURER, "treasurer"))
    assert holders(Step.TREASURER_REVIEW, officials=small, borrower_id=TREASURER) == ()
    assert holders(
        Step.TREASURER_REVIEW, officials=small, borrower_id=TREASURER, alternate_checker_id=OTHER
    ) == (OTHER,)
    assert (
        holders(
            Step.TREASURER_REVIEW,
            officials=small,
            borrower_id=TREASURER,
            alternate_checker_id=OTHER,
            guarantor_ids=frozenset({OTHER}),
        )
        == ()
    )


# T-SM-10: check_approver names the reason, and a chama that cannot field two eligible people
# gets a clear "no eligible approver" instead of a one-person approval.
def test_check_approver_explains_refusals() -> None:
    base: dict[str, object] = {
        "officials": BOARD,
        "borrower_id": MEMBER,
        "guarantor_ids": frozenset({SECRETARY}),
        "other_step_approver_id": None,
        "alternate_checker_id": None,
    }
    check_approver(Step.TREASURER_REVIEW, TREASURER, **base)  # type: ignore[arg-type]
    with pytest.raises(NotStepHolder) as exc:
        check_approver(Step.TREASURER_REVIEW, CHAIR, **base)  # type: ignore[arg-type]
    assert exc.value.code == "not_step_holder"
    with pytest.raises(NotStepHolder) as exc:
        check_approver(Step.TREASURER_REVIEW, MEMBER, **base)  # type: ignore[arg-type]
    assert exc.value.code == "borrower_cannot_approve"
    with pytest.raises(NotStepHolder) as exc:
        check_approver(Step.TREASURER_REVIEW, SECRETARY, **base)  # type: ignore[arg-type]
    assert exc.value.code == "guarantor_cannot_approve"
    with pytest.raises(NotStepHolder) as exc:
        check_approver(
            Step.CHAIR_APPROVAL,
            CHAIR,
            **{**base, "other_step_approver_id": CHAIR},  # type: ignore[arg-type]
        )
    assert exc.value.code == "already_signed_other_step"
    with pytest.raises(NoEligibleApprover) as no_one:
        check_approver(
            Step.CHAIR_APPROVAL,
            OTHER,
            **{**base, "borrower_id": CHAIR, "other_step_approver_id": TREASURER},  # type: ignore[arg-type]
        )
    assert no_one.value.code == "no_eligible_approver"


# T-SM-11: only the treasurer records a disbursement (D-M3-26); recording is not an approval, so
# only the borrower is excluded, and the secretary then the alternate checker substitute.
def test_the_treasurer_records_the_disbursement() -> None:
    assert holders(Step.DISBURSEMENT) == (TREASURER,)
    assert holders(
        Step.DISBURSEMENT, guarantor_ids=frozenset({TREASURER}), other_step_approver_id=TREASURER
    ) == (TREASURER,)
    assert holders(Step.DISBURSEMENT, borrower_id=TREASURER) == (SECRETARY,)
    small = (Official(TREASURER, "treasurer"),)
    assert holders(Step.DISBURSEMENT, officials=small, borrower_id=TREASURER) == ()
    assert holders(
        Step.DISBURSEMENT, officials=small, borrower_id=TREASURER, alternate_checker_id=OTHER
    ) == (OTHER,)


def test_check_approver_for_the_disbursement() -> None:
    base = {
        "officials": BOARD,
        "borrower_id": MEMBER,
        "guarantor_ids": frozenset({TREASURER}),
        "other_step_approver_id": TREASURER,
        "alternate_checker_id": None,
    }
    check_approver(Step.DISBURSEMENT, TREASURER, **base)  # type: ignore[arg-type]
    with pytest.raises(NotStepHolder) as chair:
        check_approver(Step.DISBURSEMENT, CHAIR, **base)  # type: ignore[arg-type]
    assert chair.value.code == "not_step_holder"
    with pytest.raises(NotStepHolder) as borrower:
        check_approver(Step.DISBURSEMENT, MEMBER, **base)  # type: ignore[arg-type]
    assert borrower.value.code == "borrower_cannot_approve"
