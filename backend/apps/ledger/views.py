"""Ledger HTTP API: manual receipts and their resolver, and expenses (officials)."""

import uuid
from dataclasses import asdict
from typing import Any

from drf_spectacular.utils import OpenApiParameter, OpenApiResponse, extend_schema
from rest_framework import serializers, status
from rest_framework.exceptions import NotAuthenticated, NotFound, ValidationError
from rest_framework.request import Request
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.services import SessionIdentity
from apps.ledger.expenses import (
    EXPENSE_MAX_MINOR,
    approve_expense,
    expenses,
    record_expense,
    reject_expense,
)
from apps.ledger.models import ExpenseCategory, ExpenseSource, ExpenseStatus, ReceiptChannel
from apps.ledger.receipts import (
    RECEIPT_MAX_MINOR,
    recent_receipts,
    record_receipt,
    resolve_receipt,
    unallocated_receipts,
)
from apps.organizations.services import Action, RequiresAction, current_membership_id
from core.api_errors import ErrorSerializer

_UNAUTHORIZED = OpenApiResponse(
    ErrorSerializer,
    description="not_authenticated, invalid_token, token_expired, session_revoked, session_expired",
)
_NO_CHAMA = OpenApiResponse(ErrorSerializer, description="chama_not_available")
_DENIED = OpenApiResponse(
    ErrorSerializer,
    description="permission_denied, step_up_required, pin_not_set, chama_frozen, cooling_off",
)
_INVALID = OpenApiResponse(ErrorSerializer, description="validation_error")
_NOT_FOUND = OpenApiResponse(ErrorSerializer, description="not_found, chama_not_available")
_CONFLICT = OpenApiResponse(
    ErrorSerializer, description="state_conflict: duplicate_receipt, member_not_active"
)


def _session(request: Request) -> SessionIdentity:
    if not isinstance(request.auth, SessionIdentity) or request.auth.active_chama_id is None:
        raise NotAuthenticated()
    return request.auth


class ReceiptInSerializer(serializers.Serializer[Any]):
    channel = serializers.ChoiceField(choices=ReceiptChannel.choices)
    reference = serializers.CharField(max_length=60, help_text="Bank slip number or M-Pesa code.")
    amount_minor = serializers.IntegerField(min_value=1, max_value=RECEIPT_MAX_MINOR)
    received_on = serializers.DateField(help_text="Date on the slip (Africa/Nairobi).")
    member_id = serializers.UUIDField(
        required=False, allow_null=True, help_text="Omit to leave it for the resolver."
    )
    note = serializers.CharField(max_length=200, required=False, allow_blank=True, default="")


class ReceiptOutSerializer(serializers.Serializer[Any]):
    receipt_id = serializers.UUIDField()
    channel = serializers.ChoiceField(choices=ReceiptChannel.choices)
    reference = serializers.CharField()
    amount_minor = serializers.IntegerField()
    received_on = serializers.DateField()
    member_id = serializers.UUIDField(allow_null=True)
    note = serializers.CharField()
    recorded_by_member_id = serializers.UUIDField()
    created_at = serializers.DateTimeField()
    status = serializers.ChoiceField(choices=["allocated", "unallocated"])
    allocated_by_member_id = serializers.UUIDField(
        allow_null=True, help_text="The official who assigned it in the resolver, if one did."
    )
    single_official = serializers.BooleanField(
        help_text="Audit note: the recorder assigned it because the chama had one official."
    )


class ReceiptListSerializer(serializers.Serializer[Any]):
    receipts = ReceiptOutSerializer(many=True)


class ReceiptsView(APIView):
    """Manual receipts of the active chama. Officials list them; recording needs a fresh PIN."""

    def get_permissions(self) -> list[Any]:
        if self.request.method == "GET":
            return [RequiresAction.for_(Action.VIEW_GROUP_TOTALS)()]
        return [RequiresAction.for_(Action.RECORD_RECEIPT)()]

    @extend_schema(
        operation_id="chama_receipts",
        responses={200: ReceiptListSerializer, 401: _UNAUTHORIZED, 403: _DENIED, 404: _NO_CHAMA},
    )
    def get(self, request: Request) -> Response:
        rows = [asdict(r) for r in recent_receipts()]
        return Response(ReceiptListSerializer({"receipts": rows}).data)

    @extend_schema(
        operation_id="chama_receipt_create",
        request=ReceiptInSerializer,
        responses={
            201: ReceiptOutSerializer,
            400: _INVALID,
            401: _UNAUTHORIZED,
            403: _DENIED,
            404: _NO_CHAMA,
            409: _CONFLICT,
        },
    )
    def post(self, request: Request) -> Response:
        session = _session(request)
        body = ReceiptInSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        recorder = current_membership_id(request)
        if recorder is None or session.active_chama_id is None:
            raise NotAuthenticated()
        data = body.validated_data
        receipt = record_receipt(
            chama_id=session.active_chama_id,
            recorded_by_member_id=recorder,
            channel=data["channel"],
            reference=data["reference"],
            amount_minor=data["amount_minor"],
            received_on=data["received_on"],
            member_id=data.get("member_id"),
            note=data.get("note", ""),
        )
        return Response(ReceiptOutSerializer(asdict(receipt)).data, status=status.HTTP_201_CREATED)


class UnallocatedReceiptsView(APIView):
    """Receipts recorded without a member, waiting for the resolver (officials), oldest first."""

    def get_permissions(self) -> list[Any]:
        return [RequiresAction.for_(Action.VIEW_GROUP_TOTALS)()]

    @extend_schema(
        operation_id="chama_receipts_unallocated",
        responses={200: ReceiptListSerializer, 401: _UNAUTHORIZED, 403: _DENIED, 404: _NO_CHAMA},
    )
    def get(self, request: Request) -> Response:
        rows = [asdict(r) for r in unallocated_receipts()]
        return Response(ReceiptListSerializer({"receipts": rows}).data)


class ReceiptAllocateInSerializer(serializers.Serializer[Any]):
    member_id = serializers.UUIDField()


class AllocateReceiptView(APIView):
    """Assign a receipt recorded without a member (officials, fresh PIN)."""

    def get_permissions(self) -> list[Any]:
        return [RequiresAction.for_(Action.ALLOCATE_PAYMENT)()]

    @extend_schema(
        operation_id="chama_receipt_allocate",
        request=ReceiptAllocateInSerializer,
        responses={
            200: ReceiptOutSerializer,
            400: _INVALID,
            401: _UNAUTHORIZED,
            403: _DENIED,
            404: _NOT_FOUND,
            409: OpenApiResponse(
                ErrorSerializer,
                description=(
                    "state_conflict: receipt_already_allocated, member_not_active, same_official"
                ),
            ),
        },
    )
    def post(self, request: Request, receipt_id: uuid.UUID) -> Response:
        session = _session(request)
        body = ReceiptAllocateInSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        official = current_membership_id(request)
        if official is None or session.active_chama_id is None:
            raise NotAuthenticated()
        try:
            receipt = resolve_receipt(
                session.active_chama_id, receipt_id, body.validated_data["member_id"], official
            )
        except LookupError:
            raise NotFound() from None
        return Response(ReceiptOutSerializer(asdict(receipt)).data)


# ---------------------------------------------------------------- expenses (W4.1)

_EXPENSE_CONFLICT = OpenApiResponse(
    ErrorSerializer,
    description="state_conflict: needs_second_official, expense_decided, same_official",
)


def _official(request: Request) -> tuple[uuid.UUID, uuid.UUID]:
    """(chama id, the caller's membership id), both from the verified session."""
    session = _session(request)
    official = current_membership_id(request)
    if official is None or session.active_chama_id is None:
        raise NotAuthenticated()
    return session.active_chama_id, official


class ExpenseInSerializer(serializers.Serializer[Any]):
    category = serializers.ChoiceField(choices=ExpenseCategory.choices)
    paid_from = serializers.ChoiceField(
        choices=ExpenseSource.choices, help_text="Where the money left from."
    )
    amount_minor = serializers.IntegerField(min_value=1, max_value=EXPENSE_MAX_MINOR)
    spent_on = serializers.DateField(help_text="When it was spent (Africa/Nairobi).")
    note = serializers.CharField(
        max_length=200,
        required=False,
        allow_blank=True,
        default="",
        help_text="Required for other.",
    )


class ExpenseOutSerializer(serializers.Serializer[Any]):
    expense_id = serializers.UUIDField()
    category = serializers.ChoiceField(choices=ExpenseCategory.choices)
    paid_from = serializers.ChoiceField(choices=ExpenseSource.choices)
    amount_minor = serializers.IntegerField()
    spent_on = serializers.DateField()
    note = serializers.CharField()
    status = serializers.ChoiceField(choices=ExpenseStatus.choices)
    recorded_by_member_id = serializers.UUIDField()
    approved_by_member_id = serializers.UUIDField(allow_null=True)
    rejected_by_member_id = serializers.UUIDField(allow_null=True)
    created_at = serializers.DateTimeField()
    decided_at = serializers.DateTimeField(allow_null=True)


class ExpenseListSerializer(serializers.Serializer[Any]):
    expenses = ExpenseOutSerializer(many=True)


class ExpensesView(APIView):
    """Expenses of the active chama. Officials list them; recording needs a fresh PIN and a
    second official to approve."""

    def get_permissions(self) -> list[Any]:
        if self.request.method == "GET":
            return [RequiresAction.for_(Action.VIEW_GROUP_TOTALS)()]
        return [RequiresAction.for_(Action.RECORD_EXPENSE)()]

    @extend_schema(
        operation_id="chama_expenses",
        parameters=[OpenApiParameter("status", str, enum=ExpenseStatus.values, required=False)],
        responses={200: ExpenseListSerializer, 401: _UNAUTHORIZED, 403: _DENIED, 404: _NO_CHAMA},
    )
    def get(self, request: Request) -> Response:
        wanted = request.query_params.get("status") or None
        if wanted is not None and wanted not in ExpenseStatus.values:
            raise ValidationError({"status": ["invalid"]})
        rows = [asdict(e) for e in expenses(wanted)]
        return Response(ExpenseListSerializer({"expenses": rows}).data)

    @extend_schema(
        operation_id="chama_expense_create",
        request=ExpenseInSerializer,
        responses={
            201: ExpenseOutSerializer,
            400: _INVALID,
            401: _UNAUTHORIZED,
            403: _DENIED,
            404: _NO_CHAMA,
            409: _EXPENSE_CONFLICT,
        },
    )
    def post(self, request: Request) -> Response:
        chama_id, recorder = _official(request)
        body = ExpenseInSerializer(data=request.data)
        body.is_valid(raise_exception=True)
        data = body.validated_data
        expense = record_expense(
            chama_id=chama_id,
            recorded_by_member_id=recorder,
            category=data["category"],
            paid_from=data["paid_from"],
            amount_minor=data["amount_minor"],
            spent_on=data["spent_on"],
            note=data.get("note", ""),
        )
        return Response(ExpenseOutSerializer(asdict(expense)).data, status=status.HTTP_201_CREATED)


_DECISION_RESPONSES = {
    200: ExpenseOutSerializer,
    401: _UNAUTHORIZED,
    403: _DENIED,
    404: _NOT_FOUND,
    409: _EXPENSE_CONFLICT,
}


class ExpenseApproveView(APIView):
    """Approve a pending expense and post it (a different official than the recorder, fresh
    PIN)."""

    def get_permissions(self) -> list[Any]:
        return [RequiresAction.for_(Action.RECORD_EXPENSE)()]

    @extend_schema(
        operation_id="chama_expense_approve", request=None, responses=_DECISION_RESPONSES
    )
    def post(self, request: Request, expense_id: uuid.UUID) -> Response:
        chama_id, official = _official(request)
        try:
            expense = approve_expense(chama_id, expense_id, official)
        except LookupError:
            raise NotFound() from None
        return Response(ExpenseOutSerializer(asdict(expense)).data)


class ExpenseRejectView(APIView):
    """Reject a pending expense (a different official than the recorder, fresh PIN). Final."""

    def get_permissions(self) -> list[Any]:
        return [RequiresAction.for_(Action.RECORD_EXPENSE)()]

    @extend_schema(operation_id="chama_expense_reject", request=None, responses=_DECISION_RESPONSES)
    def post(self, request: Request, expense_id: uuid.UUID) -> Response:
        chama_id, official = _official(request)
        try:
            expense = reject_expense(chama_id, expense_id, official)
        except LookupError:
            raise NotFound() from None
        return Response(ExpenseOutSerializer(asdict(expense)).data)
