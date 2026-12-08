"""Shared set-up for the lending tests: one chama with a full board, members and loan rules."""

import uuid
from decimal import Decimal
from typing import Any

from django.utils import timezone

from apps.accounts.models import User
from apps.lending.models import Loan
from apps.organizations.models import Chama, Constitution, Membership
from core.tenancy import chama_context


def _user(phone: str) -> User:
    return User.objects.filter(phone=phone).first() or User.objects.create_user(phone)


class LendingWorld:
    """Chair, treasurer, secretary and three members; 3x multiplier, 1.5%/month reducing."""

    def __init__(self, phone_prefix: str = "+2547130004", **rules: Any) -> None:
        self.chama = Chama.objects.create(name="Tujenge")
        self._prefix = phone_prefix
        self._n = 0
        self.phones: dict[uuid.UUID, str] = {}
        with chama_context(self.chama.id):
            Constitution.objects.create(
                chama=self.chama,
                contribution_frequency="monthly",
                contribution_amount_minor=100_000,
                due_day=5,
                grace_days=3,
                penalty_type="flat",
                penalty_flat_minor=20_000,
                penalty_rate_bp=0,
                loan_multiplier=rules.get("loan_multiplier", Decimal("3.0")),
                interest_method=rules.get("interest_method", "reducing"),
                interest_rate_bp=rules.get("interest_rate_bp", 150),
                max_loan_months=rules.get("max_loan_months", 12),
            )
            self.chair = self.member("chair")
            self.treasurer = self.member("treasurer")
            self.secretary = self.member("secretary")
            self.alice = self.member("member")
            self.bob = self.member("member")
            self.carol = self.member("member")

    def phone_of(self, member_id: uuid.UUID) -> str:
        return self.phones[member_id]

    def member(self, role: str) -> uuid.UUID:
        self._n += 1
        phone = f"{self._prefix}{self._n:02d}"
        member_id = Membership.objects.create(
            chama=self.chama,
            user=_user(phone),
            role=role,
            joined_at=timezone.now(),
            terms_version="v1",
            terms_accepted_at=timezone.now(),
        ).id
        self.phones[member_id] = phone
        return member_id

    def ctx(self) -> Any:
        return chama_context(self.chama.id)

    def loan(self, borrower: uuid.UUID, principal_minor: int = 300_000, **kw: Any) -> Loan:
        """A submitted loan row with snapshot terms (no eligibility checks: a raw fixture)."""
        own = kw.pop("own_cover_minor", principal_minor)
        return Loan.objects.create(
            chama=self.chama,
            member_id=borrower,
            principal_minor=principal_minor,
            term_months=kw.pop("term_months", 6),
            purpose=kw.pop("purpose", "stock"),
            interest_method="reducing",
            rate_bp=150,
            loan_multiplier=Decimal("3.0"),
            max_term_months=12,
            own_cover_minor=own,
            guarantee_minor=principal_minor - own,
            **kw,
        )
