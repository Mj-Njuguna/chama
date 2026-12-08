"""Lending tables: the guarantees the database itself gives (T-DB), whatever the service does.

- a loan starts as submitted and changes state only along ``states.EDGES``, one version each;
- a transition row can only record an allowed edge;
- one signer per step, never the borrower, never the same person for both review steps, never a
  guarantor of the loan on a review step (D-M3-17, D-M3-22);
- pledges and approvals cannot name the wrong borrower or a member of another chama;
- loans of another chama are invisible (T-ISO-03).
"""

import uuid
from collections import deque
from datetime import date, timedelta

import pytest
from django.db import IntegrityError, connection, transaction
from django.db.utils import DatabaseError
from django.utils import timezone

from apps.lending.models import (
    GuarantorPledge,
    Installment,
    InstallmentPayment,
    Loan,
    LoanApproval,
    LoanTransition,
    ScheduleVersion,
)
from apps.lending.states import EDGES, LoanState, Step
from tests.lending_world import LendingWorld

pytestmark = pytest.mark.django_db
S = LoanState


@pytest.fixture
def w() -> LendingWorld:
    return LendingWorld()


def _path_to(target: LoanState) -> list[LoanState]:
    """Shortest list of states from SUBMITTED to ``target`` along EDGES."""
    queue: deque[list[LoanState]] = deque([[S.SUBMITTED]])
    while queue:
        path = queue.popleft()
        if path[-1] is target:
            return path
        queue.extend([*path, dst] for (src, dst) in EDGES if src is path[-1] and dst not in path)
    raise AssertionError(f"{target} unreachable")


def _set_state(loan: Loan, state: LoanState) -> None:
    """Raw update of one edge, as the transition service would (version + 1)."""
    disbursed = state is S.DISBURSED
    Loan.objects.filter(id=loan.id).update(
        state=state,
        version=loan.version + 1,
        **(
            {
                "disbursed_on": date(2026, 12, 8),
                "disbursed_at": timezone.now(),
                "disbursement_channel": "mpesa",
                "disbursement_reference": "QX12345",
            }
            if disbursed
            else {}
        ),
    )
    loan.refresh_from_db()


def _walk(loan: Loan, target: LoanState) -> None:
    for state in _path_to(target)[1:]:
        _set_state(loan, state)


def _refused(fn) -> None:
    with pytest.raises((IntegrityError, DatabaseError)), transaction.atomic():
        fn()


# T-DB-01: the database moves a loan only along the allowed edges, so no state can be skipped.
def test_loan_state_changes_only_along_allowed_edges(w):
    with w.ctx():
        for src in LoanState:
            for dst in LoanState:
                if src is dst:
                    continue
                loan = w.loan(w.alice)
                _walk(loan, src)
                if (src, dst) in EDGES:
                    with transaction.atomic():
                        _set_state(loan, dst)
                else:
                    _refused(lambda loan=loan, dst=dst: _set_state(loan, dst))


def test_a_loan_starts_submitted_and_versions_move_with_state(w):
    with w.ctx():
        _refused(lambda: w.loan(w.alice, state=S.GUARANTORS_APPROVED))
        _refused(lambda: w.loan(w.alice, version=3))
        loan = w.loan(w.alice)
        # A state change must bump the version by exactly one, and only a state change may.
        _refused(lambda: Loan.objects.filter(id=loan.id).update(state=S.GUARANTORS_APPROVED))
        _refused(
            lambda: Loan.objects.filter(id=loan.id).update(state=S.GUARANTORS_APPROVED, version=2)
        )
        _refused(lambda: Loan.objects.filter(id=loan.id).update(version=1))
        Loan.objects.filter(id=loan.id).update(purpose="school fees")  # other fields are free


def test_transition_rows_record_only_allowed_edges(w):
    with w.ctx():
        loan = w.loan(w.alice)
        seq = 0
        for src in LoanState:
            for dst in LoanState:
                seq += 1
                row = {
                    "chama": w.chama,
                    "loan_id": loan.id,
                    "seq": seq,
                    "from_state": src,
                    "to_state": dst,
                    "actor_kind": "system",
                }
                if (src, dst) in EDGES:
                    LoanTransition.objects.create(**row)
                else:
                    _refused(lambda row=row: LoanTransition.objects.create(**row))
        assert LoanTransition.objects.filter(loan_id=loan.id).count() == len(EDGES)


def test_transition_seq_is_unique_and_actor_matches_kind(w):
    with w.ctx():
        loan = w.loan(w.alice)
        base = {"chama": w.chama, "loan_id": loan.id, "from_state": S.SUBMITTED}
        LoanTransition.objects.create(
            **base, seq=1, to_state=S.GUARANTORS_APPROVED, actor_kind="system"
        )
        _refused(
            lambda: LoanTransition.objects.create(
                **base, seq=1, to_state=S.CANCELLED, actor_kind="system"
            )
        )
        _refused(
            lambda: LoanTransition.objects.create(
                **base, seq=2, to_state=S.CANCELLED, actor_kind="borrower"
            )
        )
        _refused(
            lambda: LoanTransition.objects.create(
                **base,
                seq=2,
                to_state=S.CANCELLED,
                actor_kind="system",
                actor_member_id=w.alice,
            )
        )


# T-DB-02: one approver per step, maker-checker in the database.
def _approval(w: LendingWorld, loan: Loan, step: Step, member: uuid.UUID, **kw) -> LoanApproval:
    return LoanApproval.objects.create(
        chama=w.chama,
        loan_id=loan.id,
        borrower_member_id=kw.pop("borrower", loan.member_id),
        step=step,
        member_id=member,
        decision=kw.pop("decision", "approved"),
        **kw,
    )


def test_one_signer_per_step_never_the_borrower_never_twice(w):
    with w.ctx():
        loan = w.loan(w.alice)
        _refused(lambda: _approval(w, loan, Step.TREASURER_REVIEW, w.alice))  # the borrower
        _approval(w, loan, Step.TREASURER_REVIEW, w.treasurer)
        _refused(lambda: _approval(w, loan, Step.TREASURER_REVIEW, w.secretary))  # step taken
        _refused(lambda: _approval(w, loan, Step.CHAIR_APPROVAL, w.treasurer))  # both steps
        _approval(w, loan, Step.CHAIR_APPROVAL, w.chair)
        # Recording the disbursement is not a review: the treasurer may do it.
        _approval(w, loan, Step.DISBURSEMENT, w.treasurer)
        assert LoanApproval.objects.filter(loan_id=loan.id).count() == 3


def test_a_rejection_needs_a_reason(w):
    with w.ctx():
        loan = w.loan(w.alice)
        _refused(
            lambda: _approval(w, loan, Step.TREASURER_REVIEW, w.treasurer, decision="rejected")
        )
        _approval(
            w, loan, Step.TREASURER_REVIEW, w.treasurer, decision="rejected", reason="arrears"
        )


def _pledge(w: LendingWorld, loan: Loan, guarantor: uuid.UUID, **kw) -> GuarantorPledge:
    return GuarantorPledge.objects.create(
        chama=w.chama,
        loan_id=loan.id,
        borrower_member_id=kw.pop("borrower", loan.member_id),
        guarantor_member_id=guarantor,
        requested_minor=kw.pop("requested_minor", 100_000),
        expires_at=timezone.now() + timedelta(days=7),
        **kw,
    )


def test_a_guarantor_never_signs_a_review_step(w):
    with w.ctx():
        loan = w.loan(w.alice, own_cover_minor=100_000)
        _pledge(w, loan, w.chair, status="pledged", pledged_minor=100_000)
        _refused(lambda: _approval(w, loan, Step.CHAIR_APPROVAL, w.chair))
        _pledge(w, loan, w.treasurer)  # still only requested: also refused
        _refused(lambda: _approval(w, loan, Step.TREASURER_REVIEW, w.treasurer))
        # A guarantor who declined is no longer one.
        GuarantorPledge.objects.filter(guarantor_member_id=w.treasurer).update(status="declined")
        _approval(w, loan, Step.TREASURER_REVIEW, w.treasurer)
        # A guarantor may record the disbursement.
        _approval(w, loan, Step.DISBURSEMENT, w.chair)


# T-DB-03: pledges name the right borrower and live in one chama.
def test_pledge_rules(w):
    with w.ctx():
        loan = w.loan(w.alice, own_cover_minor=0)
        _refused(lambda: _pledge(w, loan, w.alice))  # the borrower guaranteeing themselves
        _refused(lambda: _pledge(w, loan, w.bob, borrower=w.carol))  # wrong borrower
        _refused(lambda: _pledge(w, loan, w.bob, pledged_minor=100_000))  # amount on a request
        _refused(lambda: _pledge(w, loan, w.bob, status="pledged"))  # pledge without an amount
        _refused(
            lambda: _pledge(w, loan, w.bob, status="pledged", pledged_minor=100_001)
        )  # more than requested
        _pledge(w, loan, w.bob)
        _refused(lambda: _pledge(w, loan, w.bob))  # two active pledges from one guarantor
        GuarantorPledge.objects.filter(guarantor_member_id=w.bob).update(status="declined")
        _pledge(w, loan, w.bob)  # a replacement request after a decline is fine


def test_rows_cannot_point_into_another_chama(w):
    other = LendingWorld(phone_prefix="+2547130005")
    with w.ctx():
        _refused(lambda: w.loan(other.alice))  # a member of the other chama
        loan = w.loan(w.alice, own_cover_minor=0)
        _refused(lambda: _pledge(w, loan, other.bob))
        _refused(lambda: _approval(w, loan, Step.TREASURER_REVIEW, other.treasurer))


def test_loan_terms_and_disbursement_fields_are_consistent(w):
    with w.ctx():
        _refused(lambda: w.loan(w.alice, principal_minor=0))
        _refused(lambda: w.loan(w.alice, term_months=13))  # above the snapshot max term
        _refused(lambda: w.loan(w.alice, own_cover_minor=400_000))  # cover above principal
        _refused(lambda: w.loan(w.alice, disbursement_reference="QX1"))  # not disbursed yet
        loan = w.loan(w.alice)
        _walk(loan, S.CHAIR_APPROVED)
        _refused(  # disbursed without the details
            lambda: Loan.objects.filter(id=loan.id).update(
                state=S.DISBURSED, version=loan.version + 1
            )
        )


def test_schedule_installments_and_payments(w):
    with w.ctx():
        loan = w.loan(w.alice)
        sched = {
            "chama": w.chama,
            "loan_id": loan.id,
            "balance_minor": 300_000,
            "rate_bp": 150,
            "interest_method": "reducing",
        }
        _refused(
            lambda: ScheduleVersion.objects.create(
                **sched, version=1, reason="prepayment", source_key="k0"
            )
        )
        _refused(
            lambda: ScheduleVersion.objects.create(
                **sched, version=2, reason="disbursement", source_key="k0"
            )
        )
        ScheduleVersion.objects.create(**sched, version=1, reason="disbursement", source_key="k1")
        _refused(  # the same event cannot build a second schedule
            lambda: ScheduleVersion.objects.create(
                **sched, version=2, reason="prepayment", source_key="k1"
            )
        )
        inst = {
            "chama": w.chama,
            "loan_id": loan.id,
            "due_date": date(2027, 1, 8),
            "principal_minor": 50_000,
            "interest_minor": 4_500,
        }
        _refused(lambda: Installment.objects.create(**inst, schedule_version=2, seq=1))
        first = Installment.objects.create(**inst, schedule_version=1, seq=1)
        _refused(lambda: Installment.objects.create(**inst, schedule_version=1, seq=1))
        _refused(  # overpaid
            lambda: Installment.objects.filter(id=first.id).update(paid_interest_minor=4_501)
        )
        _refused(lambda: Installment.objects.filter(id=first.id).update(status="paid"))
        pay = {"chama": w.chama, "installment_id": first.id}
        _refused(
            lambda: InstallmentPayment.objects.create(
                **pay, source_key="p0", principal_minor=0, interest_minor=0
            )
        )
        _refused(
            lambda: InstallmentPayment.objects.create(
                **pay, source_key="p0", principal_minor=-1, interest_minor=5
            )
        )
        InstallmentPayment.objects.create(
            **pay, source_key="p1", principal_minor=0, interest_minor=4_500
        )
        _refused(
            lambda: InstallmentPayment.objects.create(
                **pay, source_key="p1", principal_minor=1, interest_minor=0
            )
        )


# T-ISO-03: another chama's loans are invisible, even by id.
def test_another_chama_cannot_see_loans(w):
    other = LendingWorld(phone_prefix="+2547130005")
    with other.ctx():
        hidden = other.loan(other.alice)
    with w.ctx():
        assert not Loan.objects.filter(id=hidden.id).exists()
        with connection.cursor() as cur:
            cur.execute("SELECT count(*) FROM lending_loan WHERE id = %s", [hidden.id])
            assert cur.fetchone()[0] == 0


# The migration keeps a frozen copy of EDGES; the tests above prove the database agrees with it.
def test_the_migration_edge_list_matches_the_state_machine():
    from importlib import import_module

    frozen = import_module("apps.lending.migrations.0001_lending").ALLOWED_EDGES
    assert {(LoanState(a), LoanState(b)) for a, b in frozen} == set(EDGES)
