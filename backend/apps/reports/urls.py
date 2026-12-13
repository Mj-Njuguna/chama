"""Reports routes under /api/v1/."""

from django.urls import path

from apps.reports.views import (
    AuditReportsView,
    ChamaHomeView,
    DocumentDownloadView,
    DocumentView,
    ShareoutPreviewView,
    ShareoutSignView,
    ShareoutsView,
    ShareoutView,
    StatementsView,
)

urlpatterns = [
    path("chama/home", ChamaHomeView.as_view(), name="chama-home"),
    path("chama/shareout/preview", ShareoutPreviewView.as_view(), name="chama-shareout-preview"),
    path("chama/shareouts", ShareoutsView.as_view(), name="chama-shareouts"),
    path("chama/shareouts/<uuid:shareout_id>", ShareoutView.as_view(), name="chama-shareout"),
    path(
        "chama/shareouts/<uuid:shareout_id>/sign",
        ShareoutSignView.as_view(),
        name="chama-shareout-sign",
    ),
    path("chama/statements", StatementsView.as_view(), name="chama-statements"),
    path("chama/audit-reports", AuditReportsView.as_view(), name="chama-audit-reports"),
    path("chama/documents/<uuid:document_id>", DocumentView.as_view(), name="chama-document"),
    path("documents/download", DocumentDownloadView.as_view(), name="document-download"),
]
