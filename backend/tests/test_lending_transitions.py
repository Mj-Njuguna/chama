"""The loan transition service (T-SM-12..20): one row-locked, audited function moves loans.

Every change writes one ``LoanTransition`` (who, from, to, when, why); every official edge writes
the signed ``LoanApproval``; maker-checker substitutions follow D-M3-17 and D-M3-26.
"""

import threading
import uuid
from collections import Counter
from collections.abc import Iterator
from datetime import date, timedelta
from typing import Any

import pytest
from django.db import connection
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.lending.events import LoanStateChanged
from apps.lending.models import (
    GuarantorPledge,
    Loan,
    LoanApproval,
    LoanTransition,
)
from apps.lending.states import Actor, LoanState
from apps.lending.transitions import transition
from apps.organizations.models import Chama, Constitution, Membership
from core.api_errors import ApiError
from core.events import subscribe, unsubscribe
from tests.lending_world import LendingWorld

S = LoanState
DISBURSE = {
    "disbursed_on": date(2026, 12, 8),
    "disbursed_at": None,  # filled per call
    "disbursement_channel": "mpesa",
    "disbursement_reference": "QX12345",
}


def _disburse_fields() -> dict[str, Any]:
    return {**DISBURSE, "disbursed_at": timezone.now()}


def _reason(exc: pytest.ExceptionInfo[ApiError]) -> str:
    return str(exc.value.extra.get("reason"))


@pytest.fixture
def w(db) -> LendingWorld:
    return LendingWorld()


def _to_review(w: LendingWorld, loan: Loan) -> None:
    transition(loan.id, S.GUARANTORS_APPROVED, actor=Actor.SYSTEM)


# T-SM-12: the whole happy path, audited edge by edge, events after commit.
def test_happy_path_is_audited(w, django_capture_on_commit_callbacks):
    seen: list[LoanStateChanged] = []
    subscribe(LoanStateChanged, seen.append)
    try:
        with w.ctx(), django_capture_on_commit_callbacks(execute=True):
            loan = w.loan(w.alice)
            _to_review(w, loan)
            transition(
                loan.id, S.TREASURER_REVIEW, actor=Actor.TREASURER_STEP, member_id=w.treasurer
            )
            transition(loan.id, S.CHAIR_APPROVED, actor=Actor.CHAIR_STEP, member_id=w.chair)
            transition(
                loan.id,
                S.DISBURSED,
                actor=Actor.DISBURSE_STEP,
                member_id=w.treasurer,
                fields=_disburse_fields(),
            )
            transition(loan.id, S.REPAYING, actor=Actor.SYSTEM)
            done = transition(loan.id, S.CLEARED, actor=Actor.SYSTEM)
    finally:
        unsubscribe(LoanStateChanged, seen.append)
    assert (done.state, done.version) == (S.CLEARED, 6)
    assert done.closed_at is not None
    with w.ctx():
        rows = list(
            LoanTransition.objects.filter(loan_id=loan.id)
            .order_by("seq")
            .values_list("seq", "from_state", "to_state", "actor_kind", "actor_member_id")
        )
        signed = dict(LoanApproval.objects.filter(loan_id=loan.id).values_list("step", "member_id"))
    assert rows == [
        (1, S.SUBMITTED, S.GUARANTORS_APPROVED, "system", None),
        (2, S.GUARANTORS_APPROVED, S.TREASURER_REVIEW, "official", w.treasurer),
        (3, S.TREASURER_REVIEW, S.CHAIR_APPROVED, "official", w.chair),
        (4, S.CHAIR_APPROVED, S.DISBURSED, "official", w.treasurer),
        (5, S.DISBURSED, S.REPAYING, "system", None),
        (6, S.REPAYING, S.CLEARED, "system", None),
    ]
    assert signed == {
        "treasurer_review": w.treasurer,
        "chair_approval": w.chair,
        "disbursement": w.treasurer,
    }
    assert [(e.from_state, e.to_state) for e in seen] == [(r[1], r[2]) for r in rows]


def test_nothing_is_written_when_a_transition_is_refused(w, django_capture_on_commit_callbacks):
    with w.ctx(), django_capture_on_commit_callbacks() as callbacks:
        loan = w.loan(w.alice)
        with pytest.raises(ApiError) as skip:
            transition(
                loan.id, S.TREASURER_REVIEW, actor=Actor.TREASURER_STEP, member_id=w.treasurer
            )
        assert _reason(skip) == "illegal_transition"
        assert not LoanTransition.objects.filter(loan_id=loan.id).exists()
        assert not LoanApproval.objects.filter(loan_id=loan.id).exists()
    assert callbacks == []


# T-SM-13: the borrower never signs; the secretary takes the borrower's step.
def test_a_borrowing_treasurer_is_replaced_by_the_secretary(w):
    with w.ctx():
        loan = w.loan(w.treasurer)
        _to_review(w, loan)
        with pytest.raises(ApiError) as own:
            transition(
                loan.id, S.TREASURER_REVIEW, actor=Actor.TREASURER_STEP, member_id=w.treasurer
            )
        assert _reason(own) == "borrower_cannot_approve"
        transition(loan.id, S.TREASURER_REVIEW, actor=Actor.TREASURER_STEP, member_id=w.secretary)
        transition(loan.id, S.CHAIR_APPROVED, actor=Actor.CHAIR_STEP, member_id=w.chair)
        # The treasurer cannot record their own disbursement: the secretary does.
        with pytest.raises(ApiError) as disburse:
            transition(
                loan.id,
                S.DISBURSED,
                actor=Actor.DISBURSE_STEP,
                member_id=w.treasurer,
                fields=_disburse_fields(),
            )
        assert _reason(disburse) == "borrower_cannot_approve"
        transition(
            loan.id,
            S.DISBURSED,
            actor=Actor.DISBURSE_STEP,
            member_id=w.secretary,
            fields=_disburse_fields(),
        )


# T-SM-14: one person never signs both review steps.
def test_the_same_official_cannot_sign_both_review_steps(w):
    with w.ctx():
        loan = w.loan(w.chair)  # the chair borrows: the secretary holds the chair step
        _to_review(w, loan)
        transition(loan.id, S.TREASURER_REVIEW, actor=Actor.TREASURER_STEP, member_id=w.treasurer)
        with pytest.raises(ApiError) as twice:
            transition(loan.id, S.CHAIR_APPROVED, actor=Actor.CHAIR_STEP, member_id=w.treasurer)
        assert _reason(twice) == "already_signed_other_step"
        transition(loan.id, S.CHAIR_APPROVED, actor=Actor.CHAIR_STEP, member_id=w.secretary)


# T-SM-15: a guarantor of the loan never signs its review.
def test_a_guaranteeing_chair_is_replaced(w):
    with w.ctx():
        loan = w.loan(w.alice, own_cover_minor=200_000)
        GuarantorPledge.objects.create(
            chama=w.chama,
            loan_id=loan.id,
            borrower_member_id=w.alice,
            guarantor_member_id=w.chair,
            requested_minor=100_000,
            pledged_minor=100_000,
            status="pledged",
            expires_at=timezone.now() + timedelta(days=7),
        )
        _to_review(w, loan)
        transition(loan.id, S.TREASURER_REVIEW, actor=Actor.TREASURER_STEP, member_id=w.treasurer)
        with pytest.raises(ApiError) as guarantor:
            transition(loan.id, S.CHAIR_APPROVED, actor=Actor.CHAIR_STEP, member_id=w.chair)
        assert _reason(guarantor) == "guarantor_cannot_approve"
        with pytest.raises(ApiError) as member:
            transition(loan.id, S.CHAIR_APPROVED, actor=Actor.CHAIR_STEP, member_id=w.bob)
        assert _reason(member) == "not_step_holder"
        transition(loan.id, S.CHAIR_APPROVED, actor=Actor.CHAIR_STEP, member_id=w.secretary)


# T-SM-16: with nobody eligible the loan blocks; the alternate checker unblocks it.
def test_a_small_chama_blocks_until_an_alternate_checker_is_named(w):
    with w.ctx():
        Membership.objects.filter(id=w.secretary).update(role="member")
        loan = w.loan(w.treasurer)
        _to_review(w, loan)
        with pytest.raises(ApiError) as blocked:
            transition(loan.id, S.TREASURER_REVIEW, actor=Actor.TREASURER_STEP, member_id=w.chair)
        assert _reason(blocked) == "no_eligible_approver"
        Constitution.objects.filter(chama=w.chama).update(alternate_checker_member_id=w.bob)
        transition(loan.id, S.TREASURER_REVIEW, actor=Actor.TREASURER_STEP, member_id=w.bob)
        transition(loan.id, S.CHAIR_APPROVED, actor=Actor.CHAIR_STEP, member_id=w.chair)


# T-SM-17: only the treasurer records the disbursement; any official may reject at that point.
def test_disbursement_is_the_treasurers_and_rejection_needs_a_reason(w):
    with w.ctx():
        loan = w.loan(w.alice)
        _to_review(w, loan)
        transition(loan.id, S.TREASURER_REVIEW, actor=Actor.TREASURER_STEP, member_id=w.treasurer)
        transition(loan.id, S.CHAIR_APPROVED, actor=Actor.CHAIR_STEP, member_id=w.chair)
        with pytest.raises(ApiError) as chair:
            transition(
                loan.id,
                S.DISBURSED,
                actor=Actor.DISBURSE_STEP,
                member_id=w.chair,
                fields=_disburse_fields(),
            )
        assert _reason(chair) == "not_step_holder"
        with pytest.raises(ValidationError):
            transition(loan.id, S.REJECTED, actor=Actor.OFFICIAL, member_id=w.chair)
        with pytest.raises(ApiError) as member:
            transition(loan.id, S.REJECTED, actor=Actor.OFFICIAL, member_id=w.bob, reason="no cash")
        assert _reason(member) == "not_step_holder"
        done = transition(
            loan.id, S.REJECTED, actor=Actor.OFFICIAL, member_id=w.chair, reason="  no cash  "
        )
        assert (done.state, done.closed_reason) == (S.REJECTED, "no cash")
        assert done.closed_at is not None
        # Rejection is final.
        with pytest.raises(ApiError) as again:
            transition(
                loan.id,
                S.DISBURSED,
                actor=Actor.DISBURSE_STEP,
                member_id=w.treasurer,
                fields=_disburse_fields(),
            )
        assert _reason(again) == "illegal_transition"


# T-SM-18: only the borrower cancels, and only before chair approval.
def test_cancellation(w):
    with w.ctx():
        loan = w.loan(w.alice)
        with pytest.raises(ApiError) as other:
            transition(loan.id, S.CANCELLED, actor=Actor.BORROWER, member_id=w.bob)
        assert _reason(other) == "not_borrower"
        done = transition(
            loan.id, S.CANCELLED, actor=Actor.BORROWER, member_id=w.alice, reason="changed mind"
        )
        assert (done.state, done.closed_reason) == (S.CANCELLED, "changed mind")


# T-SM-19: acting on a stale view is refused; bad calls are programming errors.
def test_stale_versions_and_bad_calls(w):
    with w.ctx():
        loan = w.loan(w.alice)
        _to_review(w, loan)
        with pytest.raises(ApiError) as stale:
            transition(
                loan.id,
                S.TREASURER_REVIEW,
                actor=Actor.TREASURER_STEP,
                member_id=w.treasurer,
                expected_version=0,
            )
        assert _reason(stale) == "loan_changed"
        with pytest.raises(ValueError, match="system"):
            transition(loan.id, S.SUBMITTED, actor=Actor.SYSTEM, member_id=w.alice)
        with pytest.raises(ValueError, match="cannot set"):
            transition(loan.id, S.SUBMITTED, actor=Actor.SYSTEM, fields={"principal_minor": 1})
        with pytest.raises(ApiError) as missing:
            transition(uuid.uuid4(), S.CANCELLED, actor=Actor.BORROWER, member_id=w.alice)
        assert missing.value.error_code == "not_found"


def test_another_chamas_loan_is_not_found(w):
    other = LendingWorld(phone_prefix="+2547130005")
    with other.ctx():
        hidden = other.loan(other.alice)
    with w.ctx(), pytest.raises(ApiError) as missing:
        transition(hidden.id, S.CANCELLED, actor=Actor.BORROWER, member_id=other.alice)
    assert missing.value.error_code == "not_found"


# T-SM-20: conflicting decisions on one step at once (approve vs reject): exactly one wins.
THREADS = 6


@pytest.fixture
def committed_world(django_db_setup, django_db_blocker, as_owner) -> Iterator[LendingWorld]:
    with django_db_blocker.unblock():
        world = LendingWorld(phone_prefix="+2547130009")
        with world.ctx():
            loan = world.loan(world.alice)
            transition(loan.id, S.GUARANTORS_APPROVED, actor=Actor.SYSTEM)
        world.loan_id = loan.id  # type: ignore[attr-defined]
        yield world
        from apps.accounts.models import User

        with as_owner(), world.ctx():
            for model in (LoanApproval, LoanTransition, GuarantorPledge, Loan):
                model.objects.filter(chama_id=world.chama.id).delete()
            Constitution.objects.filter(chama_id=world.chama.id).delete()
            users = list(
                Membership.objects.filter(chama_id=world.chama.id).values_list("user_id", flat=True)
            )
            Membership.objects.filter(chama_id=world.chama.id).delete()
            Chama.objects.filter(id=world.chama.id).delete()
        User.objects.filter(id__in=users).delete()


def test_t_sm_20_concurrent_actions_on_one_loan(committed_world, django_db_blocker):
    w = committed_world
    loan_id = w.loan_id
    barrier = threading.Barrier(THREADS)
    outcomes: list[str] = []
    lock = threading.Lock()

    def act(n: int) -> None:
        try:
            barrier.wait(10)
            with w.ctx():
                if n % 2:
                    transition(
                        loan_id,
                        S.TREASURER_REVIEW,
                        actor=Actor.TREASURER_STEP,
                        member_id=w.treasurer,
                    )
                else:
                    transition(
                        loan_id,
                        S.REJECTED,
                        actor=Actor.TREASURER_STEP,
                        member_id=w.treasurer,
                        reason="no",
                    )
            outcome = "ok"
        except ApiError as exc:
            outcome = str(exc.extra.get("reason"))
        except Exception as exc:  # reported by the assertion
            outcome = repr(exc)
        finally:
            connection.close()
        with lock:
            outcomes.append(outcome)

    with django_db_blocker.unblock():
        threads = [threading.Thread(target=act, args=(n,)) for n in range(THREADS)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(30)
        counts = Counter(outcomes)
        assert counts["ok"] == 1, counts
        assert counts["ok"] + counts["illegal_transition"] == THREADS, counts
        with w.ctx():
            assert LoanTransition.objects.filter(loan_id=loan_id).count() == 2
            assert LoanApproval.objects.filter(loan_id=loan_id).count() == 1
