"""Table-banking loans. Internal: other modules use ``apps.lending.services``.

- A ``Loan`` snapshots the chama's loan terms when it is submitted (D-M3-18), so later rule
  changes never alter it. Its ``state`` moves only through ``transitions.transition`` (row lock,
  one ``LoanTransition`` row per change); the database refuses any state change that is not an
  edge of ``states.EDGES``.
- A ``GuarantorPledge`` is one guarantor's share of the cover. Locked savings are computed from
  active pledges, never stored as balances.
- A ``LoanApproval`` is one signed step (treasurer review, chair approval, disbursement). The
  database allows one signer per step, never the borrower, never one person for both review
  steps, and never a guarantor of the loan on a review step (D-M3-17, D-M3-22).
- A ``ScheduleVersion`` is one repayment schedule: built once at disbursement (D-M3-16) and again
  only by a prepayment or restructure. Its ``Installment`` rows carry running paid totals; every
  change to them has an append-only ``InstallmentPayment`` row.

Money is in KES minor units; due dates are Africa/Nairobi business dates. Members are referenced
by membership id with composite foreign keys in SQL; no ORM relation crosses the module boundary.
"""

import uuid
from decimal import Decimal
from typing import ClassVar

from django.db import models
from django.utils import timezone

from apps.lending.states import LoanState, Step

STATE_CHOICES = [(s.value, s.name.replace("_", " ").title()) for s in LoanState]
DISBURSED_STATES = [
    s.value
    for s in (LoanState.DISBURSED, LoanState.REPAYING, LoanState.CLEARED, LoanState.DEFAULTED)
]


class LoanMethod(models.TextChoices):
    REDUCING = "reducing"
    FLAT = "flat"


class DisbursementChannel(models.TextChoices):
    MPESA = "mpesa"
    BANK = "bank"
    CASH = "cash"


class Loan(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    chama = models.ForeignKey("organizations.Chama", on_delete=models.PROTECT, related_name="+")
    member_id = models.UUIDField()  # the borrower
    principal_minor = models.BigIntegerField()
    term_months = models.PositiveSmallIntegerField()
    purpose = models.CharField(max_length=200)
    state = models.CharField(
        max_length=24, choices=STATE_CHOICES, default=LoanState.SUBMITTED.value
    )
    # Number of transitions so far; the next LoanTransition row takes version + 1.
    version = models.PositiveIntegerField(default=0)
    # Terms snapshotted from the constitution at submission (D-M3-18).
    interest_method = models.CharField(max_length=16, choices=LoanMethod.choices)
    rate_bp = models.PositiveIntegerField()  # per month
    loan_multiplier = models.DecimalField(max_digits=4, decimal_places=1)
    max_term_months = models.PositiveSmallIntegerField()
    # How the principal is covered: the borrower's own free savings, the rest by guarantors.
    own_cover_minor = models.BigIntegerField()
    guarantee_minor = models.BigIntegerField()
    # A declined or expired guarantor opens a replacement window (D-M3-11).
    resubmit_deadline = models.DateTimeField(null=True, blank=True)
    disbursed_on = models.DateField(null=True, blank=True)  # Nairobi business date
    disbursement_channel = models.CharField(
        max_length=8, choices=DisbursementChannel.choices, blank=True, default=""
    )
    disbursement_reference = models.CharField(max_length=64, blank=True, default="")
    closed_reason = models.CharField(max_length=200, blank=True, default="")
    submitted_at = models.DateTimeField(default=timezone.now)
    disbursed_at = models.DateTimeField(null=True, blank=True)
    closed_at = models.DateTimeField(null=True, blank=True)  # cleared, rejected or cancelled
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        constraints: ClassVar = [
            models.UniqueConstraint(fields=["chama", "id"], name="lending_loan_chama_id_uniq"),
            # Target of the pledge and approval foreign keys that carry the borrower.
            models.UniqueConstraint(
                fields=["chama", "id", "member_id"], name="lending_loan_borrower_uniq"
            ),
            models.CheckConstraint(
                condition=models.Q(state__in=[s.value for s in LoanState]),
                name="lending_loan_state_valid",
            ),
            models.CheckConstraint(
                condition=models.Q(interest_method__in=LoanMethod.values),
                name="lending_loan_method_valid",
            ),
            models.CheckConstraint(
                condition=models.Q(
                    principal_minor__gt=0,
                    term_months__gte=1,
                    term_months__lte=models.F("max_term_months"),
                    rate_bp__lte=10000,
                    loan_multiplier__gte=Decimal("0"),
                    loan_multiplier__lte=Decimal("20"),
                    own_cover_minor__gte=0,
                    guarantee_minor__gte=0,
                    principal_minor=models.F("own_cover_minor") + models.F("guarantee_minor"),
                ),
                name="lending_loan_terms_valid",
            ),
            # Disbursement details exist exactly when the loan has been disbursed.
            models.CheckConstraint(
                condition=(
                    models.Q(
                        state__in=DISBURSED_STATES,
                        disbursed_on__isnull=False,
                        disbursed_at__isnull=False,
                    )
                    & ~models.Q(disbursement_channel="")
                    & ~models.Q(disbursement_reference="")
                )
                | models.Q(
                    ~models.Q(state__in=DISBURSED_STATES),
                    disbursed_on__isnull=True,
                    disbursed_at__isnull=True,
                    disbursement_channel="",
                    disbursement_reference="",
                ),
                name="lending_loan_disbursement_valid",
            ),
            models.CheckConstraint(
                condition=models.Q(disbursement_channel__in=["", *DisbursementChannel.values]),
                name="lending_loan_channel_valid",
            ),
        ]
        indexes: ClassVar = [
            models.Index(fields=["chama", "member_id", "state"], name="lending_loan_member_idx"),
            models.Index(fields=["chama", "state"], name="lending_loan_state_idx"),
        ]

    def __str__(self) -> str:
        return str(self.id)


class PledgeStatus(models.TextChoices):
    REQUESTED = "requested"  # waiting for the guarantor
    PLEDGED = "pledged"  # confirmed with a fresh OTP; locks savings
    DECLINED = "declined"
    EXPIRED = "expired"
    WITHDRAWN = "withdrawn"  # by the guarantor, before official approval (D-M3-13)
    INVALIDATED = "invalidated"  # the loan amount changed (D-M3-14) or the loan closed early
    RELEASED = "released"  # loan cleared, rejected or cancelled
    CALLED = "called"  # applied in a default recovery


ACTIVE_PLEDGE_STATUSES = (PledgeStatus.REQUESTED, PledgeStatus.PLEDGED)


class GuarantorPledge(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    chama = models.ForeignKey("organizations.Chama", on_delete=models.PROTECT, related_name="+")
    loan_id = models.UUIDField()
    borrower_member_id = models.UUIDField()  # copy of the loan's borrower, foreign-key checked
    guarantor_member_id = models.UUIDField()
    requested_minor = models.BigIntegerField()
    pledged_minor = models.BigIntegerField(null=True, blank=True)
    recovered_minor = models.BigIntegerField(default=0)  # applied in a default recovery
    status = models.CharField(
        max_length=12, choices=PledgeStatus.choices, default=PledgeStatus.REQUESTED
    )
    expires_at = models.DateTimeField()
    # The confirmation code sent for this pledge, bound to this loan and this amount (D-M3-14).
    # Cleared when used; a code for another pledge or amount confirms nothing.
    otp_challenge_id = models.UUIDField(null=True, blank=True)
    otp_amount_minor = models.BigIntegerField(null=True, blank=True)
    otp_sent_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    responded_at = models.DateTimeField(null=True, blank=True)
    closed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        constraints: ClassVar = [
            models.UniqueConstraint(fields=["chama", "id"], name="lending_pledge_chama_id_uniq"),
            models.UniqueConstraint(
                fields=["chama", "loan_id", "guarantor_member_id"],
                condition=models.Q(status__in=ACTIVE_PLEDGE_STATUSES),
                name="lending_pledge_one_active",
            ),
            models.CheckConstraint(
                condition=models.Q(status__in=PledgeStatus.values),
                name="lending_pledge_status_valid",
            ),
            models.CheckConstraint(
                condition=~models.Q(guarantor_member_id=models.F("borrower_member_id")),
                name="lending_pledge_not_borrower",
            ),
            models.CheckConstraint(
                condition=models.Q(requested_minor__gt=0, recovered_minor__gte=0)
                & (
                    models.Q(pledged_minor__isnull=True, recovered_minor=0)
                    | models.Q(
                        pledged_minor__gt=0,
                        pledged_minor__lte=models.F("requested_minor"),
                        recovered_minor__lte=models.F("pledged_minor"),
                    )
                ),
                name="lending_pledge_amounts_valid",
            ),
            # A pledge that locks or locked savings has an amount; an unanswered one has none.
            models.CheckConstraint(
                condition=models.Q(
                    status__in=[PledgeStatus.PLEDGED, PledgeStatus.CALLED],
                    pledged_minor__isnull=False,
                )
                | models.Q(
                    status__in=[
                        PledgeStatus.REQUESTED,
                        PledgeStatus.DECLINED,
                        PledgeStatus.EXPIRED,
                    ],
                    pledged_minor__isnull=True,
                )
                | models.Q(
                    status__in=[
                        PledgeStatus.WITHDRAWN,
                        PledgeStatus.INVALIDATED,
                        PledgeStatus.RELEASED,
                    ]
                ),
                name="lending_pledge_status_amount",
            ),
            models.CheckConstraint(
                condition=models.Q(
                    otp_challenge_id__isnull=True,
                    otp_amount_minor__isnull=True,
                    otp_sent_at__isnull=True,
                )
                | models.Q(
                    status=PledgeStatus.REQUESTED,
                    otp_challenge_id__isnull=False,
                    otp_amount_minor__gt=0,
                    otp_amount_minor__lte=models.F("requested_minor"),
                    otp_sent_at__isnull=False,
                ),
                name="lending_pledge_otp_valid",
            ),
        ]
        indexes: ClassVar = [
            models.Index(
                fields=["chama", "guarantor_member_id", "status"], name="lending_pledge_guar_idx"
            ),
            models.Index(fields=["chama", "loan_id"], name="lending_pledge_loan_idx"),
        ]

    def __str__(self) -> str:
        return str(self.id)


class Decision(models.TextChoices):
    APPROVED = "approved"
    REJECTED = "rejected"


REVIEW_STEP_VALUES = [Step.TREASURER_REVIEW.value, Step.CHAIR_APPROVAL.value]


class LoanApproval(models.Model):
    """Append-only: one signed step of a loan. One row per (loan, step)."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    chama = models.ForeignKey("organizations.Chama", on_delete=models.PROTECT, related_name="+")
    loan_id = models.UUIDField()
    borrower_member_id = models.UUIDField()  # copy of the loan's borrower, foreign-key checked
    step = models.CharField(max_length=16, choices=[(s.value, s.value) for s in Step])
    member_id = models.UUIDField()  # who signed
    decision = models.CharField(max_length=8, choices=Decision.choices)
    reason = models.CharField(max_length=200, blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints: ClassVar = [
            models.UniqueConstraint(
                fields=["chama", "loan_id", "step"], name="lending_approval_one_per_step"
            ),
            models.UniqueConstraint(
                fields=["chama", "loan_id", "member_id"],
                condition=models.Q(step__in=REVIEW_STEP_VALUES),
                name="lending_approval_two_people",
            ),
            models.CheckConstraint(
                condition=~models.Q(member_id=models.F("borrower_member_id")),
                name="lending_approval_not_borrower",
            ),
            models.CheckConstraint(
                condition=models.Q(step__in=[s.value for s in Step]),
                name="lending_approval_step_valid",
            ),
            models.CheckConstraint(
                condition=models.Q(decision=Decision.APPROVED)
                | (models.Q(decision=Decision.REJECTED) & ~models.Q(reason="")),
                name="lending_approval_decision_valid",
            ),
        ]

    def __str__(self) -> str:
        return str(self.id)


class ActorKind(models.TextChoices):
    SYSTEM = "system"
    BORROWER = "borrower"
    OFFICIAL = "official"


class LoanTransition(models.Model):
    """Append-only audit of every state change (D-M3-21): who, from, to, when, why."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    chama = models.ForeignKey("organizations.Chama", on_delete=models.PROTECT, related_name="+")
    loan_id = models.UUIDField()
    seq = models.PositiveIntegerField()  # 1, 2, ... per loan
    from_state = models.CharField(max_length=24, choices=STATE_CHOICES)
    to_state = models.CharField(max_length=24, choices=STATE_CHOICES)
    actor_kind = models.CharField(max_length=8, choices=ActorKind.choices)
    actor_member_id = models.UUIDField(null=True, blank=True)
    reason = models.CharField(max_length=200, blank=True, default="")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints: ClassVar = [
            models.UniqueConstraint(
                fields=["chama", "loan_id", "seq"], name="lending_transition_seq_uniq"
            ),
            models.CheckConstraint(
                condition=models.Q(seq__gte=1), name="lending_transition_seq_positive"
            ),
            models.CheckConstraint(
                condition=models.Q(actor_kind=ActorKind.SYSTEM, actor_member_id__isnull=True)
                | models.Q(
                    actor_kind__in=[ActorKind.BORROWER, ActorKind.OFFICIAL],
                    actor_member_id__isnull=False,
                ),
                name="lending_transition_actor_valid",
            ),
            # The allowed (from, to) pairs are checked by SQL in the migration (same as EDGES).
        ]
        indexes: ClassVar = [
            models.Index(fields=["chama", "created_at"], name="lending_transition_time_idx"),
        ]

    def __str__(self) -> str:
        return str(self.id)


class ScheduleReason(models.TextChoices):
    DISBURSEMENT = "disbursement"
    PREPAYMENT = "prepayment"
    RESTRUCTURE = "restructure"


class ScheduleVersion(models.Model):
    """Append-only: one repayment schedule of a loan. Built once per ``source_key``."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    chama = models.ForeignKey("organizations.Chama", on_delete=models.PROTECT, related_name="+")
    loan_id = models.UUIDField()
    version = models.PositiveIntegerField()  # 1 at disbursement
    reason = models.CharField(max_length=16, choices=ScheduleReason.choices)
    source_key = models.CharField(max_length=120)  # idempotency key of the event that built it
    balance_minor = models.BigIntegerField()  # principal the schedule repays
    rate_bp = models.PositiveIntegerField()
    interest_method = models.CharField(max_length=16, choices=LoanMethod.choices)
    created_by_member_id = models.UUIDField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints: ClassVar = [
            models.UniqueConstraint(
                fields=["chama", "loan_id", "version"], name="lending_schedule_version_uniq"
            ),
            models.UniqueConstraint(
                fields=["chama", "source_key"], name="lending_schedule_source_uniq"
            ),
            models.CheckConstraint(
                condition=models.Q(version__gte=1, balance_minor__gt=0, rate_bp__lte=10000),
                name="lending_schedule_values_valid",
            ),
            models.CheckConstraint(
                condition=models.Q(interest_method__in=LoanMethod.values)
                & (
                    models.Q(version=1, reason=ScheduleReason.DISBURSEMENT)
                    | models.Q(
                        version__gt=1,
                        reason__in=[ScheduleReason.PREPAYMENT, ScheduleReason.RESTRUCTURE],
                    )
                ),
                name="lending_schedule_reason_valid",
            ),
        ]

    def __str__(self) -> str:
        return str(self.id)


class InstallmentStatus(models.TextChoices):
    OPEN = "open"
    PAID = "paid"
    SUPERSEDED = "superseded"  # replaced by a later schedule version


class Installment(models.Model):
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    chama = models.ForeignKey("organizations.Chama", on_delete=models.PROTECT, related_name="+")
    loan_id = models.UUIDField()
    schedule_version = models.PositiveIntegerField()
    seq = models.PositiveSmallIntegerField()
    due_date = models.DateField()  # Nairobi business date
    principal_minor = models.BigIntegerField()
    interest_minor = models.BigIntegerField()
    paid_principal_minor = models.BigIntegerField(default=0)
    paid_interest_minor = models.BigIntegerField(default=0)
    # Interest is booked in the ledger when the installment falls due (D-M3-08).
    interest_booked_at = models.DateTimeField(null=True, blank=True)
    status = models.CharField(
        max_length=12, choices=InstallmentStatus.choices, default=InstallmentStatus.OPEN
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints: ClassVar = [
            models.UniqueConstraint(
                fields=["chama", "id"], name="lending_installment_chama_id_uniq"
            ),
            models.UniqueConstraint(
                fields=["chama", "loan_id", "schedule_version", "seq"],
                name="lending_installment_seq_uniq",
            ),
            models.CheckConstraint(
                condition=models.Q(status__in=InstallmentStatus.values),
                name="lending_installment_status_valid",
            ),
            models.CheckConstraint(
                condition=models.Q(
                    seq__gte=1,
                    principal_minor__gte=0,
                    interest_minor__gte=0,
                    paid_principal_minor__gte=0,
                    paid_interest_minor__gte=0,
                    paid_principal_minor__lte=models.F("principal_minor"),
                    paid_interest_minor__lte=models.F("interest_minor"),
                ),
                name="lending_installment_amounts_valid",
            ),
            models.CheckConstraint(
                condition=~models.Q(status=InstallmentStatus.PAID)
                | models.Q(
                    paid_principal_minor=models.F("principal_minor"),
                    paid_interest_minor=models.F("interest_minor"),
                ),
                name="lending_installment_paid_full",
            ),
        ]
        indexes: ClassVar = [
            models.Index(
                fields=["chama", "loan_id", "status", "due_date"], name="lending_inst_loan_idx"
            ),
            models.Index(fields=["chama", "status", "due_date"], name="lending_inst_due_idx"),
        ]

    def __str__(self) -> str:
        return str(self.id)

    @property
    def principal_due_minor(self) -> int:
        return self.principal_minor - self.paid_principal_minor

    @property
    def interest_due_minor(self) -> int:
        return self.interest_minor - self.paid_interest_minor


class InstallmentPayment(models.Model):
    """Append-only: one part of a payment applied to an installment (idempotent on source_key)."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    chama = models.ForeignKey("organizations.Chama", on_delete=models.PROTECT, related_name="+")
    installment_id = models.UUIDField()
    source_key = models.CharField(max_length=120)
    principal_minor = models.BigIntegerField()
    interest_minor = models.BigIntegerField()
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints: ClassVar = [
            models.UniqueConstraint(
                fields=["chama", "installment_id", "source_key"], name="lending_instpay_uniq"
            ),
            models.CheckConstraint(
                condition=models.Q(principal_minor__gte=0, interest_minor__gte=0)
                & (models.Q(principal_minor__gt=0) | models.Q(interest_minor__gt=0)),
                name="lending_instpay_amounts_valid",
            ),
        ]

    def __str__(self) -> str:
        return str(self.id)


class DefaultStatus(models.TextChoices):
    PROPOSED = "proposed"  # one official proposed; a second must confirm
    DECLARED = "declared"  # confirmed: loan DEFAULTED, guarantors notified, notice running
    RECOVERY_REQUESTED = "recovery_requested"  # notice over; one official asked to post
    RECOVERED = "recovered"  # a second official approved; the recovery is posted
    WITHDRAWN = "withdrawn"  # the proposal was dropped before confirmation


class LoanDefault(models.Model):
    """One default case of a loan (D-M3-09): two officials declare it, never the system; after
    the notice period two officials post the recovery. Every signer differs from the borrower,
    the guarantors and the other signer of the same stage."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    chama = models.ForeignKey("organizations.Chama", on_delete=models.PROTECT, related_name="+")
    loan_id = models.UUIDField()
    borrower_member_id = models.UUIDField()
    status = models.CharField(
        max_length=20, choices=DefaultStatus.choices, default=DefaultStatus.PROPOSED
    )
    reason = models.CharField(max_length=200)
    proposed_by_member_id = models.UUIDField()
    declared_by_member_id = models.UUIDField(null=True, blank=True)
    recovery_requested_by_member_id = models.UUIDField(null=True, blank=True)
    recovered_by_member_id = models.UUIDField(null=True, blank=True)
    # The proposal, computed at declaration (minor units).
    principal_due_minor = models.BigIntegerField(default=0)
    interest_due_minor = models.BigIntegerField(default=0)
    from_borrower_minor = models.BigIntegerField(default=0)
    from_guarantors_minor = models.BigIntegerField(default=0)
    residual_minor = models.BigIntegerField(default=0)  # for the AGM to write off
    notice_until = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    declared_at = models.DateTimeField(null=True, blank=True)
    recovered_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        constraints: ClassVar = [
            models.UniqueConstraint(fields=["chama", "id"], name="lending_default_chama_id_uniq"),
            models.UniqueConstraint(
                fields=["chama", "loan_id"],
                condition=~models.Q(status="withdrawn"),
                name="lending_default_one_open",
            ),
            models.CheckConstraint(
                condition=models.Q(status__in=DefaultStatus.values),
                name="lending_default_status_valid",
            ),
            models.CheckConstraint(
                condition=~models.Q(proposed_by_member_id=models.F("borrower_member_id"))
                & ~models.Q(declared_by_member_id=models.F("proposed_by_member_id"))
                & ~models.Q(declared_by_member_id=models.F("borrower_member_id"))
                & ~models.Q(recovered_by_member_id=models.F("recovery_requested_by_member_id"))
                & ~models.Q(recovered_by_member_id=models.F("borrower_member_id"))
                & ~models.Q(recovery_requested_by_member_id=models.F("borrower_member_id")),
                name="lending_default_two_people",
            ),
            models.CheckConstraint(
                condition=models.Q(
                    principal_due_minor__gte=0,
                    interest_due_minor__gte=0,
                    from_borrower_minor__gte=0,
                    from_guarantors_minor__gte=0,
                    residual_minor__gte=0,
                    principal_due_minor=models.F("from_borrower_minor")
                    + models.F("from_guarantors_minor")
                    + models.F("residual_minor")
                    - models.F("interest_due_minor"),
                ),
                name="lending_default_amounts_valid",
            ),
        ]

    def __str__(self) -> str:
        return str(self.id)


class RecoveryShare(models.Model):
    """Append-only: what one guarantor's savings contribute to a recovery (pro rata)."""

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    chama = models.ForeignKey("organizations.Chama", on_delete=models.PROTECT, related_name="+")
    default_id = models.UUIDField()
    pledge_id = models.UUIDField()
    guarantor_member_id = models.UUIDField()
    amount_minor = models.BigIntegerField()
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints: ClassVar = [
            models.UniqueConstraint(
                fields=["chama", "default_id", "pledge_id"], name="lending_share_uniq"
            ),
            models.CheckConstraint(
                condition=models.Q(amount_minor__gte=0), name="lending_share_amount_valid"
            ),
        ]

    def __str__(self) -> str:
        return str(self.id)
