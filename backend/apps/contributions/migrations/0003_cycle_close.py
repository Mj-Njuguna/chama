"""Closing a contribution cycle (owner, 2026-12-13). Generated, then edited: the closer is a member
of the same chama (composite foreign key); a trigger makes closing irreversible and freezes the
cycle's terms; another refuses new obligations in a closed cycle."""

from django.db import migrations, models

GUARDS = """
ALTER TABLE contributions_cycle ADD CONSTRAINT contrib_cycle_closer_fk
    FOREIGN KEY (chama_id, closed_by_member_id) REFERENCES organizations_membership (chama_id, id)
    ON DELETE RESTRICT;

CREATE FUNCTION contrib_cycle_close_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF OLD.status = 'closed' AND (
        NEW.status <> 'closed'
        OR NEW.closed_at IS DISTINCT FROM OLD.closed_at
        OR NEW.closed_by_member_id IS DISTINCT FROM OLD.closed_by_member_id
        OR NEW.period_start <> OLD.period_start
        OR NEW.due_date <> OLD.due_date
        OR NEW.grace_until <> OLD.grace_until
        OR NEW.amount_minor <> OLD.amount_minor
    ) THEN
        RAISE EXCEPTION 'contrib_cycle_closed: a closed cycle cannot change'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER contrib_cycle_close_guard BEFORE UPDATE ON contributions_cycle
    FOR EACH ROW EXECUTE FUNCTION contrib_cycle_close_guard();

CREATE FUNCTION contrib_obligation_cycle_open() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.cycle_id IS NOT NULL AND EXISTS (
        SELECT 1 FROM contributions_cycle c
        WHERE c.id = NEW.cycle_id AND c.chama_id = NEW.chama_id AND c.status = 'closed'
    ) THEN
        RAISE EXCEPTION 'contrib_cycle_closed: no new obligations in a closed cycle'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END $$;
CREATE TRIGGER contrib_obligation_cycle_open BEFORE INSERT ON contributions_obligation
    FOR EACH ROW EXECUTE FUNCTION contrib_obligation_cycle_open();
"""
DROP_GUARDS = """
DROP TRIGGER contrib_obligation_cycle_open ON contributions_obligation;
DROP FUNCTION contrib_obligation_cycle_open();
DROP TRIGGER contrib_cycle_close_guard ON contributions_cycle;
DROP FUNCTION contrib_cycle_close_guard();
ALTER TABLE contributions_cycle DROP CONSTRAINT contrib_cycle_closer_fk;
"""


class Migration(migrations.Migration):
    dependencies = [
        ("contributions", "0002_waiver_reject"),
        ("organizations", "0003_lending_rules"),
    ]

    operations = [
        migrations.AddField(
            model_name="cycle",
            name="closed_at",
            field=models.DateTimeField(blank=True, null=True),
        ),
        migrations.AddField(
            model_name="cycle",
            name="closed_by_member_id",
            field=models.UUIDField(blank=True, null=True),
        ),
        migrations.AddConstraint(
            model_name="cycle",
            constraint=models.CheckConstraint(
                condition=models.Q(
                    models.Q(("closed_at__isnull", True), ("status", "open")),
                    models.Q(
                        ("closed_at__isnull", False),
                        ("closed_by_member_id__isnull", False),
                        ("status", "closed"),
                    ),
                    _connector="OR",
                ),
                name="contrib_cycle_closed_consistent",
            ),
        ),
        migrations.RunSQL(GUARDS, DROP_GUARDS),
    ]
