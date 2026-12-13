"""Documents can be the officials' audit report (M4-04)."""

from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("organizations", "0003_lending_rules"),
        ("reports", "0001_documents"),
    ]

    operations = [
        migrations.RemoveConstraint(
            model_name="document",
            name="reports_doc_kind_valid",
        ),
        migrations.AlterField(
            model_name="document",
            name="kind",
            field=models.CharField(
                choices=[("statement", "Statement"), ("audit_report", "Audit Report")],
                max_length=16,
            ),
        ),
        migrations.AddConstraint(
            model_name="document",
            constraint=models.CheckConstraint(
                condition=models.Q(("kind__in", ["statement", "audit_report"])),
                name="reports_doc_kind_valid",
            ),
        ),
    ]
