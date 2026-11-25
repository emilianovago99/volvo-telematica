import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from volvo_edge.signing import canonical_bytes, compute_signature  # noqa: E402

VECTOR = json.loads((ROOT.parent / "shared/contracts/test-vectors/telemetry_valid.json").read_text())


def test_edge_matches_shared_vector():
    msg = {k: v for k, v in VECTOR["message"].items() if k != "signature"}
    assert canonical_bytes(msg).decode() == VECTOR["canonical"]
    assert compute_signature(msg, bytes.fromhex(VECTOR["key_hex"])) == VECTOR["message"]["signature"]


def test_signing_modules_are_identical():
    edge = (ROOT / "volvo_edge/signing.py").read_text().split('"""', 2)[2]
    backend = (ROOT.parent / "backend-api/app/security/signing.py").read_text().split('"""', 2)[2]
    assert edge == backend, "La lógica de firma de edge y backend divergió"


def test_edge_matches_prototype_vector():
    ruta = ROOT.parent / "shared/contracts/test-vectors/telemetry_valid_prototipo.json"
    vec = json.loads(ruta.read_text())
    msg = {k: v for k, v in vec["message"].items() if k != "signature"}
    assert canonical_bytes(msg).decode() == vec["canonical"]
    assert compute_signature(msg, bytes.fromhex(vec["key_hex"])) == vec["message"]["signature"]
