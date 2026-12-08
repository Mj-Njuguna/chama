"""Lending event subscribers (internal; registered in ``NotificationsConfig.ready``).

Push payloads carry only a kind and IDs; amounts and names go only into template messages to
the member concerned (consent-gated, WhatsApp first, SMS fallback). Loans are private: nothing
goes to the group feed.
"""

from datetime import timedelta
from zoneinfo import ZoneInfo

from django.conf import settings
from django.utils import timezone

from apps.lending.events import GuarantorRequested, LoanDefaulted, LoanStateChanged
from apps.notifications.feed import notify_push
from apps.notifications.messaging import queue_message
from apps.notifications.text import format_kes
from apps.organizations.services import active_officials, chama_name, member_names, rules_for_chama
from core.tenancy import chama_context

# States that wait for an official's signature.
_TO_SIGN = ("guarantors_approved", "treasurer_review", "chair_approved")


def on_guarantor_requested(event: GuarantorRequested) -> None:
    with chama_context(event.chama_id):
        borrower = member_names([event.borrower_member_id]).get(event.borrower_member_id, "")
        queue_message(
            event.chama_id,
            event.guarantor_member_id,
            "guarantor_request",
            [chama_name(event.chama_id), borrower or "A member", format_kes(event.requested_minor)],
            f"pledge:{event.pledge_id}:request",
        )
        notify_push(
            event.chama_id,
            [event.guarantor_member_id],
            "guarantor_request",
            {"pledge_id": event.pledge_id},
        )


def on_loan_state_changed(event: LoanStateChanged) -> None:
    with chama_context(event.chama_id):
        notify_push(
            event.chama_id, [event.borrower_member_id], "loan_updated", {"loan_id": event.loan_id}
        )
        if event.to_state in _TO_SIGN:
            officials = [
                o.member_id for o in active_officials() if o.member_id != event.borrower_member_id
            ]
            if officials:
                notify_push(event.chama_id, officials, "loan_to_sign", {"loan_id": event.loan_id})


def on_loan_defaulted(event: LoanDefaulted) -> None:
    """Guarantors hear first, with the date after which their savings may be applied."""
    with chama_context(event.chama_id):
        days = rules_for_chama(event.chama_id)["default_notice_days"]
        until = timezone.localtime(
            timezone.now() + timedelta(days=days), ZoneInfo(settings.BUSINESS_TIME_ZONE)
        ).date()
        borrower = member_names([event.borrower_member_id]).get(event.borrower_member_id, "")
        for guarantor in event.guarantor_member_ids:
            queue_message(
                event.chama_id,
                guarantor,
                "guarantor_default_notice",
                [chama_name(event.chama_id), borrower or "a member", until.isoformat()],
                f"default:{event.default_id}:notice:{guarantor}",
            )
        notify_push(
            event.chama_id,
            list(event.guarantor_member_ids),
            "loan_defaulted",
            {"loan_id": event.loan_id},
        )
