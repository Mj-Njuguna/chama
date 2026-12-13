"""Expenses (W4.1, D-M4-03) and the cash-on-hand account. Generated, then edited: ``chama_rls``,
composite foreign keys (the recorder and both deciders are members of the same chama), and no
DELETE for the app role (only the decision columns are ever updated)."""

import uuid

import django.db.models.deletion
from django.db import migrations, models

from core.tenancy import chama_rls

FOREIGN_KEYS = """
ALTER TABLE ledger_expense ADD CONSTRAINT ledger_expense_recorder_fk
    FOREIGN KEY (chama_id, recorded_by_member_id) REFERENCES organizations_membership (chama_id, id)
    ON DELETE RESTRICT;
ALTER TABLE ledger_expense ADD CONSTRAINT ledger_expense_approver_fk
    FOREIGN KEY (chama_id, approved_by_member_id) REFERENCES organizations_membership (chama_id, id)
    ON DELETE RESTRICT;
ALTER TABLE ledger_expense ADD CONSTRAINT ledger_expense_rejecter_fk
    FOREIGN KEY (chama_id, rejected_by_member_id) REFERENCES organizations_membership (chama_id, id)
    ON DELETE RESTRICT;
"""
DROP_FOREIGN_KEYS = """
ALTER TABLE ledger_expense DROP CONSTRAINT ledger_expense_rejecter_fk;
ALTER TABLE ledger_expense DROP CONSTRAINT ledger_expense_approver_fk;
ALTER TABLE ledger_expense DROP CONSTRAINT ledger_expense_recorder_fk;
"""
NO_DELETE = "REVOKE DELETE ON ledger_expense FROM app_rw;"
REVERSE_NO_DELETE = "GRANT DELETE ON ledger_expense TO app_rw;"


class Migration(migrations.Migration):
    dependencies = [
        ("ledger", "0002_receipt_allocation"),
        ("organizations", "0003_lending_rules"),
    ]

    operations = [
        migrations.CreateModel(
            name="Expense",
            fields=[
                (
                    "id",
                    models.UUIDField(
                        default=uuid.uuid4, editable=False, primary_key=True, serialize=False
                    ),
                ),
                (
                    "category",
                    models.CharField(
                        choices=[
                            ("welfare_payout", "Welfare Payout"),
                            ("bank_charges", "Bank Charges"),
                            ("meeting_costs", "Meeting Costs"),
                            ("transport", "Transport"),
                            ("stationery", "Stationery"),
                            ("other", "Other"),
                        ],
                        max_length=16,
                    ),
                ),
                (
                    "paid_from",
                    models.CharField(
                        choices=[("mpesa", "Mpesa"), ("bank", "Bank"), ("cash", "Cash")],
                        max_length=8,
                    ),
                ),
                ("amount_minor", models.BigIntegerField()),
                ("spent_on", models.DateField()),
                ("note", models.CharField(blank=True, default="", max_length=200)),
                ("recorded_by_member_id", models.UUIDField()),
                ("approved_by_member_id", models.UUIDField(blank=True, null=True)),
                ("rejected_by_member_id", models.UUIDField(blank=True, null=True)),
                (
                    "status",
                    models.CharField(
                        choices=[
                            ("pending", "Pending"),
                            ("approved", "Approved"),
                            ("rejected", "Rejected"),
                        ],
                        default="pending",
                        max_length=8,
                    ),
                ),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("decided_at", models.DateTimeField(blank=True, null=True)),
            ],
        ),
        migrations.RemoveConstraint(
            model_name="ledgerentry",
            name="ledger_entry_account_valid",
        ),
        migrations.AlterField(
            model_name="ledgerentry",
            name="ledger_account",
            field=models.CharField(
                choices=[
                    ("cash_mpesa", "Cash Mpesa"),
                    ("cash_bank", "Cash Bank"),
                    ("cash_on_hand", "Cash On Hand"),
                    ("unallocated", "Unallocated"),
                    ("member_savings", "Member Savings"),
                    ("fines_receivable", "Fines Receivable"),
                    ("loans_receivable", "Loans Receivable"),
                    ("interest_receivable", "Interest Receivable"),
                    ("fine_income", "Fine Income"),
                    ("interest_income", "Interest Income"),
                    ("expenses", "Expenses"),
                    ("opening_equity", "Opening Equity"),
                ],
                max_length=32,
            ),
        ),
        migrations.AddConstraint(
            model_name="ledgerentry",
            constraint=models.CheckConstraint(
                condition=models.Q(
                    (
                        "ledger_account__in",
                        [
                            "cash_mpesa",
                            "cash_bank",
                            "cash_on_hand",
                            "unallocated",
                            "member_savings",
                            "fines_receivable",
                            "loans_receivable",
                            "interest_receivable",
                            "fine_income",
                            "interest_income",
                            "expenses",
                            "opening_equity",
                        ],
                    )
                ),
                name="ledger_entry_account_valid",
            ),
        ),
        migrations.AddField(
            model_name="expense",
            name="chama",
            field=models.ForeignKey(
                on_delete=django.db.models.deletion.PROTECT,
                related_name="+",
                to="organizations.chama",
            ),
        ),
        migrations.AddIndex(
            model_name="expense",
            index=models.Index(
                fields=["chama", "status", "created_at"], name="ledger_expense_status_idx"
            ),
        ),
        migrations.AddConstraint(
            model_name="expense",
            constraint=models.CheckConstraint(
                condition=models.Q(
                    (
                        "category__in",
                        [
                            "welfare_payout",
                            "bank_charges",
                            "meeting_costs",
                            "transport",
                            "stationery",
                            "other",
                        ],
                    )
                ),
                name="ledger_expense_category_valid",
            ),
        ),
        migrations.AddConstraint(
            model_name="expense",
            constraint=models.CheckConstraint(
                condition=models.Q(("paid_from__in", ["mpesa", "bank", "cash"])),
                name="ledger_expense_paid_from_valid",
            ),
        ),
        migrations.AddConstraint(
            model_name="expense",
            constraint=models.CheckConstraint(
                condition=models.Q(("status__in", ["pending", "approved", "rejected"])),
                name="ledger_expense_status_valid",
            ),
        ),
        migrations.AddConstraint(
            model_name="expense",
            constraint=models.CheckConstraint(
                condition=models.Q(("amount_minor__gt", 0)), name="ledger_expense_amount_positive"
            ),
        ),
        migrations.AddConstraint(
            model_name="expense",
            constraint=models.CheckConstraint(
                condition=models.Q(
                    models.Q(("category", "other"), _negated=True),
                    models.Q(("note", ""), _negated=True),
                    _connector="OR",
                ),
                name="ledger_expense_other_note",
            ),
        ),
        migrations.AddConstraint(
            model_name="expense",
            constraint=models.CheckConstraint(
                condition=models.Q(
                    ("approved_by_member_id__isnull", True),
                    models.Q(
                        ("approved_by_member_id", models.F("recorded_by_member_id")), _negated=True
                    ),
                    _connector="OR",
                ),
                name="ledger_expense_two_people",
            ),
        ),
        migrations.AddConstraint(
            model_name="expense",
            constraint=models.CheckConstraint(
                condition=models.Q(
                    ("rejected_by_member_id__isnull", True),
                    models.Q(
                        ("rejected_by_member_id", models.F("recorded_by_member_id")), _negated=True
                    ),
                    _connector="OR",
                ),
                name="ledger_expense_two_people_reject",
            ),
        ),
        migrations.AddConstraint(
            model_name="expense",
            constraint=models.CheckConstraint(
                condition=models.Q(
                    models.Q(
                        ("approved_by_member_id__isnull", True),
                        ("decided_at__isnull", True),
                        ("rejected_by_member_id__isnull", True),
                        ("status", "pending"),
                    ),
                    models.Q(
                        ("approved_by_member_id__isnull", False),
                        ("decided_at__isnull", False),
                        ("rejected_by_member_id__isnull", True),
                        ("status", "approved"),
                    ),
                    models.Q(
                        ("approved_by_member_id__isnull", True),
                        ("decided_at__isnull", False),
                        ("rejected_by_member_id__isnull", False),
                        ("status", "rejected"),
                    ),
                    _connector="OR",
                ),
                name="ledger_expense_decider",
            ),
        ),
        chama_rls("ledger_expense"),
        migrations.RunSQL(FOREIGN_KEYS, DROP_FOREIGN_KEYS),
        migrations.RunSQL(NO_DELETE, REVERSE_NO_DELETE),
    ]
