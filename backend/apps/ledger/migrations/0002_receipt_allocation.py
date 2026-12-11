"""Receipt allocations: the resolver for receipts recorded without a member (M4-13).
Generated, then edited: ``chama_rls``, composite foreign keys (receipt and both members in the
same chama), and append-only for the app role."""

import uuid

import django.db.models.deletion
from django.db import migrations, models

from core.tenancy import chama_rls

FOREIGN_KEYS = """
ALTER TABLE ledger_receiptallocation ADD CONSTRAINT ledger_ralloc_receipt_fk
    FOREIGN KEY (chama_id, receipt_id) REFERENCES ledger_receipt (chama_id, id)
    ON DELETE RESTRICT;
ALTER TABLE ledger_receiptallocation ADD CONSTRAINT ledger_ralloc_member_fk
    FOREIGN KEY (chama_id, member_id) REFERENCES organizations_membership (chama_id, id)
    ON DELETE RESTRICT;
ALTER TABLE ledger_receiptallocation ADD CONSTRAINT ledger_ralloc_by_fk
    FOREIGN KEY (chama_id, allocated_by_member_id) REFERENCES organizations_membership (chama_id, id)
    ON DELETE RESTRICT;
"""
DROP_FOREIGN_KEYS = """
ALTER TABLE ledger_receiptallocation DROP CONSTRAINT ledger_ralloc_by_fk;
ALTER TABLE ledger_receiptallocation DROP CONSTRAINT ledger_ralloc_member_fk;
ALTER TABLE ledger_receiptallocation DROP CONSTRAINT ledger_ralloc_receipt_fk;
"""
APPEND_ONLY = "REVOKE UPDATE, DELETE ON ledger_receiptallocation FROM app_rw;"
REVERSE_APPEND_ONLY = "GRANT UPDATE, DELETE ON ledger_receiptallocation TO app_rw;"


class Migration(migrations.Migration):
    dependencies = [
        ("ledger", "0001_ledger"),
        ("organizations", "0003_lending_rules"),
    ]

    operations = [
        migrations.CreateModel(
            name="ReceiptAllocation",
            fields=[
                (
                    "id",
                    models.UUIDField(
                        default=uuid.uuid4, editable=False, primary_key=True, serialize=False
                    ),
                ),
                ("receipt_id", models.UUIDField()),
                ("member_id", models.UUIDField()),
                ("allocated_by_member_id", models.UUIDField()),
                ("created_at", models.DateTimeField(auto_now_add=True)),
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
                    models.Index(fields=["chama", "member_id"], name="ledger_ralloc_member_idx")
                ],
                "constraints": [
                    models.UniqueConstraint(
                        fields=("chama", "receipt_id"), name="ledger_ralloc_receipt_uniq"
                    )
                ],
            },
        ),
        chama_rls("ledger_receiptallocation"),
        migrations.RunSQL(FOREIGN_KEYS, DROP_FOREIGN_KEYS),
        migrations.RunSQL(APPEND_ONLY, REVERSE_APPEND_ONLY),
    ]
