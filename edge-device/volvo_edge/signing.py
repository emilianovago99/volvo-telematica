"""Forma canónica y verificación HMAC-SHA256 del contrato de telemetría.

DEBE ser idéntico a backend-api/app/security/signing.py. Ambos se prueban contra
shared/contracts/test-vectors/telemetry_valid.json.
"""

import hashlib
import hmac
import json
from typing import Any

SIGNATURE_FIELD = "signature"


def canonical_bytes(payload: dict[str, Any]) -> bytes:
    unsigned = {k: v for k, v in payload.items() if k != SIGNATURE_FIELD}
    return json.dumps(unsigned, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def compute_signature(payload: dict[str, Any], key: bytes) -> str:
    return hmac.new(key, canonical_bytes(payload), hashlib.sha256).hexdigest()


def verify_signature(payload: dict[str, Any], key: bytes) -> bool:
    received = payload.get(SIGNATURE_FIELD)
    if not isinstance(received, str):
        return False
    return hmac.compare_digest(compute_signature(payload, key), received.lower())
