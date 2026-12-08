"""Table-banking loans. Generated, then edited:

- ``chama_rls`` on every table.
- Composite foreign keys (same chama only): memberships, the loan (with its borrower, so a pledge
  or approval cannot name the wrong borrower), schedule versions and installments.
- Append-only: approvals, transitions, schedule versions and installment payments allow only
  SELECT and INSERT. Loans, pledges and installments are updated, never deleted.
- Guards (D-M3-21/22): a loan starts as submitted; its state changes only along an allowed edge
  (the same pairs as ``apps.lending.states.EDGES``, checked by tests) and with a new version; a
  transition row must name an allowed edge; a guarantor of the loan never signs a review step.
"""

import uuid
from decimal import Decimal

import django.db.models.deletion
import django.db.models.expressions
import django.utils.timezone
from django.db import migrations, models

from core.tenancy import chama_rls

# Frozen copy of apps.lending.states.EDGES (tests/test_lending_db.py checks they agree).
ALLOWED_EDGES = (
    ("submitted", "guarantors_approved"),
    ("submitted", "cancelled"),
    ("guarantors_approved", "submitted"),
    ("guarantors_approved", "treasurer_review"),
    ("guarantors_approved", "rejected"),
    ("guarantors_approved", "cancelled"),
    ("treasurer_review", "chair_approved"),
    ("treasurer_review", "rejected"),
    ("treasurer_review", "cancelled"),
    ("chair_approved", "disbursed"),
    ("chair_approved", "rejected"),
    ("disbursed", "repaying"),
    ("disbursed", "defaulted"),
    ("repaying", "cleared"),
    ("repaying", "defaulted"),
    ("defaulted", "cleared"),
)
_EDGE_LIST = ", ".join(f"('{a}', '{b}')" for a, b in ALLOWED_EDGES)

TABLES = (
    "lending_loan",
    "lending_guarantorpledge",
    "lending_loanapproval",
    "lending_loantransition",
    "lending_scheduleversion",
    "lending_installment",
    "lending_installmentpayment",
)

_MEMBER = "REFERENCES organizations_membership (chama_id, id) ON DELETE RESTRICT"
FOREIGN_KEYS = f"""
ALTER TABLE lending_loan ADD CONSTRAINT lending_loan_member_fk
    FOREIGN KEY (chama_id, member_id) {_MEMBER};
ALTER TABLE lending_guarantorpledge ADD CONSTRAINT lending_pledge_loan_fk
    FOREIGN KEY (chama_id, loan_id, borrower_member_id)
    REFERENCES lending_loan (chama_id, id, member_id) ON DELETE RESTRICT;
ALTER TABLE lending_guarantorpledge ADD CONSTRAINT lending_pledge_guarantor_fk
    FOREIGN KEY (chama_id, guarantor_member_id) {_MEMBER};
ALTER TABLE lending_loanapproval ADD CONSTRAINT lending_approval_loan_fk
    FOREIGN KEY (chama_id, loan_id, borrower_member_id)
    REFERENCES lending_loan (chama_id, id, member_id) ON DELETE RESTRICT;
ALTER TABLE lending_loanapproval ADD CONSTRAINT lending_approval_member_fk
    FOREIGN KEY (chama_id, member_id) {_MEMBER};
ALTER TABLE lending_loantransition ADD CONSTRAINT lending_transition_loan_fk
    FOREIGN KEY (chama_id, loan_id) REFERENCES lending_loan (chama_id, id) ON DELETE RESTRICT;
ALTER TABLE lending_loantransition ADD CONSTRAINT lending_transition_actor_fk
    FOREIGN KEY (chama_id, actor_member_id) {_MEMBER};
ALTER TABLE lending_scheduleversion ADD CONSTRAINT lending_schedule_loan_fk
    FOREIGN KEY (chama_id, loan_id) REFERENCES lending_loan (chama_id, id) ON DELETE RESTRICT;
ALTER TABLE lending_scheduleversion ADD CONSTRAINT lending_schedule_creator_fk
    FOREIGN KEY (chama_id, created_by_member_id) {_MEMBER};
ALTER TABLE lending_installment ADD CONSTRAINT lending_installment_schedule_fk
    FOREIGN KEY (chama_id, loan_id, schedule_version)
    REFERENCES lending_scheduleversion (chama_id, loan_id, version) ON DELETE RESTRICT;
ALTER TABLE lending_installmentpayment ADD CONSTRAINT lending_instpay_installment_fk
    FOREIGN KEY (chama_id, installment_id)
    REFERENCES lending_installment (chama_id, id) ON DELETE RESTRICT;
"""
DROP_FOREIGN_KEYS = """
ALTER TABLE lending_installmentpayment DROP CONSTRAINT lending_instpay_installment_fk;
ALTER TABLE lending_installment DROP CONSTRAINT lending_installment_schedule_fk;
ALTER TABLE lending_scheduleversion DROP CONSTRAINT lending_schedule_creator_fk;
ALTER TABLE lending_scheduleversion DROP CONSTRAINT lending_schedule_loan_fk;
ALTER TABLE lending_loantransition DROP CONSTRAINT lending_transition_actor_fk;
ALTER TABLE lending_loantransition DROP CONSTRAINT lending_transition_loan_fk;
ALTER TABLE lending_loanapproval DROP CONSTRAINT lending_approval_member_fk;
ALTER TABLE lending_loanapproval DROP CONSTRAINT lending_approval_loan_fk;
ALTER TABLE lending_guarantorpledge DROP CONSTRAINT lending_pledge_guarantor_fk;
ALTER TABLE lending_guarantorpledge DROP CONSTRAINT lending_pledge_loan_fk;
ALTER TABLE lending_loan DROP CONSTRAINT lending_loan_member_fk;
"""

GRANTS = """
REVOKE UPDATE, DELETE ON lending_loanapproval, lending_loantransition, lending_scheduleversion,
    lending_installmentpayment FROM app_rw;
REVOKE DELETE ON lending_loan, lending_guarantorpledge, lending_installment FROM app_rw;
"""
REVERSE_GRANTS = """
GRANT UPDATE, DELETE ON lending_loanapproval, lending_loantransition, lending_scheduleversion,
    lending_installmentpayment TO app_rw;
GRANT DELETE ON lending_loan, lending_guarantorpledge, lending_installment TO app_rw;
"""

GUARDS = f"""
ALTER TABLE lending_loantransition ADD CONSTRAINT lending_transition_edge_allowed
    CHECK ((from_state, to_state) IN ({_EDGE_LIST}));

CREATE FUNCTION lending_loan_state_guard() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.state IS DISTINCT FROM OLD.state THEN
        IF (OLD.state, NEW.state) NOT IN ({_EDGE_LIST}) THEN
            RAISE EXCEPTION 'loan % cannot move from % to %', OLD.id, OLD.state, NEW.state
                USING ERRCODE = 'check_violation';
        END IF;
        IF NEW.version <> OLD.version + 1 THEN
            RAISE EXCEPTION 'loan % changed state without a new version', OLD.id
                USING ERRCODE = 'check_violation';
        END IF;
    ELSIF NEW.version <> OLD.version THEN
        RAISE EXCEPTION 'loan % changed version without a state change', OLD.id
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER lending_loan_state_guard
    BEFORE UPDATE ON lending_loan
    FOR EACH ROW EXECUTE FUNCTION lending_loan_state_guard();

CREATE FUNCTION lending_loan_starts_submitted() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.state <> 'submitted' OR NEW.version <> 0 THEN
        RAISE EXCEPTION 'a loan starts as submitted at version 0'
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER lending_loan_starts_submitted
    BEFORE INSERT ON lending_loan
    FOR EACH ROW EXECUTE FUNCTION lending_loan_starts_submitted();

CREATE FUNCTION lending_approval_not_guarantor() RETURNS trigger
    LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.step IN ('treasurer_review', 'chair_approval') AND EXISTS (
        SELECT 1 FROM lending_guarantorpledge AS p
        WHERE p.chama_id = NEW.chama_id AND p.loan_id = NEW.loan_id
          AND p.guarantor_member_id = NEW.member_id
          AND p.status IN ('requested', 'pledged')
    ) THEN
        RAISE EXCEPTION 'a guarantor of loan % cannot sign its review', NEW.loan_id
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END
$$;
CREATE TRIGGER lending_approval_not_guarantor
    BEFORE INSERT ON lending_loanapproval
    FOR EACH ROW EXECUTE FUNCTION lending_approval_not_guarantor();
"""  # noqa: S608  constant edge list, no input
DROP_GUARDS = """
DROP TRIGGER lending_approval_not_guarantor ON lending_loanapproval;
DROP FUNCTION lending_approval_not_guarantor();
DROP TRIGGER lending_loan_starts_submitted ON lending_loan;
DROP FUNCTION lending_loan_starts_submitted();
DROP TRIGGER lending_loan_state_guard ON lending_loan;
DROP FUNCTION lending_loan_state_guard();
ALTER TABLE lending_loantransition DROP CONSTRAINT lending_transition_edge_allowed;
"""


class Migration(migrations.Migration):
    initial = True

    dependencies = [
        ("organizations", "0003_lending_rules"),
    ]

    operations = [
        migrations.CreateModel(
            name="GuarantorPledge",
            fields=[
                (
                    "id",
                    models.UUIDField(
                        default=uuid.uuid4, editable=False, primary_key=True, serialize=False
                    ),
                ),
                ("loan_id", models.UUIDField()),
                ("borrower_member_id", models.UUIDField()),
                ("guarantor_member_id", models.UUIDField()),
                ("requested_minor", models.BigIntegerField()),
                ("pledged_minor", models.BigIntegerField(blank=True, null=True)),
                ("recovered_minor", models.BigIntegerField(default=0)),
                (
                    "status",
                    models.CharField(
                        choices=[
                            ("requested", "Requested"),
                            ("pledged", "Pledged"),
                            ("declined", "Declined"),
                            ("expired", "Expired"),
                            ("withdrawn", "Withdrawn"),
                            ("invalidated", "Invalidated"),
                            ("released", "Released"),
                            ("called", "Called"),
                        ],
                        default="requested",
                        max_length=12,
                    ),
                ),
                ("expires_at", models.DateTimeField()),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                ("responded_at", models.DateTimeField(blank=True, null=True)),
                ("closed_at", models.DateTimeField(blank=True, null=True)),
                (
                    "chama",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.PROTECT,
                        related_name="+",
                        to="organizations.chama",
                    ),
                ),
            ],
            options={
                "indexes": [
                    models.Index(
                        fields=["chama", "guarantor_member_id", "status"],
                        name="lending_pledge_guar_idx",
                    ),
                    models.Index(fields=["chama", "loan_id"], name="lending_pledge_loan_idx"),
                ],
                "constraints": [
                    models.UniqueConstraint(
                        fields=("chama", "id"), name="lending_pledge_chama_id_uniq"
                    ),
                    models.UniqueConstraint(
                        condition=models.Q(("status__in", ("requested", "pledged"))),
                        fields=("chama", "loan_id", "guarantor_member_id"),
                        name="lending_pledge_one_active",
                    ),
                    models.CheckConstraint(
                        condition=models.Q(
                            (
                                "status__in",
                                [
                                    "requested",
                                    "pledged",
                                    "declined",
                                    "expired",
                                    "withdrawn",
                                    "invalidated",
                                    "released",
                                    "called",
                                ],
                            )
                        ),
                        name="lending_pledge_status_valid",
                    ),
                    models.CheckConstraint(
                        condition=models.Q(
                            ("guarantor_member_id", models.F("borrower_member_id")), _negated=True
                        ),
                        name="lending_pledge_not_borrower",
                    ),
                    models.CheckConstraint(
                        condition=models.Q(
                            ("recovered_minor__gte", 0),
                            ("requested_minor__gt", 0),
                            models.Q(
                                models.Q(("pledged_minor__isnull", True), ("recovered_minor", 0)),
                                models.Q(
                                    ("pledged_minor__gt", 0),
                                    ("pledged_minor__lte", models.F("requested_minor")),
                                    ("recovered_minor__lte", models.F("pledged_minor")),
                                ),
                                _connector="OR",
                            ),
                        ),
                        name="lending_pledge_amounts_valid",
                    ),
                    models.CheckConstraint(
                        condition=models.Q(
                            models.Q(
                                ("pledged_minor__isnull", False),
                                ("status__in", ["pledged", "called"]),
                            ),
                            models.Q(
                                ("pledged_minor__isnull", True),
                                ("status__in", ["requested", "declined", "expired"]),
                            ),
                            ("status__in", ["withdrawn", "invalidated", "released"]),
                            _connector="OR",
                        ),
                        name="lending_pledge_status_amount",
                    ),
                ],
            },
        ),
        migrations.CreateModel(
            name="Installment",
            fields=[
                (
                    "id",
                    models.UUIDField(
                        default=uuid.uuid4, editable=False, primary_key=True, serialize=False
                    ),
                ),
                ("loan_id", models.UUIDField()),
                ("schedule_version", models.PositiveIntegerField()),
                ("seq", models.PositiveSmallIntegerField()),
                ("due_date", models.DateField()),
                ("principal_minor", models.BigIntegerField()),
                ("interest_minor", models.BigIntegerField()),
                ("paid_principal_minor", models.BigIntegerField(default=0)),
                ("paid_interest_minor", models.BigIntegerField(default=0)),
                ("interest_booked_at", models.DateTimeField(blank=True, null=True)),
                (
                    "status",
                    models.CharField(
                        choices=[("open", "Open"), ("paid", "Paid"), ("superseded", "Superseded")],
                        default="open",
                        max_length=12,
                    ),
                ),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                (
                    "chama",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.PROTECT,
                        related_name="+",
                        to="organizations.chama",
                    ),
                ),
            ],
            options={
                "indexes": [
                    models.Index(
                        fields=["chama", "loan_id", "status", "due_date"],
                        name="lending_inst_loan_idx",
                    ),
                    models.Index(
                        fields=["chama", "status", "due_date"], name="lending_inst_due_idx"
                    ),
                ],
                "constraints": [
                    models.UniqueConstraint(
                        fields=("chama", "id"), name="lending_installment_chama_id_uniq"
                    ),
                    models.UniqueConstraint(
                        fields=("chama", "loan_id", "schedule_version", "seq"),
                        name="lending_installment_seq_uniq",
                    ),
                    models.CheckConstraint(
                        condition=models.Q(("status__in", ["open", "paid", "superseded"])),
                        name="lending_installment_status_valid",
                    ),
                    models.CheckConstraint(
                        condition=models.Q(
                            ("interest_minor__gte", 0),
                            ("paid_interest_minor__gte", 0),
                            ("paid_interest_minor__lte", models.F("interest_minor")),
                            ("paid_principal_minor__gte", 0),
                            ("paid_principal_minor__lte", models.F("principal_minor")),
                            ("principal_minor__gte", 0),
                            ("seq__gte", 1),
                        ),
                        name="lending_installment_amounts_valid",
                    ),
                    models.CheckConstraint(
                        condition=models.Q(
                            models.Q(("status", "paid"), _negated=True),
                            models.Q(
                                ("paid_interest_minor", models.F("interest_minor")),
                                ("paid_principal_minor", models.F("principal_minor")),
                            ),
                            _connector="OR",
                        ),
                        name="lending_installment_paid_full",
                    ),
                ],
            },
        ),
        migrations.CreateModel(
            name="InstallmentPayment",
            fields=[
                (
                    "id",
                    models.UUIDField(
                        default=uuid.uuid4, editable=False, primary_key=True, serialize=False
                    ),
                ),
                ("installment_id", models.UUIDField()),
                ("source_key", models.CharField(max_length=120)),
                ("principal_minor", models.BigIntegerField()),
                ("interest_minor", models.BigIntegerField()),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                (
                    "chama",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.PROTECT,
                        related_name="+",
                        to="organizations.chama",
                    ),
                ),
            ],
            options={
                "constraints": [
                    models.UniqueConstraint(
                        fields=("chama", "installment_id", "source_key"),
                        name="lending_instpay_uniq",
                    ),
                    models.CheckConstraint(
                        condition=models.Q(
                            ("interest_minor__gte", 0),
                            ("principal_minor__gte", 0),
                            models.Q(
                                ("principal_minor__gt", 0),
                                ("interest_minor__gt", 0),
                                _connector="OR",
                            ),
                        ),
                        name="lending_instpay_amounts_valid",
                    ),
                ],
            },
        ),
        migrations.CreateModel(
            name="Loan",
            fields=[
                (
                    "id",
                    models.UUIDField(
                        default=uuid.uuid4, editable=False, primary_key=True, serialize=False
                    ),
                ),
                ("member_id", models.UUIDField()),
                ("principal_minor", models.BigIntegerField()),
                ("term_months", models.PositiveSmallIntegerField()),
                ("purpose", models.CharField(max_length=200)),
                (
                    "state",
                    models.CharField(
                        choices=[
                            ("submitted", "Submitted"),
                            ("guarantors_approved", "Guarantors Approved"),
                            ("treasurer_review", "Treasurer Review"),
                            ("chair_approved", "Chair Approved"),
                            ("disbursed", "Disbursed"),
                            ("repaying", "Repaying"),
                            ("cleared", "Cleared"),
                            ("rejected", "Rejected"),
                            ("cancelled", "Cancelled"),
                            ("defaulted", "Defaulted"),
                        ],
                        default="submitted",
                        max_length=24,
                    ),
                ),
                ("version", models.PositiveIntegerField(default=0)),
                (
                    "interest_method",
                    models.CharField(
                        choices=[("reducing", "Reducing"), ("flat", "Flat")], max_length=16
                    ),
                ),
                ("rate_bp", models.PositiveIntegerField()),
                ("loan_multiplier", models.DecimalField(decimal_places=1, max_digits=4)),
                ("max_term_months", models.PositiveSmallIntegerField()),
                ("own_cover_minor", models.BigIntegerField()),
                ("guarantee_minor", models.BigIntegerField()),
                ("resubmit_deadline", models.DateTimeField(blank=True, null=True)),
                ("disbursed_on", models.DateField(blank=True, null=True)),
                (
                    "disbursement_channel",
                    models.CharField(
                        blank=True,
                        choices=[("mpesa", "Mpesa"), ("bank", "Bank"), ("cash", "Cash")],
                        default="",
                        max_length=8,
                    ),
                ),
                ("disbursement_reference", models.CharField(blank=True, default="", max_length=64)),
                ("closed_reason", models.CharField(blank=True, default="", max_length=200)),
                ("submitted_at", models.DateTimeField(default=django.utils.timezone.now)),
                ("disbursed_at", models.DateTimeField(blank=True, null=True)),
                ("closed_at", models.DateTimeField(blank=True, null=True)),
                ("updated_at", models.DateTimeField(auto_now=True)),
                (
                    "chama",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.PROTECT,
                        related_name="+",
                        to="organizations.chama",
                    ),
                ),
            ],
            options={
                "indexes": [
                    models.Index(
                        fields=["chama", "member_id", "state"], name="lending_loan_member_idx"
                    ),
                    models.Index(fields=["chama", "state"], name="lending_loan_state_idx"),
                ],
                "constraints": [
                    models.UniqueConstraint(
                        fields=("chama", "id"), name="lending_loan_chama_id_uniq"
                    ),
                    models.UniqueConstraint(
                        fields=("chama", "id", "member_id"), name="lending_loan_borrower_uniq"
                    ),
                    models.CheckConstraint(
                        condition=models.Q(
                            (
                                "state__in",
                                [
                                    "submitted",
                                    "guarantors_approved",
                                    "treasurer_review",
                                    "chair_approved",
                                    "disbursed",
                                    "repaying",
                                    "cleared",
                                    "rejected",
                                    "cancelled",
                                    "defaulted",
                                ],
                            )
                        ),
                        name="lending_loan_state_valid",
                    ),
                    models.CheckConstraint(
                        condition=models.Q(("interest_method__in", ["reducing", "flat"])),
                        name="lending_loan_method_valid",
                    ),
                    models.CheckConstraint(
                        condition=models.Q(
                            ("guarantee_minor__gte", 0),
                            ("loan_multiplier__gte", Decimal("0")),
                            ("loan_multiplier__lte", Decimal("20")),
                            ("own_cover_minor__gte", 0),
                            (
                                "principal_minor",
                                django.db.models.expressions.CombinedExpression(
                                    models.F("own_cover_minor"), "+", models.F("guarantee_minor")
                                ),
                            ),
                            ("principal_minor__gt", 0),
                            ("rate_bp__lte", 10000),
                            ("term_months__gte", 1),
                            ("term_months__lte", models.F("max_term_months")),
                        ),
                        name="lending_loan_terms_valid",
                    ),
                    models.CheckConstraint(
                        condition=models.Q(
                            models.Q(
                                ("disbursed_at__isnull", False),
                                ("disbursed_on__isnull", False),
                                ("state__in", ["disbursed", "repaying", "cleared", "defaulted"]),
                                models.Q(("disbursement_channel", ""), _negated=True),
                                models.Q(("disbursement_reference", ""), _negated=True),
                            ),
                            models.Q(
                                models.Q(
                                    (
                                        "state__in",
                                        ["disbursed", "repaying", "cleared", "defaulted"],
                                    ),
                                    _negated=True,
                                ),
                                ("disbursed_at__isnull", True),
                                ("disbursed_on__isnull", True),
                                ("disbursement_channel", ""),
                                ("disbursement_reference", ""),
                            ),
                            _connector="OR",
                        ),
                        name="lending_loan_disbursement_valid",
                    ),
                    models.CheckConstraint(
                        condition=models.Q(
                            ("disbursement_channel__in", ["", "mpesa", "bank", "cash"])
                        ),
                        name="lending_loan_channel_valid",
                    ),
                ],
            },
        ),
        migrations.CreateModel(
            name="LoanApproval",
            fields=[
                (
                    "id",
                    models.UUIDField(
                        default=uuid.uuid4, editable=False, primary_key=True, serialize=False
                    ),
                ),
                ("loan_id", models.UUIDField()),
                ("borrower_member_id", models.UUIDField()),
                (
                    "step",
                    models.CharField(
                        choices=[
                            ("treasurer_review", "treasurer_review"),
                            ("chair_approval", "chair_approval"),
                            ("disbursement", "disbursement"),
                        ],
                        max_length=16,
                    ),
                ),
                ("member_id", models.UUIDField()),
                (
                    "decision",
                    models.CharField(
                        choices=[("approved", "Approved"), ("rejected", "Rejected")], max_length=8
                    ),
                ),
                ("reason", models.CharField(blank=True, default="", max_length=200)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                (
                    "chama",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.PROTECT,
                        related_name="+",
                        to="organizations.chama",
                    ),
                ),
            ],
            options={
                "constraints": [
                    models.UniqueConstraint(
                        fields=("chama", "loan_id", "step"), name="lending_approval_one_per_step"
                    ),
                    models.UniqueConstraint(
                        condition=models.Q(("step__in", ["treasurer_review", "chair_approval"])),
                        fields=("chama", "loan_id", "member_id"),
                        name="lending_approval_two_people",
                    ),
                    models.CheckConstraint(
                        condition=models.Q(
                            ("member_id", models.F("borrower_member_id")), _negated=True
                        ),
                        name="lending_approval_not_borrower",
                    ),
                    models.CheckConstraint(
                        condition=models.Q(
                            ("step__in", ["treasurer_review", "chair_approval", "disbursement"])
                        ),
                        name="lending_approval_step_valid",
                    ),
                    models.CheckConstraint(
                        condition=models.Q(
                            ("decision", "approved"),
                            models.Q(
                                ("decision", "rejected"), models.Q(("reason", ""), _negated=True)
                            ),
                            _connector="OR",
                        ),
                        name="lending_approval_decision_valid",
                    ),
                ],
            },
        ),
        migrations.CreateModel(
            name="LoanTransition",
            fields=[
                (
                    "id",
                    models.UUIDField(
                        default=uuid.uuid4, editable=False, primary_key=True, serialize=False
                    ),
                ),
                ("loan_id", models.UUIDField()),
                ("seq", models.PositiveIntegerField()),
                (
                    "from_state",
                    models.CharField(
                        choices=[
                            ("submitted", "Submitted"),
                            ("guarantors_approved", "Guarantors Approved"),
                            ("treasurer_review", "Treasurer Review"),
                            ("chair_approved", "Chair Approved"),
                            ("disbursed", "Disbursed"),
                            ("repaying", "Repaying"),
                            ("cleared", "Cleared"),
                            ("rejected", "Rejected"),
                            ("cancelled", "Cancelled"),
                            ("defaulted", "Defaulted"),
                        ],
                        max_length=24,
                    ),
                ),
                (
                    "to_state",
                    models.CharField(
                        choices=[
                            ("submitted", "Submitted"),
                            ("guarantors_approved", "Guarantors Approved"),
                            ("treasurer_review", "Treasurer Review"),
                            ("chair_approved", "Chair Approved"),
                            ("disbursed", "Disbursed"),
                            ("repaying", "Repaying"),
                            ("cleared", "Cleared"),
                            ("rejected", "Rejected"),
                            ("cancelled", "Cancelled"),
                            ("defaulted", "Defaulted"),
                        ],
                        max_length=24,
                    ),
                ),
                (
                    "actor_kind",
                    models.CharField(
                        choices=[
                            ("system", "System"),
                            ("borrower", "Borrower"),
                            ("official", "Official"),
                        ],
                        max_length=8,
                    ),
                ),
                ("actor_member_id", models.UUIDField(blank=True, null=True)),
                ("reason", models.CharField(blank=True, default="", max_length=200)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                (
                    "chama",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.PROTECT,
                        related_name="+",
                        to="organizations.chama",
                    ),
                ),
            ],
            options={
                "indexes": [
                    models.Index(fields=["chama", "created_at"], name="lending_transition_time_idx")
                ],
                "constraints": [
                    models.UniqueConstraint(
                        fields=("chama", "loan_id", "seq"), name="lending_transition_seq_uniq"
                    ),
                    models.CheckConstraint(
                        condition=models.Q(("seq__gte", 1)), name="lending_transition_seq_positive"
                    ),
                    models.CheckConstraint(
                        condition=models.Q(
                            models.Q(("actor_kind", "system"), ("actor_member_id__isnull", True)),
                            models.Q(
                                ("actor_kind__in", ["borrower", "official"]),
                                ("actor_member_id__isnull", False),
                            ),
                            _connector="OR",
                        ),
                        name="lending_transition_actor_valid",
                    ),
                ],
            },
        ),
        migrations.CreateModel(
            name="ScheduleVersion",
            fields=[
                (
                    "id",
                    models.UUIDField(
                        default=uuid.uuid4, editable=False, primary_key=True, serialize=False
                    ),
                ),
                ("loan_id", models.UUIDField()),
                ("version", models.PositiveIntegerField()),
                (
                    "reason",
                    models.CharField(
                        choices=[
                            ("disbursement", "Disbursement"),
                            ("prepayment", "Prepayment"),
                            ("restructure", "Restructure"),
                        ],
                        max_length=16,
                    ),
                ),
                ("source_key", models.CharField(max_length=120)),
                ("balance_minor", models.BigIntegerField()),
                ("rate_bp", models.PositiveIntegerField()),
                (
                    "interest_method",
                    models.CharField(
                        choices=[("reducing", "Reducing"), ("flat", "Flat")], max_length=16
                    ),
                ),
                ("created_by_member_id", models.UUIDField(blank=True, null=True)),
                ("created_at", models.DateTimeField(auto_now_add=True)),
                (
                    "chama",
                    models.ForeignKey(
                        on_delete=django.db.models.deletion.PROTECT,
                        related_name="+",
                        to="organizations.chama",
                    ),
                ),
            ],
            options={
                "constraints": [
                    models.UniqueConstraint(
                        fields=("chama", "loan_id", "version"), name="lending_schedule_version_uniq"
                    ),
                    models.UniqueConstraint(
                        fields=("chama", "source_key"), name="lending_schedule_source_uniq"
                    ),
                    models.CheckConstraint(
                        condition=models.Q(
                            ("balance_minor__gt", 0), ("rate_bp__lte", 10000), ("version__gte", 1)
                        ),
                        name="lending_schedule_values_valid",
                    ),
                    models.CheckConstraint(
                        condition=models.Q(
                            ("interest_method__in", ["reducing", "flat"]),
                            models.Q(
                                models.Q(("reason", "disbursement"), ("version", 1)),
                                models.Q(
                                    ("reason__in", ["prepayment", "restructure"]),
                                    ("version__gt", 1),
                                ),
                                _connector="OR",
                            ),
                        ),
                        name="lending_schedule_reason_valid",
                    ),
                ],
            },
        ),
        *[chama_rls(table) for table in TABLES],
        migrations.RunSQL(FOREIGN_KEYS, DROP_FOREIGN_KEYS),
        migrations.RunSQL(GRANTS, REVERSE_GRANTS),
        migrations.RunSQL(GUARDS, DROP_GUARDS),
    ]
