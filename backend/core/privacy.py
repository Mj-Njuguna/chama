"""Stub of the public privacy policy page (``PRIVACY_POLICY_URL``), until the real text is
published. Static: no session, no chama data."""

from html import escape

from django.conf import settings
from django.http import HttpRequest, HttpResponse
from django.views.decorators.http import require_GET

_PAGE = """<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Privacy policy</title></head>
<body style="font-family: system-ui, sans-serif; max-width: 40rem; margin: 2rem auto;
  padding: 0 1rem">
<h1>Privacy policy</h1>
<p>Version {version}</p>
<p>The full privacy policy will be published here before launch.</p>
</body>
</html>
"""


@require_GET
def privacy_policy(request: HttpRequest) -> HttpResponse:
    return HttpResponse(
        _PAGE.format(version=escape(settings.PRIVACY_POLICY_VERSION)),
        content_type="text/html; charset=utf-8",
    )
