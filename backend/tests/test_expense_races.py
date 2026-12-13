"""M4-01: two officials deciding one expense at once. Commits for real (no test transaction),
so the threads see the expense; the fixture cleans up as the owner role."""

import threading
from collections import Counter
from collections.abc import Iterator
from typing import Any

import pytest
from django.db import connection, transaction

from apps.ledger.expenses import approve_expense, reject_expense
from apps.ledger.models import Expense, LedgerEntry, LedgerTransaction
from apps.organizations.models import Membership
from core.api_errors import ApiError
from tests.test_contributions import World
from tests.test_expenses import _record

# Two officials deciding one expense at once: the row lock makes exactly one decision.
THREADS = 6


@pytest.fixture
def committed_world(django_db_setup, django_db_blocker, as_owner) -> Iterator[dict[str, Any]]:
    with django_db_blocker.unblock():
        world = World(phone_prefix="+2547120010")
        with world.ctx():
            secretary = world._member("secretary", "+254712001005")
            expense_id = _record(world)
        yield {"world": world, "secretary": secretary, "expense_id": expense_id}
        from apps.accounts.models import User
        from apps.organizations.models import Chama, Constitution

        with as_owner(), world.ctx(), transaction.atomic():
            chama_id = world.chama.id
            LedgerEntry.objects.filter(chama_id=chama_id).delete()
            LedgerTransaction.objects.filter(chama_id=chama_id).delete()
            Expense.objects.filter(chama_id=chama_id).delete()
            Constitution.objects.filter(chama_id=chama_id).delete()
            members = Membership.objects.filter(chama_id=chama_id)
            users = list(members.values_list("user_id", flat=True))
            members.delete()
            Chama.objects.filter(id=chama_id).delete()
        User.objects.filter(id__in=users).delete()


def test_officials_deciding_at_once_make_exactly_one_decision(committed_world, django_db_blocker):
    world: World = committed_world["world"]
    expense_id = committed_world["expense_id"]
    deciders = [
        (world.chair, approve_expense),
        (committed_world["secretary"], reject_expense),
    ]
    barrier = threading.Barrier(THREADS)
    outcomes: list[str] = []
    lock = threading.Lock()

    def decide(n: int) -> None:
        official, action = deciders[n % 2]
        try:
            barrier.wait(10)
            with world.ctx():
                outcome = action(world.chama.id, expense_id, official).status
        except ApiError as exc:
            outcome = str(exc.extra.get("reason"))
        except Exception as exc:  # reported by the assertion
            outcome = repr(exc)
        finally:
            connection.close()
        with lock:
            outcomes.append(outcome)

    with django_db_blocker.unblock():
        threads = [threading.Thread(target=decide, args=(n,)) for n in range(THREADS)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(30)
        counts = Counter(outcomes)
        assert counts["approved"] + counts["rejected"] == 1, counts
        assert counts["expense_decided"] == THREADS - 1, counts
        with world.ctx():
            posted = LedgerTransaction.objects.filter(key=f"expense:{expense_id}").count()
            assert posted == counts["approved"]
