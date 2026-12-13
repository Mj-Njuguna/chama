"""The test-server secret generator produces values the production settings accept."""

import importlib.util
import re
from pathlib import Path
from types import ModuleType

from core.keys import parse_key_ring, refuse_shared_keys

SCRIPT = Path(__file__).resolve().parent.parent / "scripts" / "gen_staging_keys.py"


def _load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("gen_staging_keys", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_every_value_matches_the_settings_format():
    gen = _load()
    values = gen.generate()
    assert len(values["DJANGO_SECRET_KEY"]) >= 50  # config/settings/prod.py
    rings = {name: parse_key_ring(name, values[name]) for name in gen.RINGS}
    refuse_shared_keys(rings["PHONE_ENCRYPTION_KEYS"], rings["PHONE_LOOKUP_KEYS"])
    assert len(set(values.values())) == len(values)
    assert re.fullmatch(r"\d{6}", values["STAGING_TEST_CODE"])  # core/staging.py


def test_two_runs_differ_and_nothing_is_written(tmp_path, monkeypatch, capsys):
    gen = _load()
    monkeypatch.chdir(tmp_path)
    gen.main()
    first = capsys.readouterr().out
    gen.main()
    second = capsys.readouterr().out
    assert first != second
    assert "AUDIT_HASH_KEYS=stg1:" in first
    assert list(tmp_path.iterdir()) == []
