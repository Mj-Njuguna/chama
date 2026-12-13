"""Year-end shareout plans and their signatures (owner, 2026-12-13). Generated, then edited:
``chama_rls`` on both, composite foreign keys (creator and signers are members of the same chama,
a signature belongs to a shareout of the same chama), signatures append-only, plans never
deleted."""

import uuid

import django.db.models.deletion
from django.db import migrations, models

from core.tenancy import chama_rls

FOREIGN_KEYS = """
ALTER TABLE reports_shareout ADD CONSTRAINT reports_shareout_creator_fk
    FOREIGN KEY (chama_id, created_by_member_id) REFERENCES organizations_membership (chama_id, id)
    ON DELETE RESTRICT;
ALTER TABLE reports_shareoutsignature ADD CONSTRAINT reports_shsig_shareout_fk
    FOREIGN KEY (chama_id, shareout_id) REFERENCES reports_shareout (chama_id, id)
    ON DELETE RESTRICT;
ALTER TABLE reports_shareoutsignature ADD CONSTRAINT reports_shsig_member_fk
    FOREIGN KEY (chama_id, member_id) REFERENCES organizations_membership (chama_id, id)
    ON DELETE RESTRICT;
"""
DROP_FOREIGN_KEYS = """
ALTER TABLE reports_shareoutsignature DROP CONSTRAINT reports_shsig_member_fk;
ALTER TABLE reports_shareoutsignature DROP CONSTRAINT reports_shsig_shareout_fk;
ALTER TABLE reports_shareout DROP CONSTRAINT reports_shareout_creator_fk;
"""
PRIVILEGES = """
REVOKE DELETE ON reports_shareout FROM app_rw;
REVOKE UPDATE, DELETE ON reports_shareoutsignature FROM app_rw;
"""
REVERSE_PRIVILEGES = """
GRANT DELETE ON reports_shareout TO app_rw;
GRANT UPDATE, DELETE ON reports_shareoutsignature TO app_rw;
"""


class Migration(migrations.Migration):
    dependencies = [
        ("organizations", "0003_lending_rules"),
        ("reports", "0002_audit_report"),
    ]

    operations = [
        migrations.CreateModel(
            name="Shareout",
            fields=[
                (
                    "id",
                    models.UUIDField(
                        default=uuid.uuid4, editable=False, primary_key=True, serialize=False
                    ),
                ),
                ("period_start", models.DateField()),
                ("period_end", models.DateField()),
                ("reserve_percent", models.PositiveSmallIntegerField()),
                ("plan", models.JSONField()),
                ("plan_hash", models.CharField(max_length=64)),
                (
                    "status",
                    models.CharField(
                        choices=[("pending", "Pending"), ("posted", "Posted"), ("stale", "Stale")],
                        default="pending",
                        max_length=8,
                    ),
                ),
                ("created_by_member_id", models.UUIDField()),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("decided_at", models.DateTimeField(blank=True, null=True)),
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
                    models.Index(
                        fields=["chama", "created_at"], name="reports_shareout_created_idx"
                    )
                ],
                "constraints": [
                    models.UniqueConstraint(
                        fields=("chama", "id"), name="reports_shareout_chama_id_uniq"
                    ),
                    models.CheckConstraint(
                        condition=models.Q(("status__in", ["pending", "posted", "stale"])),
                        name="reports_shareout_status_valid",
                    ),
                    models.CheckConstraint(
                        condition=models.Q(("period_end__gte", models.F("period_start"))),
                        name="reports_shareout_period_ordered",
                    ),
                    models.CheckConstraint(
                        condition=models.Q(("reserve_percent__lte", 100)),
                        name="reports_shareout_reserve_percent",
                    ),
                    models.CheckConstraint(
                        condition=models.Q(("plan_hash__regex", "^[0-9a-f]{64}$")),
                        name="reports_shareout_hash_shape",
                    ),
                    models.CheckConstraint(
                        condition=models.Q(
                            models.Q(("decided_at__isnull", True), ("status", "pending")),
                            models.Q(
                                models.Q(("status", "pending"), _negated=True),
                                ("decided_at__isnull", False),
                            ),
                            _connector="OR",
                        ),
                        name="reports_shareout_decided",
                    ),
                    models.UniqueConstraint(
                        condition=models.Q(("status", "posted")),
                        fields=("chama", "period_start"),
                        name="reports_shareout_one_posted",
                    ),
                ],
            },
        ),
        migrations.CreateModel(
            name="ShareoutSignature",
            fields=[
                (
                    "id",
                    models.UUIDField(
                        default=uuid.uuid4, editable=False, primary_key=True, serialize=False
                    ),
                ),
                ("shareout_id", models.UUIDField()),
                ("member_id", models.UUIDField()),
                ("plan_hash", models.CharField(max_length=64)),
                ("signed_at", models.DateTimeField(auto_now_add=True)),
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
                "constraints": [
                    models.UniqueConstraint(
                        fields=("chama", "shareout_id", "member_id"),
                        name="reports_shsig_one_per_official",
                    )
                ],
            },
        ),
        chama_rls("reports_shareout"),
        chama_rls("reports_shareoutsignature"),
        migrations.RunSQL(FOREIGN_KEYS, DROP_FOREIGN_KEYS),
        migrations.RunSQL(PRIVILEGES, REVERSE_PRIVILEGES),
    ]
