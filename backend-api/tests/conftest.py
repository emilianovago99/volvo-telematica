import json
from pathlib import Path

import pytest

VECTORS = Path(__file__).resolve().parents[2] / "shared/contracts/test-vectors"
VECTOR = VECTORS / "telemetry_valid.json"


@pytest.fixture
def vector() -> dict:
    return json.loads(VECTOR.read_text(encoding="utf-8"))


@pytest.fixture
def vector_prototipo() -> dict:
    """Vector firmado con solo los 3 sensores del prototipo."""
    return json.loads((VECTORS / "telemetry_valid_prototipo.json").read_text(encoding="utf-8"))
