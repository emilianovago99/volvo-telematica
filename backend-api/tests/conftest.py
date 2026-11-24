import json
from pathlib import Path

import pytest

VECTOR = Path(__file__).resolve().parents[2] / "shared/contracts/test-vectors/telemetry_valid.json"


@pytest.fixture
def vector() -> dict:
    return json.loads(VECTOR.read_text(encoding="utf-8"))
