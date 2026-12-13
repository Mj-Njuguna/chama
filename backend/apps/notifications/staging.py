"""The staging OTP sender: delivers nothing, for allowlisted test numbers only (internal).

On a staging server with ``STAGING_TEST_SIGN_IN`` (core.staging), testers already know the fixed
code, so nothing needs to reach a phone. This sender accepts a message only when the number is on
the allowlist AND the code is the fixed test code; anything else is ``undeliverable``, so a real
code is never swallowed and every other number takes the normal path (the next configured
channel, or the usual "could not send" answer). Configured only by ``config/settings/prod.py``
when the staging flag is on; the system check refuses it anywhere else (notifications.E006).
"""

import structlog

from apps.notifications.otp import SendOutcome
from core.staging import staging_test_code

log = structlog.get_logger(__name__)


class StagingOtpSender:
    def send_otp(self, phone_e164: str, code: str, *, timeout: float) -> SendOutcome:
        expected = staging_test_code(phone_e164)
        if expected is None or code != expected:
            return SendOutcome.UNDELIVERABLE
        log.info("otp_staging_not_delivered")  # never the number or the code
        return SendOutcome.ACCEPTED
