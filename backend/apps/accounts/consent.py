"""Platform privacy-policy consent (Data Protection Act). Internal to ``accounts``.

Every user accepts the current policy version (``PRIVACY_POLICY_VERSION``) before using any
chama endpoint. The session middleware refuses other endpoints with ``consent_required``
(views that must stay reachable declare ``consent_exempt = True``). A new policy version asks
everyone again. Consent rows are append-only proof; the one module that reads or writes them.

Accounts that signed in but never accepted any version are deleted after
``UNCONSENTED_ACCOUNT_RETENTION_DAYS`` (``purge_unconsented``), unless something else still
holds them: a membership (the chama's roster) or a PIN.
"""

import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta

import structlog
from django.conf import settings
from django.db import IntegrityError, transaction
from rest_framework import status

from apps.accounts.audit import ip_hash, record_security_event
from apps.accounts.devices import delete_devices
from apps.accounts.models import PrivacyConsent, SecurityEventKind, User
from apps.accounts.pin import has_pin
from apps.accounts.sessions import (
    SessionIdentity,
    delete_unconsented_sessions,
    signed_in_since,
)
from core.api_errors import ApiError, state_conflict

log = structlog.get_logger(__name__)


@dataclass(frozen=True)
class ConsentStatus:
    current_version: str
    policy_url: str
    # The latest version this user accepted, or None if they never accepted one.
    accepted_version: str | None

    @property
    def required(self) -> bool:
        return self.accepted_version != self.current_version


def consent_required() -> ApiError:
    """403: the current privacy policy has not been accepted; the app shows the consent screen."""
    return ApiError(
        "consent_required",
        "Accept the privacy policy to continue.",
        status_code=status.HTTP_403_FORBIDDEN,
    )


def is_current(user_id: uuid.UUID) -> bool:
    return PrivacyConsent.objects.filter(
        user_id=user_id, policy_version=settings.PRIVACY_POLICY_VERSION
    ).exists()


def status_for(user_id: uuid.UUID) -> ConsentStatus:
    latest = (
        PrivacyConsent.objects.filter(user_id=user_id)
        .order_by("-accepted_at")
        .values_list("policy_version", flat=True)
        .first()
    )
    if is_current(user_id):  # never ask again for the current version, whatever came after it
        latest = settings.PRIVACY_POLICY_VERSION
    return ConsentStatus(settings.PRIVACY_POLICY_VERSION, settings.PRIVACY_POLICY_URL, latest)


def accept(identity: SessionIdentity, policy_version: str, *, ip: str | None = None) -> None:
    """Record that the caller accepted ``policy_version``, which must be the current one.
    Accepting the same version again changes nothing."""
    if policy_version != settings.PRIVACY_POLICY_VERSION:
        raise state_conflict(
            "policy_version_changed", "The privacy policy changed. Read the new version."
        )
    try:
        with transaction.atomic():
            PrivacyConsent.objects.create(
                user_id=identity.user_id,
                policy_version=policy_version,
                session_id=identity.session_id,
                device_id=identity.device_id,
                ip_hash=ip_hash(ip) if ip else "",
            )
            record_security_event(
                SecurityEventKind.CONSENT_ACCEPTED,
                user_id=identity.user_id,
                device_id=identity.device_id,
                session_id=identity.session_id,
                ip=ip,
            )
    except IntegrityError:
        return  # accepted already (or at the same moment on another request)


# ---------------------------------------------------------------- clean-up


def _retention() -> timedelta:
    return timedelta(days=settings.UNCONSENTED_ACCOUNT_RETENTION_DAYS)


def purge_candidates(now: datetime, limit: int = 500) -> list[uuid.UUID]:
    """Accounts created before the retention period that never accepted any policy version."""
    consented = PrivacyConsent.objects.values("user_id")
    return list(
        User.objects.filter(created_at__lt=now - _retention())
        .exclude(id__in=consented)
        .order_by("created_at")
        .values_list("id", flat=True)[:limit]
    )


def purge_unconsented(user_id: uuid.UUID, now: datetime) -> bool:
    """Delete one account that never consented: its sessions (with their retired tokens and push
    tokens), devices and the user row. Returns False, deleting nothing, when the account is kept:
    it consented meanwhile, signed in during the retention period, holds a PIN, or is on a
    chama's roster (any membership, including an open invitation)."""
    from apps.organizations.services import memberships_for_user

    if is_current(user_id) or PrivacyConsent.objects.filter(user_id=user_id).exists():
        return False
    if signed_in_since(user_id, now - _retention()):
        return False
    if has_pin(user_id) or memberships_for_user(user_id):
        return False
    with transaction.atomic():
        user = User.objects.select_for_update().filter(id=user_id).first()
        if user is None:
            return False
        sessions = delete_unconsented_sessions(user_id)
        devices = delete_devices(user_id)
        user.delete()
        record_security_event(
            SecurityEventKind.UNCONSENTED_ACCOUNT_DELETED,
            user_id=user_id,
            metadata={"count": min(sessions, 9999)},
        )
    log.info("unconsented_account_deleted", sessions=sessions, devices=devices)
    return True
