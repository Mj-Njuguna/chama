"""Lending routes under /api/v1/."""

from django.urls import path

from apps.lending.views import (
    EligibilityView,
    GuarantorRequestsView,
    LoanApproveView,
    LoanBookView,
    LoanCancelView,
    LoanDetailView,
    LoanDisburseView,
    LoanRejectView,
    LoansView,
    PledgeCodeView,
    PledgeConfirmView,
    PledgeDeclineView,
    PledgeWithdrawView,
)

urlpatterns = [
    path("chama/loans/eligibility", EligibilityView.as_view(), name="chama-loan-eligibility"),
    path("chama/loans", LoansView.as_view(), name="chama-loans"),
    path("chama/loans/<uuid:loan_id>", LoanDetailView.as_view(), name="chama-loan"),
    path("chama/loans/<uuid:loan_id>/cancel", LoanCancelView.as_view(), name="chama-loan-cancel"),
    path(
        "chama/loans/<uuid:loan_id>/approve", LoanApproveView.as_view(), name="chama-loan-approve"
    ),
    path("chama/loans/<uuid:loan_id>/reject", LoanRejectView.as_view(), name="chama-loan-reject"),
    path(
        "chama/loans/<uuid:loan_id>/disburse",
        LoanDisburseView.as_view(),
        name="chama-loan-disburse",
    ),
    path("chama/loan-book", LoanBookView.as_view(), name="chama-loan-book"),
    path(
        "chama/guarantor-requests", GuarantorRequestsView.as_view(), name="chama-guarantor-requests"
    ),
    path(
        "chama/guarantor-requests/<uuid:pledge_id>/otp",
        PledgeCodeView.as_view(),
        name="chama-guarantor-request-code",
    ),
    path(
        "chama/guarantor-requests/<uuid:pledge_id>/pledge",
        PledgeConfirmView.as_view(),
        name="chama-guarantor-request-pledge",
    ),
    path(
        "chama/guarantor-requests/<uuid:pledge_id>/decline",
        PledgeDeclineView.as_view(),
        name="chama-guarantor-request-decline",
    ),
    path(
        "chama/guarantor-requests/<uuid:pledge_id>/withdraw",
        PledgeWithdrawView.as_view(),
        name="chama-guarantor-request-withdraw",
    ),
]
