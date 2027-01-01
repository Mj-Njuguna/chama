"""seed_demo (development tool): it plays a full chama through the real code paths, and it refuses
to seed the same chama twice."""

import io

import pytest
from django.core.management import call_command
from django.core.management.base import CommandError

from apps.contributions.models import Cycle, FineWaiver, Obligation, ObligationKind
from apps.ledger.models import Expense, LedgerEntry
from apps.lending.models import Loan
from apps.organizations.models import Chama, Membership
from apps.payments.models import Payment, PaymentAllocation
from core.tenancy import chama_context


def test_seed_demo_plays_a_full_chama_and_refuses_a_second_run(db, redis_db, fake_senders):
    out = io.StringIO()
    call_command("seed_demo", stdout=out)
    chama = Chama.objects.get(name="Umoja Savers")
    with chama_context(chama.id):
        assert Membership.objects.filter(status="active").count() == 13
        assert Cycle.objects.count() == 4
        assert Obligation.objects.filter(kind=ObligationKind.FINE).count() >= 3
        assert FineWaiver.objects.filter(status="pending").count() == 1
        assert Expense.objects.filter(status="pending").count() == 1
        states = set(Loan.objects.values_list("state", flat=True))
        assert {"guarantors_approved", "treasurer_review", "submitted"} <= states
        assert states & {"disbursed", "repaying"}
        allocated = PaymentAllocation.objects.values("payment_id")
        assert Payment.objects.exclude(id__in=allocated).count() == 1
        assert sum(LedgerEntry.objects.values_list("amount_minor", flat=True)) == 0
    assert "0712000013" in out.getvalue()

    with pytest.raises(CommandError, match="already chairs"):
        call_command("seed_demo", stdout=io.StringIO())
    with pytest.raises(CommandError, match="fresh chama"):
        call_command("seed_demo", "--chama", str(chama.id), stdout=io.StringIO())
