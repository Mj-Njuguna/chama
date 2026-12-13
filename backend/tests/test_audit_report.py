"""M4-04 (D-M4-08): the officials' audit report PDF. Officials only, fresh PIN, rate limited,
opened only by the official who asked; it lists the cashbook, expenses and waivers with who
recorded and who decided, loan signatures, and what is still owed."""

import uuid
from datetime import date, timedelta
from typing import Any

import pytest
from django.utils import timezone

from apps.contributions.fines import approve_waiver, request_waiver
from apps.ledger.expenses import approve_expense, record_expense
from apps.ledger.services import LedgerAccount, Line, post
from apps.organizations.models import Membership
from apps.reports import statements
from apps.reports.audit import audit_html
from apps.reports.models import Document, DocumentStatus
from tests.test_contributions import World, _fine
from tests.test_ledger import CHAIR_PHONE, MEMBER_PHONE, TODAY, _call, _fresh_pin, _login, _member

pytestmark = pytest.mark.django_db

TREASURER_PHONE = "+254712000204"


@pytest.fixture(autouse=True)
def _fakes(fake_senders):
    return fake_senders


def _audit_doc(w: World, start: date, end: date) -> Document:
    return Document.objects.create(
        chama_id=w.chama.id,
        kind="audit_report",
        member_id=w.chair,
        requested_by_member_id=w.chair,
        period_start=start,
        period_end=end,
        expires_at=timezone.now() + timedelta(hours=24),
    )


def test_the_report_names_who_recorded_and_who_decided(fake_senders):
    w = World(phone_prefix="+2547120012")
    with w.ctx():
        Membership.objects.filter(id=w.treasurer).update(roster_name="Achieng <T>")
        Membership.objects.filter(id=w.chair).update(roster_name="Kamau")
        Membership.objects.filter(id=w.alice).update(roster_name="Wanjiru")
        post(
            w.chama.id,
            "receipt",
            f"test-save:{uuid.uuid4()}",
            [
                Line(LedgerAccount.CASH_BANK, 3_000_00),
                Line(LedgerAccount.MEMBER_SAVINGS, -3_000_00, w.alice),
            ],
            member_id=w.alice,
            memo="bank SLIP-1",
        )
        expense = record_expense(
            chama_id=w.chama.id,
            recorded_by_member_id=w.treasurer,
            category="stationery",
            paid_from="bank",
            amount_minor=450_00,
            spent_on=TODAY,
        )
        approve_expense(w.chama.id, expense.expense_id, w.chair)
        fine = _fine(w, w.alice)  # a KES 200 fine (its own dates are in the past)
        waiver = request_waiver(w.chama.id, fine.id, w.treasurer, "bereavement")
        approve_waiver(w.chama.id, waiver.waiver_id, w.chair)

        html = audit_html(_audit_doc(w, TODAY - timedelta(days=30), TODAY))

    assert "Umoja: audit report" in html and "Prepared for Kamau" in html
    assert "Achieng &lt;T&gt;" in html and "Achieng <T>" not in html  # escaped
    assert "Stationery" in html and "KES 450.00" in html
    assert html.index("Achieng &lt;T&gt;") < html.index("Approved")  # recorded by, then status
    assert "bereavement" in html and "Approved" in html
    assert "KES 3,000.00" in html and "Wanjiru" in html  # the receipt in the cashbook
    assert "No loan steps signed." in html
    assert "Cash at the end" in html


def test_an_empty_period_renders_every_section_empty(fake_senders):
    w = World(phone_prefix="+2547120013")
    with w.ctx():
        html = audit_html(_audit_doc(w, date(2025, 1, 1), date(2025, 1, 31)))
    for text in (
        "No money moved.",
        "No expenses.",
        "No waivers.",
        "No loan steps signed.",
        "Nothing owed.",
    ):
        assert text in html


def test_the_audit_report_renders_a_real_pdf(fake_senders):
    w = World(phone_prefix="+2547120014")
    with w.ctx():
        doc = _audit_doc(w, TODAY - timedelta(days=7), TODAY)
        assert statements.render(doc.id) == DocumentStatus.READY
        doc.refresh_from_db()
        assert doc.content is not None and bytes(doc.content).startswith(b"%PDF-")


# ---------------------------------------------------------------- over HTTP


@pytest.fixture
def world(client) -> dict[str, Any]:
    chair = _login(CHAIR_PHONE, "install-audit-chair")
    created = _call(client, "post", "/api/v1/chamas", chair, {"name": "Umoja"})
    chama_id = uuid.UUID(created.json()["chama_id"])
    _member(chama_id, TREASURER_PHONE, role="treasurer")
    _member(chama_id, MEMBER_PHONE)
    pairs = {"chair": chair}
    for key, phone in (("treasurer", TREASURER_PHONE), ("member", MEMBER_PHONE)):
        pairs[key] = _login(phone, f"install-audit-{key}")
        _call(client, "post", "/api/v1/auth/switch-chama", pairs[key], {"chama_id": str(chama_id)})
    return pairs


def test_an_official_gets_the_audit_report_and_only_they_can_open_it(
    client, world, django_capture_on_commit_callbacks
):
    url = "/api/v1/chama/audit-reports"
    stale = _call(client, "post", url, world["chair"], {"period": "this_year"})
    assert stale.status_code == 403
    _fresh_pin(client, world["chair"], CHAIR_PHONE)
    with django_capture_on_commit_callbacks(execute=True):
        asked = _call(client, "post", url, world["chair"], {"period": "last_year"})
    assert asked.status_code == 202, asked.content
    assert asked.json()["kind"] == "audit_report"
    doc_url = f"/api/v1/chama/documents/{asked.json()['document_id']}"
    ready = _call(client, "get", doc_url, world["chair"]).json()
    assert ready["status"] == "ready"
    pdf = client.get(ready["download_url"])
    assert pdf.status_code == 200 and pdf.content.startswith(b"%PDF-")
    assert 'filename="chama-audit-report.pdf"' in pdf["Content-Disposition"]
    # Another official cannot open the chair's report.
    assert _call(client, "get", doc_url, world["treasurer"]).status_code == 404


def test_members_cannot_ask_for_the_audit_report(client, world):
    refused = _call(
        client, "post", "/api/v1/chama/audit-reports", world["member"], {"period": "this_year"}
    )
    assert refused.status_code == 403
    assert refused.json()["error"]["code"] == "permission_denied"
