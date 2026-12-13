"""Generate the secrets a test server needs, print them ONCE, store nothing.

    python backend/scripts/gen_staging_keys.py

Standard library only, so it runs on any machine with Python 3.12, outside Docker. Paste each
value into the hosting dashboard (Render: the "sync: false" prompts of render.yaml), then close the
terminal. Nothing is written to disk. Running it again makes different values: a key ring changed
on a server with data makes that data unreadable, so generate once per server.

Formats match the settings: DJANGO_SECRET_KEY 50+ characters (config/settings/prod.py); every key
ring "<id>:<base64url of 32 random bytes>" (core/keys.py), each ring with its own key.
"""

import base64
import secrets
import sys

RINGS = (
    "AUDIT_HASH_KEYS",
    "OTP_PEPPER_KEYS",
    "AUTH_TOKEN_KEYS",
    "PIN_PEPPER_KEYS",
    "FIELD_ENCRYPTION_KEYS",
    "PHONE_ENCRYPTION_KEYS",
    "PHONE_LOOKUP_KEYS",
)
KEY_ID = "stg1"
KEY_BYTES = 32


def ring_value() -> str:
    key = base64.urlsafe_b64encode(secrets.token_bytes(KEY_BYTES)).decode().rstrip("=")
    return f"{KEY_ID}:{key}"


def generate() -> dict[str, str]:
    """Every secret by environment-variable name. Database passwords are for db/roles*.sql."""
    values = {"DJANGO_SECRET_KEY": secrets.token_urlsafe(64)}
    values.update({name: ring_value() for name in RINGS})
    values["POSTGRES_PASSWORD"] = secrets.token_urlsafe(32)  # app_rw
    values["POSTGRES_OWNER_PASSWORD"] = secrets.token_urlsafe(32)  # app_owner
    if len(set(values.values())) != len(values):  # cannot happen with 256-bit random values
        raise RuntimeError("generated values collided; run again")
    # Staging test sign-in (core/staging.py): the one fixed code for the allowlisted testers.
    values["STAGING_TEST_CODE"] = f"{secrets.randbelow(10**6):06d}"
    return values


def main() -> None:
    values = generate()
    shared = ["DJANGO_SECRET_KEY", *RINGS, "POSTGRES_PASSWORD"]
    out = sys.stdout.write
    out("# Test-server secrets. Shown once, saved nowhere. Do not commit, paste or log them.\n")
    out("# Fake data only: never reuse these for a server with real members.\n\n")
    out("# Web service AND worker (same values in both):\n")
    for name in shared:
        out(f"{name}={values[name]}\n")
    out("\n# Web service only (the pre-deploy migration step):\n")
    out(f"POSTGRES_OWNER_PASSWORD={values['POSTGRES_OWNER_PASSWORD']}\n")
    out("# Staging test sign-in: give this code to the testers only. Set STAGING_TEST_NUMBERS\n")
    out("# yourself (1-10 tester numbers, comma-separated).\n")
    out(f"STAGING_TEST_CODE={values['STAGING_TEST_CODE']}\n")
    out("\n# Database roles step, run once before the first deploy (see render.yaml).\n")
    out("# Managed Postgres, no superuser (Render): roles-managed.sql. Own server: roles.sql.\n")
    out(
        'psql "<external database URL>" --no-psqlrc --set dbname=<database name> '
        f"--set owner_password='{values['POSTGRES_OWNER_PASSWORD']}' "
        f"--set rw_password='{values['POSTGRES_PASSWORD']}' --file backend/db/roles-managed.sql\n"
    )


if __name__ == "__main__":
    main()
