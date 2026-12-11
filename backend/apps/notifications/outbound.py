"""The outbound-messages switch: the one gate for every non-OTP message (internal).

Member messages (reminders, receipts, fine and guarantor notices), invitations and push
notifications load their provider ONLY through :func:`outbound_provider`. While
``OUTBOUND_MESSAGES_ENABLED`` is off it returns None, so nothing is handed to a provider and the
caller records the message as not sent. Production keeps it off until STOP opt-out handling
exists (D-M4-16).

One-time codes are deliberately outside this gate: ``apps.notifications.otp`` loads its senders
from ``OTP_SENDERS`` itself, so signing in never depends on this flag.
"""

from typing import Any

from django.conf import settings
from django.utils.module_loading import import_string

#: ``Message.error_code`` when the switch held a message back.
OUTBOUND_OFF = "outbound_off"


def outbound_enabled() -> bool:
    return bool(settings.OUTBOUND_MESSAGES_ENABLED)


def outbound_provider(path: str) -> Any | None:
    """The provider at ``path`` (a dotted path from settings), or None when none is configured or
    outbound messages are switched off."""
    if not path or not outbound_enabled():
        return None
    return import_string(path)()
