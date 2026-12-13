"""Member statement PDFs (M4-03, D-M4-08). Internal to reports.

- A member asks for their OWN statement (fresh PIN, rate limited) for this financial year, last
  financial year, or a custom range of up to 12 months. Until the constitution records a
  financial year, a financial year is the calendar year (an assumption, easy to change).
- A ``Document`` row is created and a Celery task renders the PDF after commit, from the same
  query as the app's statement screen (``contributions.services.statement_entries``).
- The app polls the document; once ready it gets a short-lived signed link. The link is the only
  credential for the download, lives ``DOWNLOAD_LINK_SECONDS``, travels in the query string
  (the request log records the path only) and is never logged.
- Documents and their PDFs are deleted 24 hours after they were made (``purge_documents``).
"""

import uuid
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

from django.conf import settings
from django.core import signing
from django.db import transaction
from django.utils import timezone
from django.utils.html import escape

from apps.contributions.services import statement_entries
from apps.ledger.services import LedgerAccount, balances_by_member
from apps.organizations.services import chama_name, member_names
from apps.reports.models import Document, DocumentKind, DocumentStatus
from core.logging import get_logger

log = get_logger(__name__)

PERIODS = ("this_year", "last_year", "custom")
MAX_CUSTOM_DAYS = 366  # "up to 12 months"
DOCUMENT_TTL = timedelta(hours=24)
DOWNLOAD_LINK_SECONDS = 600
_SALT = "reports.document.download"
_ENTRY_LIMIT = 5_000

_KIND_LABEL = {
    "receipt": "Payment recorded",
    "payment": "M-Pesa payment",
    "allocation": "Payment applied",
    "fine_assessed": "Late fine",
    "fine_waived": "Fine waived",
    "loan_disbursed": "Loan paid out",
    "loan_repayment": "Loan repayment",
    "interest_charged": "Loan interest",
    "shareout": "Shareout",
    "opening_balance": "Opening balance",
    "reversal": "Correction",
}
_ACCOUNT_LABEL = {
    LedgerAccount.MEMBER_SAVINGS: "Savings",
    LedgerAccount.FINES_RECEIVABLE: "Fines owed",
    LedgerAccount.LOANS_RECEIVABLE: "Loan owed",
    LedgerAccount.INTEREST_RECEIVABLE: "Interest owed",
}


def _zone() -> ZoneInfo:
    return ZoneInfo(settings.BUSINESS_TIME_ZONE)


def today() -> date:
    return timezone.localtime(timezone.now(), _zone()).date()


def resolve_period(
    period: str, start: date | None, end: date | None, on: date
) -> tuple[date, date] | dict[str, list[str]]:
    """The statement period, or validation errors."""
    if period == "this_year":
        return date(on.year, 1, 1), on
    if period == "last_year":
        return date(on.year - 1, 1, 1), date(on.year - 1, 12, 31)
    if period != "custom":
        return {"period": ["invalid_choice"]}
    if start is None or end is None:
        return {"start": ["required_for_custom"]}
    if end < start:
        return {"end": ["before_start"]}
    if end > on:
        return {"end": ["in_future"]}
    if (end - start).days + 1 > MAX_CUSTOM_DAYS:
        return {"end": ["period_too_long"]}
    return start, end


@dataclass(frozen=True)
class DocumentView:
    document_id: uuid.UUID
    kind: str
    status: str
    period_start: date
    period_end: date
    created_at: datetime
    expires_at: datetime
    download_url: str | None  # only when ready; short-lived, never log it


def _view(doc: Document) -> DocumentView:
    url = None
    if doc.status == DocumentStatus.READY:
        token = signing.dumps({"d": str(doc.id), "c": str(doc.chama_id)}, salt=_SALT, compress=True)
        url = f"/api/v1/documents/download?t={token}"
    return DocumentView(
        document_id=doc.id,
        kind=doc.kind,
        status=doc.status,
        period_start=doc.period_start,
        period_end=doc.period_end,
        created_at=doc.created_at,
        expires_at=doc.expires_at,
        download_url=url,
    )


def request_statement(
    chama_id: uuid.UUID, member_id: uuid.UUID, start: date, end: date
) -> DocumentView:
    """Create the member's statement document and render it after commit."""
    return _request(chama_id, DocumentKind.STATEMENT, member_id, start, end)


def request_audit_report(
    chama_id: uuid.UUID, official_id: uuid.UUID, start: date, end: date
) -> DocumentView:
    """Create an audit report for the official who asked and render it after commit."""
    return _request(chama_id, DocumentKind.AUDIT_REPORT, official_id, start, end)


def _request(
    chama_id: uuid.UUID, kind: str, member_id: uuid.UUID, start: date, end: date
) -> DocumentView:
    from apps.reports.tasks import render_statement

    doc = Document.objects.create(
        chama_id=chama_id,
        kind=kind,
        member_id=member_id,
        requested_by_member_id=member_id,
        period_start=start,
        period_end=end,
        expires_at=timezone.now() + DOCUMENT_TTL,
    )
    transaction.on_commit(lambda: render_statement.delay(str(chama_id), str(doc.id)))
    return _view(doc)


def document_for(member_id: uuid.UUID, document_id: uuid.UUID) -> DocumentView | None:
    """The member's own, unexpired document (another member's is "not found")."""
    doc = Document.objects.filter(
        id=document_id, member_id=member_id, expires_at__gt=timezone.now()
    ).first()
    return None if doc is None else _view(doc)


def downloadable(token: str) -> tuple[uuid.UUID, uuid.UUID] | None:
    """(chama id, document id) of a valid, unexpired link, or None. Never logs the token."""
    try:
        data = signing.loads(token, salt=_SALT, max_age=DOWNLOAD_LINK_SECONDS)
        return uuid.UUID(data["c"]), uuid.UUID(data["d"])
    except (signing.BadSignature, KeyError, TypeError, ValueError):
        return None


def pdf_bytes(document_id: uuid.UUID) -> tuple[str, bytes] | None:
    """(kind, PDF) of a ready, unexpired document in the current chama context."""
    doc = (
        Document.objects.filter(
            id=document_id, status=DocumentStatus.READY, expires_at__gt=timezone.now()
        )
        .only("kind", "content")
        .first()
    )
    return None if doc is None or doc.content is None else (doc.kind, bytes(doc.content))


# ---------------------------------------------------------------- rendering


def _kes(amount_minor: int) -> str:
    sign = "-" if amount_minor < 0 else ""
    shillings, cents = divmod(abs(amount_minor), 100)
    return f"{sign}KES {shillings:,}.{cents:02d}"


def _start_of(day: date) -> datetime:
    return datetime.combine(day, time.min, tzinfo=_zone())


_CSS = """
@page { size: A4; margin: 18mm 16mm;
  @bottom-center { content: "Page " counter(page) " of " counter(pages);
                   font-size: 9pt; color: #555; } }
body { font-family: "DejaVu Sans", sans-serif; font-size: 10pt; color: #1a1a1a; }
h1 { font-size: 16pt; margin: 0 0 2mm; } .muted { color: #555; }
table { width: 100%; border-collapse: collapse; margin-top: 6mm; }
th, td { text-align: left; padding: 2mm 1.5mm; border-bottom: 0.3mm solid #ddd; }
th { font-size: 9pt; color: #555; } .n { text-align: right; white-space: nowrap; }
.summary td { border: none; padding: 1mm 0; }
"""


def statement_html(doc: Document) -> str:
    """The statement as HTML (escaped), from the same query as the app screen."""
    since, close = _start_of(doc.period_start), _start_of(doc.period_end + timedelta(days=1))
    member = doc.member_id
    name = member_names([member]).get(member, "")
    entries = list(
        reversed(statement_entries(member, limit=_ENTRY_LIMIT, since=since, before=close))
    )

    def owed(account: str) -> int:
        return balances_by_member(account, [member], before=close).get(member, 0)

    savings = -owed(LedgerAccount.MEMBER_SAVINGS)
    loans = owed(LedgerAccount.LOANS_RECEIVABLE) + owed(LedgerAccount.INTEREST_RECEIVABLE)
    fines = owed(LedgerAccount.FINES_RECEIVABLE)
    rows = (
        "".join(
            "<tr><td>{}</td><td>{}</td><td>{}</td><td class='n'>{}</td></tr>".format(
                escape(
                    timezone.localtime(datetime.fromisoformat(e.created_at), _zone()).strftime(
                        "%d %b %Y"
                    )
                ),
                escape(_KIND_LABEL.get(e.kind, e.kind.replace("_", " ").capitalize())),
                escape(_ACCOUNT_LABEL.get(LedgerAccount(e.account), e.account)),
                escape(_kes(e.amount_minor)),
            )
            for e in entries
        )
        or "<tr><td colspan='4'>No activity in this period.</td></tr>"
    )
    generated = timezone.localtime(timezone.now(), _zone()).strftime("%d %b %Y %H:%M")
    period = f"{doc.period_start:%d %b %Y} to {doc.period_end:%d %b %Y}"
    return f"""<!doctype html><html><head><meta charset="utf-8"><style>{_CSS}</style></head><body>
<h1>{escape(chama_name(doc.chama_id))}: member statement</h1>
<p>{escape(name)}<br><span class="muted">{period}</span></p>
<table class="summary">
<tr><td>Savings at the end of the period</td><td class="n">{escape(_kes(savings))}</td></tr>
<tr><td>Loans and interest owed</td><td class="n">{escape(_kes(loans))}</td></tr>
<tr><td>Fines owed</td><td class="n">{escape(_kes(fines))}</td></tr>
</table>
<table><thead><tr><th>Date</th><th>What</th><th>Account</th><th class="n">Amount</th></tr></thead>
<tbody>{rows}</tbody></table>
<p class="muted">Savings: a positive amount added to your savings. Loans and fines: a positive
amount added to what you owe. Generated {escape(generated)} (Africa/Nairobi). This statement is a
record from the chama's books; the money is held in the chama's own accounts.</p>
</body></html>"""


def render(document_id: uuid.UUID) -> str:
    """Render one pending document into a PDF (in the caller's chama context). Returns the new
    status. A failure marks the document failed; the member can ask again."""
    from weasyprint import HTML  # type: ignore[import-untyped]

    doc = Document.objects.filter(id=document_id).first()
    if doc is None or doc.status != DocumentStatus.PENDING:
        return "skipped"
    try:
        if doc.kind == DocumentKind.AUDIT_REPORT:
            from apps.reports.audit import audit_html

            html = audit_html(doc)
        else:
            html = statement_html(doc)
        content = HTML(string=html).write_pdf()
    except Exception:  # deliberately broad: any render failure is reported, never retried blindly
        log.exception("document_render_failed", document_id=str(document_id))
        Document.objects.filter(id=doc.id).update(status=DocumentStatus.FAILED)
        return DocumentStatus.FAILED
    Document.objects.filter(id=doc.id, status=DocumentStatus.PENDING).update(
        status=DocumentStatus.READY, content=content, ready_at=timezone.now()
    )
    return DocumentStatus.READY


def purge_expired() -> int:
    """Delete documents past their 24 hours (current chama context)."""
    deleted, _ = Document.objects.filter(expires_at__lte=timezone.now()).delete()
    return deleted
