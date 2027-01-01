"""Contribution schedules (owner, 2027-01-01): every N days alongside weekly and monthly, set by
the chair only; a change applies from the next cycle; schedules shorter than a week send no
reminders."""

import uuid
from datetime import date, timedelta

import pytest
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.accounts import pin as pins
from apps.accounts import sessions
from apps.accounts.models import User
from apps.accounts.sessions import DeviceInfo, SessionIdentity
from apps.contributions.cycles import ensure_cycles, periods_around
from apps.contributions.models import Cycle
from apps.contributions.summaries import obligations_due_on
from apps.organizations.constitution import update_rules
from apps.organizations.models import Constitution, Membership
from apps.organizations.roles import Role
from tests.test_contributions import World

D = date.fromisoformat


@pytest.fixture(autouse=True)
def _fakes(fake_senders):
    return fake_senders


def _every(w: World, days: int, start: str, grace: int = 0) -> None:
    Constitution.objects.filter(chama=w.chama).update(
        contribution_frequency="days",
        cycle_days=days,
        cycle_start_date=D(start),
        grace_days=grace,
    )


def _session(w: World, member_id: uuid.UUID) -> SessionIdentity:
    user = User.objects.get(id=Membership.objects.get(id=member_id).user_id)
    pair = sessions.login(user.id, DeviceInfo(f"inst-{member_id}", "android"), w.chama.id)
    now = timezone.now()
    sessions.mark_step_up(sessions.authenticate_access(pair.access_token), "otp", now)
    if not pins.has_pin(user.id):
        pins.set_first_pin(sessions.authenticate_access(pair.access_token), "275931")
    sessions.mark_step_up(sessions.authenticate_access(pair.access_token), "pin", now)
    return sessions.authenticate_access(pair.access_token)


def test_every_n_days_periods_follow_the_start_date():
    fortnight = periods_around(D("2027-01-20"), "days", 1, every_days=14, start=D("2027-01-01"))
    assert [(p.start, p.end, p.due_date) for p in fortnight] == [
        (D("2027-01-15"), D("2027-01-28"), D("2027-01-15")),
        (D("2027-01-29"), D("2027-02-11"), D("2027-01-29")),
    ]
    before = periods_around(D("2026-12-25"), "days", 1, every_days=14, start=D("2027-01-01"))
    assert [p.start for p in before] == [D("2027-01-01")]  # nothing before the start date


def test_a_daily_schedule_opens_each_day_a_day_ahead(db):
    w = World()
    with w.ctx():
        _every(w, 1, "2027-01-01")
        ensure_cycles(w.chama.id, D("2027-01-10"))
        cycles = list(Cycle.objects.order_by("period_start"))
        assert [(c.period_start, c.period_end, c.grace_until) for c in cycles] == [
            (D("2027-01-10"), D("2027-01-10"), D("2027-01-10")),
            (D("2027-01-11"), D("2027-01-11"), D("2027-01-11")),
        ]


def test_a_schedule_change_applies_from_the_next_cycle(db):
    w = World()  # monthly, due the 5th
    with w.ctx():
        ensure_cycles(w.chama.id, D("2027-01-01"))
        january = Cycle.objects.get()
        _every(w, 7, "2027-01-10", grace=2)
        ensure_cycles(w.chama.id, D("2027-01-12"))
        assert Cycle.objects.count() == 1  # no weekly cycle inside January's period
        ensure_cycles(w.chama.id, D("2027-01-31"))
        new = Cycle.objects.exclude(id=january.id).get()
        assert (new.frequency, new.period_start, new.due_date) == (
            "days",
            D("2027-02-07"),
            D("2027-02-07"),
        )
        january.refresh_from_db()
        assert (january.due_date, january.period_end, january.amount_minor) == (
            D("2027-01-05"),
            D("2027-01-31"),
            100_000,
        )


def test_only_the_chair_changes_the_schedule(db):
    w = World()
    with w.ctx():
        treasurer = _session(w, w.treasurer)
        with pytest.raises(PermissionDenied):
            update_rules(treasurer, Role.TREASURER, {"contribution_amount_minor": 50_000})
        with pytest.raises(PermissionDenied):
            update_rules(
                treasurer, Role.TREASURER, {"contribution_frequency": "weekly", "due_day": 4}
            )
        assert update_rules(treasurer, Role.TREASURER, {"grace_days": 5}).grace_days == 5
        same = update_rules(treasurer, Role.TREASURER, {"contribution_amount_minor": 100_000})
        assert same.contribution_amount_minor == 100_000  # unchanged values are not a change
        chair = _session(w, w.chair)
        rules = update_rules(
            chair,
            Role.CHAIR,
            {
                "contribution_frequency": "days",
                "cycle_days": 14,
                "cycle_start_date": D("2027-02-01"),
                "grace_days": 3,
            },
        )
        assert (rules.contribution_frequency, rules.cycle_days) == ("days", 14)


def test_every_n_days_needs_a_start_date_and_a_grace_shorter_than_the_cycle(db):
    w = World()
    with w.ctx():
        chair = _session(w, w.chair)
        with pytest.raises(ValidationError) as missing:
            update_rules(chair, Role.CHAIR, {"contribution_frequency": "days", "cycle_days": 7})
        assert "cycle_start_date" in missing.value.detail
        with pytest.raises(ValidationError) as long_grace:
            update_rules(
                chair,
                Role.CHAIR,
                {
                    "contribution_frequency": "days",
                    "cycle_days": 3,
                    "cycle_start_date": D("2027-02-01"),
                    "grace_days": 3,
                },
            )
        assert "grace_days" in long_grace.value.detail


def test_schedules_shorter_than_a_week_send_no_reminders(db):
    daily, weekly = World(), World(phone_prefix="+2547120004", frequency="weekly", due_day=0)
    with daily.ctx():
        _every(daily, 1, "2027-01-01")
        ensure_cycles(daily.chama.id, D("2027-01-10"))
        assert obligations_due_on(D("2027-01-10")) == []
    with weekly.ctx():
        ensure_cycles(weekly.chama.id, D("2027-01-08"))  # the week of Monday 11 January
        monday = D("2027-01-11")
        assert len(obligations_due_on(monday)) == 4
        assert Cycle.objects.get().period_end == monday + timedelta(days=6)
