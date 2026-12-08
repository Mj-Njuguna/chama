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
