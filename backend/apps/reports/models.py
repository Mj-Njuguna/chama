"""Generated PDF documents (D-M4-08). Internal to reports.

A row is created when a member asks for their statement; a Celery task renders the PDF into
``content``. Rows (and their PDFs) are deleted 24 hours after they were made. The PDF lives in
the database rather than on a disk so the worker that renders it and the web process that serves
it never need to share a filesystem.
"""

import uuid
from typing import ClassVar

from django.db import models


class DocumentKind(models.TextChoices):
    STATEMENT = "statement"  # a member's own statement
    AUDIT_REPORT = "audit_report"  # an official's audit report of the chama (M4-04)


class DocumentStatus(models.TextChoices):
    PENDING = "pending"
    READY = "ready"
    FAILED = "failed"


class Document(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    chama = models.ForeignKey("organizations.Chama", on_delete=models.PROTECT, related_name="+")
    kind = models.CharField(max_length=16, choices=DocumentKind.choices)
    # Whose document: for a statement the member themself, for an audit report the official
    # who asked (only they can open it).
    member_id = models.UUIDField()
    requested_by_member_id = models.UUIDField()
    period_start = models.DateField()
    period_end = models.DateField()
    status = models.CharField(
        max_length=8, choices=DocumentStatus.choices, default=DocumentStatus.PENDING
    )
    content = models.BinaryField(null=True, blank=True, editable=False)
    created_at = models.DateTimeField(auto_now_add=True)
    ready_at = models.DateTimeField(null=True, blank=True)
    expires_at = models.DateTimeField()

    class Meta:
        constraints: ClassVar = [
            models.CheckConstraint(
                condition=models.Q(kind__in=DocumentKind.values), name="reports_doc_kind_valid"
            ),
            models.CheckConstraint(
                condition=models.Q(status__in=DocumentStatus.values),
                name="reports_doc_status_valid",
            ),
            models.CheckConstraint(
                condition=models.Q(period_end__gte=models.F("period_start")),
                name="reports_doc_period_ordered",
            ),
            models.CheckConstraint(
                condition=~models.Q(status="ready") | models.Q(content__isnull=False),
                name="reports_doc_ready_has_content",
            ),
        ]
        indexes: ClassVar = [
            models.Index(fields=["chama", "expires_at"], name="reports_doc_expires_idx"),
            models.Index(
                fields=["chama", "member_id", "created_at"], name="reports_doc_member_idx"
            ),
        ]

    def __str__(self) -> str:
        return str(self.id)


class ShareoutStatus(models.TextChoices):
    PENDING = "pending"  # waiting for two officials to sign the plan's hash
    POSTED = "posted"  # posted to the ledger; final
    STALE = "stale"  # the numbers changed, or a newer plan replaced it; never posts


class Shareout(models.Model):
    """One year-end shareout plan (owner, 2026-12-13). ``plan`` is the exact set of numbers that
    will be posted and ``plan_hash`` its SHA-256; two officials sign that hash with their PIN, and
    the server refuses to post when the recomputed plan no longer matches it."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    chama = models.ForeignKey("organizations.Chama", on_delete=models.PROTECT, related_name="+")
    period_start = models.DateField()
    period_end = models.DateField()
    reserve_percent = models.PositiveSmallIntegerField()
    plan = models.JSONField()
    plan_hash = models.CharField(max_length=64)
    status = models.CharField(
        max_length=8, choices=ShareoutStatus.choices, default=ShareoutStatus.PENDING
    )
    created_by_member_id = models.UUIDField()
    created_at = models.DateTimeField(auto_now_add=True)
    decided_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        constraints: ClassVar = [
            models.UniqueConstraint(fields=["chama", "id"], name="reports_shareout_chama_id_uniq"),
            models.CheckConstraint(
                condition=models.Q(status__in=ShareoutStatus.values),
                name="reports_shareout_status_valid",
            ),
            models.CheckConstraint(
                condition=models.Q(period_end__gte=models.F("period_start")),
                name="reports_shareout_period_ordered",
            ),
            models.CheckConstraint(
                condition=models.Q(reserve_percent__lte=100),
                name="reports_shareout_reserve_percent",
            ),
            models.CheckConstraint(
                condition=models.Q(plan_hash__regex=r"^[0-9a-f]{64}$"),
                name="reports_shareout_hash_shape",
            ),
            models.CheckConstraint(
                condition=models.Q(status="pending", decided_at__isnull=True)
                | (~models.Q(status="pending") & models.Q(decided_at__isnull=False)),
                name="reports_shareout_decided",
            ),
            # One posted shareout per period start; overlaps are refused under a lock.
            models.UniqueConstraint(
                fields=["chama", "period_start"],
                condition=models.Q(status="posted"),
                name="reports_shareout_one_posted",
            ),
        ]
        indexes: ClassVar = [
            models.Index(fields=["chama", "created_at"], name="reports_shareout_created_idx"),
        ]

    def __str__(self) -> str:
        return str(self.id)


class ShareoutSignature(models.Model):
    """One official's PIN-confirmed signature of one plan hash. Append-only; one per official
    per shareout (the database refuses a second)."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    chama = models.ForeignKey("organizations.Chama", on_delete=models.PROTECT, related_name="+")
    shareout_id = models.UUIDField()
    member_id = models.UUIDField()
    plan_hash = models.CharField(max_length=64)
    signed_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints: ClassVar = [
            models.UniqueConstraint(
                fields=["chama", "shareout_id", "member_id"], name="reports_shsig_one_per_official"
            ),
        ]

    def __str__(self) -> str:
        return str(self.id)
