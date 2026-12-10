"""POST /api/v1/auth/unlock: the server PIN unlocks the app, then the normal refresh runs.

The PIN is checked before the refresh token is touched; an invalid token never counts an
attempt; unlock and sensitive actions share one lockout; an unlock is never a fresh step-up.
"""

import logging
from datetime import UTC, datetime, timedelta

import pytest
from django.test import Client
from django.utils import timezone

from apps.accounts import pin as pins
from apps.accounts import sessions
from apps.accounts.models import AuthSession, StepUpPin, User
from apps.accounts.sessions import DeviceInfo, TokenPair
from core.api_errors import ApiError
from core.tenancy import user_context

pytestmark = pytest.mark.django_db

PHONE = "+254712345678"
GOOD = "275931"
WRONG = "802461"
URL = "/api/v1/auth/unlock"


class Clock:
    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.now = datetime(2026, 11, 21, 6, 0, tzinfo=UTC)  # 09:00 in Nairobi
        monkeypatch.setattr(timezone, "now", lambda: self.now)

    def advance(self, seconds: float) -> None:
        self.now += timedelta(seconds=seconds)


@pytest.fixture
def clock(monkeypatch) -> Clock:
    return Clock(monkeypatch)


@pytest.fixture(autouse=True)
def limits(redis_db, settings):
    settings.PIN_VERIFY_LIMIT_PER_SESSION = (1000, 900)


@pytest.fixture
def pair(clock) -> TokenPair:
    """A signed-in session whose user has set PIN ``GOOD``."""
    user = User.objects.create_user(PHONE)
    login = sessions.login(user.id, DeviceInfo("install-0001", "android"), None)
    identity = sessions.authenticate_access(login.access_token)
    sessions.mark_step_up(identity, "otp", timezone.now())
    pins.set_first_pin(sessions.authenticate_access(login.access_token), GOOD)
    AuthSession.objects.filter(id=login.session_id).update(step_up_pin_at=None)
    return login


def _unlock(client: Client, refresh_token: str, pin: str):
    return client.post(
        URL, {"refresh_token": refresh_token, "pin": pin}, content_type="application/json"
    )


def _refresh(client: Client, refresh_token: str):
    return client.post(
        "/api/v1/auth/token/refresh",
        {"refresh_token": refresh_token},
        content_type="application/json",
    )


def _code(response) -> str:
    return str(response.json()["error"]["code"])


def _row(pair: TokenPair) -> StepUpPin:
    user_id = AuthSession.objects.get(id=pair.session_id).user_id
    with user_context(user_id):
        return StepUpPin.objects.get(user_id=user_id)


def test_correct_pin_rotates_the_token_once_and_returns_a_pair(client, pair):
    response = _unlock(client, pair.refresh_token, GOOD)
    assert response.status_code == 200
    body = response.json()
    assert body["refresh_token"] != pair.refresh_token
    assert body["session_id"] == str(pair.session_id)
    assert AuthSession.objects.get(id=pair.session_id).refresh_generation == 1
    me = client.get("/api/v1/me", headers={"Authorization": f"Bearer {body['access_token']}"})
    assert me.status_code == 200
    assert _refresh(client, body["refresh_token"]).status_code == 200


def test_unlock_is_not_a_fresh_pin_for_sensitive_actions(client, pair):
    assert _unlock(client, pair.refresh_token, GOOD).status_code == 200
    assert AuthSession.objects.get(id=pair.session_id).step_up_pin_at is None


def test_wrong_pin_leaves_the_token_usable(client, pair):
    response = _unlock(client, pair.refresh_token, WRONG)
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "invalid_pin"
    assert response.json()["error"]["attempts_left"] == 4
    assert AuthSession.objects.get(id=pair.session_id).refresh_generation == 0
    assert _unlock(client, pair.refresh_token, GOOD).status_code == 200


def test_wrong_pin_never_consumes_the_token_for_a_plain_refresh(client, pair):
    _unlock(client, pair.refresh_token, WRONG)
    assert _refresh(client, pair.refresh_token).status_code == 200


@pytest.mark.parametrize("token", ["chm_rt_" + "A" * 43, "not-a-token", ""])
def test_an_invalid_token_does_not_count_an_attempt(client, pair, token):
    response = _unlock(client, token, WRONG)
    assert response.status_code in (400, 401)
    assert _row(pair).failed_attempts == 0
    assert _row(pair).day_failures == 0


def test_a_revoked_session_does_not_count_an_attempt(client, pair):
    sessions.logout(sessions.authenticate_access(pair.access_token))
    response = _unlock(client, pair.refresh_token, WRONG)
    assert (response.status_code, _code(response)) == (401, "session_revoked")
    assert _row(pair).failed_attempts == 0


def test_an_expired_session_does_not_count_an_attempt(client, pair, clock, settings):
    clock.advance(settings.SESSION_MAX_AGE_SECONDS + 1)
    response = _unlock(client, pair.refresh_token, WRONG)
    assert (response.status_code, _code(response)) == (401, "session_expired")
    assert _row(pair).failed_attempts == 0


def test_a_locked_pin_returns_the_wait_and_keeps_the_token(client, pair):
    for _ in range(4):
        assert _unlock(client, pair.refresh_token, WRONG).status_code == 400
    locked = _unlock(client, pair.refresh_token, WRONG)
    assert (locked.status_code, _code(locked)) == (429, "pin_locked")
    assert locked.json()["error"]["retry_after"] == 15 * 60
    still = _unlock(client, pair.refresh_token, GOOD)  # even the right PIN waits
    assert (still.status_code, _code(still)) == (429, "pin_locked")
    assert 0 < still.json()["error"]["retry_after"] <= 15 * 60
    assert AuthSession.objects.get(id=pair.session_id).refresh_generation == 0
    assert AuthSession.objects.get(id=pair.session_id).revoked_at is None


def test_after_a_lock_ends_the_unlock_screen_needs_a_code_sign_in(client, pair, clock):
    for _ in range(5):
        _unlock(client, pair.refresh_token, WRONG)
    clock.advance(15 * 60 + 1)
    response = _unlock(client, pair.refresh_token, GOOD)
    assert (response.status_code, _code(response)) == (403, "step_up_required")


def test_unlock_and_sensitive_actions_share_one_lockout(client, pair):
    identity = sessions.authenticate_access(pair.access_token)
    for _ in range(3):
        with pytest.raises(ApiError):
            pins.verify_pin(identity, WRONG)
    assert _unlock(client, pair.refresh_token, WRONG).json()["error"]["attempts_left"] == 1
    assert _code(_unlock(client, pair.refresh_token, WRONG)) == "pin_locked"
    with pytest.raises(ApiError) as info:
        pins.verify_pin(identity, GOOD)  # an approval is locked too
    assert info.value.error_code == "pin_locked"


def test_a_lost_answer_inside_the_grace_window_gets_the_same_pair(client, pair, clock):
    first = _unlock(client, pair.refresh_token, GOOD).json()
    clock.advance(5)
    again = _unlock(client, pair.refresh_token, GOOD).json()
    assert again["refresh_token"] == first["refresh_token"]
    assert AuthSession.objects.get(id=pair.session_id).refresh_generation == 1


def test_a_lost_answer_still_needs_the_pin(client, pair, clock):
    _unlock(client, pair.refresh_token, GOOD)
    clock.advance(5)
    response = _unlock(client, pair.refresh_token, WRONG)
    assert (response.status_code, _code(response)) == (400, "invalid_pin")


def test_replaying_the_old_token_signs_the_session_out(client, pair, clock):
    new = _unlock(client, pair.refresh_token, GOOD).json()
    clock.advance(60)
    replay = _unlock(client, pair.refresh_token, GOOD)
    assert (replay.status_code, _code(replay)) == (401, "refresh_reused")
    assert AuthSession.objects.get(id=pair.session_id).revoked_at is not None
    assert _code(_refresh(client, new["refresh_token"])) == "session_revoked"


def test_replay_through_plain_refresh_also_signs_out(client, pair, clock):
    _unlock(client, pair.refresh_token, GOOD)
    clock.advance(60)
    assert _code(_refresh(client, pair.refresh_token)) == "refresh_reused"


def test_no_token_or_pin_in_logs(client, pair, caplog):
    caplog.set_level(logging.DEBUG)
    _unlock(client, pair.refresh_token, WRONG)
    _unlock(client, pair.refresh_token, GOOD)
    text = caplog.text
    assert pair.refresh_token not in text
    assert WRONG not in text
    assert GOOD not in text
