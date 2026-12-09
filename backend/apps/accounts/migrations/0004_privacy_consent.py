"""Privacy-policy consent and the clean-up of accounts that never consented.

- ``accounts_privacyconsent``: append-only proof of consent (insert and select only), RLS-exempt
  (``core.tenancy.RLS_EXEMPT_TABLES``).
- ``public.purge_unconsented_sign_in(uuid)``: the app may not delete sessions (migration 0003), so
  the clean-up job deletes them through this SECURITY DEFINER function. It refuses unless the
  account never accepted any policy, was created more than 30 days ago and has no session
  started in the last 30 days (the same period as ``UNCONSENTED_ACCOUNT_RETENTION_DAYS``, pinned
  by a test). Deleting a session cascades to its retired tokens and push tokens.
"""

import uuid

from django.db import migrations, models

PRIVILEGES = """\
REVOKE UPDATE ON accounts_privacyconsent FROM app_rw;
REVOKE DELETE ON accounts_privacyconsent FROM app_rw;"""

UNDO_PRIVILEGES = """\
GRANT DELETE ON accounts_privacyconsent TO app_rw;
GRANT UPDATE ON accounts_privacyconsent TO app_rw;"""

PURGE_FUNCTION = """\
CREATE FUNCTION public.purge_unconsented_sign_in(p_user uuid)
    RETURNS integer
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path = pg_catalog, pg_temp
AS $$
DECLARE
    cutoff timestamptz := now() - interval '30 days';
    removed integer;
BEGIN
    IF EXISTS (SELECT 1 FROM public.accounts_privacyconsent c WHERE c.user_id = p_user) THEN
        RAISE EXCEPTION 'purge refused: the account has consented';
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM public.accounts_user u WHERE u.id = p_user AND u.created_at < cutoff
    ) THEN
        RAISE EXCEPTION 'purge refused: the account is too new';
    END IF;
    IF EXISTS (
        SELECT 1 FROM public.accounts_authsession s
        WHERE s.user_id = p_user AND s.created_at >= cutoff
    ) THEN
        RAISE EXCEPTION 'purge refused: signed in recently';
    END IF;
    DELETE FROM public.accounts_authsession s WHERE s.user_id = p_user;
    GET DIAGNOSTICS removed = ROW_COUNT;
    RETURN removed;
END
$$;
REVOKE ALL ON FUNCTION public.purge_unconsented_sign_in(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.purge_unconsented_sign_in(uuid) TO app_rw;"""


class Migration(migrations.Migration):
    dependencies = [("accounts", "0003_security")]

    operations = [
        migrations.CreateModel(
            name="PrivacyConsent",
            fields=[
                (
                    "id",
                    models.UUIDField(
                        default=uuid.uuid4, editable=False, primary_key=True, serialize=False
                    ),
                ),
                ("user_id", models.UUIDField()),
                ("policy_version", models.CharField(max_length=32)),
                ("accepted_at", models.DateTimeField(auto_now_add=True)),
                ("session_id", models.UUIDField(blank=True, null=True)),
                ("device_id", models.UUIDField(blank=True, null=True)),
                ("ip_hash", models.CharField(blank=True, default="", max_length=96)),
            ],
            options={
                "constraints": [
                    models.UniqueConstraint(
                        fields=("user_id", "policy_version"),
                        name="accounts_consent_user_version_uniq",
                    ),
                    models.CheckConstraint(
                        condition=models.Q(("policy_version", ""), _negated=True),
                        name="accounts_consent_version_set",
                    ),
                ],
            },
        ),
        migrations.RunSQL(PRIVILEGES, UNDO_PRIVILEGES),
        migrations.RunSQL(PURGE_FUNCTION, "DROP FUNCTION public.purge_unconsented_sign_in(uuid);"),
    ]
