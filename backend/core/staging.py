"""Staging-only test sign-in (owner decision, 2026-12-13). Shared kernel: imports no app.

A staging server that holds fake data only can let up to :data:`MAX_TEST_NUMBERS` allowlisted
numbers sign in with one fixed code, so testers can use it without an SMS provider. It changes
ONE thing: which code is generated for an allowlisted number (``apps.accounts.otp``). Hashing,
verification, attempt limits, rate limits, lockouts and sessions are untouched, so a wrong code,
a burst of requests or a locked number behave exactly as in production.

Refused at start-up (``config/settings/prod.py`` and the system check) when the deployment is
production, when the allowlist is empty or too long, or when the code is not six digits.
Off everywhere unless the environment turns it on.
"""

import re
from collections.abc import Iterable

from django.conf import settings
from django.core.exceptions import ImproperlyConfigured

from core.phones import InvalidPhone, normalize_phone

MAX_TEST_NUMBERS = 10
_CODE = re.compile(r"^\d{6}$")


def parse_staging_sign_in(
    *, production: bool, numbers: str, code: str, countries: Iterable[str]
) -> tuple[list[str], str]:
    """The allowlist (E.164, de-duplicated, in order) and the fixed code from the environment.
    Raises ImproperlyConfigured for any configuration that must not start."""
    if production:
        raise ImproperlyConfigured(
            "STAGING_TEST_SIGN_IN is refused while PRODUCTION is set (staging servers only)"
        )
    allowlist: list[str] = []
    for raw in (part.strip() for part in numbers.split(",")):
        if not raw:
            continue
        try:
            phone = normalize_phone(raw, list(countries))
        except InvalidPhone:
            raise ImproperlyConfigured(
                "STAGING_TEST_NUMBERS holds a number that is not a valid mobile number"
            ) from None
        if phone not in allowlist:
            allowlist.append(phone)
    if not allowlist:
        raise ImproperlyConfigured("STAGING_TEST_SIGN_IN is on but STAGING_TEST_NUMBERS is empty")
    if len(allowlist) > MAX_TEST_NUMBERS:
        raise ImproperlyConfigured(
            f"STAGING_TEST_NUMBERS allows at most {MAX_TEST_NUMBERS} numbers"
        )
    if not _CODE.fullmatch(code):
        raise ImproperlyConfigured("STAGING_TEST_CODE must be exactly six digits")
    return allowlist, code


def staging_problems() -> list[str]:
    """What is wrong with the loaded staging settings (empty when off or valid)."""
    if not settings.STAGING_TEST_SIGN_IN:
        return []
    problems = []
    if settings.IS_PRODUCTION:
        problems.append("STAGING_TEST_SIGN_IN is on in a production deployment")
    numbers = list(settings.STAGING_TEST_NUMBERS)
    if not numbers:
        problems.append("STAGING_TEST_SIGN_IN is on but the allowlist is empty")
    if len(numbers) > MAX_TEST_NUMBERS:
        problems.append(f"the staging allowlist holds more than {MAX_TEST_NUMBERS} numbers")
    if not _CODE.fullmatch(str(settings.STAGING_TEST_CODE)):
        problems.append("the staging test code is not six digits")
    return problems


def staging_test_code(phone_e164: str) -> str | None:
    """The fixed code for an allowlisted number on a valid staging server; otherwise None."""
    if not settings.STAGING_TEST_SIGN_IN or staging_problems():
        return None
    if phone_e164 not in settings.STAGING_TEST_NUMBERS:
        return None
    return str(settings.STAGING_TEST_CODE)
