"""Domain events published by ``lending``: names and payload dataclasses.

Public to other modules.
"""

import uuid
from dataclasses import dataclass


@dataclass(frozen=True)
class LoanStateChanged:
    """A loan moved from one state to another (published after commit)."""

    chama_id: uuid.UUID
    loan_id: uuid.UUID
    borrower_member_id: uuid.UUID
    from_state: str
    to_state: str
    actor_member_id: uuid.UUID | None
    reason: str


@dataclass(frozen=True)
class GuarantorRequested:
    """A member was asked to guarantee a loan (published after commit)."""

    chama_id: uuid.UUID
    pledge_id: uuid.UUID
    loan_id: uuid.UUID
    guarantor_member_id: uuid.UUID
    borrower_member_id: uuid.UUID
    requested_minor: int


@dataclass(frozen=True)
class LoanDefaulted:
    """Two officials declared a default; the guarantors' notice period starts (after commit)."""

    chama_id: uuid.UUID
    loan_id: uuid.UUID
    default_id: uuid.UUID
    borrower_member_id: uuid.UUID
    guarantor_member_ids: tuple[uuid.UUID, ...]
