"""The outbound-messages switch (D-M4-16): off blocks every non-OTP message at the one gate,
never a one-time code."""

import pathlib
import re
import uuid

import pytest
from django.test import Client

from apps.notifications import fake
from apps.notifications.invites import invite_outbox
from apps.notifications.models import Message
from apps.notifications.outbound import SECURITY_ALERT_PUSH_KINDS
from apps.notifications.services import OtpChannel, send_invite, send_member_message, send_otp
from apps.notifications.services import send_push as push
from tests.test_contributions import World

pytestmark = pytest.mark.django_db

PHONE = "+254712000901"
DEVICE = {"installation_id": "install-outbound-1", "platform": "android"}
APPS = pathlib.Path(__file__).resolve().parent.parent / "apps"


@pytest.fixture
def off(settings, fake_senders):
    fake.MESSAGE_BEHAVIOUR.clear()
    fake.PUSHED.clear()
    settings.OUTBOUND_MESSAGES_ENABLED = False
    yield fake_senders
    fake.PUSHED.clear()


def test_member_messages_are_held_back_and_never_reach_a_provider(
    off, django_capture_on_commit_callbacks
):
    world = World(phone_prefix="+2547120009")
    alice = world.phones[str(world.alice)]
    with django_capture_on_commit_callbacks(execute=True), world.ctx():
        send_member_message(world.chama.id, world.alice, "fine_notice", ["Umoja", "KES 1"], "o1")
    with world.ctx():
        message = Message.objects.get(idempotency_key="o1")
    assert (message.status, message.channel, message.error_code) == ("skipped", "", "outbound_off")
    assert fake.message_outbox(alice) == []  # neither WhatsApp nor the SMS fallback


def test_invitations_are_not_sent(off):
    result = send_invite(PHONE, "Umoja", "M0001")
    assert result.sent is False
    assert invite_outbox(PHONE) == []


def test_push_is_not_sent(off):
    assert push([("expo", "token-1")], "payment_confirmed", {"payment_id": uuid.uuid4()}) == 0
    assert fake.PUSHED == []


def test_security_alert_list_is_exactly_the_pin_alerts():
    """Pinned: widening the exemption is an owner decision, so this list changes only with one."""
    assert {
        "pin_set",
        "pin_reset_requested",
        "pin_reset_completed",
        "pin_reset_cancelled",
    } == SECURITY_ALERT_PUSH_KINDS


@pytest.mark.parametrize("kind", sorted(SECURITY_ALERT_PUSH_KINDS))
def test_security_alerts_are_still_pushed(off, kind):
    assert push([("expo", "token-1")], kind) == 1
    assert [m.kind for _, _, m in fake.PUSHED] == [kind]


@pytest.mark.parametrize("kind", ["payment_confirmed", "fine_waived", "rule_change_proposed"])
def test_other_pushes_stay_held_back(off, kind):
    assert push([("expo", "token-1")], kind) == 0
    assert fake.PUSHED == []


def test_security_alerts_still_need_a_provider(off, settings):
    settings.PUSH_PROVIDER = ""
    assert push([("expo", "token-1")], "pin_set") == 0


def test_one_time_codes_are_still_sent(off):
    result = send_otp(PHONE, "123456")
    assert result.channel == OtpChannel.WHATSAPP
    assert [m["code"] for m in off.outbox(PHONE)] == ["123456"]


def test_sign_in_works_end_to_end_with_the_switch_off(off, client: Client):
    sent = client.post(
        "/api/v1/auth/otp/request", {"phone": PHONE}, content_type="application/json"
    )
    assert sent.status_code == 202
    code = off.outbox(PHONE)[0]["code"]
    verified = client.post(
        "/api/v1/auth/otp/verify",
        {"challenge_id": sent.json()["challenge_id"], "code": code, "device": DEVICE},
        content_type="application/json",
    )
    assert verified.status_code == 200


def test_switched_on_the_same_messages_go_out(settings, fake_senders):
    settings.OUTBOUND_MESSAGES_ENABLED = True
    fake.PUSHED.clear()
    assert send_invite(PHONE, "Umoja", "M0001").sent is True
    assert push([("expo", "token-1")], "payment_confirmed") == 1
    fake.PUSHED.clear()


def _sources() -> dict[str, str]:
    return {
        str(path.relative_to(APPS)).replace("\\", "/"): path.read_text(encoding="utf-8")
        for path in APPS.rglob("*.py")
        if "migrations" not in path.parts
    }


def test_the_switch_is_the_only_way_to_load_a_non_otp_provider():
    """Structural: providers are only ever loaded by name in the gate and in the OTP module, and
    the non-OTP provider settings are read only next to the gate."""
    sources = _sources()
    loaders = {name for name, text in sources.items() if "import_string" in text}
    assert {n for n in loaders if n.startswith("notifications/")} == {
        "notifications/otp.py",
        "notifications/outbound.py",
    }
    readers: dict[str, set[str]] = {}
    for setting in ("MESSAGE_SENDERS", "PUSH_PROVIDER", "INVITE_SENDER"):
        pattern = re.compile(rf"settings\.{setting}\b")
        readers[setting] = {n for n, text in sources.items() if pattern.search(text)}
    allowed_checks = "notifications/checks.py"
    assert readers["MESSAGE_SENDERS"] - {allowed_checks} == {"notifications/messaging.py"}
    assert readers["PUSH_PROVIDER"] - {allowed_checks} == {"notifications/push.py"}
    assert readers["INVITE_SENDER"] - {allowed_checks} == {"notifications/invites.py"}
