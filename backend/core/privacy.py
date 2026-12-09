"""Stub of the public privacy policy page (``PRIVACY_POLICY_URL``), until the real text is
published. Static: no session, no chama data."""

from html import escape

from django.conf import settings
from django.http import HttpRequest, HttpResponse
from django.views.decorators.http import require_GET

_PAGE = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark light">
<title>Privacy policy</title>
<style>
  /* Brand palette (mobile/src/theme/colors.ts). Dark first; light follows the system. */
  :root { --bg: #24272C; --text: #D0D3DA; --muted: #A8ADB6; --accent: #E8322A;
    --line: #3E434A; }
  @media (prefers-color-scheme: light) {
    :root { --bg: #D0D3DA; --text: #24272C; --muted: #3E434A; --line: #A8ADB6; }
  }
  html { background: var(--bg); color: var(--text); }
  body { font: 1.0625rem/1.6 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif;
    max-width: 40rem; margin: 0 auto; padding: 2.5rem 1.25rem; }
  .mark { display: flex; flex-direction: column; gap: 0.3rem; margin-bottom: 2rem; }
  .mark span { display: block; height: 0.5rem; width: 1.5rem; border-radius: 0.25rem;
    background: var(--accent); }
  .mark span + span { width: 1rem; }
  h1 { font-size: 2rem; line-height: 1.2; margin: 0 0 0.5rem; }
  .version { color: var(--muted); margin: 0 0 1.5rem; padding-bottom: 1.5rem;
    border-bottom: 1px solid var(--line); }
</style>
</head>
<body>
<div class="mark" aria-hidden="true"><span></span><span></span></div>
<h1>Privacy policy</h1>
<p class="version">Version {version}</p>
<p>The full privacy policy will be published here before launch.</p>
</body>
</html>
"""


@require_GET
def privacy_policy(request: HttpRequest) -> HttpResponse:
    return HttpResponse(
        _PAGE.replace("{version}", escape(settings.PRIVACY_POLICY_VERSION)),
        content_type="text/html; charset=utf-8",
    )
