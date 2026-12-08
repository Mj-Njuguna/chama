"""Lending jobs (Celery Beat). Times are in the beat schedule (settings).

``dispatch(job)`` fans out one task per active chama, spread over
``CONTRIBUTIONS_JOB_JITTER_SECONDS``. Both jobs are idempotent: interest is booked once per
installment (ledger key ``installment:{id}:interest``), and expiry only moves rows that are
still open.
"""

import random
import uuid
from datetime import date, timedelta

from celery import shared_task
from django.conf import settings
from django.utils import timezone

from apps.lending.applications import business_date, expire
from apps.lending.repayments import book_due_interest
from core.tenancy import active_chama_ids, chama_context

JOBS = ("book_interest", "expire_requests", "pre_reminders", "due_reminders")
PRE_REMINDER_DAYS = 3


@shared_task(name="apps.lending.tasks.dispatch")  # type: ignore[untyped-decorator]
def dispatch(job: str) -> int:
    if job not in JOBS:
        raise ValueError(job)
    task = {
        "book_interest": book_interest,
        "expire_requests": expire_requests,
        "pre_reminders": pre_reminders,
        "due_reminders": due_reminders,
    }[job]
    chamas = active_chama_ids()
    spread = settings.CONTRIBUTIONS_JOB_JITTER_SECONDS
    for chama_id in chamas:
        countdown = random.randint(0, spread) if spread else 0  # noqa: S311  not security
        task.apply_async(kwargs={"chama_id": str(chama_id)}, countdown=countdown)
    return len(chamas)


@shared_task(name="apps.lending.tasks.book_interest")  # type: ignore[untyped-decorator]
def book_interest(chama_id: str) -> int:
    """Charge interest for installments due today or earlier (D-M3-08)."""
    now = timezone.now()
    with chama_context(uuid.UUID(chama_id)):
        return book_due_interest(business_date(now), now)


@shared_task(name="apps.lending.tasks.expire_requests")  # type: ignore[untyped-decorator]
def expire_requests(chama_id: str) -> int:
    """Expire unanswered guarantor requests; cancel loans whose replacement window passed."""
    with chama_context(uuid.UUID(chama_id)):
        return expire(timezone.now())


def _remind(chama_id: str, on: date, kind: str) -> int:
    """One message per installment and kind (key ``installment:{id}:reminder:{kind}``)."""
    from apps.lending.models import Installment, InstallmentStatus, Loan
    from apps.lending.repayments import REPAYABLE
    from apps.notifications.services import format_kes, send_member_message
    from apps.organizations.services import chama_name

    sent = 0
    with chama_context(uuid.UUID(chama_id)):
        name = chama_name(uuid.UUID(chama_id))
        borrowers = dict(Loan.objects.filter(state__in=REPAYABLE).values_list("id", "member_id"))
        for inst in Installment.objects.filter(
            status=InstallmentStatus.OPEN, due_date=on, loan_id__in=list(borrowers)
        ):
            owed = inst.principal_due_minor + inst.interest_due_minor
            if owed <= 0:
                continue
            sent += send_member_message(
                uuid.UUID(chama_id),
                borrowers[inst.loan_id],
                "installment_reminder",
                [name, format_kes(owed), on.isoformat()],
                f"installment:{inst.id}:reminder:{kind}",
            )
    return sent


@shared_task(name="apps.lending.tasks.pre_reminders")  # type: ignore[untyped-decorator]
def pre_reminders(chama_id: str) -> int:
    """Installments due in three days (08:00 Nairobi)."""
    on = business_date(timezone.now()) + timedelta(days=PRE_REMINDER_DAYS)
    return _remind(chama_id, on, "pre")


@shared_task(name="apps.lending.tasks.due_reminders")  # type: ignore[untyped-decorator]
def due_reminders(chama_id: str) -> int:
    """Installments due today (07:00 Nairobi)."""
    return _remind(chama_id, business_date(timezone.now()), "due")
