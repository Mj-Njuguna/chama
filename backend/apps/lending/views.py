"""Loans HTTP API under /api/v1/chama/: eligibility, applications, guarantor requests, sign-off,
disbursement and the loan book. The server decides everything; the app displays.

- Applying, changing or cancelling one's own loan: ``apply_loan`` (fresh PIN).
- Approving, rejecting and recording a disbursement: ``sign_loan`` (fresh PIN); the lending
  module checks the caller actually holds the step (maker-checker, D-M3-17/26).
- Guarantors confirm with a one-time code bound to the pledge and amount (D-M3-14), not a
  session step-up.
"""

import uuid
from typing import Any

from django.utils import timezone
from drf_spectacular.utils import OpenApiParameter, OpenApiResponse, extend_schema
from rest_framework import serializers, status
from rest_framework.exceptions import NotAuthenticated
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.services import check_confirmation_code, send_confirmation_code
from apps.lending import approvals, defaults, prepayments, selectors
from apps.lending.applications import (
    GuarantorAsk,
    bind_code,
    business_date,
    confirm,
    decline,
    submit,
    withdraw,
)
from apps.lending.eligibility import assess, facts_for
from apps.lending.models import GuarantorPledge, Loan, LoanDefault
from apps.lending.states import Actor, LoanState
from apps.lending.transitions import transition
from apps.organizations.services import (
    Action,
    RequiresAction,
    RequiresChama,
    current_membership_id,
    member_user_id,
    rules_for_chama,
)
from core.api_errors import ApiError, ErrorSerializer, state_conflict
from core.client_ip import client_ip

_UNAUTHORIZED = OpenApiResponse(ErrorSerializer, description="not_authenticated")
_NO_CHAMA = OpenApiResponse(ErrorSerializer, description="chama_not_available, not_found")
_DENIED = OpenApiResponse(
    ErrorSerializer, description="permission_denied, step_up_required, pin_not_set, chama_frozen"
)
_INVALID = OpenApiResponse(ErrorSerializer, description="validation_error")
_CONFLICT = OpenApiResponse(ErrorSerializer, description="state_conflict (see reason)")
_CODE = OpenApiResponse(ErrorSerializer, description="invalid_code, locked, rate_limited")


def _me(request: Request) -> uuid.UUID:
    member = current_membership_id(request)
    if member is None:
        raise NotAuthenticated()
    return member


def _chama(request: Request) -> uuid.UUID:
    chama = getattr(request.auth, "active_chama_id", None)
    if chama is None:
        raise NotAuthenticated()
    return uuid.UUID(str(chama))


def _loan(loan_id: uuid.UUID) -> Loan:
    loan = Loan.objects.filter(id=loan_id).first()
    if loan is None:
        raise ApiError("not_found", "No such loan.", status_code=404)
    return loan


def _detail(request: Request, loan_id: uuid.UUID) -> Response:
    today = business_date(timezone.now())
    loan = _loan(loan_id)
    if not selectors.can_see(_chama(request), _me(request), loan):
        raise ApiError("not_found", "No such loan.", status_code=404)
    return Response(
        LoanDetailSerializer(selectors.loan_detail(_chama(request), _me(request), loan, today)).data
    )


# ---------------------------------------------------------------- serializers


class QuoteSerializer(serializers.Serializer[Any]):
    installment_minor = serializers.IntegerField()
    total_interest_minor = serializers.IntegerField()


class TermsSerializer(serializers.Serializer[Any]):
    multiplier = serializers.CharField()
    rate_bp = serializers.IntegerField(help_text="Interest per month, basis points.")
    interest_method = serializers.CharField()
    max_term_months = serializers.IntegerField()
    guarantor_request_days = serializers.IntegerField()


class EligibilitySerializer(serializers.Serializer[Any]):
    max_minor = serializers.IntegerField(help_text="Largest loan possible now; 0 when blocked.")
    limit_minor = serializers.IntegerField()
    savings_minor = serializers.IntegerField()
    pledged_locked_minor = serializers.IntegerField(help_text="Savings locked by loans.")
    free_savings_minor = serializers.IntegerField()
    available_to_lend_minor = serializers.IntegerField()
    own_cover_minor = serializers.IntegerField()
    needs_guarantee_minor = serializers.IntegerField()
    quote = QuoteSerializer(allow_null=True)
    reasons = serializers.ListField(
        child=serializers.CharField(),
        help_text="arrears, late_installment, max_active_loans, no_limit, insufficient_liquidity,"
        " above_limit, invalid_amount, term_out_of_range",
    )
    terms = TermsSerializer()


class NextInstallmentSerializer(serializers.Serializer[Any]):
    due_date = serializers.DateField()
    amount_minor = serializers.IntegerField()


class WaitingOnSerializer(serializers.Serializer[Any]):
    step = serializers.CharField()
    role = serializers.CharField()
    member_name = serializers.CharField(allow_null=True)
    is_substitute = serializers.BooleanField()


class LoanSummarySerializer(serializers.Serializer[Any]):
    loan_id = serializers.UUIDField()
    borrower_member_id = serializers.UUIDField()
    borrower_name = serializers.CharField()
    principal_minor = serializers.IntegerField()
    term_months = serializers.IntegerField()
    state = serializers.ChoiceField(choices=[s.value for s in LoanState])
    version = serializers.IntegerField(help_text="Send back as expected_version on actions.")
    submitted_at = serializers.DateTimeField()
    cover_percent = serializers.IntegerField()
    my_part = serializers.ChoiceField(choices=["borrower", "guarantor"], allow_null=True)
    my_action = serializers.ChoiceField(choices=["approve", "disburse"], allow_null=True)
    cannot_sign_reason = serializers.ChoiceField(
        choices=["own_loan", "guarantor", "signed_other_step", "not_your_step"], allow_null=True
    )
    waiting_on = WaitingOnSerializer(allow_null=True)
    outstanding_principal_minor = serializers.IntegerField()
    next_installment = NextInstallmentSerializer(allow_null=True)
    installments_paid = serializers.IntegerField()
    installments_total = serializers.IntegerField()
    repaid_percent = serializers.IntegerField()
    rejection_reason = serializers.CharField(allow_null=True)


class PledgeSerializer(serializers.Serializer[Any]):
    pledge_id = serializers.UUIDField()
    guarantor_member_id = serializers.UUIDField()
    guarantor_name = serializers.CharField()
    requested_minor = serializers.IntegerField()
    pledged_minor = serializers.IntegerField(allow_null=True)
    status = serializers.CharField()
    responded_at = serializers.DateTimeField(allow_null=True)
    expires_at = serializers.DateTimeField()


class StepSerializer(serializers.Serializer[Any]):
    step = serializers.CharField()
    status = serializers.ChoiceField(choices=["done", "current", "pending", "rejected"])
    at = serializers.DateTimeField(allow_null=True)
    by_name = serializers.CharField(allow_null=True)


class DisbursementSerializer(serializers.Serializer[Any]):
    channel = serializers.CharField()
    reference = serializers.CharField()
    disbursed_on = serializers.DateField()


class InstallmentSerializer(serializers.Serializer[Any]):
    installment_id = serializers.UUIDField()
    seq = serializers.IntegerField()
    due_date = serializers.DateField()
    principal_minor = serializers.IntegerField()
    interest_minor = serializers.IntegerField()
    amount_minor = serializers.IntegerField()
    paid_minor = serializers.IntegerField()
    status = serializers.ChoiceField(choices=["paid", "due", "overdue", "upcoming"])


class LoanDetailSerializer(LoanSummarySerializer):
    purpose = serializers.CharField()
    interest_method = serializers.CharField()
    rate_bp = serializers.IntegerField()
    own_cover_minor = serializers.IntegerField()
    guarantee_minor = serializers.IntegerField()
    installment_minor = serializers.IntegerField(allow_null=True)
    total_interest_minor = serializers.IntegerField()
    interest_paid_minor = serializers.IntegerField()
    pledges = PledgeSerializer(many=True)
    steps = StepSerializer(many=True)
    disbursement = DisbursementSerializer(allow_null=True)
    schedule = InstallmentSerializer(many=True)
    can_cancel = serializers.BooleanField()


class LoanListSerializer(serializers.Serializer[Any]):
    loans = LoanSummarySerializer(many=True)


class GuarantorAskSerializer(serializers.Serializer[Any]):
    member_id = serializers.UUIDField()
    requested_minor = serializers.IntegerField(min_value=1)


class LoanApplySerializer(serializers.Serializer[Any]):
    amount_minor = serializers.IntegerField(min_value=1)
    term_months = serializers.IntegerField(min_value=1, max_value=60)
    purpose = serializers.CharField(max_length=200)
    guarantors = GuarantorAskSerializer(many=True)


class VersionSerializer(serializers.Serializer[Any]):
    expected_version = serializers.IntegerField(required=False, min_value=0)


class ReasonSerializer(VersionSerializer):
    reason = serializers.CharField(max_length=200)


class DisburseSerializer(VersionSerializer):
    channel = serializers.ChoiceField(choices=["mpesa", "bank"])
    reference = serializers.CharField(max_length=64)
    disbursed_on = serializers.DateField(required=False)


class GuarantorRequestSerializer(serializers.Serializer[Any]):
    request_id = serializers.UUIDField()
    loan_id = serializers.UUIDField()
    borrower_name = serializers.CharField()
    loan_principal_minor = serializers.IntegerField()
    term_months = serializers.IntegerField()
    borrower_own_cover_minor = serializers.IntegerField()
    requested_minor = serializers.IntegerField()
    pledged_minor = serializers.IntegerField(allow_null=True)
    status = serializers.CharField()
    expires_at = serializers.DateTimeField()
    max_pledge_minor = serializers.IntegerField()
    can_withdraw = serializers.BooleanField()


class GuarantorRequestListSerializer(serializers.Serializer[Any]):
    requests = GuarantorRequestSerializer(many=True)


class PledgeCodeRequestSerializer(serializers.Serializer[Any]):
    amount_minor = serializers.IntegerField(min_value=1)


class PledgeCodeSentSerializer(serializers.Serializer[Any]):
    challenge_id = serializers.UUIDField()
    channel = serializers.CharField()
    expires_in = serializers.IntegerField()
    resend_after = serializers.IntegerField()


class PledgeConfirmSerializer(serializers.Serializer[Any]):
    challenge_id = serializers.UUIDField()
    code = serializers.CharField(max_length=6, min_length=6)


class AgingSerializer(serializers.Serializer[Any]):
    bucket = serializers.ChoiceField(choices=["current", "days_1_30", "days_31_90", "days_90_plus"])
    principal_minor = serializers.IntegerField()
    percent = serializers.IntegerField()


class AttentionSerializer(serializers.Serializer[Any]):
    loan_id = serializers.UUIDField()
    borrower_name = serializers.CharField()
    days_late = serializers.IntegerField()
    installments_late = serializers.IntegerField()
    outstanding_principal_minor = serializers.IntegerField()
    state = serializers.CharField()
    default_eligible = serializers.BooleanField()
    default_status = serializers.CharField(allow_null=True)
    default_proposed_by_member_id = serializers.UUIDField(allow_null=True)


class LoanBookSerializer(serializers.Serializer[Any]):
    outstanding_principal_minor = serializers.IntegerField()
    active_loans = serializers.IntegerField()
    interest_earned_minor = serializers.IntegerField()
    available_to_lend_minor = serializers.IntegerField()
    reserve_minor = serializers.IntegerField()
    aging = AgingSerializer(many=True)
    attention = AttentionSerializer(many=True)


# ---------------------------------------------------------------- views


class EligibilityView(APIView):
    def get_permissions(self) -> list[Any]:
        return [RequiresChama()]

    @extend_schema(
        operation_id="chama_loan_eligibility",
        parameters=[
            OpenApiParameter("amount_minor", int, required=False),
            OpenApiParameter("term_months", int, required=False),
        ],
        responses={200: EligibilitySerializer, 400: _INVALID, 401: _UNAUTHORIZED, 404: _NO_CHAMA},
    )
    def get(self, request: Request) -> Response:
        def number(name: str) -> int | None:
            raw = request.query_params.get(name)
            if raw in (None, ""):
                return None
            try:
                return int(raw)
            except ValueError:
                raise serializers.ValidationError({name: ["invalid"]}) from None

        on = business_date(timezone.now())
        facts = facts_for(_me(request), on)
        e = assess(
            facts, on=on, amount_minor=number("amount_minor"), term_months=number("term_months")
        )
        rules = rules_for_chama(_chama(request))
        return Response(
            EligibilitySerializer(
                {
                    "max_minor": e.max_minor,
                    "limit_minor": e.limit_minor,
                    "savings_minor": e.savings_minor,
                    "pledged_locked_minor": e.locked_minor,
                    "free_savings_minor": e.free_savings_minor,
                    "available_to_lend_minor": e.available_to_lend_minor,
                    "own_cover_minor": e.own_cover_minor,
                    "needs_guarantee_minor": e.needs_guarantee_minor,
                    "quote": (
                        {
                            "installment_minor": e.quote.first_installment_minor,
                            "total_interest_minor": e.quote.total_interest_minor,
                        }
                        if e.quote
                        else None
                    ),
                    "reasons": list(e.reasons),
                    "terms": {
                        "multiplier": str(rules["loan_multiplier"]),
                        "rate_bp": rules["interest_rate_bp"],
                        "interest_method": rules["interest_method"],
                        "max_term_months": rules["max_loan_months"],
                        "guarantor_request_days": rules["guarantor_request_days"],
                    },
                }
            ).data
        )


class LoansView(APIView):
    def get_permissions(self) -> list[Any]:
        if self.request.method == "POST":
            return [RequiresAction.for_(Action.APPLY_LOAN)()]
        return [RequiresChama()]

    @extend_schema(
        operation_id="chama_loans",
        parameters=[
            OpenApiParameter("mine", bool, required=False),
            OpenApiParameter("state", str, required=False, description="Comma-separated states."),
        ],
        responses={200: LoanListSerializer, 401: _UNAUTHORIZED, 404: _NO_CHAMA},
    )
    def get(self, request: Request) -> Response:
        mine = request.query_params.get("mine") in ("true", "1")
        states = [s for s in request.query_params.get("state", "").split(",") if s]
        if any(s not in {x.value for x in LoanState} for s in states):
            raise serializers.ValidationError({"state": ["invalid"]})
        rows = selectors.loans(
            _chama(request),
            _me(request),
            mine=mine,
            states=states,
            today=business_date(timezone.now()),
        )
        return Response(LoanListSerializer({"loans": rows}).data)

    @extend_schema(
        operation_id="chama_loan_apply",
        request=LoanApplySerializer,
        responses={
            201: LoanDetailSerializer,
            400: _INVALID,
            401: _UNAUTHORIZED,
            403: _DENIED,
            404: _NO_CHAMA,
            409: _CONFLICT,
        },
    )
    def post(self, request: Request) -> Response:
        body = LoanApplySerializer(data=request.data)
        body.is_valid(raise_exception=True)
        data = body.validated_data
        loan = submit(
            member_id=_me(request),
            amount_minor=data["amount_minor"],
            term_months=data["term_months"],
            purpose=data["purpose"],
            guarantors=[
                GuarantorAsk(g["member_id"], g["requested_minor"]) for g in data["guarantors"]
            ],
            now=timezone.now(),
        )
        response = _detail(request, loan.id)
        response.status_code = status.HTTP_201_CREATED
        return response


class LoanDetailView(APIView):
    def get_permissions(self) -> list[Any]:
        return [RequiresChama()]

    @extend_schema(
        operation_id="chama_loan",
        responses={200: LoanDetailSerializer, 401: _UNAUTHORIZED, 404: _NO_CHAMA},
    )
    def get(self, request: Request, loan_id: uuid.UUID) -> Response:
        return _detail(request, loan_id)


_ACTION_RESPONSES = {
    200: LoanDetailSerializer,
    400: _INVALID,
    401: _UNAUTHORIZED,
    403: _DENIED,
    404: _NO_CHAMA,
    409: _CONFLICT,
}


class LoanCancelView(APIView):
    def get_permissions(self) -> list[Any]:
        return [RequiresAction.for_(Action.APPLY_LOAN)()]

    @extend_schema(
        operation_id="chama_loan_cancel", request=VersionSerializer, responses=_ACTION_RESPONSES
    )
    def post(self, request: Request, loan_id: uuid.UUID) -> Response:
        body = VersionSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        transition(
            loan_id,
            LoanState.CANCELLED,
            actor=Actor.BORROWER,
            member_id=_me(request),
            reason="cancelled by the borrower",
            expected_version=body.validated_data.get("expected_version"),
        )
        return _detail(request, loan_id)


class LoanApproveView(APIView):
    def get_permissions(self) -> list[Any]:
        return [RequiresAction.for_(Action.SIGN_LOAN)()]

    @extend_schema(
        operation_id="chama_loan_approve", request=VersionSerializer, responses=_ACTION_RESPONSES
    )
    def post(self, request: Request, loan_id: uuid.UUID) -> Response:
        body = VersionSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        approvals.approve(
            loan_id,
            member_id=_me(request),
            now=timezone.now(),
            expected_version=body.validated_data.get("expected_version"),
        )
        return _detail(request, loan_id)


class LoanRejectView(APIView):
    def get_permissions(self) -> list[Any]:
        return [RequiresAction.for_(Action.SIGN_LOAN)()]

    @extend_schema(
        operation_id="chama_loan_reject", request=ReasonSerializer, responses=_ACTION_RESPONSES
    )
    def post(self, request: Request, loan_id: uuid.UUID) -> Response:
        body = ReasonSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        approvals.reject(
            loan_id,
            member_id=_me(request),
            reason=body.validated_data["reason"],
            expected_version=body.validated_data.get("expected_version"),
        )
        return _detail(request, loan_id)


class LoanDisburseView(APIView):
    def get_permissions(self) -> list[Any]:
        return [RequiresAction.for_(Action.SIGN_LOAN)()]

    @extend_schema(
        operation_id="chama_loan_disburse", request=DisburseSerializer, responses=_ACTION_RESPONSES
    )
    def post(self, request: Request, loan_id: uuid.UUID) -> Response:
        body = DisburseSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        data = body.validated_data
        now = timezone.now()
        approvals.disburse(
            loan_id,
            member_id=_me(request),
            channel=data["channel"],
            reference=data["reference"],
            disbursed_on=data.get("disbursed_on") or business_date(now),
            now=now,
            expected_version=data.get("expected_version"),
        )
        return _detail(request, loan_id)


class GuarantorRequestsView(APIView):
    def get_permissions(self) -> list[Any]:
        return [RequiresChama()]

    @extend_schema(
        operation_id="chama_guarantor_requests",
        responses={200: GuarantorRequestListSerializer, 401: _UNAUTHORIZED, 404: _NO_CHAMA},
    )
    def get(self, request: Request) -> Response:
        rows = selectors.guarantor_requests(_chama(request), _me(request), timezone.now())
        return Response(GuarantorRequestListSerializer({"requests": rows}).data)


def _request_row(request: Request, pledge_id: uuid.UUID) -> Response:
    rows = selectors.guarantor_requests(_chama(request), _me(request), timezone.now())
    row = next((r for r in rows if r["request_id"] == pledge_id), None)
    if row is None:
        raise ApiError("not_found", "No such guarantor request.", status_code=404)
    return Response(GuarantorRequestSerializer(row).data)


_REQUEST_RESPONSES = {
    200: GuarantorRequestSerializer,
    400: _INVALID,
    401: _UNAUTHORIZED,
    404: _NO_CHAMA,
    409: _CONFLICT,
}


class PledgeCodeView(APIView):
    """Send a one-time code to the guarantor, bound to this request and this amount."""

    def get_permissions(self) -> list[Any]:
        return [RequiresChama()]

    @extend_schema(
        operation_id="chama_guarantor_request_code",
        request=PledgeCodeRequestSerializer,
        responses={
            202: PledgeCodeSentSerializer,
            400: _INVALID,
            401: _UNAUTHORIZED,
            404: _NO_CHAMA,
            409: _CONFLICT,
            429: _CODE,
        },
    )
    def post(self, request: Request, pledge_id: uuid.UUID) -> Response:
        body = PledgeCodeRequestSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        me = _me(request)
        if not GuarantorPledge.objects.filter(id=pledge_id, guarantor_member_id=me).exists():
            raise ApiError("not_found", "No such guarantor request.", status_code=404)
        user = member_user_id(me)
        if user is None:
            raise NotAuthenticated()
        now = timezone.now()
        # Check the request is open before spending a code on it, then bind the code to it.
        bind_check = GuarantorPledge.objects.get(id=pledge_id)
        if bind_check.status != "requested":
            raise state_conflict("pledge_not_open", "This guarantor request is no longer open.")
        sent = send_confirmation_code(user, ip=client_ip(request._request))
        bind_code(
            pledge_id,
            guarantor_id=me,
            amount_minor=body.validated_data["amount_minor"],
            challenge_id=sent.challenge_id,
            now=now,
        )
        return Response(
            PledgeCodeSentSerializer(
                {
                    "challenge_id": sent.challenge_id,
                    "channel": sent.channel,
                    "expires_in": sent.expires_in,
                    "resend_after": sent.resend_after,
                }
            ).data,
            status=status.HTTP_202_ACCEPTED,
        )


class PledgeConfirmView(APIView):
    def get_permissions(self) -> list[Any]:
        return [RequiresChama()]

    @extend_schema(
        operation_id="chama_guarantor_request_pledge",
        request=PledgeConfirmSerializer,
        responses={**_REQUEST_RESPONSES, 429: _CODE},
    )
    def post(self, request: Request, pledge_id: uuid.UUID) -> Response:
        body = PledgeConfirmSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        me = _me(request)
        user = member_user_id(me)
        if user is None:
            raise NotAuthenticated()
        challenge = body.validated_data["challenge_id"]
        check_confirmation_code(user, challenge, body.validated_data["code"])
        confirm(pledge_id, guarantor_id=me, challenge_id=challenge, now=timezone.now())
        return _request_row(request, pledge_id)


class PledgeDeclineView(APIView):
    def get_permissions(self) -> list[Any]:
        return [RequiresChama()]

    @extend_schema(
        operation_id="chama_guarantor_request_decline", request=None, responses=_REQUEST_RESPONSES
    )
    def post(self, request: Request, pledge_id: uuid.UUID) -> Response:
        decline(pledge_id, guarantor_id=_me(request), now=timezone.now())
        return _request_row(request, pledge_id)


class PledgeWithdrawView(APIView):
    def get_permissions(self) -> list[Any]:
        return [RequiresChama()]

    @extend_schema(
        operation_id="chama_guarantor_request_withdraw", request=None, responses=_REQUEST_RESPONSES
    )
    def post(self, request: Request, pledge_id: uuid.UUID) -> Response:
        withdraw(pledge_id, guarantor_id=_me(request), now=timezone.now())
        return _request_row(request, pledge_id)


class LoanBookView(APIView):
    def get_permissions(self) -> list[Any]:
        return [RequiresAction.for_(Action.VIEW_GROUP_TOTALS)()]

    @extend_schema(
        operation_id="chama_loan_book",
        responses={200: LoanBookSerializer, 401: _UNAUTHORIZED, 403: _DENIED, 404: _NO_CHAMA},
    )
    def get(self, request: Request) -> Response:
        book = selectors.loan_book(_chama(request), business_date(timezone.now()))
        return Response(LoanBookSerializer(book).data)


# ---------------------------------------------------------------- default and recovery


class DefaultCaseSerializer(serializers.Serializer[Any]):
    default_id = serializers.UUIDField(source="id")
    loan_id = serializers.UUIDField()
    status = serializers.CharField()
    reason = serializers.CharField()
    principal_due_minor = serializers.IntegerField()
    interest_due_minor = serializers.IntegerField()
    from_borrower_minor = serializers.IntegerField()
    from_guarantors_minor = serializers.IntegerField()
    residual_minor = serializers.IntegerField()
    notice_until = serializers.DateTimeField(allow_null=True)


class DefaultProposeSerializer(serializers.Serializer[Any]):
    reason = serializers.CharField(max_length=200)


_DEFAULT_RESPONSES = {**_ACTION_RESPONSES, 200: DefaultCaseSerializer}


def _open_case(loan_id: uuid.UUID) -> LoanDefault:
    case = LoanDefault.objects.filter(loan_id=loan_id).exclude(status="withdrawn").first()
    if case is None:
        raise ApiError("not_found", "No default case for this loan.", status_code=404)
    return case


class DefaultProposeView(APIView):
    def get_permissions(self) -> list[Any]:
        return [RequiresAction.for_(Action.SIGN_LOAN)()]

    @extend_schema(
        operation_id="chama_loan_default_propose",
        request=DefaultProposeSerializer,
        responses=_DEFAULT_RESPONSES,
    )
    def post(self, request: Request, loan_id: uuid.UUID) -> Response:
        body = DefaultProposeSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        case = defaults.propose(
            loan_id,
            member_id=_me(request),
            reason=body.validated_data["reason"],
            now=timezone.now(),
        )
        return Response(DefaultCaseSerializer(case).data)


class DefaultStepView(APIView):
    """Declare (second official), request recovery after notice, approve recovery."""

    step = ""

    def get_permissions(self) -> list[Any]:
        return [RequiresAction.for_(Action.SIGN_LOAN)()]

    def post(self, request: Request, loan_id: uuid.UUID) -> Response:
        case = _open_case(loan_id)
        act = {
            "declare": defaults.declare,
            "request": defaults.request_recovery,
            "approve": defaults.approve_recovery,
        }[self.step]
        case = act(case.id, member_id=_me(request), now=timezone.now())
        return Response(DefaultCaseSerializer(case).data)


class DefaultDeclareView(DefaultStepView):
    step = "declare"

    @extend_schema(
        operation_id="chama_loan_default_declare", request=None, responses=_DEFAULT_RESPONSES
    )
    def post(self, request: Request, loan_id: uuid.UUID) -> Response:
        return super().post(request, loan_id)


class RecoveryRequestView(DefaultStepView):
    step = "request"

    @extend_schema(
        operation_id="chama_loan_recovery_request", request=None, responses=_DEFAULT_RESPONSES
    )
    def post(self, request: Request, loan_id: uuid.UUID) -> Response:
        return super().post(request, loan_id)


class RecoveryApproveView(DefaultStepView):
    step = "approve"

    @extend_schema(
        operation_id="chama_loan_recovery_approve", request=None, responses=_DEFAULT_RESPONSES
    )
    def post(self, request: Request, loan_id: uuid.UUID) -> Response:
        return super().post(request, loan_id)


# ---------------------------------------------------------------- early repayment


class PayoffSerializer(serializers.Serializer[Any]):
    principal_minor = serializers.IntegerField()
    charged_interest_minor = serializers.IntegerField()
    accrued_interest_minor = serializers.IntegerField()
    total_minor = serializers.IntegerField(help_text="Pays the loan off today, no penalty.")
    usable_savings_minor = serializers.IntegerField()


class PrepaySerializer(serializers.Serializer[Any]):
    amount_minor = serializers.IntegerField(
        min_value=1, required=False, help_text="Omit to pay the loan off in full."
    )
    request_id = serializers.UUIDField(help_text="New per attempt; a repeat applies once.")


class PayoffView(APIView):
    def get_permissions(self) -> list[Any]:
        return [RequiresChama()]

    @extend_schema(
        operation_id="chama_loan_payoff",
        responses={200: PayoffSerializer, 401: _UNAUTHORIZED, 404: _NO_CHAMA, 409: _CONFLICT},
    )
    def get(self, request: Request, loan_id: uuid.UUID) -> Response:
        loan = _loan(loan_id)
        if loan.member_id != _me(request):
            raise ApiError("not_found", "No such loan.", status_code=404)
        if loan.disbursed_on is None:
            raise state_conflict("illegal_transition", "This loan has not been disbursed.")
        q = prepayments.payoff_quote(loan, business_date(timezone.now()))
        return Response(
            PayoffSerializer(
                {
                    "principal_minor": q.principal_minor,
                    "charged_interest_minor": q.charged_interest_minor,
                    "accrued_interest_minor": q.accrued_interest_minor,
                    "total_minor": q.total_minor,
                    "usable_savings_minor": q.usable_savings_minor,
                }
            ).data
        )


class PrepayView(APIView):
    def get_permissions(self) -> list[Any]:
        return [RequiresAction.for_(Action.APPLY_LOAN)()]

    @extend_schema(
        operation_id="chama_loan_prepay", request=PrepaySerializer, responses=_ACTION_RESPONSES
    )
    def post(self, request: Request, loan_id: uuid.UUID) -> Response:
        body = PrepaySerializer(data=request.data)
        body.is_valid(raise_exception=True)
        prepayments.prepay(
            loan_id,
            borrower_id=_me(request),
            amount_minor=body.validated_data.get("amount_minor"),
            source_key=str(body.validated_data["request_id"]),
            now=timezone.now(),
        )
        return _detail(request, loan_id)
