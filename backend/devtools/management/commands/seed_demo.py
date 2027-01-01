"""Development only: fill a chama with a demo board, ten members and three months of history.

Usage: ``just manage seed_demo`` creates a new Umoja Savers chaired by 0712000001;
``just manage seed_demo --chama <id>`` fills an existing chama that has only its chair.
Refuses to run where fakes are not allowed. See ``devtools.demo`` for the story it plays.
"""

import uuid
from typing import Any

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError, CommandParser

from devtools.demo import DEFAULT_PIN, SeedError, seed


class Command(BaseCommand):
    help = "Development only: fill a chama with demo members and three months of history."

    def add_arguments(self, parser: CommandParser) -> None:
        parser.add_argument(
            "--chama", help="Fill this chama (only its chair, no cycles, no payments yet)."
        )
        parser.add_argument(
            "--pin", default=DEFAULT_PIN, help="Dev PIN for demo accounts that have none yet."
        )

    def handle(self, *args: Any, **options: Any) -> None:
        if not settings.MESSAGING_ALLOW_FAKE:
            raise CommandError("seed_demo runs only where fakes are allowed (dev, tests)")
        chama_id = uuid.UUID(options["chama"]) if options["chama"] else None
        try:
            result = seed(chama_id=chama_id, pin=options["pin"])
        except SeedError as error:
            raise CommandError(str(error)) from error
        self.stdout.write(f"{result.chama_name} ({result.chama_id})")
        for name, phone, role, code in result.people:
            self.stdout.write(f"  {phone}  {role:<9}  {code}  {name}")
        self.stdout.write(f"PIN for accounts that had none: {result.pin}")
        self.stdout.write(", ".join(f"{k}: {v}" for k, v in result.facts.items()))
