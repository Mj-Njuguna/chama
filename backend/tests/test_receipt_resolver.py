"""M4-13: the resolver for manual receipts recorded without a member, and rejecting a fine
waiver. Money moves only through the payment allocation; waivers keep two-person decisions."""

import uuid
from datetime import date
from typing import Any

import pytest
from django.db import IntegrityError, ProgrammingError, connection, transaction

from apps.contributions.fines import (
    WAIVER_REQUESTS_PER_FINE,
    approve_waiver,
    reject_waiver,
    request_waiver,
    waivers,
)
from apps.contributions.models import FineWaiver, Obligation, ObligationStatus
from apps.ledger.models import LedgerTransaction, Receipt, ReceiptAllocation
from apps.ledger.receipts import record_receipt, resolve_receipt, unallocated_receipts
from apps.ledger.services import LedgerAccount, account_balance, member_balance
from apps.notifications.models import FeedEvent
from core.api_errors import ApiError
from core.tenancy import chama_context
from tests.test_contributions import World, _fine
from tests.test_ledger import (
    CHAIR_PHONE,
    MEMBER_PHONE,
    _call,
    _fresh_pin,
    _login,
    _receipt,
)

pytestmark = pytest.mark.django_db

SLIP = 5_000_00


@pytest.fixture(autouse=True)
def _fakes(fake_senders):
    return fake_senders


@pytest.fixture
def chama() -> World:
    return World(phone_prefix="+2547120007")


def _loose(w: World, reference: str = "SLIP0001", amount: int = SLIP) -> uuid.UUID:
    """A receipt recorded without a member (it lands in ``unallocated``)."""
    return record_receipt(
        chama_id=w.chama.id,
        recorded_by_member_id=w.treasurer,
        channel="bank",
        reference=reference,
        amount_minor=amount,
        received_on=date(2026, 11, 20),
        member_id=None,
    ).receipt_id


# ---------------------------------------------------------------- receipt resolver (services)


def test_resolving_moves_the_money_out_of_unallocated_fines_first(chama):
    with chama.ctx():
        fine = _fine(chama, chama.alice)  # KES 200 fine (plus the KES 1,000 contribution)
        receipt_id = _loose(chama)
        assert account_balance(LedgerAccount.UNALLOCATED) == -SLIP
        assert [r.receipt_id for r in unallocated_receipts()] == [receipt_id]

        done = resolve_receipt(chama.chama.id, receipt_id, chama.alice, chama.chair)

        assert (done.status, done.member_id, done.allocated_by_member_id) == (
            "allocated",
            chama.alice,
            chama.chair,
        )
        assert account_balance(LedgerAccount.UNALLOCATED) == 0
        assert member_balance(LedgerAccount.FINES_RECEIVABLE, chama.alice) == 0
        fine.refresh_from_db()
        assert fine.status == ObligationStatus.PAID
        # The KES 200 fine first; the KES 1,000 contribution and the rest are savings.
        assert member_balance(LedgerAccount.MEMBER_SAVINGS, chama.alice) == -4_800_00
        contribution = Obligation.objects.get(member_id=chama.alice, kind="contribution")
        assert contribution.status == ObligationStatus.PAID
        assert unallocated_receipts() == []
        assert LedgerTransaction.objects.filter(key=f"alloc:receipt:{receipt_id}").exists()


def test_the_same_assignment_again_is_a_no_op_and_another_member_a_conflict(chama):
    with chama.ctx():
        receipt_id = _loose(chama)
        resolve_receipt(chama.chama.id, receipt_id, chama.alice, chama.chair)
        txns = LedgerTransaction.objects.count()
        again = resolve_receipt(chama.chama.id, receipt_id, chama.alice, chama.treasurer)
        assert again.allocated_by_member_id == chama.chair  # the first assignment stands
        assert LedgerTransaction.objects.count() == txns
        with pytest.raises(ApiError) as other:
            resolve_receipt(chama.chama.id, receipt_id, chama.bob, chama.chair)
        assert other.value.extra["reason"] == "receipt_already_allocated"
        assert ReceiptAllocation.objects.count() == 1


def test_a_receipt_recorded_for_a_member_is_not_in_the_resolver(chama):
    with chama.ctx():
        view = record_receipt(
            chama_id=chama.chama.id,
            recorded_by_member_id=chama.treasurer,
            channel="mpesa",
            reference="SKL4H2JQ9P",
            amount_minor=SLIP,
            received_on=date(2026, 11, 20),
            member_id=chama.alice,
        )
        assert unallocated_receipts() == []
        for member in (chama.alice, chama.bob):
            with pytest.raises(ApiError) as refused:
                resolve_receipt(chama.chama.id, view.receipt_id, member, chama.chair)
            assert refused.value.extra["reason"] == "receipt_already_allocated"


def test_only_an_active_member_of_this_chama_can_receive_it(chama):
    with chama.ctx():
        receipt_id = _loose(chama)
        with pytest.raises(ApiError) as refused:
            resolve_receipt(chama.chama.id, receipt_id, uuid.uuid4(), chama.chair)
        assert refused.value.extra["reason"] == "member_not_active"
        assert account_balance(LedgerAccount.UNALLOCATED) == -SLIP
        with pytest.raises(LookupError):
            resolve_receipt(chama.chama.id, uuid.uuid4(), chama.alice, chama.chair)


def test_allocations_are_append_only_and_one_per_receipt(chama):
    with chama.ctx():
        receipt_id = _loose(chama)
        resolve_receipt(chama.chama.id, receipt_id, chama.alice, chama.chair)
        for statement in (
            "UPDATE ledger_receiptallocation SET member_id = member_id",
            "DELETE FROM ledger_receiptallocation",
        ):
            denied = pytest.raises(ProgrammingError)
            with denied, transaction.atomic(), connection.cursor() as cursor:
                cursor.execute(statement)
        with pytest.raises(IntegrityError), transaction.atomic():
            ReceiptAllocation.objects.create(
                chama_id=chama.chama.id,
                receipt_id=receipt_id,
                member_id=chama.bob,
                allocated_by_member_id=chama.chair,
            )


def test_another_chamas_receipt_cannot_be_resolved(chama):
    other = World(phone_prefix="+2547120008")
    with other.ctx():
        foreign = _loose(other)
    with chama.ctx():
        assert unallocated_receipts() == []
        with pytest.raises(LookupError):
            resolve_receipt(chama.chama.id, foreign, chama.alice, chama.chair)
    with other.ctx():
        assert Receipt.objects.get(id=foreign).member_id is None
        assert ReceiptAllocation.objects.count() == 0


# ---------------------------------------------------------------- receipt resolver over HTTP


def _ledger_world(client: Any) -> dict[str, Any]:
    from tests.test_ledger import _member

    pair = _login(CHAIR_PHONE, "install-resolver-chair")
    created = _call(client, "post", "/api/v1/chamas", pair, {"name": "Umoja Savers"})
    chama_id = uuid.UUID(created.json()["chama_id"])
    return {"pair": pair, "chama_id": chama_id, "member_id": _member(chama_id, MEMBER_PHONE)}


def test_officials_resolve_receipts_over_http_with_a_fresh_pin(client):
    world = _ledger_world(client)
    _fresh_pin(client, world["pair"], CHAIR_PHONE)
    made = _receipt(client, world, member_id=None, reference="SLIP-77")
    receipt_id = made.json()["receipt_id"]
    assert made.json()["status"] == "unallocated"

    listed = _call(client, "get", "/api/v1/chama/receipts/unallocated", world["pair"]).json()
    assert [r["receipt_id"] for r in listed["receipts"]] == [receipt_id]

    url = f"/api/v1/chama/receipts/{receipt_id}/allocate"
    body = {"member_id": str(world["member_id"])}
    done = _call(client, "post", url, world["pair"], body)
    assert done.status_code == 200, done.content
    assert done.json()["status"] == "allocated"
    assert done.json()["member_id"] == str(world["member_id"])
    assert _call(client, "get", "/api/v1/chama/receipts/unallocated", world["pair"]).json() == {
        "receipts": []
    }
    [row] = _call(client, "get", "/api/v1/chama/receipts", world["pair"]).json()["receipts"]
    assert row["member_id"] == str(world["member_id"]) and row["allocated_by_member_id"]

    unknown = _call(
        client, "post", f"/api/v1/chama/receipts/{uuid.uuid4()}/allocate", world["pair"], body
    )
    assert unknown.status_code == 404


def test_allocating_a_receipt_needs_a_fresh_pin_and_an_official(client):
    world = _ledger_world(client)
    with chama_context(world["chama_id"]):
        receipt_id = Receipt.objects.create(
            chama_id=world["chama_id"],
            channel="bank",
            reference="SLIP99",
            amount_minor=100,
            received_on=date(2026, 11, 20),
            recorded_by_member_id=world["member_id"],
        ).id
    url = f"/api/v1/chama/receipts/{receipt_id}/allocate"
    body = {"member_id": str(world["member_id"])}
    stale = _call(client, "post", url, world["pair"], body)
    assert stale.status_code == 403
    assert stale.json()["error"]["code"] in ("step_up_required", "pin_not_set")

    member_pair = _login(MEMBER_PHONE, "install-resolver-member")
    switch = {"chama_id": str(world["chama_id"])}
    _call(client, "post", "/api/v1/auth/switch-chama", member_pair, switch)
    listed = _call(client, "get", "/api/v1/chama/receipts/unallocated", member_pair)
    assert listed.status_code == 403
    assert _call(client, "post", url, member_pair, body).status_code == 403


# ---------------------------------------------------------------- waiver reject


def test_a_second_official_rejects_a_waiver_and_the_fine_stays_open(chama):
    with chama.ctx():
        fine = _fine(chama, chama.alice)
        waiver = request_waiver(chama.chama.id, fine.id, chama.treasurer, "bereavement")
        txns = LedgerTransaction.objects.count()

        done = reject_waiver(chama.chama.id, waiver.waiver_id, chama.chair)

        assert (done.status, done.rejected_by_member_id, done.approved_by_member_id) == (
            "rejected",
            chama.chair,
            None,
        )
        assert done.decided_at is not None
        fine.refresh_from_db()
        assert fine.status == ObligationStatus.OPEN and fine.balance_minor == 20_000
        assert member_balance(LedgerAccount.FINES_RECEIVABLE, chama.alice) == 20_000
        assert LedgerTransaction.objects.count() == txns  # nothing posted
        assert not FeedEvent.objects.filter(kind="fine_waived").exists()


def test_a_rejection_is_final(chama):
    with chama.ctx():
        fine = _fine(chama, chama.alice)
        waiver = request_waiver(chama.chama.id, fine.id, chama.treasurer, "x")
        reject_waiver(chama.chama.id, waiver.waiver_id, chama.chair)
        for decide in (approve_waiver, reject_waiver):
            with pytest.raises(ApiError) as again:
                decide(chama.chama.id, waiver.waiver_id, chama.chair)
            assert again.value.extra["reason"] == "waiver_decided"
        # The fine is still open, so a new request (a new decision) may follow.
        second = request_waiver(chama.chama.id, fine.id, chama.treasurer, "new evidence")
        assert second.status == "pending"


def test_three_requests_per_fine_and_each_shows_the_earlier_rejections(chama):
    with chama.ctx():
        fine = _fine(chama, chama.alice)
        first = request_waiver(chama.chama.id, fine.id, chama.treasurer, "bereavement")
        assert first.earlier_rejections == ()
        reject_waiver(chama.chama.id, first.waiver_id, chama.chair)
        second = request_waiver(chama.chama.id, fine.id, chama.treasurer, "new evidence")
        assert [
            (r.waiver_id, r.reason, r.rejected_by_member_id) for r in second.earlier_rejections
        ] == [(first.waiver_id, "bereavement", chama.chair)]
        reject_waiver(chama.chama.id, second.waiver_id, chama.chair)
        third = request_waiver(chama.chama.id, fine.id, chama.treasurer, "receipt found")
        assert [r.waiver_id for r in third.earlier_rejections] == [
            first.waiver_id,
            second.waiver_id,
        ]
        # The pending list shows them too, and an earlier waiver never shows later ones.
        listed = {w.waiver_id: w for w in waivers()}
        assert len(listed[third.waiver_id].earlier_rejections) == 2
        assert len(listed[second.waiver_id].earlier_rejections) == 1
        assert listed[first.waiver_id].earlier_rejections == ()
        reject_waiver(chama.chama.id, third.waiver_id, chama.chair)

        with pytest.raises(ApiError) as capped:
            request_waiver(chama.chama.id, fine.id, chama.treasurer, "one more")
        assert capped.value.extra["reason"] == "waiver_limit"
        assert FineWaiver.objects.filter(obligation_id=fine.id).count() == WAIVER_REQUESTS_PER_FINE
        fine.refresh_from_db()
        assert fine.status == ObligationStatus.OPEN


def test_another_fines_rejections_are_not_shown_or_counted(chama):
    with chama.ctx():
        fine = _fine(chama, chama.alice)
        other = _fine(chama, chama.bob)
        for reason in ("a", "b", "c"):
            done = request_waiver(chama.chama.id, other.id, chama.treasurer, reason)
            reject_waiver(chama.chama.id, done.waiver_id, chama.chair)
        mine = request_waiver(chama.chama.id, fine.id, chama.treasurer, "first")
        assert mine.earlier_rejections == ()


def test_the_requester_and_the_fined_member_cannot_reject(chama):
    with chama.ctx():
        fine = _fine(chama, chama.chair)
        waiver = request_waiver(chama.chama.id, fine.id, chama.treasurer, "error")
        for official in (chama.treasurer, chama.chair):
            with pytest.raises(ApiError) as same:
                reject_waiver(chama.chama.id, waiver.waiver_id, official)
            assert same.value.extra["reason"] == "same_official"
        assert FineWaiver.objects.get(id=waiver.waiver_id).status == "pending"


def test_the_database_keeps_rejections_two_person_and_consistent(chama):
    with chama.ctx():
        fine = _fine(chama, chama.alice)
        waiver = request_waiver(chama.chama.id, fine.id, chama.treasurer, "x")
        rows = FineWaiver.objects.filter(id=waiver.waiver_id)
        two_people = pytest.raises(IntegrityError, match="contrib_waiver_two_people_reject")
        with two_people, transaction.atomic():
            rows.update(status="rejected", rejected_by_member_id=chama.treasurer)
        with pytest.raises(IntegrityError, match="contrib_waiver_decider"), transaction.atomic():
            rows.update(status="rejected")  # no decider
        with pytest.raises(IntegrityError, match="contrib_waiver_decider"), transaction.atomic():
            rows.update(status="approved", rejected_by_member_id=chama.chair)


def test_reject_over_http_needs_a_fresh_pin(client):
    world = _ledger_world(client)
    url = f"/api/v1/chama/waivers/{uuid.uuid4()}/reject"
    stale = _call(client, "post", url, world["pair"])
    assert stale.status_code == 403
    _fresh_pin(client, world["pair"], CHAIR_PHONE)
    assert _call(client, "post", url, world["pair"]).status_code == 404
