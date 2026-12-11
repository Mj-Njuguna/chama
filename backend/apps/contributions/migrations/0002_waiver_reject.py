"""Fine waivers can be rejected (M4-13). Generated, then edited: the rejecter is a member of
the same chama (composite foreign key, like the approver)."""

from django.db import migrations, models

FOREIGN_KEY = """
ALTER TABLE contributions_finewaiver ADD CONSTRAINT contrib_waiver_rejecter_fk
    FOREIGN KEY (chama_id, rejected_by_member_id)
    REFERENCES organizations_membership (chama_id, id) ON DELETE RESTRICT;
"""
DROP_FOREIGN_KEY = (
    "ALTER TABLE contributions_finewaiver DROP CONSTRAINT contrib_waiver_rejecter_fk;"
)


class Migration(migrations.Migration):
    dependencies = [
        ("contributions", "0001_contributions"),
        ("organizations", "0003_lending_rules"),
    ]

    operations = [
        migrations.RemoveConstraint(
            model_name="finewaiver",
            name="contrib_waiver_status_valid",
        ),
        migrations.AddField(
            model_name="finewaiver",
            name="rejected_by_member_id",
            field=models.UUIDField(blank=True, null=True),
        ),
        migrations.AlterField(
            model_name="finewaiver",
            name="status",
            field=models.CharField(
                choices=[
                    ("pending", "Pending"),
                    ("approved", "Approved"),
                    ("rejected", "Rejected"),
                ],
                default="pending",
                max_length=8,
            ),
        ),
        migrations.AddConstraint(
            model_name="finewaiver",
            constraint=models.CheckConstraint(
                condition=models.Q(("status__in", ["pending", "approved", "rejected"])),
                name="contrib_waiver_status_valid",
            ),
        ),
        migrations.AddConstraint(
            model_name="finewaiver",
            constraint=models.CheckConstraint(
                condition=models.Q(
                    ("rejected_by_member_id__isnull", True),
                    models.Q(
                        models.Q(
                            ("rejected_by_member_id", models.F("requested_by_member_id")),
                            _negated=True,
                        ),
                        models.Q(("rejected_by_member_id", models.F("member_id")), _negated=True),
                    ),
                    _connector="OR",
                ),
                name="contrib_waiver_two_people_reject",
            ),
        ),
        migrations.AddConstraint(
            model_name="finewaiver",
            constraint=models.CheckConstraint(
                condition=models.Q(
                    models.Q(
                        ("approved_by_member_id__isnull", True),
                        ("rejected_by_member_id__isnull", True),
                        ("status", "pending"),
                    ),
                    models.Q(
                        ("approved_by_member_id__isnull", False),
                        ("rejected_by_member_id__isnull", True),
                        ("status", "approved"),
                    ),
                    models.Q(
                        ("approved_by_member_id__isnull", True),
                        ("rejected_by_member_id__isnull", False),
                        ("status", "rejected"),
                    ),
                    _connector="OR",
                ),
                name="contrib_waiver_decider",
            ),
        ),
        migrations.RunSQL(FOREIGN_KEY, DROP_FOREIGN_KEY),
    ]
