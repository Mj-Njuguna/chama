"""M4-03 (D-M4-08): member statement PDFs. A member asks for their own statement with a fresh PIN
(rate limited); a task renders it with WeasyPrint from the app screen's query; a short-lived
signed link downloads it and is never logged; documents are deleted after 24 hours."""

import logging
import uuid
from datetime import date, timedelta
from typing import Any

import pytest
from django.utils import timezone

from apps.organizations.models import Membership
from apps.reports import statements
from apps.reports.models import Document, DocumentStatus
from apps.reports.statements import resolve_period, statement_html
from apps.reports.tasks import purge_documents
from core.tenancy import chama_context
from tests.test_ledger import CHAIR_PHONE, MEMBER_PHONE, TODAY, _call, _fresh_pin, _login, _member

pytestmark = pytest.mark.django_db

ON = date(2026, 12, 13)


@pytest.fixture(autouse=True)
def _fakes(fake_senders):
    return fake_senders


# ---------------------------------------------------------------- periods


def test_this_year_last_year_and_custom_periods():
    assert resolve_period("this_year", None, None, ON) == (date(2026, 1, 1), ON)
    assert resolve_period("last_year", None, None, ON) == (date(2025, 1, 1), date(2025, 12, 31))
    assert resolve_period("custom", date(2026, 3, 1), date(2026, 5, 31), ON) == (
        date(2026, 3, 1),
        date(2026, 5, 31),
    )


@pytest.mark.parametrize(
    ("start", "end", "field", "code"),
    [
        (None, None, "start", "required_for_custom"),
        (date(2026, 5, 1), date(2026, 4, 1), "end", "before_start"),
        (date(2026, 12, 1), date(2026, 12, 14), "end", "in_future"),
        (date(2025, 12, 1), date(2026, 12, 2), "end", "period_too_long"),
    ],
)
def test_bad_custom_periods(start, end, field, code):
    assert resolve_period("custom", start, end, ON) == {field: [code]}


# ---------------------------------------------------------------- over HTTP


@pytest.fixture
def world(client) -> dict[str, Any]:
    chair = _login(CHAIR_PHONE, "install-statement-chair")
    created = _call(client, "post", "/api/v1/chamas", chair, {"name": "Umoja <Savers>"})
    chama_id = uuid.UUID(created.json()["chama_id"])
    member_id = _member(chama_id, MEMBER_PHONE)
    _fresh_pin(client, chair, CHAIR_PHONE)
    receipt = {
        "channel": "bank",
        "reference": "SLIP-STMT-1",
        "amount_minor": 2_500_00,
        "received_on": TODAY.isoformat(),
        "member_id": str(member_id),
    }
    assert _call(client, "post", "/api/v1/chama/receipts", chair, receipt).status_code == 201
    member = _login(MEMBER_PHONE, "install-statement-member")
    _call(client, "post", "/api/v1/auth/switch-chama", member, {"chama_id": str(chama_id)})
    return {"chama_id": chama_id, "member_id": member_id, "member": member, "chair": chair}


def _ask(client, pair, body=None) -> Any:
    return _call(client, "post", "/api/v1/chama/statements", pair, body or {"period": "this_year"})


def test_a_member_gets_their_statement_as_a_pdf_through_a_short_lived_link(
    client, world, django_capture_on_commit_callbacks, caplog
):
    stale = _ask(client, world["member"])
    assert stale.status_code == 403
    assert stale.json()["error"]["code"] in ("step_up_required", "pin_not_set")

    _fresh_pin(client, world["member"], MEMBER_PHONE)
    with django_capture_on_commit_callbacks(execute=True):
        asked = _ask(client, world["member"])
    assert asked.status_code == 202, asked.content
    assert asked.json()["status"] == "pending" and asked.json()["download_url"] is None

    doc_url = f"/api/v1/chama/documents/{asked.json()['document_id']}"
    ready = _call(client, "get", doc_url, world["member"]).json()
    assert ready["status"] == "ready"
    assert (ready["period_start"], ready["period_end"]) == (
        f"{TODAY.year}-01-01",
        TODAY.isoformat(),
    )
    link = ready["download_url"]
    assert link.startswith("/api/v1/documents/download?t=")

    with caplog.at_level(logging.INFO):
        pdf = client.get(link)  # no bearer token: the link is the credential
    assert pdf.status_code == 200
    assert pdf["Content-Type"] == "application/pdf"
    assert pdf["Cache-Control"] == "no-store"
    assert pdf.content.startswith(b"%PDF-")
    token = link.split("t=", 1)[1]
    assert token not in caplog.text  # the request log records the path only

    # Someone else (the chair) cannot read the member's document.
    assert _call(client, "get", doc_url, world["chair"]).status_code == 404


def test_a_tampered_or_expired_link_downloads_nothing(
    client, world, django_capture_on_commit_callbacks, monkeypatch
):
    _fresh_pin(client, world["member"], MEMBER_PHONE)
    with django_capture_on_commit_callbacks(execute=True):
        asked = _ask(client, world["member"])
    doc_url = f"/api/v1/chama/documents/{asked.json()['document_id']}"
    link = _call(client, "get", doc_url, world["member"]).json()["download_url"]
    assert client.get(link + "x").status_code == 404
    assert client.get("/api/v1/documents/download").status_code == 404
    monkeypatch.setattr(statements, "DOWNLOAD_LINK_SECONDS", -1)
    assert client.get(link).status_code == 404


def test_asking_too_often_is_rate_limited(client, world, settings):
    settings.STATEMENT_LIMIT_PER_MEMBER = (1, 3600)
    _fresh_pin(client, world["member"], MEMBER_PHONE)
    assert _ask(client, world["member"]).status_code == 202
    again = _ask(client, world["member"])
    assert again.status_code == 429
    assert again.json()["error"]["code"] == "rate_limited"


def test_a_bad_custom_period_is_refused_before_counting(client, world, settings):
    settings.STATEMENT_LIMIT_PER_MEMBER = (1, 3600)
    _fresh_pin(client, world["member"], MEMBER_PHONE)
    bad = {
        "period": "custom",
        "start": TODAY.isoformat(),
        "end": (TODAY + timedelta(days=1)).isoformat(),
    }
    assert _ask(client, world["member"], bad).status_code == 400
    assert _ask(client, world["member"]).status_code == 202  # the refusal did not use the allowance


# ---------------------------------------------------------------- rendering and clean-up


def _doc(chama_id: uuid.UUID, member_id: uuid.UUID, **fields: Any) -> Document:
    values: dict[str, Any] = {
        "chama_id": chama_id,
        "kind": "statement",
        "member_id": member_id,
        "requested_by_member_id": member_id,
        "period_start": TODAY.replace(month=1, day=1),
        "period_end": TODAY,
        "expires_at": timezone.now() + timedelta(hours=24),
        **fields,
    }
    return Document.objects.create(**values)


def test_the_statement_shows_the_period_balances_and_escapes_names(world):
    with chama_context(world["chama_id"]):
        Membership.objects.filter(id=world["member_id"]).update(roster_name="<b>Wanjiru</b>")
        html = statement_html(_doc(world["chama_id"], world["member_id"]))
    assert "Umoja &lt;Savers&gt;" in html and "&lt;b&gt;Wanjiru&lt;/b&gt;" in html
    assert "<b>Wanjiru" not in html
    assert "KES 2,500.00" in html  # savings at the end of the period and the receipt line


def test_weasyprint_renders_a_real_pdf(world):
    """D-M4-08: the CI render test, with the system libraries and fonts in the image."""
    with chama_context(world["chama_id"]):
        doc = _doc(world["chama_id"], world["member_id"])
        assert statements.render(doc.id) == DocumentStatus.READY
        doc.refresh_from_db()
        assert doc.content is not None
        assert bytes(doc.content).startswith(b"%PDF-")
        assert statements.render(doc.id) == "skipped"  # rendered once


def test_documents_are_deleted_after_24_hours(world):
    with chama_context(world["chama_id"]):
        old = _doc(
            world["chama_id"], world["member_id"], expires_at=timezone.now() - timedelta(minutes=1)
        )
        fresh = _doc(world["chama_id"], world["member_id"])
    assert purge_documents() >= 1
    with chama_context(world["chama_id"]):
        assert not Document.objects.filter(id=old.id).exists()
        assert Document.objects.filter(id=fresh.id).exists()
