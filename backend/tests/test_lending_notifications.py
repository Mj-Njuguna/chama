"""Loan messages and pushes (T-NOT-L): guarantor requests, loan updates, default notices and
installment reminders. Pushes carry IDs only; messages are consent-gated and idempotent."""

import uuid
from datetime import date, datetime, timedelta

import pytest

from apps.ledger.services import LedgerAccount, Line, TransactionKind, post
from apps.lending import tasks
from apps.lending.applications import GuarantorAsk, submit
from apps.lending.models import Installment
from apps.lending.states import LoanState
from apps.notifications.models import Message
from tests.lending_world import LendingWorld
from tests.test_lending_db import _walk

NOW = datetime.fromisoformat("2026-12-08T09:00:00+03:00")


@pytest.fixture
def w(db, fake_senders) -> LendingWorld:
    world = LendingWorld()
    with world.ctx():
        for member, amount in (
            (world.alice, 100_000),
            (world.bob, 200_000),
            (world.chair, 700_000),
        ):
            post(
                world.chama.id,
                TransactionKind.RECEIPT,
                f"s:{uuid.uuid4()}",
                [
                    Line(LedgerAccount.CASH_MPESA, amount),
                    Line(LedgerAccount.MEMBER_SAVINGS, -amount, member),
                ],
                member_id=member,
            )
    return world


def test_a_guarantor_request_sends_one_message_and_a_push(w, django_capture_on_commit_callbacks):
    pushed: list[tuple[str, list[str], str, dict[str, str]]] = []
    from apps.notifications import tasks as ntasks

    original = ntasks.push_to_members.delay
    ntasks.push_to_members.delay = lambda *a: pushed.append(a)
    try:
        with w.ctx(), django_capture_on_commit_callbacks(execute=True):
            loan = submit(
                member_id=w.alice,
                amount_minor=250_000,
                term_months=6,
                purpose="stock",
                guarantors=[GuarantorAsk(w.bob, 150_000)],
                now=NOW,
            )
    finally:
        ntasks.push_to_members.delay = original
    with w.ctx():
        messages = list(Message.objects.filter(member_id=w.bob, template="guarantor_request"))
    assert len(messages) == 1
    kinds = {p[2] for p in pushed}
    assert "guarantor_request" in kinds
    for _chama, _members, _kind, data in pushed:
        assert set(data) <= {"pledge_id", "loan_id"}  # IDs only, never amounts or names
    assert loan.state == "submitted"


def test_installment_reminders_are_idempotent(w, monkeypatch):
    with w.ctx():
        loan = w.loan(w.alice, principal_minor=100_000, own_cover_minor=100_000)
        _walk(loan, LoanState.DISBURSED)
        from apps.lending.models import ScheduleVersion

        ScheduleVersion.objects.create(
            chama=w.chama,
            loan_id=loan.id,
            version=1,
            reason="disbursement",
            source_key=f"k:{loan.id}",
            balance_minor=100_000,
            rate_bp=150,
            interest_method="reducing",
        )
        Installment.objects.create(
            chama=w.chama,
            loan_id=loan.id,
            schedule_version=1,
            seq=1,
            due_date=date(2027, 1, 8),
            principal_minor=100_000,
            interest_minor=1_500,
        )
    monkeypatch.setattr("apps.lending.tasks.business_date", lambda now: date(2027, 1, 5))
    assert tasks.pre_reminders(chama_id=str(w.chama.id)) == 1
    assert tasks.pre_reminders(chama_id=str(w.chama.id)) == 0  # same key: once
    monkeypatch.setattr("apps.lending.tasks.business_date", lambda now: date(2027, 1, 8))
    assert tasks.due_reminders(chama_id=str(w.chama.id)) == 1
    with w.ctx():
        assert Message.objects.filter(template="installment_reminder").count() == 2
    assert timedelta(days=tasks.PRE_REMINDER_DAYS) == timedelta(days=3)
