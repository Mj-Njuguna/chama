"""Ledger routes under /api/v1/."""

from django.urls import path

from apps.ledger.views import AllocateReceiptView, ReceiptsView, UnallocatedReceiptsView

urlpatterns = [
    path("chama/receipts", ReceiptsView.as_view(), name="chama-receipts"),
    path(
        "chama/receipts/unallocated",
        UnallocatedReceiptsView.as_view(),
        name="chama-receipts-unallocated",
    ),
    path(
        "chama/receipts/<uuid:receipt_id>/allocate",
        AllocateReceiptView.as_view(),
        name="chama-receipt-allocate",
    ),
]
