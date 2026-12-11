"""Re-encrypt and re-hash every stored phone number under the current keys (key rotation).

Usage: ``just manage rotate_phone_keys`` (or ``--check`` to only count rows still under an older
key). Rotation plan for either ``PHONE_ENCRYPTION_KEYS`` or ``PHONE_LOOKUP_KEYS``:

1. prepend a new key to the ring and deploy (old values keep decrypting and matching, because
   lookups hash under every key on the ring);
2. run this command;
3. run it with ``--check`` until it reports 0;
4. remove the old key and deploy.

``accounts_user`` is outside chama RLS. Rows are processed in id order, each batch in its own
transaction with the rows locked (``SELECT ... FOR UPDATE``), so a concurrent change is never
overwritten with an older value. Prints counts only, never a number or a hash.
"""

from typing import Any

from django.core.management.base import BaseCommand, CommandParser
from django.db import connection, transaction

from core.crypto import key_id_of
from core.phone_crypto import (
    decrypt_phone,
    encrypt_phone,
    encryption_ring,
    lookup_ring,
    phone_lookup,
)

LABEL = "accounts_user.phone"
BATCH = 500


def _stale(stored: str, lookup: str) -> bool:
    return (
        key_id_of(stored) != encryption_ring().current_id
        or lookup.partition(":")[0] != lookup_ring().current_id
    )


def _rotate_batch(after: Any, check: bool) -> tuple[int, Any]:
    with transaction.atomic(), connection.cursor() as cursor:
        cursor.execute(
            "SELECT id, phone, phone_lookup FROM accounts_user"  # noqa: S608 (constant pieces only)
            + (" WHERE id > %s" if after is not None else "")
            + " ORDER BY id LIMIT %s"
            + ("" if check else " FOR UPDATE"),
            [after, BATCH] if after is not None else [BATCH],
        )
        rows = cursor.fetchall()
        stale = 0
        for user_id, stored, lookup in rows:
            if not _stale(stored, lookup):
                continue
            stale += 1
            if not check:
                phone = decrypt_phone(stored, LABEL)
                cursor.execute(
                    "UPDATE accounts_user SET phone = %s, phone_lookup = %s WHERE id = %s",
                    [encrypt_phone(phone, LABEL), phone_lookup(phone), user_id],
                )
    return stale, (rows[-1][0] if len(rows) == BATCH else None)


class Command(BaseCommand):
    help = "Re-encrypt and re-hash phone numbers under the current PHONE_* keys."

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument(
            "--check", action="store_true", help="Only count rows under an older key."
        )

    def handle(self, *args: Any, **options: Any) -> None:
        check = options["check"]
        total = 0
        after: Any = None
        while True:
            stale, after = _rotate_batch(after, check)
            total += stale
            if after is None:
                break
        verb = "on an older key" if check else "rotated"
        self.stdout.write(f"accounts.User: {total} rows {verb}")
