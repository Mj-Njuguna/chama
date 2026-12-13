"""Manual receipts can be cash handed to an official (posted to ``cash_on_hand``)."""

from django.db import migrations, models


class Migration(migrations.Migration):
    dependencies = [
        ("ledger", "0003_expenses"),
        ("organizations", "0003_lending_rules"),
    ]

    operations = [
        migrations.RemoveConstraint(
            model_name="receipt",
            name="ledger_receipt_channel_valid",
        ),
        migrations.AlterField(
            model_name="receipt",
            name="channel",
            field=models.CharField(
                choices=[("bank", "Bank"), ("mpesa", "Mpesa"), ("cash", "Cash")], max_length=8
            ),
        ),
        migrations.AddConstraint(
            model_name="receipt",
            constraint=models.CheckConstraint(
                condition=models.Q(("channel__in", ["bank", "mpesa", "cash"])),
                name="ledger_receipt_channel_valid",
            ),
        ),
    ]
