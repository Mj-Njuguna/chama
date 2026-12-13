"""Read models for the app's home screens, and the year-end shareout preview."""

import uuid
from dataclasses import asdict
from typing import Any
from zoneinfo import ZoneInfo

from django.conf import settings
from django.utils import timezone
from drf_spectacular.utils import OpenApiResponse, extend_schema
from rest_framework import serializers
from rest_framework.exceptions import NotAuthenticated
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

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
from apps.reports.shareout import MAX_PERIOD_DAYS
from apps.reports.shareout import preview as shareout_preview
from core.api_errors import ErrorSerializer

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
    interest_income_minor = serializers.IntegerField()
    fine_income_minor = serializers.IntegerField()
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
