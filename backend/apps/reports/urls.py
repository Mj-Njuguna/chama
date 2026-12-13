"""Reports routes under /api/v1/."""

from django.urls import path

from apps.reports.views import ChamaHomeView, ShareoutPreviewView

urlpatterns = [
    path("chama/home", ChamaHomeView.as_view(), name="chama-home"),
    path("chama/shareout/preview", ShareoutPreviewView.as_view(), name="chama-shareout-preview"),
]
