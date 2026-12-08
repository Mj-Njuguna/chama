"""Lending jobs (Celery Beat). Times are in the beat schedule (settings).

``dispatch(job)`` fans out one task per active chama, spread over
``CONTRIBUTIONS_JOB_JITTER_SECONDS``. Both jobs are idempotent: interest is booked once per
installment (ledger key ``installment:{id}:interest``), and expiry only moves rows that are
still open.
"""

import random
import uuid

from celery import shared_task
from django.conf import settings
from django.utils import timezone

from apps.lending.applications import business_date, expire
from apps.lending.repayments import book_due_interest
from core.tenancy import active_chama_ids, chama_context

JOBS = ("book_interest", "expire_requests")


@shared_task(name="apps.lending.tasks.dispatch")  # type: ignore[untyped-decorator]
def dispatch(job: str) -> int:
    if job not in JOBS:
        raise ValueError(job)
    task = {"book_interest": book_interest, "expire_requests": expire_requests}[job]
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
