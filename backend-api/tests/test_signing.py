from app.security.signing import canonical_bytes, compute_signature, verify_signature


def test_vector_canonical_form(vector):
    assert canonical_bytes(vector["message"]).decode() == vector["canonical"]


def test_vector_signature(vector):
    key = bytes.fromhex(vector["key_hex"])
    assert compute_signature(vector["message"], key) == vector["message"]["signature"]
    assert verify_signature(vector["message"], key)


def test_tampered_value_fails(vector):
    msg = vector["message"]
    msg["sensores"]["ac_temp_c"] = 35.0
    assert not verify_signature(msg, bytes.fromhex(vector["key_hex"]))


def test_wrong_key_fails(vector):
    assert not verify_signature(vector["message"], b"\x00" * 32)
