"""System checks for notifications: fakes never run where they are not allowed."""

from collections.abc import Sequence
from typing import Any

from django.apps import AppConfig
from django.conf import settings
from django.core.checks import CheckMessage, Error, Tags, register

from core.staging import staging_problems

FAKE_MODULE = "apps.notifications.fake."


@register(Tags.security)
def check_no_fake_senders_outside_dev(
    app_configs: Sequence[AppConfig] | None, **kwargs: Any
) -> list[CheckMessage]:
    if settings.MESSAGING_ALLOW_FAKE:
        return []
    errors: list[CheckMessage] = []
    fakes = [ch for ch, path in settings.OTP_SENDERS.items() if path.startswith(FAKE_MODULE)]
    if fakes:
        errors.append(
            Error(
                f"fake OTP senders configured for {sorted(fakes)} where fakes are not allowed",
                id="notifications.E001",
            )
        )
    fake_messages = [
        ch for ch, path in settings.MESSAGE_SENDERS.items() if path.startswith(FAKE_MODULE)
    ]
    if fake_messages:
        errors.append(
            Error(
                f"fake message senders configured for {sorted(fake_messages)}",
                id="notifications.E005",
            )
        )
    if settings.PUSH_PROVIDER.startswith(FAKE_MODULE):
        errors.append(
            Error(
                "the fake push provider is configured where fakes are not allowed",
                id="notifications.E003",
            )
        )
    if settings.INVITE_SENDER.endswith(".FakeInviteSender"):
        errors.append(
            Error(
                "the fake invite sender is configured where fakes are not allowed",
                id="notifications.E004",
            )
        )
    if settings.FAKE_OTP_OUTBOX_ENABLED:
        errors.append(
            Error(
                "the fake OTP outbox is enabled where fakes are not allowed",
                id="notifications.E002",
            )
        )
    return errors


@register(Tags.security)
def check_staging_sign_in(
    app_configs: Sequence[AppConfig] | None, **kwargs: Any
) -> list[CheckMessage]:
    """The staging-only test sign-in (core.staging) never runs where it must not: a production
    deployment, an empty or oversized allowlist, a bad code, or its sender without the flag."""
    errors: list[CheckMessage] = [
        Error(problem, id="notifications.E006") for problem in staging_problems()
    ]
    if settings.STAGING_OTP_SENDER in settings.OTP_SENDERS.values() and (
        not settings.STAGING_TEST_SIGN_IN or settings.IS_PRODUCTION
    ):
        errors.append(
            Error(
                "the staging OTP sender is configured without STAGING_TEST_SIGN_IN",
                id="notifications.E007",
            )
        )
    return errors
