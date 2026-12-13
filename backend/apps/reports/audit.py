"""The officials' audit report PDF (M4-04, D-M4-08). Internal to reports.

One period, the same books the app shows: a summary of cash and results, the cashbook, the
expenses with who recorded and who decided them, the fine waivers with who asked and who
decided, every loan step signed, and what members still owed at the end of the period. Rendered
like a statement (``statements.render``), opened only by the official who asked for it.
"""

import uuid
from datetime import datetime, timedelta

from django.utils import timezone
from django.utils.html import escape

from apps.contributions.services import waivers_between
from apps.ledger.services import (
    CASH_ACCOUNTS,
    LedgerAccount,
    account_movement,
    balances_by_member,
    cash_transactions,
    expenses_between,
)
from apps.lending.services import loan_signatures
from apps.organizations.services import chama_name, member_names
from apps.reports.models import Document

_ROWS_LIMIT = 5_000

_CATEGORY = {
    "welfare_payout": "Welfare payout",
    "bank_charges": "Bank charges",
    "meeting_costs": "Meeting costs",
    "transport": "Transport",
    "stationery": "Stationery",
    "other": "Other",
}


def _section(title: str, head: list[str], rows: list[list[str]], empty: str) -> str:
    cells = "".join(f"<th{_num(h)}>{escape(h)}</th>" for h in head)
    body = (
        "".join(
            "<tr>"
            + "".join(f"<td{_num(head[i])}>{escape(c)}</td>" for i, c in enumerate(r))
            + "</tr>"
            for r in rows
        )
        or f"<tr><td colspan='{len(head)}'>{escape(empty)}</td></tr>"
    )
    table = f"<table><thead><tr>{cells}</tr></thead><tbody>{body}</tbody></table>"
    return f"<h2>{escape(title)}</h2>{table}"


def _num(header: str) -> str:
    return " class='n'" if header in ("Amount", "In / out", "Loan", "Interest", "Fines") else ""


def audit_html(doc: Document) -> str:
    from apps.reports.statements import _CSS, _kes, _start_of, _zone

    since, close = _start_of(doc.period_start), _start_of(doc.period_end + timedelta(days=1))

    def day(at: datetime | str) -> str:
        moment = datetime.fromisoformat(at) if isinstance(at, str) else at
        return timezone.localtime(moment, _zone()).strftime("%d %b %Y")

    cashbook = list(reversed(cash_transactions(_ROWS_LIMIT, since=since, before=close)))
    expenses = expenses_between(since, close)
    waivers = waivers_between(since, close)
    signatures = loan_signatures(since, close)
    owed = {
        account: balances_by_member(account, before=close)
        for account in (
            LedgerAccount.LOANS_RECEIVABLE,
            LedgerAccount.INTEREST_RECEIVABLE,
            LedgerAccount.FINES_RECEIVABLE,
        )
    }
    people: set[uuid.UUID] = set()
    people |= {t.member_id for t in cashbook if t.member_id is not None}
    people |= {e.recorded_by_member_id for e in expenses}
    people |= {e.decided_by_member_id for e in expenses if e.decided_by_member_id is not None}
    people |= {w.member_id for w in waivers} | {w.requested_by_member_id for w in waivers}
    people |= {w.decided_by_member_id for w in waivers if w.decided_by_member_id is not None}
    people |= {s.borrower_member_id for s in signatures} | {s.member_id for s in signatures}
    people |= {m for book in owed.values() for m, v in book.items() if v}
    names = member_names(sorted(people, key=str)) if people else {}

    def who(member: uuid.UUID | None) -> str:
        return "" if member is None else names.get(member, "") or "Member"

    opening = sum(account_movement(a, None, since) for a in CASH_ACCOUNTS)
    closing = sum(account_movement(a, None, close) for a in CASH_ACCOUNTS)
    money_in = sum(t.cash_minor for t in cashbook if t.cash_minor > 0)
    money_out = sum(t.cash_minor for t in cashbook if t.cash_minor < 0)
    interest = -account_movement(LedgerAccount.INTEREST_INCOME, since, close)
    fines = -account_movement(LedgerAccount.FINE_INCOME, since, close)
    spent = account_movement(LedgerAccount.EXPENSES, since, close)

    summary = _section(
        "Summary",
        ["Item", "Amount"],
        [
            ["Cash at the start", _kes(opening)],
            ["Money in", _kes(money_in)],
            ["Money out", _kes(money_out)],
            ["Cash at the end", _kes(closing)],
            ["Loan interest earned", _kes(interest)],
            ["Fines earned", _kes(fines)],
            ["Expenses approved", _kes(spent)],
        ],
        "",
    )
    cash_rows = [
        [
            day(t.created_at),
            t.kind.replace("_", " ").capitalize(),
            t.memo,
            who(t.member_id),
            _kes(t.cash_minor),
        ]
        for t in cashbook
    ]
    expense_rows = [
        [
            e.spent_on,
            _CATEGORY.get(e.category, e.category),
            e.paid_from.capitalize() if e.paid_from != "mpesa" else "M-Pesa",
            _kes(e.amount_minor),
            who(e.recorded_by_member_id),
            who(e.decided_by_member_id),
            e.status.capitalize(),
        ]
        for e in expenses
    ]
    waiver_rows = [
        [
            day(w.created_at),
            who(w.member_id),
            w.reason,
            _kes(w.amount_minor) if w.amount_minor is not None else "",
            who(w.requested_by_member_id),
            who(w.decided_by_member_id),
            w.status.capitalize(),
        ]
        for w in waivers
    ]
    signature_rows = [
        [
            day(s.created_at),
            who(s.borrower_member_id),
            s.step.replace("_", " "),
            who(s.member_id),
            s.decision,
        ]
        for s in signatures
    ]
    members_owing = sorted(
        {m for book in owed.values() for m, v in book.items() if v}, key=lambda m: who(m).lower()
    )
    owed_rows = [
        [
            who(m),
            _kes(owed[LedgerAccount.LOANS_RECEIVABLE].get(m, 0)),
            _kes(owed[LedgerAccount.INTEREST_RECEIVABLE].get(m, 0)),
            _kes(owed[LedgerAccount.FINES_RECEIVABLE].get(m, 0)),
        ]
        for m in members_owing
    ]
    generated = timezone.localtime(timezone.now(), _zone()).strftime("%d %b %Y %H:%M")
    period = f"{doc.period_start:%d %b %Y} to {doc.period_end:%d %b %Y}"
    return (
        f"<!doctype html><html><head><meta charset='utf-8'><style>{_CSS}"
        "h2 { font-size: 12pt; margin: 8mm 0 0; }</style></head><body>"
        f"<h1>{escape(chama_name(doc.chama_id))}: audit report</h1>"
        f"<p class='muted'>{escape(period)}. Prepared for {escape(who(doc.member_id))}.</p>"
        + summary
        + _section(
            "Cashbook", ["Date", "What", "Note", "Member", "In / out"], cash_rows, "No money moved."
        )
        + _section(
            "Expenses",
            ["Spent", "Category", "Paid from", "Amount", "Recorded by", "Decided by", "Status"],
            expense_rows,
            "No expenses.",
        )
        + _section(
            "Fine waivers",
            ["Asked", "Member", "Reason", "Amount", "Asked by", "Decided by", "Status"],
            waiver_rows,
            "No waivers.",
        )
        + _section(
            "Loan approvals",
            ["Date", "Borrower", "Step", "Signed by", "Decision"],
            signature_rows,
            "No loan steps signed.",
        )
        + _section(
            "Still owed at the end",
            ["Member", "Loan", "Interest", "Fines"],
            owed_rows,
            "Nothing owed.",
        )
        + f"<p class='muted'>Generated {escape(generated)} (Africa/Nairobi). A record from the "
        "chama's books; the money is held in the chama's own accounts.</p></body></html>"
    )
