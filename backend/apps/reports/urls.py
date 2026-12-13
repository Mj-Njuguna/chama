"""Reports routes under /api/v1/."""

from django.urls import path

from apps.reports.views import (
    ChamaHomeView,
    DocumentDownloadView,
    DocumentView,
    ShareoutPreviewView,
    StatementsView,
)

urlpatterns = [
    path("chama/home", ChamaHomeView.as_view(), name="chama-home"),
    path("chama/shareout/preview", ShareoutPreviewView.as_view(), name="chama-shareout-preview"),
    path("chama/statements", StatementsView.as_view(), name="chama-statements"),
    path("chama/documents/<uuid:document_id>", DocumentView.as_view(), name="chama-document"),
    path("documents/download", DocumentDownloadView.as_view(), name="document-download"),
]
