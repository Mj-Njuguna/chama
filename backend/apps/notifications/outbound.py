"""The outbound-messages switch: the one gate for every non-OTP message (internal).

Member messages (reminders, receipts, fine and guarantor notices), invitations and push
notifications load their provider ONLY through :func:`outbound_provider`. While
``OUTBOUND_MESSAGES_ENABLED`` is off it returns None, so nothing is handed to a provider and the
caller records the message as not sent. Production keeps it off until STOP opt-out handling
exists (D-M4-16).

One-time codes are deliberately outside this gate: ``apps.notifications.otp`` loads its senders
from ``OTP_SENDERS`` itself, so signing in never depends on this flag.

One narrow exception inside the gate: account-security alert pushes
(:data:`SECURITY_ALERT_PUSH_KINDS`, the PIN set / reset alerts to the user's other devices) still
go out while the switch is off. They carry no amounts or names, go only to the account holder's
own signed-in devices, and are how someone learns their PIN was changed. A provider must still be
configured. The list is pinned by a test; adding to it is an owner decision.
"""

from typing import Any

from django.conf import settings
from django.utils.module_loading import import_string

#: ``Message.error_code`` when the switch held a message back.
OUTBOUND_OFF = "outbound_off"

#: Push kinds sent even while outbound messages are off (owner decision; pinned by a test).
SECURITY_ALERT_PUSH_KINDS: frozenset[str] = frozenset(
    {"pin_set", "pin_reset_requested", "pin_reset_completed", "pin_reset_cancelled"}
)


def outbound_enabled() -> bool:
    return bool(settings.OUTBOUND_MESSAGES_ENABLED)


def outbound_provider(path: str, *, push_kind: str | None = None) -> Any | None:
    """The provider at ``path`` (a dotted path from settings), or None when none is configured or
    outbound messages are switched off. ``push_kind`` in :data:`SECURITY_ALERT_PUSH_KINDS` is the
    only thing that passes while the switch is off."""
    if not path:
        return None
    if not outbound_enabled() and push_kind not in SECURITY_ALERT_PUSH_KINDS:
        return None
    return import_string(path)()
