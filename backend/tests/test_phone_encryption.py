"""M4 10a: phone numbers encrypted at rest with a separate keyed lookup hash (D-M4-11)."""

import importlib
import io
import os
import uuid
from collections.abc import Iterator
from types import SimpleNamespace
from typing import Any

import pytest
from django.core.exceptions import FieldError, ImproperlyConfigured
from django.core.management import call_command
from django.db import IntegrityError, connection, connections, transaction

from apps.accounts import services
from apps.accounts.models import User
from core import phone_crypto
from core.crypto import DecryptionFailed

pytestmark = pytest.mark.django_db

PHONE = "+254712345678"
LABEL = "accounts_user.phone"
NEW_KEY = "k2:" + "P" * 43
NEW_LOOKUP_KEY = "k2:" + "R" * 43
OTHER_KEY = "k2:" + "Q" * 43
OTHER_ENCRYPTION_KEY = "k3:" + "S" * 43
CURRENT_KEY = "k5:" + "P" * 43

migration = importlib.import_module("apps.accounts.migrations.0006_phone_encryption")


def _raw(user_id: uuid.UUID) -> tuple[str, str]:
    with connection.cursor() as cursor:
        cursor.execute("SELECT phone, phone_lookup FROM accounts_user WHERE id = %s", [user_id])
        phone, lookup = cursor.fetchone()
    return str(phone), str(lookup)


def test_only_ciphertext_and_a_keyed_hash_are_stored():
    user = User.objects.create_user("0712345678")
    stored, lookup = _raw(user.id)
    assert stored.startswith("fe1:dev1:")
    assert "712345678" not in stored and "712345678" not in lookup
    assert lookup == phone_crypto.phone_lookup(PHONE)
    assert lookup.startswith("dev1:") and len(lookup.split(":")[1]) == 64
    assert User.objects.get(id=user.id).phone == PHONE  # Python sees the number


def test_a_fresh_nonce_per_save_but_a_stable_lookup():
    user = User.objects.create_user(PHONE)
    first = _raw(user.id)
    user.save()
    second = _raw(user.id)
    assert first[0] != second[0]
    assert first[1] == second[1]


def test_equality_lookups_work_through_the_hash():
    user = User.objects.create_user(PHONE)
    User.objects.create_user("+254722000111")
    assert User.objects.get(phone=PHONE).id == user.id
    assert User.objects.filter(phone=PHONE).count() == 1
    assert User.objects.filter(phone="+254700000000").first() is None
    assert services.user_for_phone(PHONE) == user.id  # existing callers unchanged
    assert services.user_phone(user.id) == PHONE
    assert services.phones_for([user.id]) == {user.id: PHONE}


def test_numbers_stay_unique():
    User.objects.create_user("0712345678")
    with pytest.raises(IntegrityError), transaction.atomic():
        User.objects.create_user("+254 712 345 678")


@pytest.mark.parametrize(
    "lookup", ["phone__startswith", "phone__contains", "phone__iexact", "phone__in", "phone__gt"]
)
def test_no_search_or_comparison_on_the_ciphertext(lookup):
    with pytest.raises(FieldError):
        list(User.objects.filter(**{lookup: PHONE}))


def test_save_refuses_a_number_that_is_not_e164():
    with pytest.raises(ValueError, match=r"E\.164") as caught:
        User(phone="0712345678").save()
    assert "0712345678" not in str(caught.value)


def test_database_refuses_plaintext_or_a_malformed_hash():
    insert = (
        "INSERT INTO accounts_user (id, phone, phone_lookup, password, display_name, is_active,"
        " created_at) VALUES (%s, %s, %s, '!', '', true, now())"
    )
    good_lookup = phone_crypto.phone_lookup(PHONE)
    plaintext = pytest.raises(IntegrityError, match="accounts_user_phone_encrypted")
    with plaintext, transaction.atomic(), connection.cursor() as cursor:
        cursor.execute(insert, [uuid.uuid4(), PHONE, good_lookup])
    bad_hash = pytest.raises(IntegrityError, match="accounts_user_phone_lookup_shape")
    with bad_hash, transaction.atomic(), connection.cursor() as cursor:
        cursor.execute(insert, [uuid.uuid4(), phone_crypto.encrypt_phone(PHONE, LABEL), PHONE])


def test_the_two_rings_are_separate(settings):
    """A different lookup ring changes the hash; the encryption ring is not involved."""
    user = User.objects.create_user(PHONE)
    stored, _ = _raw(user.id)
    settings.PHONE_LOOKUP_KEYS = OTHER_KEY
    assert phone_crypto.phone_lookup(PHONE).startswith("k2:")
    assert phone_crypto.decrypt_phone(stored, LABEL) == PHONE
    settings.PHONE_ENCRYPTION_KEYS = OTHER_ENCRYPTION_KEY
    with pytest.raises(DecryptionFailed):
        phone_crypto.decrypt_phone(stored, LABEL)


@pytest.mark.parametrize("shared", [OTHER_KEY, "k9:" + "Q" * 43])
def test_rings_that_share_a_key_are_refused(settings, shared):
    """Same key bytes on both rings, under the same or a different key id: refused."""
    settings.PHONE_LOOKUP_KEYS = OTHER_KEY
    settings.PHONE_ENCRYPTION_KEYS = f"{CURRENT_KEY},{shared}"
    with pytest.raises(ImproperlyConfigured, match="must not share a key"):
        phone_crypto.encrypt_phone(PHONE, LABEL)
    with pytest.raises(ImproperlyConfigured, match="must not share a key"):
        phone_crypto.phone_lookup(PHONE)


def test_phone_ciphertext_does_not_open_with_the_field_ring():
    """The general field ring cannot read a phone value (separate key, D-M4-11)."""
    from core import crypto

    stored = phone_crypto.encrypt_phone(PHONE, LABEL)
    with pytest.raises(DecryptionFailed):
        crypto.decrypt(stored, LABEL)


def test_rotation_keeps_lookups_working_then_the_old_keys_can_go(settings):
    user = User.objects.create_user(PHONE)
    old_lookup = settings.PHONE_LOOKUP_KEYS
    old_enc = settings.PHONE_ENCRYPTION_KEYS
    settings.PHONE_LOOKUP_KEYS = f"{NEW_LOOKUP_KEY},{old_lookup}"
    settings.PHONE_ENCRYPTION_KEYS = f"{NEW_KEY},{old_enc}"

    # Before the command runs: still found and readable under the old keys.
    assert User.objects.get(phone=PHONE).id == user.id
    out = io.StringIO()
    call_command("rotate_phone_keys", "--check", stdout=out)
    assert "1 rows on an older key" in out.getvalue()

    call_command("rotate_phone_keys", stdout=io.StringIO())
    stored, lookup = _raw(user.id)
    assert stored.startswith("fe1:k2:") and lookup.startswith("k2:")
    out = io.StringIO()
    call_command("rotate_phone_keys", "--check", stdout=out)
    assert "0 rows on an older key" in out.getvalue()
    assert PHONE not in out.getvalue()

    settings.PHONE_LOOKUP_KEYS = NEW_LOOKUP_KEY
    settings.PHONE_ENCRYPTION_KEYS = NEW_KEY
    assert User.objects.get(phone=PHONE).phone == PHONE


@pytest.fixture
def owner(db) -> Iterator[Any]:
    """A separate connection as app_owner (who owns the table) inside one transaction that is
    always rolled back, so the migration steps can run with the real DDL and leave nothing."""
    base = connections["default"]
    cfg = {
        **base.settings_dict,
        "USER": os.environ["POSTGRES_OWNER_USER"],
        "PASSWORD": os.environ["POSTGRES_OWNER_PASSWORD"],
    }
    wrapper = base.__class__(cfg, alias="phone_migration_owner")
    wrapper.connect()
    wrapper.set_autocommit(False)
    try:
        with wrapper.cursor() as cursor:
            cursor.execute("SET LOCAL lock_timeout = '5s'")
            cursor.execute(
                "ALTER TABLE accounts_user DROP CONSTRAINT accounts_user_phone_encrypted,"
                " DROP CONSTRAINT accounts_user_phone_lookup_shape,"
                " ALTER COLUMN phone_lookup DROP NOT NULL"
            )
        yield wrapper
    finally:
        wrapper.rollback()
        wrapper.close()


def _plaintext_user(owner: Any, phone: str) -> uuid.UUID:
    """A row as it was before the migration: plaintext number, no hash."""
    user_id = uuid.uuid4()
    with owner.cursor() as cursor:
        cursor.execute(
            "INSERT INTO accounts_user (id, phone, password, display_name, is_active, created_at)"
            " VALUES (%s, %s, '!', '', true, now())",
            [user_id, phone],
        )
    return user_id


def _owner_raw(owner: Any, ids: list[uuid.UUID]) -> list[tuple[str, str | None]]:
    with owner.cursor() as cursor:
        cursor.execute(
            "SELECT phone, phone_lookup FROM accounts_user WHERE id = ANY(%s) ORDER BY id", [ids]
        )
        return list(cursor.fetchall())


def test_migration_encrypts_then_reverses_to_plaintext(owner):
    numbers = [f"+2547120000{n:02d}" for n in range(3)]
    phones = {_plaintext_user(owner, number): number for number in numbers}
    ids = sorted(phones)
    editor = SimpleNamespace(connection=owner)

    migration.encrypt_numbers(None, editor)
    for user_id, (stored, lookup) in zip(ids, _owner_raw(owner, ids), strict=True):
        assert stored.startswith("fe1:")
        assert phone_crypto.decrypt_phone(stored, LABEL) == phones[user_id]
        assert lookup == phone_crypto.phone_lookup(phones[user_id])
    before = _owner_raw(owner, ids)
    migration.encrypt_numbers(None, editor)  # a re-run leaves encrypted rows alone
    assert _owner_raw(owner, ids) == before

    migration.decrypt_numbers(None, editor)
    assert _owner_raw(owner, ids) == [(phones[i], None) for i in ids]


def test_migration_refuses_a_stored_number_that_is_not_e164(owner):
    user_id = _plaintext_user(owner, "0712345678")
    with pytest.raises(ValueError, match=str(user_id)) as caught:
        migration.encrypt_numbers(None, SimpleNamespace(connection=owner))
    assert "0712345678" not in str(caught.value)
