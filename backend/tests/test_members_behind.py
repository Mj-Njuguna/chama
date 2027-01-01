"""Members behind (officials): late contributions, open fines and late loan installments per
member, on any cycle; the Home count is the length of the same list."""

import uuid
from datetime import timedelta
from typing import Any

from apps.accounts import sessions
from apps.accounts.models import User
from apps.accounts.sessions import DeviceInfo
from apps.contributions.models import Cycle, Obligation
from apps.lending.models import Installment, ScheduleVersion
from apps.lending.states import LoanState
from apps.reports.behind import today
from tests.lending_world import LendingWorld
from tests.test_lending_db import _walk


def _get(client: Any, w: LendingWorld, member: uuid.UUID, url: str) -> Any:
    user = User.objects.get(phone=w.phone_of(member))
    pair = sessions.login(
        user.id, DeviceInfo(f"inst-{uuid.uuid4().hex[:8]}", "android"), w.chama.id
    )
    return client.get(
        f"/api/v1/chama/{url}", headers={"Authorization": f"Bearer {pair.access_token}"}
    )


def test_officials_see_everyone_behind_and_home_counts_the_same_list(client, db, redis_db):
    w = LendingWorld()
    on = today()
    with w.ctx():
        # Alice: December's contribution part-paid and past its grace day, and its fine.
        cycle = Cycle.objects.create(
            chama=w.chama,
            frequency="monthly",
            period_start=on - timedelta(days=40),
            due_date=on - timedelta(days=35),
            grace_until=on - timedelta(days=32),
            amount_minor=100_000,
        )
        late = Obligation.objects.create(
            chama=w.chama,
            member_id=w.alice,
            kind="contribution",
            cycle_id=cycle.id,
            due_date=cycle.due_date,
            grace_until=cycle.grace_until,
            amount_minor=100_000,
            paid_minor=40_000,
        )
        Obligation.objects.create(
            chama=w.chama,
            member_id=w.alice,
            kind="fine",
            fined_obligation_id=late.id,
            due_date=on - timedelta(days=31),
            grace_until=on - timedelta(days=31),
            amount_minor=20_000,
        )
        # Carol: one installment past due (part-paid), the next one not due yet.
        loan = w.loan(w.carol, 300_000)
        _walk(loan, LoanState.DISBURSED)
        ScheduleVersion.objects.create(
            chama=w.chama,
            loan_id=loan.id,
            balance_minor=300_000,
            rate_bp=150,
            interest_method="reducing",
            version=1,
            reason="disbursement",
            source_key="k1",
        )
        for seq, days in ((1, -10), (2, 20)):
            Installment.objects.create(
                chama=w.chama,
                loan_id=loan.id,
                schedule_version=1,
                seq=seq,
                due_date=on + timedelta(days=days),
                principal_minor=50_000,
                interest_minor=4_500,
                paid_principal_minor=10_000 if seq == 1 else 0,
            )

    body = _get(client, w, w.treasurer, "members-behind").json()
    assert body["as_of"] == on.isoformat()
    alice, carol = body["members"]
    assert alice["member_id"] == str(w.alice)
    assert (
        alice["late_contributions_minor"],
        alice["late_cycles"],
        alice["open_fines_minor"],
        alice["late_installments_minor"],
        alice["total_minor"],
        alice["days_late"],
    ) == (60_000, 1, 20_000, 0, 80_000, 35)
    assert alice["oldest_due_date"] == cycle.due_date.isoformat()
    assert carol["member_id"] == str(w.carol)
    assert (carol["late_installments_minor"], carol["total_minor"], carol["days_late"]) == (
        44_500,
        44_500,
        10,
    )

    assert _get(client, w, w.alice, "members-behind").status_code == 403
    home = _get(client, w, w.chair, "home").json()
    assert home["official"]["overdue_count"] == len(body["members"]) == 2
