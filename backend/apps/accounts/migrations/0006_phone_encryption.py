"""Encrypt ``accounts_user.phone`` at rest and move its uniqueness to a keyed hash (M4 10a).

Expand/contract in one reversible migration:

1. drop the plaintext E.164 CHECK and add ``phone_lookup`` (nullable for now);
2. switch the column to the encrypted field (drops the plaintext unique index);
3. encrypt every number and fill its lookup hash, in batches (rows already encrypted are skipped,
   so a re-run is safe);
4. make ``phone_lookup`` NOT NULL + unique and add the shape CHECKs.

Backwards runs the same steps in reverse: the numbers are decrypted back to plaintext E.164 before
the plaintext unique index and CHECK return. Both directions need ``PHONE_ENCRYPTION_KEYS`` (and
forwards ``PHONE_LOOKUP_KEYS``) to hold the keys in use. Never prints or logs a number.
"""

import re
from collections.abc import Iterator
from typing import Any

import django.db.models.functions.comparison
import django.db.models.lookups
from django.db import migrations, models

import core.phone_crypto

LABEL = "accounts_user.phone"
BATCH = 500
E164 = re.compile(r"^\+[1-9][0-9]{6,14}$")


def _batches(cursor: Any, where: str) -> Iterator[list[tuple[Any, ...]]]:
    after = None
    while True:
        cursor.execute(
            f"SELECT id, phone FROM accounts_user WHERE {where}"  # noqa: S608 (constant)
            + (" AND id > %s" if after else "")
            + " ORDER BY id LIMIT %s",
            [after, BATCH] if after else [BATCH],
        )
        rows = cursor.fetchall()
        if not rows:
            return
        yield rows
        after = rows[-1][0]


def encrypt_numbers(apps: Any, schema_editor: Any) -> None:
    from core.phone_crypto import encrypt_phone, phone_lookup

    with schema_editor.connection.cursor() as cursor:
        for rows in _batches(cursor, "phone NOT LIKE 'fe1:%%'"):
            for user_id, phone in rows:
                if not E164.fullmatch(phone):
                    raise ValueError(f"user {user_id}: stored phone is not E.164")
                cursor.execute(
                    "UPDATE accounts_user SET phone = %s, phone_lookup = %s WHERE id = %s",
                    [encrypt_phone(phone, LABEL), phone_lookup(phone), user_id],
                )


def decrypt_numbers(apps: Any, schema_editor: Any) -> None:
    from core.phone_crypto import decrypt_phone

    with schema_editor.connection.cursor() as cursor:
        for rows in _batches(cursor, "phone LIKE 'fe1:%%'"):
            for user_id, stored in rows:
                cursor.execute(
                    "UPDATE accounts_user SET phone = %s, phone_lookup = NULL WHERE id = %s",
                    [decrypt_phone(stored, LABEL), user_id],
                )


class Migration(migrations.Migration):
    dependencies = [
        ("accounts", "0005_consent_event_kinds"),
    ]

    operations = [
        migrations.RemoveConstraint(
            model_name="user",
            name="accounts_user_phone_e164",
        ),
        migrations.AddField(
            model_name="user",
            name="phone_lookup",
            field=models.CharField(editable=False, max_length=81, null=True),
        ),
        migrations.AlterField(
            model_name="user",
            name="phone",
            field=core.phone_crypto.EncryptedPhoneField(lookup_field="phone_lookup"),
        ),
        migrations.RunPython(encrypt_numbers, decrypt_numbers),
        migrations.AlterField(
            model_name="user",
            name="phone_lookup",
            field=models.CharField(editable=False, max_length=81, unique=True),
        ),
        migrations.AddConstraint(
            model_name="user",
            constraint=models.CheckConstraint(
                condition=django.db.models.lookups.StartsWith(
                    django.db.models.functions.comparison.Cast("phone", models.TextField()),
                    "fe1:",
                ),
                name="accounts_user_phone_encrypted",
            ),
        ),
        migrations.AddConstraint(
            model_name="user",
            constraint=models.CheckConstraint(
                condition=models.Q(("phone_lookup__regex", "^[a-z0-9]{1,16}:[0-9a-f]{64}$")),
                name="accounts_user_phone_lookup_shape",
            ),
        ),
    ]
