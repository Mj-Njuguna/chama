"""Staging-only test sign-in (owner, 2026-12-13): a fixed code for allowlisted numbers on a
staging server, changed ONLY at code generation. Everything else (hashing, attempts, limits,
lockouts, sessions) must behave as in production."""

import time
from datetime import timedelta

import pytest
from django.core.checks import run_checks
from django.test import Client
from django.utils import timezone

from apps.accounts import otp
from apps.accounts.models import OtpChallenge
from apps.notifications.otp import SendOutcome
from apps.notifications.staging import StagingOtpSender
from core.api_errors import ApiError
from tests.test_settings import _import_prod

pytestmark = pytest.mark.django_db

TESTER = "+254712000551"
OTHER = "+254712000552"
CODE = "246810"
DEVICE = {"installation_id": "install-staging-1", "platform": "android"}


@pytest.fixture
def staging(settings, fake_senders):
    settings.IS_PRODUCTION = False
    settings.STAGING_TEST_SIGN_IN = True
    settings.STAGING_TEST_NUMBERS = [TESTER]
    settings.STAGING_TEST_CODE = CODE
    return fake_senders


def _sent_code(fake, phone: str) -> str:
    return str(fake.outbox(phone)[-1]["code"])


def _age(phone: str, seconds: int = 61) -> None:
    OtpChallenge.objects.filter(phone=phone).update(
        created_at=timezone.now() - timedelta(seconds=seconds)
    )


def _error(call) -> ApiError:
    with pytest.raises(ApiError) as caught:
        call()
    return caught.value


# ---------------------------------------------------------------- the seam


def test_an_allowlisted_number_gets_the_fixed_code_and_signs_in(staging, client: Client):
    sent = client.post(
        "/api/v1/auth/otp/request", {"phone": TESTER}, content_type="application/json"
    )
    assert sent.status_code == 202
    assert _sent_code(staging, TESTER) == CODE
    challenge = OtpChallenge.objects.get(phone=TESTER)
    assert CODE not in challenge.code_hash  # stored hashed, like any code
    verified = client.post(
        "/api/v1/auth/otp/verify",
        {"challenge_id": sent.json()["challenge_id"], "code": CODE, "device": DEVICE},
        content_type="application/json",
    )
    assert verified.status_code == 200, verified.content


def test_a_number_not_on_the_allowlist_gets_the_normal_random_code(staging, monkeypatch):
    monkeypatch.setattr("apps.accounts.otp.secrets.randbelow", lambda _n: 135_790)
    sent = otp.request_otp(OTHER)
    assert _sent_code(staging, OTHER) == "135790"
    assert _error(lambda: otp.verify_otp(sent.challenge_id, CODE)).error_code == "invalid_code"


def test_production_never_uses_the_fixed_code_even_if_the_flag_leaked(
    staging, settings, monkeypatch
):
    settings.IS_PRODUCTION = True
    monkeypatch.setattr("apps.accounts.otp.secrets.randbelow", lambda _n: 112_233)
    otp.request_otp(TESTER)
    assert _sent_code(staging, TESTER) == "112233"


def test_flag_off_means_random_codes_for_everyone(staging, settings, monkeypatch):
    settings.STAGING_TEST_SIGN_IN = False
    monkeypatch.setattr("apps.accounts.otp.secrets.randbelow", lambda _n: 975_310)
    otp.request_otp(TESTER)
    assert _sent_code(staging, TESTER) == "975310"


# ---------------------------------------------------------------- limits still apply


def test_the_resend_cooldown_and_per_number_limit_still_apply(staging, monkeypatch):
    # Fixed-window counters: pin the clock to the start of a window so none rolls over mid-test.
    start = (int(time.time()) // 900 + 1) * 900
    monkeypatch.setattr("core.ratelimit.time.time", lambda: float(start))
    otp.request_otp(TESTER)
    assert _error(lambda: otp.request_otp(TESTER)).error_code == "rate_limited"  # cooldown
    _age(TESTER)
    otp.request_otp(TESTER)  # the third request in 15 minutes (refused ones count too)
    _age(TESTER)
    limited = _error(lambda: otp.request_otp(TESTER))  # 3 per number per 15 minutes
    assert limited.error_code == "rate_limited"
    assert limited.extra["retry_after"] == 900
    assert len(staging.outbox(TESTER)) == 2


def test_wrong_codes_still_lock_the_number_and_then_the_fixed_code_fails(staging):
    sent = otp.request_otp(TESTER)
    for _ in range(5):
        otp_error = _error(lambda: otp.verify_otp(sent.challenge_id, "000000"))
    assert otp_error.error_code == "locked"
    assert _error(lambda: otp.verify_otp(sent.challenge_id, CODE)).error_code == "locked"
    assert _error(lambda: otp.request_otp(TESTER)).error_code == "locked"


def test_the_fixed_code_works_once_per_challenge(staging):
    sent = otp.request_otp(TESTER)
    otp.verify_otp(sent.challenge_id, CODE)
    assert _error(lambda: otp.verify_otp(sent.challenge_id, CODE)).error_code == "invalid_code"


# ---------------------------------------------------------------- the staging sender


def test_the_staging_sender_accepts_only_an_allowlisted_number_with_the_fixed_code(staging):
    sender = StagingOtpSender()
    assert sender.send_otp(TESTER, CODE, timeout=1) == SendOutcome.ACCEPTED
    assert sender.send_otp(TESTER, "123456", timeout=1) == SendOutcome.UNDELIVERABLE
    assert sender.send_otp(OTHER, CODE, timeout=1) == SendOutcome.UNDELIVERABLE


def test_the_staging_sender_accepts_nothing_when_off_or_in_production(staging, settings):
    settings.IS_PRODUCTION = True
    assert StagingOtpSender().send_otp(TESTER, CODE, timeout=1) == SendOutcome.UNDELIVERABLE
    settings.IS_PRODUCTION = False
    settings.STAGING_TEST_SIGN_IN = False
    assert StagingOtpSender().send_otp(TESTER, CODE, timeout=1) == SendOutcome.UNDELIVERABLE


# ---------------------------------------------------------------- system checks


def _ids() -> set[str]:
    return {m.id for m in run_checks() if m.id and m.id.startswith("notifications.E00")}


def test_checks_refuse_bad_staging_settings(settings):
    settings.IS_PRODUCTION = False
    settings.STAGING_TEST_SIGN_IN = True
    settings.STAGING_TEST_NUMBERS = [TESTER]
    settings.STAGING_TEST_CODE = CODE
    assert "notifications.E006" not in _ids()
    settings.IS_PRODUCTION = True
    assert "notifications.E006" in _ids()
    settings.IS_PRODUCTION = False
    settings.STAGING_TEST_NUMBERS = []
    assert "notifications.E006" in _ids()
    settings.STAGING_TEST_NUMBERS = [f"+2547120006{i:02d}" for i in range(11)]
    assert "notifications.E006" in _ids()
    settings.STAGING_TEST_NUMBERS = [TESTER]
    settings.STAGING_TEST_CODE = "12345"
    assert "notifications.E006" in _ids()


def test_checks_refuse_the_staging_sender_without_the_flag(settings):
    settings.STAGING_TEST_SIGN_IN = False
    settings.OTP_SENDERS = {**settings.OTP_SENDERS, "whatsapp": settings.STAGING_OTP_SENDER}
    assert "notifications.E007" in _ids()


# ---------------------------------------------------------------- production settings

_BASE = {"DJANGO_SECRET_KEY": "k" * 64, "DJANGO_ALLOWED_HOSTS": "api.example.com"}
_STAGING = {
    **_BASE,
    "STAGING_TEST_SIGN_IN": "true",
    "STAGING_TEST_NUMBERS": f"{TESTER}, 0712000552",
    "STAGING_TEST_CODE": CODE,
}


def _prod(monkeypatch, **env: str):
    for key in ("PRODUCTION", "STAGING_TEST_SIGN_IN", "STAGING_TEST_NUMBERS", "STAGING_TEST_CODE"):
        monkeypatch.delenv(key, raising=False)
    return _import_prod(monkeypatch, **env)


def test_prod_is_production_by_default_and_staging_is_off(monkeypatch):
    prod = _prod(monkeypatch, **_BASE)
    assert prod.IS_PRODUCTION is True
    assert prod.STAGING_TEST_SIGN_IN is False
    assert prod.STAGING_OTP_SENDER not in prod.OTP_SENDERS.values()


@pytest.mark.parametrize("production", ["", "true"])  # unset means production
def test_prod_refuses_the_staging_flag_when_production(monkeypatch, production):
    from django.core.exceptions import ImproperlyConfigured

    with pytest.raises(ImproperlyConfigured, match="PRODUCTION"):
        _prod(monkeypatch, **_STAGING, PRODUCTION=production)


@pytest.mark.parametrize(
    ("override", "message"),
    [
        ({"STAGING_TEST_NUMBERS": ""}, "empty"),
        ({"STAGING_TEST_NUMBERS": " , "}, "empty"),
        ({"STAGING_TEST_NUMBERS": "12345"}, "not a valid mobile"),
        (
            {"STAGING_TEST_NUMBERS": ",".join(f"+2547120006{i:02d}" for i in range(11))},
            "at most 10",
        ),
        ({"STAGING_TEST_CODE": ""}, "six digits"),
        ({"STAGING_TEST_CODE": "12345a"}, "six digits"),
    ],
)
def test_prod_refuses_a_bad_staging_configuration(monkeypatch, override, message):
    from django.core.exceptions import ImproperlyConfigured

    env = {**_STAGING, "PRODUCTION": "false", **override}
    with pytest.raises(ImproperlyConfigured, match=message):
        _prod(monkeypatch, **env)


def test_a_valid_staging_configuration_starts(monkeypatch):
    prod = _prod(monkeypatch, **_STAGING, PRODUCTION="false")
    assert prod.IS_PRODUCTION is False
    assert prod.STAGING_TEST_NUMBERS == [TESTER, OTHER]  # normalised to E.164
    assert prod.STAGING_TEST_CODE == CODE
    assert prod.OTP_SENDERS["whatsapp"] == prod.STAGING_OTP_SENDER
