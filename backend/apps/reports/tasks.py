"""Reports background jobs: render PDFs, delete them after 24 hours."""

import uuid

from celery import shared_task

from apps.reports.statements import purge_expired, render
from core.tenancy import active_chama_ids, chama_context


@shared_task(name="apps.reports.tasks.render_statement")  # type: ignore[untyped-decorator]
def render_statement(chama_id: str, document_id: str) -> str:
    with chama_context(chama_id):
        return render(uuid.UUID(document_id))


@shared_task(name="apps.reports.tasks.purge_documents")  # type: ignore[untyped-decorator]
def purge_documents() -> int:
    """Hourly: every chama's documents older than 24 hours, with their PDFs."""
    deleted = 0
    for chama_id in active_chama_ids():
        with chama_context(chama_id):
            deleted += purge_expired()
    return deleted
