"""Read models for the app's home screens, and the year-end shareout preview."""

import uuid
from dataclasses import asdict
from typing import Any
from zoneinfo import ZoneInfo

from django.conf import settings
from django.http import HttpResponse
from django.utils import timezone
from drf_spectacular.types import OpenApiTypes
from drf_spectacular.utils import OpenApiParameter, OpenApiResponse, extend_schema
from rest_framework import serializers
from rest_framework.exceptions import NotAuthenticated, NotFound, ValidationError
from rest_framework.permissions import AllowAny
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.services import rate_limited
from apps.contributions.services import (
    collection_summary,
    cycle_summary_for_member,
    pending_approvals_count,
)
from apps.ledger.services import LedgerAccount, cash_balance, member_balance
from apps.organizations.services import (
    OFFICIALS,
    Action,
    RequiresAction,
    RequiresChama,
    Role,
    current_membership_id,
    current_role,
)
from apps.reports.models import DocumentKind, DocumentStatus, ShareoutStatus
from apps.reports.shareout import MAX_PERIOD_DAYS
from apps.reports.shareout import preview as shareout_preview
from apps.reports.shareout_post import create_shareout, sign_shareout
from apps.reports.shareout_post import shareout as get_shareout
from apps.reports.shareout_post import shareouts as list_shareouts
from apps.reports.statements import (
    PERIODS,
    document_for,
    downloadable,
    pdf_bytes,
    request_audit_report,
    request_statement,
    resolve_period,
)
from apps.reports.statements import today as statement_today
from core.api_errors import ApiError, ErrorSerializer
from core.ratelimit import Limit, RateLimitUnavailable, hit
from core.tenancy import chama_context

CYCLE_STATUSES = ("paid", "due", "overdue", "none")


class HomeMemberSerializer(serializers.Serializer[Any]):
    savings_minor = serializers.IntegerField(allow_null=True)
    cycle_status = serializers.ChoiceField(choices=CYCLE_STATUSES, allow_null=True)
    cycle_due_date = serializers.DateField(allow_null=True)
    cycle_balance_minor = serializers.IntegerField(allow_null=True)
    active_loan_balance_minor = serializers.IntegerField(allow_null=True)


class HomeOfficialSerializer(serializers.Serializer[Any]):
    liquidity_minor = serializers.IntegerField(allow_null=True)
    collection_rate_percent = serializers.IntegerField(
        allow_null=True, min_value=0, max_value=100, help_text="0-100, computed by the server."
    )
    pending_approvals = serializers.IntegerField(allow_null=True)
    overdue_count = serializers.IntegerField(allow_null=True)


class ChamaHomeSerializer(serializers.Serializer[Any]):
    """Values are null until the module that computes them is live."""

    role = serializers.ChoiceField(choices=Role.choices)
    member = HomeMemberSerializer(allow_null=True)
    official = HomeOfficialSerializer(
        allow_null=True, help_text="Present only for officials (chair, treasurer, secretary)."
    )


def _member_section(member_id: uuid.UUID) -> dict[str, Any]:
    # Savings are credits on member_savings (negative); show them as a positive amount.
    savings = -member_balance(LedgerAccount.MEMBER_SAVINGS, member_id)
    owed = member_balance(LedgerAccount.LOANS_RECEIVABLE, member_id) + member_balance(
        LedgerAccount.INTEREST_RECEIVABLE, member_id
    )
    cycle = cycle_summary_for_member(member_id)
    return {
        "savings_minor": savings,
        "cycle_status": cycle.status,
        "cycle_due_date": cycle.due_date,
        "cycle_balance_minor": cycle.balance_minor,
        "active_loan_balance_minor": owed,
    }


def _official_section() -> dict[str, Any]:
    collection = collection_summary()
    return {
        "liquidity_minor": cash_balance(),
        "collection_rate_percent": collection.collection_rate_percent,
        "pending_approvals": pending_approvals_count(),  # fine waivers; loans in phase 3
        "overdue_count": collection.overdue_count,
    }


class ChamaHomeView(APIView):
    """The home dashboard of the active chama: the caller's own figures, plus group figures for
    officials."""

    def get_permissions(self) -> list[Any]:
        return [RequiresChama()]

    @extend_schema(
        operation_id="chama_home",
        responses={
            200: ChamaHomeSerializer,
            401: OpenApiResponse(ErrorSerializer, description="not_authenticated"),
            404: OpenApiResponse(ErrorSerializer, description="chama_not_available"),
        },
    )
    def get(self, request: Request) -> Response:
        role = current_role(request)
        member_id = current_membership_id(request)
        if role is None or member_id is None:
            raise NotAuthenticated()
        body = {
            "role": role.value,
            "member": _member_section(member_id),
            "official": _official_section() if role in OFFICIALS else None,
        }
        return Response(ChamaHomeSerializer(body).data)


# ---------------------------------------------------------------- shareout preview (W4.3)


class ShareoutPreviewQuerySerializer(serializers.Serializer[Any]):
    start = serializers.DateField(help_text="First day of the period (Africa/Nairobi).")
    end = serializers.DateField(help_text="Last day of the period, not after today.")
    reserve_percent = serializers.IntegerField(
        min_value=0, max_value=100, required=False, default=0, help_text="Of the profit, 0-100."
    )

    def validate(self, attrs: dict[str, Any]) -> dict[str, Any]:
        start, end = attrs["start"], attrs["end"]
        today = timezone.localtime(timezone.now(), ZoneInfo(settings.BUSINESS_TIME_ZONE)).date()
        if end < start:
            raise serializers.ValidationError({"end": ["before_start"]})
        if end > today:
            raise serializers.ValidationError({"end": ["in_future"]})
        if (end - start).days + 1 > MAX_PERIOD_DAYS:
            raise serializers.ValidationError({"end": ["period_too_long"]})
        return attrs


class ShareoutMemberSerializer(serializers.Serializer[Any]):
    member_id = serializers.UUIDField()
    name = serializers.CharField()
    savings_minor = serializers.IntegerField(help_text="Savings at close.")
    average_savings_minor = serializers.IntegerField(help_text="Time-weighted over the period.")
    profit_share_minor = serializers.IntegerField()
    loan_principal_minor = serializers.IntegerField(help_text="Still owed at close (deducted).")
    loan_interest_minor = serializers.IntegerField(help_text="Still owed at close (deducted).")
    fines_minor = serializers.IntegerField(help_text="Still owed at close (deducted).")
    payout_minor = serializers.IntegerField(help_text="Never below 0.")
    uncovered_minor = serializers.IntegerField(
        help_text="Deductions the payout could not cover; they stay owed."
    )


class ShareoutPreviewSerializer(serializers.Serializer[Any]):
    start = serializers.DateField()
    end = serializers.DateField()
    days = serializers.IntegerField()
    reserve_percent = serializers.IntegerField()
    interest_income_minor = serializers.IntegerField(help_text="Charged in the period.")
    fine_income_minor = serializers.IntegerField(help_text="Charged in the period.")
    interest_received_minor = serializers.IntegerField(help_text="Received: counts as profit.")
    fines_received_minor = serializers.IntegerField(help_text="Received: counts as profit.")
    expenses_minor = serializers.IntegerField()
    write_offs_minor = serializers.IntegerField(help_text="Not recorded yet: always 0 for now.")
    profit_minor = serializers.IntegerField(help_text="May be negative.")
    loss_minor = serializers.IntegerField(help_text="When profit is negative: no profit shares.")
    reserve_minor = serializers.IntegerField(help_text="Reserve percentage + rounding remainder.")
    rounding_remainder_minor = serializers.IntegerField()
    distributed_profit_minor = serializers.IntegerField()
    total_savings_minor = serializers.IntegerField()
    total_payout_minor = serializers.IntegerField()
    total_uncovered_minor = serializers.IntegerField()
    cash_minor = serializers.IntegerField(help_text="The chama's cash accounts at close.")
    open_cycles = serializers.ListField(
        child=serializers.DateField(),
        help_text="Contribution cycles in the period not closed yet (closing waits for them).",
    )
    members = ShareoutMemberSerializer(many=True)


class ShareoutPreviewView(APIView):
    """The year-end shareout for a period, computed now (officials). Read-only: nothing posted."""

    def get_permissions(self) -> list[Any]:
        return [RequiresAction.for_(Action.VIEW_GROUP_TOTALS)()]

    @extend_schema(
        operation_id="chama_shareout_preview",
        parameters=[ShareoutPreviewQuerySerializer],
        responses={
            200: ShareoutPreviewSerializer,
            400: OpenApiResponse(ErrorSerializer, description="validation_error"),
            401: OpenApiResponse(ErrorSerializer, description="not_authenticated"),
            403: OpenApiResponse(ErrorSerializer, description="permission_denied"),
            404: OpenApiResponse(ErrorSerializer, description="chama_not_available"),
        },
    )
    def get(self, request: Request) -> Response:
        query = ShareoutPreviewQuerySerializer(data=request.query_params)
        query.is_valid(raise_exception=True)
        data = query.validated_data
        result = shareout_preview(data["start"], data["end"], data["reserve_percent"])
        return Response(ShareoutPreviewSerializer(asdict(result)).data)


# ---------------------------------------------------------------- shareout: close and post


class ShareoutCreateSerializer(ShareoutPreviewQuerySerializer):
    """The period must have ended before today (``period_not_ended`` otherwise)."""


class ShareoutPlanLoanSerializer(serializers.Serializer[Any]):
    loan_id = serializers.UUIDField()
    payoff_minor = serializers.IntegerField(help_text="Payoff today, interest by days included.")
    deducted_minor = serializers.IntegerField()


class ShareoutPlanMemberSerializer(serializers.Serializer[Any]):
    member_id = serializers.UUIDField()
    savings_at_close_minor = serializers.IntegerField()
    savings_paid_out_minor = serializers.IntegerField()
    savings_kept_minor = serializers.IntegerField(
        help_text="Savings held at close that stay: pledged for someone else's loan, or spent."
    )
    profit_share_minor = serializers.IntegerField()
    fines_deducted_minor = serializers.IntegerField()
    loans = ShareoutPlanLoanSerializer(many=True)
    loans_deducted_minor = serializers.IntegerField()
    payout_minor = serializers.IntegerField(help_text="Owed to the member; paid outside the app.")
    still_owed_minor = serializers.IntegerField(help_text="What the payout could not cover.")


class ShareoutPlanSerializer(serializers.Serializer[Any]):
    version = serializers.IntegerField()
    start = serializers.DateField()
    end = serializers.DateField()
    as_of = serializers.DateField(help_text="The day the numbers were computed; sign that day.")
    reserve_percent = serializers.IntegerField()
    interest_received_minor = serializers.IntegerField()
    fines_received_minor = serializers.IntegerField()
    expenses_minor = serializers.IntegerField()
    profit_minor = serializers.IntegerField()
    reserve_minor = serializers.IntegerField()
    rounding_remainder_minor = serializers.IntegerField()
    distributed_profit_minor = serializers.IntegerField()
    total_payout_minor = serializers.IntegerField()
    members = ShareoutPlanMemberSerializer(many=True)


class ShareoutSignatureSerializer(serializers.Serializer[Any]):
    member_id = serializers.UUIDField()
    signed_at = serializers.DateTimeField()


class ShareoutSerializer(serializers.Serializer[Any]):
    shareout_id = serializers.UUIDField()
    period_start = serializers.DateField()
    period_end = serializers.DateField()
    reserve_percent = serializers.IntegerField()
    status = serializers.ChoiceField(choices=ShareoutStatus.choices)
    plan_hash = serializers.CharField(help_text="SHA-256 of the plan. Officials sign this.")
    plan = ShareoutPlanSerializer()
    created_by_member_id = serializers.UUIDField()
    created_at = serializers.DateTimeField()
    decided_at = serializers.DateTimeField(allow_null=True)
    signatures = ShareoutSignatureSerializer(many=True)


class ShareoutListSerializer(serializers.Serializer[Any]):
    shareouts = ShareoutSerializer(many=True)


class ShareoutSignSerializer(serializers.Serializer[Any]):
    plan_hash = serializers.RegexField(r"^[0-9a-f]{64}$", help_text="The hash you were shown.")


_SHAREOUT_CONFLICT = OpenApiResponse(
    ErrorSerializer,
    description=(
        "state_conflict: period_not_ended, cycles_open, shareout_loss, shareout_overlap, "
        "needs_second_official, shareout_decided, plan_changed, already_signed"
    ),
)
_SHAREOUT_DENIED = OpenApiResponse(
    ErrorSerializer, description="permission_denied, step_up_required, pin_not_set"
)


def _official_and_chama(request: Request) -> tuple[uuid.UUID, uuid.UUID]:
    official = current_membership_id(request)
    chama_id = getattr(request.auth, "active_chama_id", None)
    if official is None or chama_id is None:
        raise NotAuthenticated()
    return official, chama_id


class ShareoutsView(APIView):
    """Year-end shareouts: list them (officials), or create a plan (officials, fresh PIN)."""

    def get_permissions(self) -> list[Any]:
        if self.request.method == "GET":
            return [RequiresAction.for_(Action.VIEW_GROUP_TOTALS)()]
        return [RequiresAction.for_(Action.POST_SHAREOUT)()]

    @extend_schema(
        operation_id="chama_shareouts",
        responses={
            200: ShareoutListSerializer,
            401: OpenApiResponse(ErrorSerializer, description="not_authenticated"),
            403: OpenApiResponse(ErrorSerializer, description="permission_denied"),
            404: OpenApiResponse(ErrorSerializer, description="chama_not_available"),
        },
    )
    def get(self, request: Request) -> Response:
        rows = [asdict(s) for s in list_shareouts()]
        return Response(ShareoutListSerializer({"shareouts": rows}).data)

    @extend_schema(
        operation_id="chama_shareout_create",
        request=ShareoutCreateSerializer,
        responses={
            201: ShareoutSerializer,
            400: OpenApiResponse(ErrorSerializer, description="validation_error"),
            401: OpenApiResponse(ErrorSerializer, description="not_authenticated"),
            403: _SHAREOUT_DENIED,
            404: OpenApiResponse(ErrorSerializer, description="chama_not_available"),
            409: _SHAREOUT_CONFLICT,
        },
    )
    def post(self, request: Request) -> Response:
        official, chama_id = _official_and_chama(request)
        body = ShareoutCreateSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        data = body.validated_data
        made = create_shareout(
            chama_id, official, data["start"], data["end"], data["reserve_percent"]
        )
        return Response(ShareoutSerializer(asdict(made)).data, status=201)


class ShareoutView(APIView):
    def get_permissions(self) -> list[Any]:
        return [RequiresAction.for_(Action.VIEW_GROUP_TOTALS)()]

    @extend_schema(
        operation_id="chama_shareout",
        responses={
            200: ShareoutSerializer,
            401: OpenApiResponse(ErrorSerializer, description="not_authenticated"),
            403: OpenApiResponse(ErrorSerializer, description="permission_denied"),
            404: OpenApiResponse(ErrorSerializer, description="chama_not_available, not_found"),
        },
    )
    def get(self, request: Request, shareout_id: uuid.UUID) -> Response:
        return Response(ShareoutSerializer(asdict(get_shareout(shareout_id))).data)


class ShareoutSignView(APIView):
    """Sign a plan's hash (officials, fresh PIN). The second official's signature posts it."""

    def get_permissions(self) -> list[Any]:
        return [RequiresAction.for_(Action.POST_SHAREOUT)()]

    @extend_schema(
        operation_id="chama_shareout_sign",
        request=ShareoutSignSerializer,
        responses={
            200: ShareoutSerializer,
            400: OpenApiResponse(ErrorSerializer, description="validation_error"),
            401: OpenApiResponse(ErrorSerializer, description="not_authenticated"),
            403: _SHAREOUT_DENIED,
            404: OpenApiResponse(ErrorSerializer, description="chama_not_available, not_found"),
            409: _SHAREOUT_CONFLICT,
        },
    )
    def post(self, request: Request, shareout_id: uuid.UUID) -> Response:
        official, chama_id = _official_and_chama(request)
        body = ShareoutSignSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        signed = sign_shareout(chama_id, shareout_id, official, body.validated_data["plan_hash"])
        return Response(ShareoutSerializer(asdict(signed)).data)


# ---------------------------------------------------------------- statement PDFs (D-M4-08)


class StatementRequestSerializer(serializers.Serializer[Any]):
    period = serializers.ChoiceField(choices=PERIODS)
    start = serializers.DateField(required=False, help_text="Custom period only.")
    end = serializers.DateField(required=False, help_text="Custom period only; not after today.")


class DocumentSerializer(serializers.Serializer[Any]):
    document_id = serializers.UUIDField()
    kind = serializers.ChoiceField(choices=DocumentKind.choices)
    status = serializers.ChoiceField(choices=DocumentStatus.choices)
    period_start = serializers.DateField()
    period_end = serializers.DateField()
    created_at = serializers.DateTimeField()
    expires_at = serializers.DateTimeField(help_text="The PDF is deleted then (24 hours).")
    download_url = serializers.CharField(
        allow_null=True,
        help_text="When ready: a relative link valid for 10 minutes. It is the credential; "
        "never log or share it.",
    )


def _throttle_statement(member_id: uuid.UUID) -> None:
    """Statements per member (``STATEMENT_LIMIT_PER_MEMBER``). Redis down: refuse (fail closed)."""
    limit = Limit("statement-member", *settings.STATEMENT_LIMIT_PER_MEMBER)
    try:
        verdict = hit(limit, str(member_id))
    except RateLimitUnavailable:
        raise ApiError(
            "service_unavailable",
            "Statements are not available right now. Try again later.",
            status_code=503,
        ) from None
    if not verdict.allowed:
        raise rate_limited(verdict.retry_after)


class StatementsView(APIView):
    """Ask for your own statement as a PDF (fresh PIN, rate limited). Rendered in the background."""

    def get_permissions(self) -> list[Any]:
        return [RequiresAction.for_(Action.REQUEST_STATEMENT)()]

    @extend_schema(
        operation_id="chama_statement_request",
        request=StatementRequestSerializer,
        responses={
            202: DocumentSerializer,
            400: OpenApiResponse(ErrorSerializer, description="validation_error"),
            401: OpenApiResponse(ErrorSerializer, description="not_authenticated"),
            403: OpenApiResponse(ErrorSerializer, description="step_up_required, pin_not_set"),
            404: OpenApiResponse(ErrorSerializer, description="chama_not_available"),
            429: OpenApiResponse(ErrorSerializer, description="rate_limited"),
            503: OpenApiResponse(ErrorSerializer, description="service_unavailable"),
        },
    )
    def post(self, request: Request) -> Response:
        member = current_membership_id(request)
        chama_id = getattr(request.auth, "active_chama_id", None)
        if member is None or chama_id is None:
            raise NotAuthenticated()
        body = StatementRequestSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        data = body.validated_data
        period = resolve_period(
            data["period"], data.get("start"), data.get("end"), statement_today()
        )
        if isinstance(period, dict):
            raise ValidationError(period)
        _throttle_statement(member)
        doc = request_statement(chama_id, member, *period)
        return Response(DocumentSerializer(asdict(doc)).data, status=202)


class AuditReportsView(APIView):
    """Ask for the chama's audit report as a PDF (officials, fresh PIN, rate limited)."""

    def get_permissions(self) -> list[Any]:
        return [RequiresAction.for_(Action.REQUEST_AUDIT_REPORT)()]

    @extend_schema(
        operation_id="chama_audit_report_request",
        request=StatementRequestSerializer,
        responses={
            202: DocumentSerializer,
            400: OpenApiResponse(ErrorSerializer, description="validation_error"),
            401: OpenApiResponse(ErrorSerializer, description="not_authenticated"),
            403: OpenApiResponse(
                ErrorSerializer, description="permission_denied, step_up_required, pin_not_set"
            ),
            404: OpenApiResponse(ErrorSerializer, description="chama_not_available"),
            429: OpenApiResponse(ErrorSerializer, description="rate_limited"),
            503: OpenApiResponse(ErrorSerializer, description="service_unavailable"),
        },
    )
    def post(self, request: Request) -> Response:
        official = current_membership_id(request)
        chama_id = getattr(request.auth, "active_chama_id", None)
        if official is None or chama_id is None:
            raise NotAuthenticated()
        body = StatementRequestSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        data = body.validated_data
        period = resolve_period(
            data["period"], data.get("start"), data.get("end"), statement_today()
        )
        if isinstance(period, dict):
            raise ValidationError(period)
        _throttle_statement(official)
        doc = request_audit_report(chama_id, official, *period)
        return Response(DocumentSerializer(asdict(doc)).data, status=202)


class DocumentView(APIView):
    """One of your own documents: its status, and a short-lived download link once ready."""

    def get_permissions(self) -> list[Any]:
        return [RequiresChama()]

    @extend_schema(
        operation_id="chama_document",
        responses={
            200: DocumentSerializer,
            401: OpenApiResponse(ErrorSerializer, description="not_authenticated"),
            404: OpenApiResponse(ErrorSerializer, description="not_found, chama_not_available"),
        },
    )
    def get(self, request: Request, document_id: uuid.UUID) -> Response:
        member = current_membership_id(request)
        if member is None:
            raise NotAuthenticated()
        doc = document_for(member, document_id)
        if doc is None:
            raise NotFound()
        return Response(DocumentSerializer(asdict(doc)).data)


class DocumentDownloadView(APIView):
    """The PDF behind a signed link (``?t=``). The link is the credential: no bearer token, valid
    10 minutes, never logged (the request log records the path only)."""

    authentication_classes = ()
    permission_classes = (AllowAny,)

    @extend_schema(
        operation_id="document_download",
        parameters=[
            OpenApiParameter("t", str, required=True, description="The signed link token.")
        ],
        responses={
            (200, "application/pdf"): OpenApiTypes.BINARY,
            404: OpenApiResponse(ErrorSerializer, description="not_found: unknown or expired"),
        },
    )
    def get(self, request: Request) -> HttpResponse:
        target = downloadable(request.query_params.get("t", ""))
        if target is None:
            raise NotFound()
        chama_id, document_id = target
        with chama_context(chama_id):
            found = pdf_bytes(document_id)
        if found is None:
            raise NotFound()
        kind, content = found
        audit = kind == DocumentKind.AUDIT_REPORT
        name = "chama-audit-report.pdf" if audit else "chama-statement.pdf"
        response = HttpResponse(content, content_type="application/pdf")
        response["Content-Disposition"] = f'attachment; filename="{name}"'
        response["Cache-Control"] = "no-store"
        response["Referrer-Policy"] = "no-referrer"
        return response
