"""A member's first contribution (D-UI-12, owner 2027-01-01): cycles record their last day, and
contribution obligations record whether they are the member's joining cycle.

Existing cycles get their period end from their frequency. The table forces RLS even for its
owner, so the backfill lifts FORCE for that one statement inside this migration's transaction.
"""

from django.db import migrations, models

BACKFILL = """
ALTER TABLE contributions_cycle NO FORCE ROW LEVEL SECURITY;
UPDATE contributions_cycle SET period_end = CASE
    WHEN frequency = 'weekly' THEN period_start + 6
    ELSE (date_trunc('month', period_start) + interval '1 month' - interval '1 day')::date
END;
ALTER TABLE contributions_cycle FORCE ROW LEVEL SECURITY;
"""


class Migration(migrations.Migration):
    dependencies = [
        ("contributions", "0002_waiver_reject"),
    ]

    operations = [
        migrations.AddField(
            model_name="cycle",
            name="period_end",
            field=models.DateField(null=True),
        ),
        migrations.RunSQL(BACKFILL, migrations.RunSQL.noop),
        migrations.AlterField(
            model_name="cycle",
            name="period_end",
            field=models.DateField(),
        ),
        migrations.AddField(
            model_name="obligation",
            name="joining",
            field=models.BooleanField(default=False),
        ),
    ]
