"""Loan applications and guarantor pledges (T-PLG).

- terms snapshotted at submission (D-M3-18); own savings cover first (D-M3-01);
- the pledge code is bound to the pledge and the amount, short-lived and single-use (D-M3-14);
- pledges respect the guarantor's free savings under a row lock: two loans pledged at once
  cannot over-pledge (D-M3-19);
- decline, expiry, replacement within the window, then cancellation (D-M3-11);
- withdrawal only before official approval (D-M3-13); closing a loan releases its pledges.
"""

import threading
import uuid
from collections import Counter
from collections.abc import Iterator
from datetime import datetime, timedelta
from decimal import Decimal
from typing import Any

import pytest
from django.db import connection
from rest_framework.exceptions import ValidationError

from apps.ledger.services import LedgerAccount, Line, TransactionKind, post
from apps.lending.applications import (
    GuarantorAsk,
    bind_code,
    change_amount,
    confirm,
    decline,
    expire,
    request_guarantors,
    submit,
    withdraw,
)
from apps.lending.models import GuarantorPledge, Loan, LoanTransition, PledgeStatus
from apps.lending.states import Actor, LoanState
from apps.lending.transitions import transition
from apps.organizations.models import Chama, Constitution, Membership
from core.api_errors import ApiError
from tests.lending_world import LendingWorld

S = LoanState
NOW = datetime.fromisoformat("2026-12-08T09:00:00+03:00")


def _save(w: LendingWorld, member: uuid.UUID, amount: int) -> None:
    post(
        w.chama.id,
        TransactionKind.RECEIPT,
        f"save:{member}:{amount}:{uuid.uuid4()}",
        [
            Line(LedgerAccount.CASH_MPESA, amount),
            Line(LedgerAccount.MEMBER_SAVINGS, -amount, member),
        ],
        member_id=member,
    )


def _reason(exc: pytest.ExceptionInfo[ApiError]) -> str:
    return str(exc.value.extra.get("reason"))


@pytest.fixture
def w(db) -> LendingWorld:
    world = LendingWorld()
    with world.ctx():
        _save(world, world.alice, 100_000)
        _save(world, world.bob, 200_000)
        _save(world, world.carol, 100_000)
        _save(world, world.chair, 2_000_000)  # cash for liquidity
    return world


def _apply(w: LendingWorld, amount: int = 250_000, asks: list[GuarantorAsk] | None = None) -> Loan:
    return submit(
        member_id=w.alice,
        amount_minor=amount,
        term_months=6,
        purpose="stock",
        guarantors=asks if asks is not None else [GuarantorAsk(w.bob, 150_000)],
        now=NOW,
    )


def _pledge_of(loan: Loan, guarantor: uuid.UUID) -> GuarantorPledge:
    return GuarantorPledge.objects.get(
        loan_id=loan.id, guarantor_member_id=guarantor, status__in=["requested", "pledged"]
    )


def _confirm(pledge: GuarantorPledge, amount: int, at: datetime = NOW) -> GuarantorPledge:
    challenge = uuid.uuid4()
    bind_code(
        pledge.id,
        guarantor_id=pledge.guarantor_member_id,
        amount_minor=amount,
        challenge_id=challenge,
        now=at,
    )
    return confirm(
        pledge.id, guarantor_id=pledge.guarantor_member_id, challenge_id=challenge, now=at
    )


# T-PLG-01: submission snapshots terms and asks guarantors only above own savings.
def test_submit_snapshots_terms_and_splits_cover(w):
    with w.ctx():
        loan = _apply(w)
        Constitution.objects.filter(chama=w.chama).update(interest_rate_bp=900)
        loan.refresh_from_db()
        assert (loan.state, loan.rate_bp, loan.loan_multiplier) == (
            S.SUBMITTED,
            150,
            Decimal("3.0"),
        )
        assert (loan.own_cover_minor, loan.guarantee_minor) == (100_000, 150_000)
        pledge = _pledge_of(loan, w.bob)
        assert pledge.expires_at == NOW + timedelta(days=7)


def test_no_guarantors_needed_goes_straight_to_review(w):
    with w.ctx():
        loan = _apply(w, amount=80_000, asks=[])
        assert loan.state == S.GUARANTORS_APPROVED
        assert LoanTransition.objects.filter(loan_id=loan.id).count() == 1


@pytest.mark.parametrize(
    ("asks", "error"),
    [
        ([], "not_enough_cover"),
        ([("bob", 100_000)], "not_enough_cover"),
        ([("bob", 100_000), ("bob", 50_000)], "duplicate_guarantor"),
        ([("alice", 150_000)], "borrower_cannot_guarantee"),
        ([("bob", 0), ("carol", 150_000)], "invalid_amount"),
    ],
)
def test_guarantor_asks_are_checked(w, asks, error):
    with w.ctx(), pytest.raises(ValidationError) as bad:
        _apply(w, asks=[GuarantorAsk(getattr(w, name), amount) for name, amount in asks])
    assert error in bad.value.detail["guarantors"]  # type: ignore[call-overload,index]


def test_an_ineligible_application_is_refused(w):
    with w.ctx(), pytest.raises(ApiError) as refused:
        _apply(w, amount=300_001)  # above 3 x 100,000
    assert _reason(refused) == "not_eligible"
    with w.ctx(), pytest.raises(ValidationError):
        submit(
            member_id=w.alice, amount_minor=1, term_months=1, purpose=" ", guarantors=[], now=NOW
        )


# T-PLG-02: the code is bound to the pledge and the amount; pledging completes the cover.
def test_pledge_with_a_bound_code_completes_cover(w):
    with w.ctx():
        loan = _apply(w)
        pledge = _confirm(_pledge_of(loan, w.bob), 150_000)
        assert (pledge.status, pledge.pledged_minor, pledge.otp_challenge_id) == (
            PledgeStatus.PLEDGED,
            150_000,
            None,
        )
        loan.refresh_from_db()
        assert loan.state == S.GUARANTORS_APPROVED


def test_a_code_confirms_only_its_own_pledge_and_only_once(w):
    with w.ctx():
        loan = _apply(w, asks=[GuarantorAsk(w.bob, 75_000), GuarantorAsk(w.carol, 75_000)])
        bob, carol = _pledge_of(loan, w.bob), _pledge_of(loan, w.carol)
        code = uuid.uuid4()
        bind_code(bob.id, guarantor_id=w.bob, amount_minor=75_000, challenge_id=code, now=NOW)
        with pytest.raises(ApiError) as other:  # another pledge's code
            confirm(carol.id, guarantor_id=w.carol, challenge_id=code, now=NOW)
        assert _reason(other) == "code_not_for_this_pledge"
        with pytest.raises(ApiError) as stranger:  # not the guarantor
            confirm(bob.id, guarantor_id=w.carol, challenge_id=code, now=NOW)
        assert stranger.value.error_code == "not_found"
        late = NOW + timedelta(minutes=6)
        with pytest.raises(ApiError) as expired:  # the code is short-lived
            confirm(bob.id, guarantor_id=w.bob, challenge_id=code, now=late)
        assert _reason(expired) == "code_not_for_this_pledge"
        confirm(bob.id, guarantor_id=w.bob, challenge_id=code, now=NOW)
        with pytest.raises(ApiError) as again:  # single use
            confirm(bob.id, guarantor_id=w.bob, challenge_id=code, now=NOW)
        assert _reason(again) == "pledge_not_open"
        with pytest.raises(ValidationError):  # more than asked
            bind_code(
                carol.id, guarantor_id=w.carol, amount_minor=75_001, challenge_id=code, now=NOW
            )


def test_a_pledge_never_exceeds_free_savings(w):
    with w.ctx():
        loan = _apply(w, asks=[GuarantorAsk(w.carol, 150_000)])  # carol saves 100,000
        with pytest.raises(ApiError) as short:
            _confirm(_pledge_of(loan, w.carol), 150_000)
        assert _reason(short) == "insufficient_free_savings"
        pledge = _confirm(_pledge_of(loan, w.carol), 100_000)  # a partial pledge is allowed
        loan.refresh_from_db()
        assert (pledge.pledged_minor, loan.state) == (100_000, S.SUBMITTED)
        # Partial cover: the borrower asks someone else for the rest.
        request_guarantors(
            loan.id, borrower_id=w.alice, guarantors=[GuarantorAsk(w.bob, 50_000)], now=NOW
        )
        _confirm(_pledge_of(loan, w.bob), 50_000)
        loan.refresh_from_db()
        assert loan.state == S.GUARANTORS_APPROVED


# T-PLG-03: decline or expiry opens a 14-day replacement window, then the loan cancels.
def test_decline_replace_and_expiry(w):
    with w.ctx():
        loan = _apply(w)
        decline(_pledge_of(loan, w.bob).id, guarantor_id=w.bob, now=NOW)
        loan.refresh_from_db()
        assert loan.resubmit_deadline == NOW + timedelta(days=14)
        request_guarantors(
            loan.id, borrower_id=w.alice, guarantors=[GuarantorAsk(w.carol, 150_000)], now=NOW
        )
        with pytest.raises(ApiError) as stranger:
            request_guarantors(
                loan.id, borrower_id=w.bob, guarantors=[GuarantorAsk(w.chair, 1)], now=NOW
            )
        assert _reason(stranger) == "not_borrower"
        # Carol never answers: her request expires after 7 days; the loan cancels at day 14.
        assert expire(NOW + timedelta(days=7)) == 1
        assert _pledge_of_status(loan, w.carol) == PledgeStatus.EXPIRED
        assert expire(NOW + timedelta(days=13)) == 0
        assert expire(NOW + timedelta(days=14)) == 1
        loan.refresh_from_db()
        assert (loan.state, loan.closed_reason) == (S.CANCELLED, "guarantors not replaced")


def _pledge_of_status(loan: Loan, guarantor: uuid.UUID) -> str | None:
    return (
        GuarantorPledge.objects.filter(loan_id=loan.id, guarantor_member_id=guarantor)
        .order_by("-created_at")
        .values_list("status", flat=True)
        .first()
    )


# T-PLG-04: withdrawal only before official approval; cover drops back to collecting.
def test_withdraw_before_approval_only(w):
    with w.ctx():
        loan = _apply(w)
        pledge = _confirm(_pledge_of(loan, w.bob), 150_000)
        withdraw(pledge.id, guarantor_id=w.bob, now=NOW)
        loan.refresh_from_db()
        assert loan.state == S.SUBMITTED
        assert loan.resubmit_deadline is not None
        request_guarantors(
            loan.id, borrower_id=w.alice, guarantors=[GuarantorAsk(w.bob, 150_000)], now=NOW
        )
        pledge = _confirm(_pledge_of(loan, w.bob), 150_000)
        transition(loan.id, S.TREASURER_REVIEW, actor=Actor.TREASURER_STEP, member_id=w.treasurer)
        with pytest.raises(ApiError) as late:
            withdraw(pledge.id, guarantor_id=w.bob, now=NOW)
        assert _reason(late) == "pledge_not_open"


# T-PLG-05: changing the amount invalidates every earlier pledge (D-M3-14).
def test_changing_the_amount_invalidates_pledges(w):
    with w.ctx():
        loan = _apply(w)
        _confirm(_pledge_of(loan, w.bob), 150_000)
        loan = change_amount(
            loan.id,
            borrower_id=w.alice,
            amount_minor=200_000,
            guarantors=[GuarantorAsk(w.bob, 100_000)],
            now=NOW,
        )
        assert (loan.state, loan.principal_minor, loan.guarantee_minor) == (
            S.SUBMITTED,
            200_000,
            100_000,
        )
        statuses = sorted(
            GuarantorPledge.objects.filter(loan_id=loan.id).values_list("status", flat=True)
        )
        assert statuses == ["invalidated", "requested"]


# T-PLG-06: a closed loan releases its pledges, so the savings are free again.
def test_rejection_releases_pledges(w):
    with w.ctx():
        loan = _apply(w)
        _confirm(_pledge_of(loan, w.bob), 150_000)
        transition(
            loan.id, S.REJECTED, actor=Actor.TREASURER_STEP, member_id=w.treasurer, reason="no"
        )
        assert _pledge_of_status(loan, w.bob) == PledgeStatus.RELEASED


# T-PLG-07: two loans asking the same guarantor at once cannot over-pledge (D-M3-19).
THREADS = 2


@pytest.fixture
def two_loans(django_db_setup, django_db_blocker, as_owner) -> Iterator[Any]:
    with django_db_blocker.unblock():
        world = LendingWorld(phone_prefix="+2547130008")
        with world.ctx():
            _save(world, world.alice, 100_000)
            _save(world, world.carol, 100_000)
            _save(world, world.bob, 100_000)  # bob can cover only one of the two
            _save(world, world.chair, 2_000_000)
            pledges = []
            for borrower in (world.alice, world.carol):
                loan = submit(
                    member_id=borrower,
                    amount_minor=180_000,
                    term_months=6,
                    purpose="stock",
                    guarantors=[GuarantorAsk(world.bob, 80_000)],
                    now=NOW,
                )
                pledge = _pledge_of(loan, world.bob)
                code = uuid.uuid4()
                bind_code(
                    pledge.id,
                    guarantor_id=world.bob,
                    amount_minor=80_000,
                    challenge_id=code,
                    now=NOW,
                )
                pledges.append((pledge.id, code))
        yield world, pledges
        from apps.accounts.models import User
        from apps.ledger.models import LedgerEntry, LedgerTransaction
        from apps.lending.models import LoanApproval
        from apps.notifications.models import Message

        with as_owner(), world.ctx():
            for model in (
                LoanApproval,
                LoanTransition,
                GuarantorPledge,
                Loan,
                LedgerEntry,
                LedgerTransaction,
                Message,
            ):
                model.objects.filter(chama_id=world.chama.id).delete()
            Constitution.objects.filter(chama_id=world.chama.id).delete()
            users = list(
                Membership.objects.filter(chama_id=world.chama.id).values_list("user_id", flat=True)
            )
            Membership.objects.filter(chama_id=world.chama.id).delete()
            Chama.objects.filter(id=world.chama.id).delete()
        User.objects.filter(id__in=users).delete()


def test_t_plg_07_parallel_pledges_cannot_over_pledge(two_loans, django_db_blocker):
    w, pledges = two_loans
    barrier = threading.Barrier(len(pledges))
    outcomes: list[str] = []
    lock = threading.Lock()

    def act(pledge_id: uuid.UUID, code: uuid.UUID) -> None:
        try:
            barrier.wait(10)
            with w.ctx():
                confirm(pledge_id, guarantor_id=w.bob, challenge_id=code, now=NOW)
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
        threads = [threading.Thread(target=act, args=p) for p in pledges]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(30)
        assert Counter(outcomes) == Counter({"ok": 1, "insufficient_free_savings": 1}), outcomes
        with w.ctx():
            assert GuarantorPledge.objects.filter(status="pledged").count() == 1


# The code a guarantor confirms with is sent to and checked against their own number only.
def test_confirmation_codes_belong_to_one_user(w, fake_senders):
    from apps.accounts.services import check_confirmation_code, send_confirmation_code
    from apps.organizations.services import member_user_id

    with w.ctx():
        bob, carol = member_user_id(w.bob), member_user_id(w.carol)
    assert bob is not None and carol is not None
    sent = send_confirmation_code(bob)
    code = str(fake_senders.outbox(w.phone_of(w.bob))[-1]["code"])
    with pytest.raises(ApiError) as other:
        check_confirmation_code(carol, sent.challenge_id, code)
    assert other.value.error_code == "invalid_code"
    with pytest.raises(ApiError):  # the attempt used the code up
        check_confirmation_code(bob, sent.challenge_id, code)
    sent = send_confirmation_code(carol)
    code = str(fake_senders.outbox(w.phone_of(w.carol))[-1]["code"])
    check_confirmation_code(carol, sent.challenge_id, code)
    with pytest.raises(ApiError):  # single use
        check_confirmation_code(carol, sent.challenge_id, code)
