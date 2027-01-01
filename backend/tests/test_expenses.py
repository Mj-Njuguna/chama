"""M4-01 (W4.1, D-M4-03): two-signature expenses. One official records, a DIFFERENT official
approves (posting Dr expenses / Cr the source cash account) or rejects (final, nothing posted).
Records only: money moves outside the platform."""

import uuid
from datetime import date, timedelta
from typing import Any

import pytest
from django.db import IntegrityError, ProgrammingError, connection, transaction
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.ledger.expenses import (
    EXPENSE_MAX_MINOR,
    approve_expense,
    expenses,
    record_expense,
    reject_expense,
)
from apps.ledger.models import Expense, LedgerEntry, LedgerTransaction
from apps.ledger.services import LedgerAccount, account_balance, cash_balance, cash_transactions
from apps.organizations.models import Membership
from core.api_errors import ApiError
from core.tenancy import chama_context
from tests.test_contributions import World
from tests.test_ledger import CHAIR_PHONE, MEMBER_PHONE, TODAY, _call, _fresh_pin, _login

pytestmark = pytest.mark.django_db

AMOUNT = 1_500_00
TREASURER_PHONE = "+254712000203"


@pytest.fixture(autouse=True)
def _fakes(fake_senders):
    return fake_senders


@pytest.fixture
def chama() -> World:
    return World(phone_prefix="+2547120008")


def _record(w: World, by: uuid.UUID | None = None, **overrides: Any) -> uuid.UUID:
    fields: dict[str, Any] = {
        "chama_id": w.chama.id,
        "recorded_by_member_id": by or w.treasurer,
        "category": "bank_charges",
        "paid_from": "bank",
        "amount_minor": AMOUNT,
        "spent_on": date(2026, 11, 20),
        "note": "",
        **overrides,
    }
    return record_expense(**fields).expense_id


def _reason(error: pytest.ExceptionInfo[ApiError]) -> str | None:
    return error.value.extra.get("reason")


# ---------------------------------------------------------------- recording


def test_recording_posts_nothing_until_approved(chama):
    with chama.ctx():
        txns = LedgerTransaction.objects.count()
        expense_id = _record(chama, note="March charges")
        [view] = expenses()
        assert (view.expense_id, view.status, view.recorded_by_member_id) == (
            expense_id,
            "pending",
            chama.treasurer,
        )
        assert view.approved_by_member_id is None and view.decided_at is None
        assert LedgerTransaction.objects.count() == txns
        assert account_balance(LedgerAccount.EXPENSES) == 0


@pytest.mark.parametrize(
    ("overrides", "field", "code"),
    [
        ({"category": "other", "note": "  "}, "note", "required_for_other"),
        ({"spent_on": TODAY + timedelta(days=1)}, "spent_on", "in_future"),
        ({"amount_minor": 0}, "amount_minor", "out_of_range"),
        ({"amount_minor": EXPENSE_MAX_MINOR + 1}, "amount_minor", "out_of_range"),
        ({"category": "party"}, "category", "invalid_choice"),
        ({"paid_from": "wallet"}, "paid_from", "invalid_choice"),
    ],
)
def test_invalid_expenses_are_refused(chama, overrides, field, code):
    with chama.ctx(), pytest.raises(ValidationError) as error:
        _record(chama, **overrides)
    assert error.value.detail[field] == [code]


def test_other_with_a_note_is_accepted(chama):
    with chama.ctx():
        _record(chama, category="other", note="Hall booking deposit")
        assert expenses()[0].note == "Hall booking deposit"


def test_a_chama_with_one_official_cannot_record_expenses(chama):
    with chama.ctx():
        Membership.objects.filter(id=chama.treasurer).update(role="member")
        with pytest.raises(ApiError) as error:
            _record(chama, by=chama.chair)
        assert error.value.status_code == 409
        assert _reason(error) == "needs_second_official"
        assert "Add another official" in str(error.value.detail)
        assert Expense.objects.count() == 0


# ---------------------------------------------------------------- approving


@pytest.mark.parametrize(
    ("paid_from", "cash_account"),
    [
        ("mpesa", LedgerAccount.CASH_MPESA),
        ("bank", LedgerAccount.CASH_BANK),
        ("cash", LedgerAccount.CASH_ON_HAND),
    ],
)
def test_a_second_official_approves_and_it_posts_from_the_source_account(
    chama, paid_from, cash_account
):
    with chama.ctx():
        expense_id = _record(chama, paid_from=paid_from)
        cash_before = cash_balance()

        done = approve_expense(chama.chama.id, expense_id, chama.chair)

        assert (done.status, done.approved_by_member_id, done.rejected_by_member_id) == (
            "approved",
            chama.chair,
            None,
        )
        assert done.decided_at is not None
        txn = LedgerTransaction.objects.get(key=f"expense:{expense_id}")
        assert txn.kind == "expense"
        lines = sorted(
            LedgerEntry.objects.filter(transaction=txn).values_list(
                "ledger_account", "amount_minor"
            )
        )
        assert lines == sorted([(LedgerAccount.EXPENSES, AMOUNT), (cash_account, -AMOUNT)])
        assert account_balance(LedgerAccount.EXPENSES) == AMOUNT
        assert account_balance(cash_account) == -AMOUNT
        assert cash_balance() == cash_before - AMOUNT  # cash on hand counts as the chama's cash
        assert [c.cash_minor for c in cash_transactions()][:1] == [-AMOUNT]


def test_the_recorder_can_never_approve_or_reject_their_own(chama):
    with chama.ctx():
        expense_id = _record(chama)
        for decide in (approve_expense, reject_expense):
            with pytest.raises(ApiError) as error:
                decide(chama.chama.id, expense_id, chama.treasurer)
            assert _reason(error) == "same_official"
        assert expenses()[0].status == "pending"
        assert account_balance(LedgerAccount.EXPENSES) == 0


def test_the_database_refuses_a_recorder_as_decider_and_a_status_without_its_decider(chama):
    with chama.ctx():
        rows = Expense.objects.filter(id=_record(chama))
        now = timezone.now()
        cases = [
            (
                "ledger_expense_two_people",
                {"status": "approved", "approved_by_member_id": chama.treasurer, "decided_at": now},
            ),
            (
                "ledger_expense_two_people_reject",
                {"status": "rejected", "rejected_by_member_id": chama.treasurer, "decided_at": now},
            ),
            ("ledger_expense_decider", {"status": "approved"}),
            (
                "ledger_expense_decider",
                {"status": "approved", "rejected_by_member_id": chama.chair, "decided_at": now},
            ),
        ]
        for constraint, change in cases:
            with pytest.raises(IntegrityError, match=constraint), transaction.atomic():
                rows.update(**change)
        with pytest.raises(IntegrityError, match="ledger_expense_other_note"), transaction.atomic():
            rows.update(category="other", note="")


def test_expense_rows_cannot_be_deleted_by_the_app(chama):
    with chama.ctx():
        _record(chama)
        denied = pytest.raises(ProgrammingError)
        with denied, transaction.atomic(), connection.cursor() as cursor:
            cursor.execute("DELETE FROM ledger_expense")


def test_a_decided_expense_cannot_be_decided_again(chama):
    with chama.ctx():
        approved = _record(chama)
        approve_expense(chama.chama.id, approved, chama.chair)
        rejected = _record(chama, note="second")
        reject_expense(chama.chama.id, rejected, chama.chair)
        for expense_id in (approved, rejected):
            for decide in (approve_expense, reject_expense):
                with pytest.raises(ApiError) as error:
                    decide(chama.chama.id, expense_id, chama.chair)
                assert _reason(error) == "expense_decided"
        assert account_balance(LedgerAccount.EXPENSES) == AMOUNT  # posted once


def test_rejection_is_final_and_posts_nothing(chama):
    with chama.ctx():
        expense_id = _record(chama)
        txns = LedgerTransaction.objects.count()
        done = reject_expense(chama.chama.id, expense_id, chama.chair)
        assert (done.status, done.rejected_by_member_id, done.approved_by_member_id) == (
            "rejected",
            chama.chair,
            None,
        )
        assert LedgerTransaction.objects.count() == txns
        assert [e.status for e in expenses("rejected")] == ["rejected"]
        assert expenses("pending") == []


def test_an_unknown_or_other_chamas_expense_is_not_found(chama):
    other = World(phone_prefix="+2547120009")
    with other.ctx():
        theirs = _record(other)
    with chama.ctx():
        for expense_id in (uuid.uuid4(), theirs):
            with pytest.raises(LookupError):
                approve_expense(chama.chama.id, expense_id, chama.chair)
    with other.ctx():
        assert expenses()[0].status == "pending"


# ---------------------------------------------------------------- over HTTP


def _http_world(client: Any) -> dict[str, Any]:
    from tests.test_ledger import _member

    chair = _login(CHAIR_PHONE, "install-expense-chair")
    created = _call(client, "post", "/api/v1/chamas", chair, {"name": "Umoja Savers"})
    chama_id = uuid.UUID(created.json()["chama_id"])
    _member(chama_id, TREASURER_PHONE, role="treasurer")
    treasurer = _login(TREASURER_PHONE, "install-expense-treasurer")
    _call(client, "post", "/api/v1/auth/switch-chama", treasurer, {"chama_id": str(chama_id)})
    return {"chama_id": chama_id, "chair": chair, "treasurer": treasurer}


BODY = {"category": "meeting_costs", "paid_from": "cash", "amount_minor": 800_00}


def test_two_officials_record_and_approve_over_http_with_fresh_pins(client):
    world = _http_world(client)
    body = {**BODY, "spent_on": TODAY.isoformat(), "note": "Tea for the AGM"}
    stale = _call(client, "post", "/api/v1/chama/expenses", world["treasurer"], body)
    assert stale.status_code == 403
    assert stale.json()["error"]["code"] in ("step_up_required", "pin_not_set")

    _fresh_pin(client, world["treasurer"], TREASURER_PHONE)
    made = _call(client, "post", "/api/v1/chama/expenses", world["treasurer"], body)
    assert made.status_code == 201, made.content
    expense = made.json()
    assert (expense["status"], expense["paid_from"], expense["note"]) == (
        "pending",
        "cash",
        "Tea for the AGM",
    )
    url = f"/api/v1/chama/expenses/{expense['expense_id']}"
    home = _call(client, "get", "/api/v1/chama/home", world["chair"]).json()["official"]
    assert home["pending_expenses"] == 1

    own = _call(client, "post", f"{url}/approve", world["treasurer"])
    assert own.status_code == 409
    assert own.json()["error"]["reason"] == "same_official"

    assert _call(client, "post", f"{url}/approve", world["chair"]).status_code == 403  # no PIN
    _fresh_pin(client, world["chair"], CHAIR_PHONE)
    done = _call(client, "post", f"{url}/approve", world["chair"])
    assert done.status_code == 200, done.content
    assert done.json()["status"] == "approved"
    home = _call(client, "get", "/api/v1/chama/home", world["chair"]).json()["official"]
    assert home["pending_expenses"] == 0

    again = _call(client, "post", f"{url}/reject", world["chair"])
    assert again.json()["error"]["reason"] == "expense_decided"
    listed = _call(client, "get", "/api/v1/chama/expenses?status=approved", world["chair"])
    assert [e["expense_id"] for e in listed.json()["expenses"]] == [expense["expense_id"]]
    missing = _call(client, "post", f"/api/v1/chama/expenses/{uuid.uuid4()}/reject", world["chair"])
    assert missing.status_code == 404
    with chama_context(world["chama_id"]):
        assert account_balance(LedgerAccount.EXPENSES) == 800_00


def test_bad_input_and_a_bad_status_filter_are_validation_errors(client):
    world = _http_world(client)
    _fresh_pin(client, world["treasurer"], TREASURER_PHONE)
    body = {**BODY, "category": "other", "spent_on": TODAY.isoformat()}
    refused = _call(client, "post", "/api/v1/chama/expenses", world["treasurer"], body)
    assert refused.status_code == 400
    bad = _call(client, "get", "/api/v1/chama/expenses?status=paid", world["treasurer"])
    assert bad.status_code == 400


def test_members_can_neither_list_nor_record_expenses(client):
    world = _http_world(client)
    from tests.test_ledger import _member

    _member(world["chama_id"], MEMBER_PHONE)
    member = _login(MEMBER_PHONE, "install-expense-member")
    _call(client, "post", "/api/v1/auth/switch-chama", member, {"chama_id": str(world["chama_id"])})
    assert _call(client, "get", "/api/v1/chama/expenses", member).status_code == 403
    body = {**BODY, "spent_on": TODAY.isoformat()}
    assert _call(client, "post", "/api/v1/chama/expenses", member, body).status_code == 403


def test_a_lone_official_is_told_to_add_another_over_http(client):
    chair = _login(CHAIR_PHONE, "install-expense-lone")
    _call(client, "post", "/api/v1/chamas", chair, {"name": "Solo"})
    _fresh_pin(client, chair, CHAIR_PHONE)
    body = {**BODY, "spent_on": TODAY.isoformat()}
    refused = _call(client, "post", "/api/v1/chama/expenses", chair, body)
    assert refused.status_code == 409
    assert refused.json()["error"]["reason"] == "needs_second_official"
