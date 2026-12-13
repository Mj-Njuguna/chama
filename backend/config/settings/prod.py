"""Production settings. Fails fast on missing configuration."""

import os

from django.core.exceptions import ImproperlyConfigured

from config.settings.base import *  # noqa: F403
from config.settings.base import (
    ALLOWED_COUNTRY_CODES,
    ALLOWED_HOSTS,
    OTP_SENDERS,
    SECRET_KEY,
    SILENCED_SYSTEM_CHECKS,
    STAGING_OTP_SENDER,
)
from core.env import env_bool, env_int
from core.keys import parse_key_ring
from core.staging import parse_staging_sign_in

DEBUG = False

if len(SECRET_KEY) < 50:
    raise ImproperlyConfigured("DJANGO_SECRET_KEY must be set (50+ chars) in production")
if not ALLOWED_HOSTS:
    raise ImproperlyConfigured("DJANGO_ALLOWED_HOSTS must be set in production")

#: the number of trusted proxies decides which IP is the client's; never a default.
if "TRUSTED_PROXY_COUNT" not in os.environ:
    raise ImproperlyConfigured("TRUSTED_PROXY_COUNT must be set explicitly in production")

# Key rings: required from the environment, never the dev default.
for _ring in (
    "AUDIT_HASH_KEYS",
    "OTP_PEPPER_KEYS",
    "AUTH_TOKEN_KEYS",
    "PIN_PEPPER_KEYS",
    "FIELD_ENCRYPTION_KEYS",
    "PHONE_ENCRYPTION_KEYS",
    "PHONE_LOOKUP_KEYS",
):
    if not os.environ.get(_ring):
        raise ImproperlyConfigured(f"{_ring} must be set in production")
    parse_key_ring(_ring, os.environ[_ring])

# Non-OTP outbound messages stay off unless explicitly enabled: there is no STOP opt-out
# handling yet (D-M4-16). Stated here so a base default change cannot turn them on.
OUTBOUND_MESSAGES_ENABLED = env_bool("OUTBOUND_MESSAGES_ENABLED", False)

# A deployment is production unless it says otherwise (PRODUCTION=false on a staging server).
IS_PRODUCTION = env_bool("PRODUCTION", True)
# Staging-only test sign-in (core.staging): fixed code for up to 10 allowlisted numbers, fake data
# only. Refused with PRODUCTION set, with an empty allowlist or a code that is not six digits.
STAGING_TEST_SIGN_IN = env_bool("STAGING_TEST_SIGN_IN", False)
if STAGING_TEST_SIGN_IN:
    STAGING_TEST_NUMBERS, STAGING_TEST_CODE = parse_staging_sign_in(
        production=IS_PRODUCTION,
        numbers=os.environ.get("STAGING_TEST_NUMBERS", ""),
        code=os.environ.get("STAGING_TEST_CODE", ""),
        countries=ALLOWED_COUNTRY_CODES,
    )
    # The test numbers' "delivery": nothing is sent; any other number gets no code from it.
    OTP_SENDERS = {**OTP_SENDERS, "whatsapp": STAGING_OTP_SENDER}

SECURE_PROXY_SSL_HEADER = ("HTTP_X_FORWARDED_PROTO", "https")
SECURE_SSL_REDIRECT = env_bool("DJANGO_SECURE_SSL_REDIRECT", True)
SECURE_REDIRECT_EXEMPT = [r"^healthz$", r"^readyz$"]
SECURE_HSTS_SECONDS = env_int("DJANGO_SECURE_HSTS_SECONDS", 31536000)
SECURE_HSTS_INCLUDE_SUBDOMAINS = True
SECURE_CONTENT_TYPE_NOSNIFF = True
SESSION_COOKIE_SECURE = True
CSRF_COOKIE_SECURE = True
X_FRAME_OPTIONS = "DENY"

SILENCED_SYSTEM_CHECKS = [
    *SILENCED_SYSTEM_CHECKS,
    # The API authenticates with bearer tokens, never cookies, so there is no CSRF surface.
    # Revisit if a cookie-based web dashboard is added (post-MVP).
    "security.W003",
    # HSTS preload is a decision about the production domain, not the code.
    "security.W021",
]
