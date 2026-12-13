"""Generated PDF documents (D-M4-08). Generated, then edited: ``chama_rls`` and composite foreign
keys (the member and the requester belong to the same chama). Rows are deleted after 24 hours,
so the app role keeps DELETE."""

import uuid

import django.db.models.deletion
from django.db import migrations, models

from core.tenancy import chama_rls

FOREIGN_KEYS = """
ALTER TABLE reports_document ADD CONSTRAINT reports_doc_member_fk
    FOREIGN KEY (chama_id, member_id) REFERENCES organizations_membership (chama_id, id)
    ON DELETE RESTRICT;
ALTER TABLE reports_document ADD CONSTRAINT reports_doc_requester_fk
    FOREIGN KEY (chama_id, requested_by_member_id) REFERENCES organizations_membership (chama_id, id)
    ON DELETE RESTRICT;
"""
DROP_FOREIGN_KEYS = """
ALTER TABLE reports_document DROP CONSTRAINT reports_doc_requester_fk;
ALTER TABLE reports_document DROP CONSTRAINT reports_doc_member_fk;
"""


class Migration(migrations.Migration):
    initial = True

    dependencies = [
        ("organizations", "0003_lending_rules"),
    ]

    operations = [
        migrations.CreateModel(
            name="Document",
            fields=[
                (
                    "id",
                    models.UUIDField(
                        default=uuid.uuid4, editable=False, primary_key=True, serialize=False
                    ),
                ),
                ("kind", models.CharField(choices=[("statement", "Statement")], max_length=16)),
                ("member_id", models.UUIDField()),
                ("requested_by_member_id", models.UUIDField()),
                ("period_start", models.DateField()),
                ("period_end", models.DateField()),
                (
                    "status",
                    models.CharField(
                        choices=[("pending", "Pending"), ("ready", "Ready"), ("failed", "Failed")],
                        default="pending",
                        max_length=8,
                    ),
                ),
                ("content", models.BinaryField(blank=True, null=True)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("ready_at", models.DateTimeField(blank=True, null=True)),
                ("expires_at", models.DateTimeField()),
                (
                    "chama",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.PROTECT,
                        related_name="+",
                        to="organizations.chama",
                    ),
                ),
            ],
            options={
                "indexes": [
                    models.Index(fields=["chama", "expires_at"], name="reports_doc_expires_idx"),
                    models.Index(
                        fields=["chama", "member_id", "created_at"], name="reports_doc_member_idx"
                    ),
                ],
                "constraints": [
                    models.CheckConstraint(
                        condition=models.Q(("kind__in", ["statement"])),
                        name="reports_doc_kind_valid",
                    ),
                    models.CheckConstraint(
                        condition=models.Q(("status__in", ["pending", "ready", "failed"])),
                        name="reports_doc_status_valid",
                    ),
                    models.CheckConstraint(
                        condition=models.Q(("period_end__gte", models.F("period_start"))),
                        name="reports_doc_period_ordered",
                    ),
                    models.CheckConstraint(
                        condition=models.Q(
                            models.Q(("status", "ready"), _negated=True),
                            ("content__isnull", False),
                            _connector="OR",
                        ),
                        name="reports_doc_ready_has_content",
                    ),
                ],
            },
        ),
        chama_rls("reports_document"),
        migrations.RunSQL(FOREIGN_KEYS, DROP_FOREIGN_KEYS),
    ]
