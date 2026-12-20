"""Генератор канонических векторов Gate 2 (identity) — эталон identity.py.

Запуск: python3 gen-gate2-vectors.py            # пишет test-vectors-gate2.json
Векторы — контракт: обе независимые реализации (identity.py, identity.mjs) обязаны
воспроизводить все выведенные значения байт в байт и давать идентичные вердикты.
"""
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import hashlib

from identity import (  # noqa: E402
    Account, Device, build_package, ed25519_public, ed25519_sign, ed25519_verify,
    fingerprint, issue_certificate, issue_manifest, qr_payload, sas, verify_package,
    VerifyState,
)

LABEL = "sucp-gate2-vector-"


def seed(label: str) -> bytes:
    return hashlib.sha256((LABEL + label).encode()).digest()


MSG = b"sucp-gate2-vector-message"


def main() -> None:
    account = Account(seed("account"))
    dev_a = Device(seed("device-A"))
    dev_b = Device(seed("device-B"))
    dev_a2 = Device(seed("device-A2"))
    attacker = Account(seed("attacker"))
    attacker_dev = Device(seed("attacker-device"))

    fp_a = fingerprint(account.account_id, dev_a)
    fp_b = fingerprint(account.account_id, dev_b)

    cert_a1 = issue_certificate(account, dev_a, 1)
    cert_b1 = issue_certificate(account, dev_b, 1)
    man1 = issue_manifest(account, [(dev_a.device_id, "active"), (dev_b.device_id, "active")], 1)
    pkg1 = build_package(account, dev_a, cert_a1, man1)
    pkg1_b = build_package(account, dev_b, cert_b1, man1)

    cert_a2 = issue_certificate(account, dev_a, 2)
    man2 = issue_manifest(account, [(dev_a.device_id, "active"), (dev_a2.device_id, "active"),
                                    (dev_b.device_id, "revoked")], 2)
    pkg2 = build_package(account, dev_a, cert_a2, man2)

    # отказные случаи
    wrong_signer = build_package(
        account, dev_a,
        {"payload": cert_a1["payload"], "signature": attacker.sign(cert_a1["payload"])}, man1)
    # key_substitution: тот же сертификат, но пакет подменяет публичные ключи устройства
    key_subst = {
        "v": 2, "kind": "device-package",
        "account": pkg1["account"],
        "device": {"device_id": dev_a.device_id, "device_public_keys": attacker_dev.public_keys},
        "certificate": cert_a1, "manifest": man1,
        "fingerprint": fp_a,
    }
    revoked = build_package(account, dev_b, cert_b1, man2)          # B отозван в epoch 2
    unknown_device = {
        "v": 2, "kind": "device-package",
        "account": pkg1["account"],
        "device": {"device_id": dev_a2.device_id, "device_public_keys": dev_a2.public_keys},
        "certificate": issue_certificate(account, dev_a2, 1), "manifest": man1,
        "fingerprint": fingerprint(account.account_id, dev_a2),
    }
    missing_field = {k: v for k, v in pkg1.items() if k != "fingerprint"}
    unknown_field = {**pkg1, "extra": "leak"}
    fp_mismatch = {**pkg1, "fingerprint": "0" * 64}
    account_mismatch = {
        "v": 2, "kind": "device-package",
        "account": pkg1["account"],
        "device": pkg1["device"],
        "certificate": cert_a1,
        "manifest": issue_manifest(attacker, [(dev_a.device_id, "active")], 1),
        "fingerprint": fp_a,
    }
    bad_version = {**pkg1, "v": 3}
    bad_kind = {**pkg1, "kind": "device-manifest"}

    # подпись чужим корневым ключом при том же account_public_key — wrong signer
    # (wrong_signer выше уже покрывает это через подпись attacker)

    V = {
        "profile": {
            "identity": "gate2",
            "canonical": "JCS-subset (RFC 8785) via sucp.canonical_json",
            "hash": "SHA-256",
            "ed25519": "RFC 8032, детерминированный",
            "sas": {"groups": 6, "digits_per_group": 5, "bits": 96, "order_independent": True},
            "domains": {"id": "sucp-gate2-id-v1", "fp": "sucp-gate2-fp-v1", "sas": "sucp-gate2-sas-v1"},
        },
        "seeds": {name: seed(name).hex() for name in
                  ["account", "device-A", "device-B", "device-A2", "attacker", "attacker-device"]},
        "derived": {
            "account_id": account.account_id,
            "account_public_jwk": account.public_jwk,
            "devices": {
                "A": {"device_id": dev_a.device_id, "public_keys": dev_a.public_keys},
                "B": {"device_id": dev_b.device_id, "public_keys": dev_b.public_keys},
                "A2": {"device_id": dev_a2.device_id, "public_keys": dev_a2.public_keys},
                "attacker-device": {"device_id": attacker_dev.device_id, "public_keys": attacker_dev.public_keys},
            },
            "fingerprints": {"A": fp_a, "B": fp_b},
        },
        "ed25519_pins": [
            {
                "name": "account_root_signs_vector_message",
                "message_hex": MSG.hex(),
                "signature_b64": __import__("base64").urlsafe_b64encode(
                    ed25519_sign(seed("account"), MSG)).decode().rstrip("="),
            }
        ],
        "sas_cases": [
            {"name": "A_B", "fps": [fp_a, fp_b], "expected": sas(fp_a, fp_b)},
            {"name": "B_A_swapped", "fps": [fp_b, fp_a], "expected": sas(fp_a, fp_b)},
            {"name": "A_B2", "fps": [fp_a, fingerprint(account.account_id, dev_a2)],
             "expected": sas(fp_a, fingerprint(account.account_id, dev_a2))},
        ],
        "valid": [
            {"name": "epoch1_all_active_A", "package": pkg1, "expect": "OK"},
            {"name": "epoch1_all_active_B", "package": pkg1_b, "expect": "OK"},
            {"name": "epoch2_B_revoked_A_still_active", "package": pkg2, "expect": "OK"},
        ],
        "refusals": [
            {"name": "wrong_signer", "package": wrong_signer, "expect": "REJECT_WRONG_SIGNER"},
            {"name": "key_substitution", "package": key_subst, "expect": "REJECT_KEY_SUBSTITUTION"},
            {"name": "revoked_device", "package": revoked, "expect": "REJECT_REVOKED_DEVICE"},
            {"name": "device_unknown", "package": unknown_device, "expect": "REJECT_DEVICE_UNKNOWN"},
            {"name": "missing_field", "package": missing_field, "expect": "REJECT_MISSING_FIELD"},
            {"name": "unknown_field", "package": unknown_field, "expect": "REJECT_UNKNOWN_FIELD"},
            {"name": "fingerprint_mismatch", "package": fp_mismatch, "expect": "REJECT_FINGERPRINT_MISMATCH"},
            {"name": "account_mismatch", "package": account_mismatch, "expect": "REJECT_ACCOUNT_MISMATCH"},
            {"name": "fail_closed_version", "package": bad_version, "expect": "REJECT_FAIL_CLOSED_VERSION"},
            {"name": "bad_kind", "package": bad_kind, "expect": "REJECT_KIND"},
            {
                "name": "stale_manifest",
                "sequence": [pkg2, pkg1],  # сперва принят epoch 2, потом предлагают epoch 1
                "expect": "REJECT_STALE_EPOCH",
            },
            {
                "name": "replay",
                "sequence": [pkg1, pkg2, pkg1],  # принят 1, принят 2, повторно подсовывают 1
                "expect": "REJECT_REPLAY",
            },
        ],
        "qr_cases": [
            {"name": "pkg1_canonical", "text": qr_payload(pkg1), "expect": "OK"},
            {"name": "truncated_qr", "raw": qr_payload(pkg1)[: len(qr_payload(pkg1)) // 2],
             "expect": "REJECT_MALFORMED_JSON"},
        ],
    }

    # самопроверка генератора: валидные принимаются, отказные — с точными причинами
    st = VerifyState()
    for c in V["valid"]:
        st2 = VerifyState()
        ok, reason = verify_package(c["package"], st2)
        assert ok, f"self: valid {c['name']} -> {reason}"
        assert reason == c["expect"], f"self: {c['name']} reason {reason}"
    for c in V["refusals"]:
        st3 = VerifyState()
        if "sequence" in c:
            last = None
            for p in c["sequence"]:
                last = verify_package(p, st3)
            ok, reason = last
        else:
            ok, reason = verify_package(c["package"], st3)
        assert not ok and reason == c["expect"], f"self: refusal {c['name']} -> ({ok}, {reason})"
    ok, _ = verify_package(json.loads(V["qr_cases"][0]["text"]), VerifyState())
    assert ok, "self: qr"
    # подпись проверяется и в python (и в node через webcrypto — кросс-проверка Ed25519)
    pin = V["ed25519_pins"][0]
    assert ed25519_verify(account.public, bytes.fromhex(pin["message_hex"]),
                          __import__("base64").urlsafe_b64decode(pin["signature_b64"] + "=="))

    out = HERE / "test-vectors-gate2.json"
    out.write_text(json.dumps(V, ensure_ascii=False, indent=1), encoding="utf-8")
    print(f"OK: {out.name} — valid={len(V['valid'])} refusals={len(V['refusals'])} "
          f"sas={len(V['sas_cases'])} qr={len(V['qr_cases'])}")


if __name__ == "__main__":
    main()
