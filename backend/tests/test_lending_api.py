"""Loans HTTP API (T-API-L): one loan from application to disbursement over HTTP, with the
step-up PIN, the bound guarantor code, maker-checker hints, visibility and isolation."""

import uuid
from typing import Any

import pytest
from django.test import Client
from django.utils import timezone

from apps.accounts import pin as pins
from apps.accounts import sessions
from apps.accounts.models import User
from apps.accounts.sessions import DeviceInfo
from apps.ledger.services import LedgerAccount, Line, TransactionKind, post
from tests.lending_world import LendingWorld

PIN = "275931"


class Session:
    def __init__(self, client: Client, w: LendingWorld, member: uuid.UUID) -> None:
        self.client = client
        self.w = w
        user = User.objects.get(phone=w.phone_of(member))
        self.pair = sessions.login(
            user.id, DeviceInfo(f"inst-{uuid.uuid4().hex[:8]}", "android"), w.chama.id
        )

    def fresh_pin(self) -> "Session":
        identity = sessions.authenticate_access(self.pair.access_token)
        if not pins.has_pin(identity.user_id):
            sessions.mark_step_up(identity, "otp", timezone.now())
            pins.set_first_pin(sessions.authenticate_access(self.pair.access_token), PIN)
        sessions.mark_step_up(
            sessions.authenticate_access(self.pair.access_token), "pin", timezone.now()
        )
        return self

    def _h(self) -> dict[str, str]:
        return {"Authorization": f"Bearer {self.pair.access_token}"}

    def get(self, url: str) -> Any:
        return self.client.get(f"/api/v1/chama/{url}", headers=self._h())

    def post(self, url: str, body: dict[str, Any] | None = None) -> Any:
        return self.client.post(
            f"/api/v1/chama/{url}", body or {}, content_type="application/json", headers=self._h()
        )


@pytest.fixture
def w(db, redis_db, fake_senders) -> LendingWorld:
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
                f"s:{member}",
                [
                    Line(LedgerAccount.CASH_MPESA, amount),
                    Line(LedgerAccount.MEMBER_SAVINGS, -amount, member),
                ],
                member_id=member,
            )
    return world


def test_a_loan_end_to_end_over_http(client, w, fake_senders):
    alice, bob = Session(client, w, w.alice), Session(client, w, w.bob)
    treasurer, chair = Session(client, w, w.treasurer), Session(client, w, w.chair)
    carol = Session(client, w, w.carol)

    quote = alice.get("loans/eligibility?amount_minor=250000&term_months=6").json()
    assert (quote["max_minor"], quote["own_cover_minor"], quote["needs_guarantee_minor"]) == (
        300_000,
        100_000,
        150_000,
    )
    assert quote["quote"]["installment_minor"] > 0
    assert quote["terms"]["multiplier"] == "3.0"

    apply = {
        "amount_minor": 250_000,
        "term_months": 6,
        "purpose": "stock",
        "guarantors": [{"member_id": str(w.bob), "requested_minor": 150_000}],
    }
    refused = alice.post("loans", apply)
    assert (refused.status_code, refused.json()["error"]["code"]) == (403, "pin_not_set")
    created = alice.fresh_pin().post("loans", apply)
    assert created.status_code == 201, created.json()
    loan = created.json()
    assert (loan["state"], loan["my_part"], loan["can_cancel"]) == ("submitted", "borrower", True)
    loan_id = loan["loan_id"]

    # Bob confirms with a code bound to this request and amount.
    request = bob.get("guarantor-requests").json()["requests"][0]
    assert (request["requested_minor"], request["max_pledge_minor"]) == (150_000, 150_000)
    sent = bob.post(f"guarantor-requests/{request['request_id']}/otp", {"amount_minor": 150_000})
    assert sent.status_code == 202, sent.json()
    code = str(fake_senders.outbox(w.phone_of(w.bob))[-1]["code"])
    wrong = bob.post(
        f"guarantor-requests/{request['request_id']}/pledge",
        {
            "challenge_id": sent.json()["challenge_id"],
            "code": "000000" if code != "000000" else "111111",
        },
    )
    assert wrong.json()["error"]["code"] == "invalid_code"
    pledged = bob.post(
        f"guarantor-requests/{request['request_id']}/pledge",
        {"challenge_id": sent.json()["challenge_id"], "code": code},
    )
    assert (pledged.status_code, pledged.json()["status"]) == (200, "pledged"), pledged.json()

    # Maker-checker hints: the treasurer signs next; the chair waits.
    t_view = treasurer.get(f"loans/{loan_id}").json()
    c_view = chair.get(f"loans/{loan_id}").json()
    assert (t_view["state"], t_view["my_action"]) == ("guarantors_approved", "approve")
    assert (c_view["my_action"], c_view["cannot_sign_reason"]) == (None, "not_your_step")
    assert t_view["waiting_on"]["step"] == "treasurer_review"

    assert treasurer.fresh_pin().post(f"loans/{loan_id}/approve").status_code == 200
    own = alice.post(f"loans/{loan_id}/approve")
    assert own.json()["error"]["reason"] == "borrower_cannot_approve"
    approved = chair.fresh_pin().post(f"loans/{loan_id}/approve", {"expected_version": 2})
    assert approved.json()["state"] == "chair_approved", approved.json()
    wrong_step = chair.post(f"loans/{loan_id}/disburse", {"channel": "mpesa", "reference": "QX1"})
    assert wrong_step.json()["error"]["reason"] == "not_step_holder"
    done = treasurer.post(f"loans/{loan_id}/disburse", {"channel": "mpesa", "reference": "QX12345"})
    assert done.status_code == 200, done.json()
    body = done.json()
    assert body["state"] == "disbursed"
    assert len(body["schedule"]) == 6
    assert body["disbursement"]["reference"] == "QX12345"
    assert [s["status"] for s in body["steps"]] == ["done"] * 5

    # Visibility: Carol is neither borrower nor guarantor; officials see the loan book.
    assert carol.get(f"loans/{loan_id}").status_code == 404
    assert carol.get("loans").json()["loans"] == []
    assert len(bob.get("loans").json()["loans"]) == 1
    book = chair.get("loan-book").json()
    assert (book["active_loans"], book["outstanding_principal_minor"]) == (1, 250_000)
    assert book["aging"][0] == {"bucket": "current", "principal_minor": 250_000, "percent": 100}
    assert alice.get("loan-book").status_code == 403


def test_rejection_and_cancellation_over_http(client, w):
    alice, treasurer = Session(client, w, w.alice).fresh_pin(), Session(client, w, w.treasurer)
    first = alice.post(
        "loans", {"amount_minor": 50_000, "term_months": 3, "purpose": "fees", "guarantors": []}
    ).json()
    assert first["state"] == "guarantors_approved"
    no_reason = treasurer.fresh_pin().post(f"loans/{first['loan_id']}/reject", {})
    assert no_reason.status_code == 400
    rejected = treasurer.post(f"loans/{first['loan_id']}/reject", {"reason": "arrears"}).json()
    assert (rejected["state"], rejected["rejection_reason"]) == ("rejected", "arrears")
    second = alice.post(
        "loans", {"amount_minor": 50_000, "term_months": 3, "purpose": "fees", "guarantors": []}
    ).json()
    cancelled = alice.post(f"loans/{second['loan_id']}/cancel").json()
    assert (cancelled["state"], cancelled["can_cancel"]) == ("cancelled", False)


def test_another_chama_cannot_reach_a_loan(client, w):
    alice = Session(client, w, w.alice).fresh_pin()
    loan = alice.post(
        "loans", {"amount_minor": 50_000, "term_months": 3, "purpose": "fees", "guarantors": []}
    ).json()
    other = LendingWorld(phone_prefix="+2547130006")
    stranger = Session(client, other, other.chair).fresh_pin()
    assert stranger.get(f"loans/{loan['loan_id']}").status_code == 404
    assert stranger.post(f"loans/{loan['loan_id']}/approve").status_code == 404
    assert stranger.get("loans").json()["loans"] == []


def test_home_counts_the_loans_waiting_for_an_official(client, w):
    from apps.lending.states import LoanState as S
    from tests.test_lending_db import _walk

    with w.ctx():
        for state in (
            S.SUBMITTED,  # still collecting guarantors: not the officials' turn
            S.GUARANTORS_APPROVED,  # treasurer review
            S.TREASURER_REVIEW,  # chair approval
            S.CHAIR_APPROVED,  # recording the payout
            S.DISBURSED,
            S.REJECTED,
        ):
            _walk(w.loan(w.alice, 50_000), state)
    home = Session(client, w, w.chair).get("home").json()
    assert home["official"]["pending_approvals"] == 3
    assert Session(client, w, w.alice).get("home").json()["official"] is None
