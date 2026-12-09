"""Accounts background jobs."""

from datetime import timedelta

from celery import shared_task
from django.conf import settings
from django.db.models import Q
from django.utils import timezone

from apps.accounts.models import OtpChallenge, OtpLockout


@shared_task(name="apps.accounts.tasks.purge_otp_records")  # type: ignore[untyped-decorator]
def purge_otp_records() -> dict[str, int]:
    """Delete old challenges and lockouts that no longer matter.

    Both tables are RLS-exempt (they exist before login), so no chama context is needed.
    """
    now = timezone.now()
    cutoff = now - timedelta(hours=settings.OTP_CHALLENGE_RETENTION_HOURS)
    challenges, _ = OtpChallenge.objects.filter(created_at__lt=cutoff).delete()
    quiet = now - timedelta(seconds=settings.OTP_LOCKOUT_RESET_SECONDS)
    lockouts, _ = OtpLockout.objects.filter(
        Q(locked_until__isnull=True) | Q(locked_until__lt=now), last_locked_at__lt=quiet
    ).delete()
    return {"challenges": challenges, "lockouts": lockouts}


@shared_task(name="apps.accounts.tasks.purge_unconsented_accounts")  # type: ignore[untyped-decorator]
def purge_unconsented_accounts() -> dict[str, int]:
    """Delete accounts that signed in but never accepted any privacy policy version within
    ``UNCONSENTED_ACCOUNT_RETENTION_DAYS`` (``apps.accounts.consent.purge_unconsented``).

    Each account is deleted in its own transaction; one that is kept (or fails) does not stop
    the others. Accounts on a chama's roster or holding a PIN are kept.
    """
    from apps.accounts.consent import purge_candidates, purge_unconsented

    now = timezone.now()
    deleted = kept = 0
    for user_id in purge_candidates(now):
        if purge_unconsented(user_id, now):
            deleted += 1
        else:
            kept += 1
    return {"deleted": deleted, "kept": kept}
