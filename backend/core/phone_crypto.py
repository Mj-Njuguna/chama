"""Phone numbers encrypted at rest, with a keyed lookup hash (CLAUDE.md section 9).

Two separate key rings, both from the environment (``core.keys`` format), never shared:

- ``PHONE_ENCRYPTION_KEYS``: the number itself, AES-256-GCM (``core.crypto`` format), bound to
  its column by the associated data. Randomised, so it cannot be searched or compared.
- ``PHONE_LOOKUP_KEYS``: ``HMAC-SHA256`` of the E.164 number, ``<key id>:<hex>``. Deterministic
  under one key, so it carries the uniqueness and the equality lookups.

:class:`EncryptedPhoneField` stores the ciphertext; its model keeps the hash in a sibling column
(``lookup_field``) that the model's ``save`` fills. ``filter(phone=<E.164>)`` keeps working: the
field's ``exact`` lookup is compiled to ``<lookup column> IN (<hash under every ring key>)``, so it
also finds rows not yet re-hashed during a rotation. Every other lookup, transform and ordering on
the field is refused, so no query can silently compare ciphertext.

Rotation: prepend a key to either ring, deploy, run ``just manage rotate_phone_keys``, wait for
``--check`` to report 0, then remove the old key.
"""

from functools import cache
from typing import Any, cast

from django.conf import settings
from django.db import models
from django.db.models.expressions import Col
from django.db.models.lookups import Lookup

from core.crypto import decrypt, encrypt
from core.keys import KeyRing, parse_key_ring, refuse_shared_keys

LOOKUP_PURPOSE = "phone lookup"
#: ``<key id (1-16)>:<64 hex>``
LOOKUP_MAX_LENGTH = 81
LOOKUP_REGEX = r"^[a-z0-9]{1,16}:[0-9a-f]{64}$"


@cache
def _rings(encryption_raw: str, lookup_raw: str) -> tuple[KeyRing, KeyRing]:
    """Both rings, parsed once per value; refused if they share a key (settings also refuse
    to start then; this covers values changed at runtime)."""
    encryption = parse_key_ring("PHONE_ENCRYPTION_KEYS", encryption_raw)
    lookup = parse_key_ring("PHONE_LOOKUP_KEYS", lookup_raw)
    refuse_shared_keys(encryption, lookup)
    return encryption, lookup


def encryption_ring() -> KeyRing:
    return _rings(settings.PHONE_ENCRYPTION_KEYS, settings.PHONE_LOOKUP_KEYS)[0]


def lookup_ring() -> KeyRing:
    return _rings(settings.PHONE_ENCRYPTION_KEYS, settings.PHONE_LOOKUP_KEYS)[1]


def phone_lookup(phone_e164: str) -> str:
    """The lookup hash under the current key (what a row stores)."""
    return lookup_ring().sign(LOOKUP_PURPOSE, phone_e164.encode())


def phone_lookups(phone_e164: str) -> list[str]:
    """The lookup hash under every key on the ring, current first (what a query matches)."""
    return lookup_ring().sign_all(LOOKUP_PURPOSE, phone_e164.encode())


def encrypt_phone(phone_e164: str, label: str) -> str:
    return encrypt(phone_e164, label, encryption_ring())


def decrypt_phone(stored: str, label: str) -> str:
    return decrypt(stored, label, encryption_ring())


class EncryptedPhoneField(models.TextField):  # type: ignore[type-arg]
    """An E.164 number encrypted at rest; equality goes through the sibling lookup column."""

    description = "Phone number encrypted at rest (AES-256-GCM) with a keyed lookup hash"

    def __init__(self, *args: Any, lookup_field: str = "", **kwargs: Any) -> None:
        if not lookup_field:
            raise TypeError("EncryptedPhoneField needs lookup_field")
        self.lookup_field = lookup_field
        super().__init__(*args, **kwargs)

    def deconstruct(self) -> Any:
        name, path, args, kwargs = super().deconstruct()
        kwargs["lookup_field"] = self.lookup_field
        return name, path, args, kwargs

    @property
    def label(self) -> str:
        return f"{self.model._meta.db_table}.{self.column}"

    def from_db_value(self, value: Any, expression: Any, connection: Any) -> str | None:
        return None if value is None else decrypt_phone(value, self.label)

    def get_db_prep_save(self, value: Any, connection: Any) -> str | None:
        value = self.get_prep_value(value)
        return None if value is None else encrypt_phone(value, self.label)

    def get_lookup(self, lookup_name: str) -> Any:
        if lookup_name == "exact":
            return PhoneExact
        if lookup_name == "isnull":
            return super().get_lookup(lookup_name)
        return None

    def get_transform(self, lookup_name: str) -> Any:
        return None


class PhoneExact(Lookup):
    """``phone = %s`` rewritten to ``<lookup column> IN (<hash under each ring key>)``."""

    lookup_name = "exact"
    prepare_rhs = False

    def as_sql(self, compiler: Any, connection: Any) -> tuple[str, Any]:
        if not isinstance(self.lhs, Col) or not isinstance(self.rhs, str):
            raise TypeError("phone lookups take a plain E.164 string on the phone column")
        field = cast(EncryptedPhoneField, self.lhs.target)
        target = cast(models.Field, field.model._meta.get_field(field.lookup_field))  # type: ignore[type-arg]
        lhs_sql, lhs_params = compiler.compile(Col(self.lhs.alias, target))
        hashes = phone_lookups(self.rhs)
        placeholders = ", ".join(["%s"] * len(hashes))
        return f"{lhs_sql} IN ({placeholders})", [*lhs_params, *hashes]
