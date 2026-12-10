"""Privacy-policy consent (Data Protection Act): GET /me reports it, POST /me/consent records it,
chama endpoints refuse with ``consent_required`` until the current version is accepted, and the
daily job deletes accounts that never consented."""

from datetime import timedelta
from typing import Any

import pytest
from django.conf import settings
from django.db import DatabaseError, connection, transaction
from django.test import Client
from django.urls import get_resolver
from django.utils import timezone

from apps.accounts import sessions
from apps.accounts.consent import purge_candidates, purge_unconsented
from apps.accounts.models import Device, PrivacyConsent, SecurityEvent, User
from apps.accounts.pin import set_first_pin
from apps.accounts.sessions import DeviceInfo, TokenPair, authenticate_access
from apps.accounts.tasks import purge_unconsented_accounts
from apps.organizations.models import Chama, Membership, MembershipStatus
from apps.organizations.roles import Role
from core.tenancy import chama_context, user_context

pytestmark = [pytest.mark.django_db, pytest.mark.no_auto_consent]

PHONE = "+254712000401"
CURRENT = "2026-12-09"


@pytest.fixture(autouse=True)
def _redis(redis_db):
    return redis_db


def _login(user: User, chama: Chama | None = None) -> TokenPair:
    return sessions.login(
        user.id, DeviceInfo("install-consent-1", "android"), chama.id if chama else None
    )


def _h(pair: TokenPair) -> dict[str, str]:
    return {"Authorization": f"Bearer {pair.access_token}"}


def _me(client: Client, pair: TokenPair) -> Any:
    response = client.get("/api/v1/me", headers=_h(pair))
    assert response.status_code == 200, response.content
    return response.json()


def _accept(client: Client, pair: TokenPair, version: str) -> Any:
    return client.post(
        "/api/v1/me/consent",
        {"policy_version": version},
        content_type="application/json",
        headers=_h(pair),
    )


def test_the_policy_version_and_url_are_settings():
    assert settings.PRIVACY_POLICY_VERSION == CURRENT
    assert settings.PRIVACY_POLICY_URL == "https://[YOUR-DOMAIN]/privacy"


def test_a_new_account_must_consent_and_chama_endpoints_refuse_until_then(client):
    pair = _login(User.objects.create_user(PHONE))
    privacy = _me(client, pair)["privacy"]
    assert privacy == {
        "policy_version": CURRENT,
        "policy_url": settings.PRIVACY_POLICY_URL,
        "accepted_version": None,
        "consent_required": True,
    }
    for method, path in (("get", "/api/v1/chamas"), ("get", "/api/v1/chama/home")):
        response = getattr(client, method)(path, headers=_h(pair))
        assert (response.status_code, response.json()["error"]["code"]) == (403, "consent_required")
    created = client.post(
        "/api/v1/chamas", {"name": "Umoja"}, content_type="application/json", headers=_h(pair)
    )
    assert (created.status_code, created.json()["error"]["code"]) == (403, "consent_required")
    # Sign-in, sessions and devices stay reachable.
    assert client.get("/api/v1/auth/devices", headers=_h(pair)).status_code == 200

    accepted = _accept(client, pair, CURRENT)
    assert accepted.status_code == 200, accepted.content
    assert accepted.json()["privacy"]["consent_required"] is False
    assert accepted.json()["privacy"]["accepted_version"] == CURRENT
    assert client.get("/api/v1/chamas", headers=_h(pair)).status_code == 200


def test_accepting_records_one_row_and_one_event_and_is_idempotent(client):
    user = User.objects.create_user(PHONE)
    pair = _login(user)
    assert _accept(client, pair, CURRENT).status_code == 200
    assert _accept(client, pair, CURRENT).status_code == 200
    rows = list(PrivacyConsent.objects.filter(user_id=user.id))
    assert [
        (r.policy_version, r.session_id is not None, r.device_id is not None) for r in rows
    ] == [(CURRENT, True, True)]
    with user_context(user.id):
        assert SecurityEvent.objects.filter(kind="consent_accepted").count() == 1


def test_an_old_or_unknown_version_is_refused(client):
    pair = _login(User.objects.create_user(PHONE))
    response = _accept(client, pair, "2025-01-01")
    assert response.status_code == 409
    assert (response.json()["error"]["code"], response.json()["error"]["reason"]) == (
        "state_conflict",
        "policy_version_changed",
    )
    assert _accept(client, pair, "").status_code == 400


def test_a_new_policy_version_asks_again(client, settings):
    user = User.objects.create_user(PHONE)
    PrivacyConsent.objects.create(user_id=user.id, policy_version=CURRENT)
    pair = _login(user)
    assert client.get("/api/v1/chamas", headers=_h(pair)).status_code == 200
    settings.PRIVACY_POLICY_VERSION = "2027-03-01"
    privacy = _me(client, pair)["privacy"]
    assert (privacy["accepted_version"], privacy["consent_required"]) == (CURRENT, True)
    refused = client.get("/api/v1/chamas", headers=_h(pair))
    assert refused.json()["error"]["code"] == "consent_required"
    assert _accept(client, pair, "2027-03-01").status_code == 200
    assert client.get("/api/v1/chamas", headers=_h(pair)).status_code == 200


def test_consent_rows_cannot_be_changed_or_deleted():
    user = User.objects.create_user(PHONE)
    row = PrivacyConsent.objects.create(user_id=user.id, policy_version=CURRENT)
    for sql in (
        "UPDATE accounts_privacyconsent SET policy_version = 'x' WHERE id = %s",
        "DELETE FROM accounts_privacyconsent WHERE id = %s",
    ):
        with pytest.raises(DatabaseError), transaction.atomic(), connection.cursor() as cursor:
            cursor.execute(sql, [row.id])


def test_only_sign_in_and_account_views_are_exempt():
    """The exempt list is deliberately short: only what a person needs to sign in, manage their
    session and devices, set a PIN, read /me and give consent.

    Invitation accept and decline are NOT exempt. Accepting joins a chama: the chama then holds
    the person's data (roster name, contributions, loans) and they accept the chama's own terms.
    Declining is also a decision recorded against the chama's roster. Both process personal data
    for a chama, so the platform privacy policy must be accepted first; the app shows the consent
    screen before the invitations screen. Listing invitations comes from GET /me, which is
    exempt, so nobody is locked out of seeing them.
    """
    exempt = set()
    for pattern in get_resolver().url_patterns:
        stack = [pattern]
        while stack:
            p = stack.pop()
            if hasattr(p, "url_patterns"):
                stack.extend(p.url_patterns)
                continue
            view = getattr(p.callback, "view_class", None)
            if view is not None and getattr(view, "consent_exempt", False) is True:
                exempt.add(f"{view.__module__}.{view.__name__}")
    accounts = {name for name in exempt if name.startswith("apps.accounts.views.")}
    assert exempt - accounts == {
        "apps.organizations.views.MeView",
        "apps.organizations.views.MeConsentView",
    }
    assert len(accounts) == 17  # every view under /api/v1/auth/ except switch-chama
    assert not {name for name in exempt if "Invitation" in name}


def test_the_clean_up_function_is_locked_down():
    """SECURITY DEFINER with a fixed search_path (no schema hijack), owned by app_owner, and
    executable only by its owner and app_rw: never PUBLIC."""
    with connection.cursor() as cursor:
        cursor.execute(
            "SELECT p.prosecdef, p.proconfig, pg_get_userbyid(p.proowner), p.proacl::text[]"
            " FROM pg_proc p WHERE p.proname = 'purge_unconsented_sign_in'"
        )
        definer, config, owner, acl = cursor.fetchone()
    assert definer is True
    assert config == ["search_path=pg_catalog, pg_temp"]
    assert owner == "app_owner"
    assert sorted(acl) == ["app_owner=X/app_owner", "app_rw=X/app_owner"]


def test_suggested_name_comes_from_the_roster_until_a_name_is_set(client):
    user = User.objects.create_user(PHONE)
    PrivacyConsent.objects.create(user_id=user.id, policy_version=CURRENT)
    chama = Chama.objects.create(name="Umoja")
    with chama_context(chama.id):
        Membership.objects.create(
            chama=chama,
            user=user,
            role=Role.MEMBER,
            status=MembershipStatus.INVITED,
            roster_name="Wanjiku Kamau",
        )
    pair = _login(user)
    assert _me(client, pair)["suggested_name"] == "Wanjiku Kamau"
    named = client.patch(
        "/api/v1/me", {"display_name": "Wanjiku"}, content_type="application/json", headers=_h(pair)
    )
    assert named.status_code == 200
    assert named.json()["suggested_name"] is None


def test_the_privacy_stub_page_is_public(client):
    response = client.get("/privacy")
    assert response.status_code == 200
    assert CURRENT in response.content.decode()


# ---------------------------------------------------------------- clean-up


def _age(user: User, days: int) -> None:
    """Pretend the account and its sessions were created ``days`` ago."""
    when = timezone.now() - timedelta(days=days)
    User.objects.filter(id=user.id).update(created_at=when)
    with connection.cursor() as cursor:
        cursor.execute(
            "UPDATE accounts_authsession SET created_at = %s WHERE user_id = %s", [when, user.id]
        )


def test_an_old_account_that_never_consented_is_deleted_with_its_sign_in_data():
    user = User.objects.create_user(PHONE)
    _login(user)
    _age(user, 31)
    assert purge_candidates(timezone.now()) == [user.id]
    assert purge_unconsented_accounts() == {"deleted": 1, "kept": 0}
    assert not User.objects.filter(id=user.id).exists()
    with connection.cursor() as cursor:
        cursor.execute("SELECT count(*) FROM accounts_authsession WHERE user_id = %s", [user.id])
        assert cursor.fetchone() == (0,)
    assert not Device.objects.filter(user_id=user.id).exists()
    with user_context(user.id):  # the event outlives the account
        assert SecurityEvent.objects.filter(kind="unconsented_account_deleted").count() == 1


def test_accounts_that_must_be_kept_are_kept():
    now = timezone.now()
    consented = User.objects.create_user("+254712000402")
    PrivacyConsent.objects.create(user_id=consented.id, policy_version="2025-01-01")
    recent = User.objects.create_user("+254712000403")
    rostered = User.objects.create_user("+254712000404")
    chama = Chama.objects.create(name="Umoja")
    with chama_context(chama.id):
        Membership.objects.create(
            chama=chama, user=rostered, role=Role.MEMBER, status=MembershipStatus.INVITED
        )
    with_pin = User.objects.create_user("+254712000405")
    pair = _login(with_pin)
    set_first_pin(authenticate_access(pair.access_token), "275931")
    for user in (consented, recent, rostered):
        _login(user)
    for user in (consented, recent, rostered, with_pin):
        _age(user, 31)
    _login(recent)  # signed in again today: a session inside the retention period
    # Any consent, even to an old version, keeps an account out of the clean-up entirely.
    assert consented.id not in purge_candidates(now)
    for user in (recent, rostered, with_pin):
        assert purge_unconsented(user.id, now) is False
        assert User.objects.filter(id=user.id).exists()


def test_a_young_account_is_not_a_candidate_and_the_database_refuses_it_anyway():
    user = User.objects.create_user(PHONE)
    _login(user)
    assert purge_candidates(timezone.now()) == []
    with pytest.raises(DatabaseError, match="too new"), transaction.atomic():
        sessions.delete_unconsented_sessions(user.id)


def test_the_database_refuses_to_delete_sessions_of_a_consented_account():
    user = User.objects.create_user(PHONE)
    _login(user)
    _age(user, 31)
    PrivacyConsent.objects.create(user_id=user.id, policy_version=CURRENT)
    with pytest.raises(DatabaseError, match="has consented"), transaction.atomic():
        sessions.delete_unconsented_sessions(user.id)


def test_the_retention_setting_matches_the_database_function():
    assert settings.UNCONSENTED_ACCOUNT_RETENTION_DAYS == 30
    with connection.cursor() as cursor:
        cursor.execute("SELECT prosrc FROM pg_proc WHERE proname = 'purge_unconsented_sign_in'")
        (source,) = cursor.fetchone()
    assert "interval '30 days'" in source
