"""Генератор identity-vectors.json — тест-вектора Gate 2 (SUCP 0.1 identity).

Детерминирован: все ключи — фиксированные hex-seed; Ed25519 детерминирован,
поэтому подписи/отпечатки/SAS воспроизводимы в обеих реализациях (py, mjs).

Источники фактов:
  - Ed25519 вектора RFC 8032 §7.1 (TEST 1, TEST 2, TEST 3) — извлечены из
    https://www.rfc-editor.org/rfc/rfc8032.txt (2026-12-15).
  - SAS KAT вычисляется здесь же и фиксируется в файле.

Запуск:  python3 make-identity-vectors.py   (перезаписывает identity-vectors.json)
"""
import json
from pathlib import Path

import identity

HERE = Path(__file__).resolve().parent


def seed(b: str) -> bytes:
    return bytes.fromhex(b)


def gen_canonical_cases():
    cases = []

    def add(cid, obj):
        canon = identity.canonical_json(obj)
        cases.append({
            "id": cid,
            "input": obj,
            "canonical_utf8": canon,
            "sha256": identity.sha256_hex(canon),
        })

    add("canon-key-order", {"b": 1, "a": 2, "A": 5, "я": 4, "ч": 3})
    add("canon-nested", {"z": {"b": [1, 2, {"k": None}]}, "a": "x"})
    add("canon-unicode-escape", {"s": "аб\u0041\"quote\""})
    add("canon-empty", {})
    add("canon-arrays-order", [[3, 1], ["b", "a"]])
    add("canon-int-keys-value", {"n0": 0, "neg": -12, "big": 2 ** 53 - 1})
    add("canon-booleans-null", {"t": True, "f": False, "nil": None})
    # UTF-16 упорядочивание: "A" (65) < "a" (97) < "ч" (1095) < "я" (1103)
    add("canon-utf16-order", {"я": 1, "A": 2, "a": 3, "ч": 4})
    return cases


RFC8032 = [
    {
        "id": "rfc8032-test1",
        "seed": "9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60",
        "public": "d75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a",
        "message": "",
        "signature": "e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e06522490155"
                     "5fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b",
    },
    {
        "id": "rfc8032-test2",
        "seed": "4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb",
        "public": "3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c",
        "message": "72",
        "signature": "92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da"
                     "085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00",
    },
    {
        "id": "rfc8032-test3",
        "seed": "c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7",
        "public": "fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025",
        "message": "af82",
        "signature": "6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac"
                     "18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a",
    },
]

# Фиксированные ключи для manifest/accept-кейсов.
ROOT_SEED = "11" * 32
ATTACKER_SEED = "22" * 32
DEV_A_SEED = "aa" * 32
DEV_B_SEED = "bb" * 32
DEV_C_SEED = "cc" * 32
T0 = 1700000000000
T1 = 1700000030000


def device_entry(device_id: str, seed_hex: str, created_at: int) -> dict:
    return identity.create_device_entry(device_id, seed(seed_hex), created_at)


def sign(payload: dict, seed_hex: str) -> dict:
    return identity.sign_manifest(payload, seed(seed_hex))


def gen_manifest_cases():
    cases = []
    root_jwk = identity.jwk_from_seed(seed(ROOT_SEED))

    # 1. Валидный v1
    p1 = {
        "schema": identity.MANIFEST_SCHEMA, "version": 1, "account_id": "acct-alpha",
        "manifest_version": 1, "issued_at": T0, "previous_manifest_hash": None,
        "devices": [device_entry("device-a", DEV_A_SEED, T0)],
    }
    m1 = sign(p1, ROOT_SEED)
    cases.append({"id": "manifest/valid-v1", "root_public": root_jwk, "manifest": m1,
                  "decision": "accept"})

    # 2. Wrong signer: подпись тем же payload, но ключом атакующего
    wrong = sign(p1, ATTACKER_SEED)
    cases.append({"id": "manifest/wrong-signer", "root_public": root_jwk, "manifest": wrong,
                  "decision": "reject", "reason": "REJECT_INVALID_MANIFEST_SIGNATURE"})

    # 3. Tampered payload: валидная подпись от p1, но device_id изменён после подписи
    tampered = dict(m1)
    tampered["devices"] = [device_entry("device-hacked", DEV_A_SEED, T0)]
    cases.append({"id": "manifest/tampered-payload", "root_public": root_jwk, "manifest": tampered,
                  "decision": "reject", "reason": "REJECT_INVALID_MANIFEST_SIGNATURE"})

    # 4. Key substitution в самой записи устройства (после подписи)
    sub = dict(m1)
    sub["devices"] = [device_entry("device-a", DEV_B_SEED, T0)]
    cases.append({"id": "manifest/key-substitution-inline", "root_public": root_jwk, "manifest": sub,
                  "decision": "reject", "reason": "REJECT_INVALID_MANIFEST_SIGNATURE"})

    # 5-12. Форма (fail-closed до подписи)
    def shape_case(cid, manifest, reason):
        cases.append({"id": cid, "root_public": root_jwk, "manifest": manifest,
                      "decision": "reject", "reason": reason})

    shape_case("manifest/shape-unknown-field", {**p1, "signature": "x", "extra": 1}, "REJECT_UNKNOWN_FIELD")
    shape_case("manifest/shape-missing-required", {"schema": identity.MANIFEST_SCHEMA, "version": 1},
               "REJECT_MISSING_REQUIRED")
    shape_case("manifest/shape-bad-schema", {**p1, "signature": "x", "schema": "sucp-other"}, "REJECT_FAIL_CLOSED_SCHEMA")
    shape_case("manifest/shape-bad-version", {**p1, "signature": "x", "version": 2}, "REJECT_FAIL_CLOSED_VERSION")
    shape_case("manifest/shape-bad-account", {**p1, "signature": "x", "account_id": ""}, "REJECT_INVALID_ACCOUNT_ID")
    shape_case("manifest/shape-bad-mv", {**p1, "signature": "x", "manifest_version": 0}, "REJECT_INVALID_MANIFEST_VERSION")
    shape_case("manifest/shape-bad-issued", {**p1, "signature": "x", "issued_at": -1}, "REJECT_INVALID_ISSUED_AT")
    shape_case("manifest/shape-v1-nonnull-chain", {**p1, "signature": "x", "previous_manifest_hash": "sha256:abc"},
               "REJECT_INVALID_CHAIN_POINTER")
    dup = {**p1, "signature": "x",
           "devices": [device_entry("device-a", DEV_A_SEED, T0), device_entry("device-a", DEV_B_SEED, T0)]}
    shape_case("manifest/shape-duplicate-device", dup, "REJECT_DUPLICATE_DEVICE")
    badkey = {**p1, "signature": "x",
              "devices": [{"device_id": "device-a", "created_at": T0, "revoked_at": None,
                           "signing_public_key": {"kty": "EC", "crv": "P-256", "x": "AAAA"}}]}
    shape_case("manifest/shape-bad-device-key", badkey, "REJECT_INVALID_DEVICE_KEY")
    backrev = {**p1, "signature": "x",
               "devices": [{"device_id": "device-a", "created_at": T0, "revoked_at": T0 - 1,
                            "signing_public_key": identity.jwk_from_seed(seed(DEV_A_SEED))}]}
    shape_case("manifest/shape-backdated-revocation", backrev, "REJECT_INVALID_REVOCATION")
    return cases


def gen_chain_cases():
    cases = []
    root_jwk = identity.jwk_from_seed(seed(ROOT_SEED))
    v1 = sign({
        "schema": identity.MANIFEST_SCHEMA, "version": 1, "account_id": "acct-alpha",
        "manifest_version": 1, "issued_at": T0, "previous_manifest_hash": None,
        "devices": [device_entry("device-a", DEV_A_SEED, T0)],
    }, ROOT_SEED)

    def v2_payload(devices, issued_at=T1):
        return {
            "schema": identity.MANIFEST_SCHEMA, "version": 1, "account_id": "acct-alpha",
            "manifest_version": 2, "issued_at": issued_at,
            "previous_manifest_hash": identity.manifest_digest(v1),
            "devices": devices,
        }

    v2_add = sign(v2_payload([device_entry("device-a", DEV_A_SEED, T0),
                              device_entry("device-b", DEV_B_SEED, T0)]), ROOT_SEED)
    v2_revoke = sign(v2_payload([{"device_id": "device-a", "created_at": T0, "revoked_at": T1,
                                  "signing_public_key": identity.jwk_from_seed(seed(DEV_A_SEED))}]), ROOT_SEED)
    cases.append({"id": "chain/valid-add-device", "root_public": root_jwk,
                  "history": [v1, v2_add], "decision": "accept"})
    cases.append({"id": "chain/valid-revoke-device", "root_public": root_jwk,
                  "history": [v1, v2_revoke], "decision": "accept",
                  "revoked_device": "device-a"})

    def chain_case(cid, history, reason, revoked_device=None):
        cases.append({"id": cid, "root_public": root_jwk, "history": history,
                      "decision": "reject", "reason": reason,
                      **({"revoked_device": revoked_device} if revoked_device else {})})

    # Version skip: v3 после v1
    v3_skip = sign({
        "schema": identity.MANIFEST_SCHEMA, "version": 1, "account_id": "acct-alpha",
        "manifest_version": 3, "issued_at": T1,
        "previous_manifest_hash": identity.manifest_digest(v1),
        "devices": [device_entry("device-a", DEV_A_SEED, T0)],
    }, ROOT_SEED)
    chain_case("chain/version-skip", [v1, v3_skip], "REJECT_VERSION_SKIP")

    # Chain mismatch: указывает на чужой v1
    v2_other = sign({
        "schema": identity.MANIFEST_SCHEMA, "version": 1, "account_id": "acct-alpha",
        "manifest_version": 2, "issued_at": T1, "previous_manifest_hash": "sha256:" + "00" * 32,
        "devices": [device_entry("device-a", DEV_A_SEED, T0)],
    }, ROOT_SEED)
    chain_case("chain/mismatch", [v1, v2_other], "REJECT_CHAIN_MISMATCH")

    # Key substitution: device-a меняет ключ в v2
    v2_sub = sign(v2_payload([device_entry("device-a", DEV_C_SEED, T0)]), ROOT_SEED)
    chain_case("chain/key-substitution", [v1, v2_sub], "REJECT_KEY_SUBSTITUTION")

    # Revocation undone: v1 не отозван, v2 отзывает, v3 «отменяет» отзыв
    v2_rev = sign(v2_payload([{"device_id": "device-a", "created_at": T0, "revoked_at": T1,
                               "signing_public_key": identity.jwk_from_seed(seed(DEV_A_SEED))}]), ROOT_SEED)
    v3_undone = sign({
        "schema": identity.MANIFEST_SCHEMA, "version": 1, "account_id": "acct-alpha",
        "manifest_version": 3, "issued_at": T1 + 1000,
        "previous_manifest_hash": identity.manifest_digest(v2_rev),
        "devices": [device_entry("device-a", DEV_A_SEED, T0)],
    }, ROOT_SEED)
    chain_case("chain/revocation-undone", [v1, v2_rev, v3_undone], "REJECT_REVOCATION_UNDONE")

    # Backdated revocation: revoked_at < issued_at v2 (но >= created_at — форму проходит,
    # ловит именно переход)
    v2_backrev = sign(v2_payload([{"device_id": "device-a", "created_at": T0, "revoked_at": T1 - 1000,
                                   "signing_public_key": identity.jwk_from_seed(seed(DEV_A_SEED))}]), ROOT_SEED)
    chain_case("chain/backdated-revocation", [v1, v2_backrev], "REJECT_BACKDATED_REVOCATION")

    # Device removed: v2 без device-a
    v2_removed = sign(v2_payload([device_entry("device-b", DEV_B_SEED, T0)]), ROOT_SEED)
    chain_case("chain/device-removed", [v1, v2_removed], "REJECT_DEVICE_REMOVED")

    # Backdated manifest: issued_at не растёт
    v2_same_time = sign(v2_payload([device_entry("device-a", DEV_A_SEED, T0)], issued_at=T0), ROOT_SEED)
    chain_case("chain/backdated-manifest", [v1, v2_same_time], "REJECT_BACKDATED_MANIFEST")

    # История не начинается с версии 1
    chain_case("chain/not-rooted", [v2_add], "REJECT_HISTORY_NOT_ROOTED")

    # Чужой аккаунт в истории
    foreign = sign({
        "schema": identity.MANIFEST_SCHEMA, "version": 1, "account_id": "acct-beta",
        "manifest_version": 1, "issued_at": T0, "previous_manifest_hash": None,
        "devices": [device_entry("device-a", DEV_A_SEED, T0)],
    }, ROOT_SEED)
    chain_case("chain/account-mismatch", [foreign], "REJECT_ACCOUNT_MISMATCH")
    return cases, v1, v2_add, v2_revoke, root_jwk


def gen_accept_cases(v1, v2_add, v2_revoke, root_jwk):
    cases = []
    def acc(cid, manifest, memory, decision, reason=None):
        cases.append({"id": cid, "root_public": root_jwk, "manifest": manifest,
                      "memory": memory, "decision": decision,
                      **({"reason": reason} if reason else {})})
    empty = {"known_digests": [], "head": None}
    acc("accept/valid-first", v1, empty, "accept")
    acc("accept/replay-first", v1, {"known_digests": [identity.manifest_digest(v1)], "head": None},
        "reject", "REJECT_REPLAY")
    acc("accept/replay-head", v1, {"known_digests": [identity.manifest_digest(v1), identity.manifest_digest(v2_add)],
                                   "head": v2_add}, "reject", "REJECT_REPLAY")
    acc("accept/valid-transition", v2_add,
        {"known_digests": [identity.manifest_digest(v1)], "head": v1}, "accept")
    # stale-foreign: дайджест никогда не видели (не replay), но версия не растёт — чистый stale
    stale_foreign = sign({
        "schema": identity.MANIFEST_SCHEMA, "version": 1, "account_id": "acct-alpha",
        "manifest_version": 1, "issued_at": T0 + 7, "previous_manifest_hash": None,
        "devices": [device_entry("device-a", DEV_A_SEED, T0)],
    }, ROOT_SEED)
    acc("accept/stale-foreign", stale_foreign,
        {"known_digests": [identity.manifest_digest(v2_add)], "head": v2_add}, "reject", "REJECT_STALE")
    acc("accept/not-rooted-first", v2_add, empty, "reject", "REJECT_STALE")
    # fork: v2 с той же версией, что у head, другим содержимым
    v2_fork = sign({
        "schema": identity.MANIFEST_SCHEMA, "version": 1, "account_id": "acct-alpha",
        "manifest_version": 2, "issued_at": v2_add["issued_at"] + 1,
        "previous_manifest_hash": identity.manifest_digest(v1),
        "devices": [device_entry("device-a", DEV_A_SEED, T0)],
    }, ROOT_SEED)
    acc("accept/fork", v2_fork, {"known_digests": [identity.manifest_digest(v1)],
                                 "head": v2_add}, "reject", "REJECT_FORK")
    # wrong signer на accept-уровне
    attacker_root = identity.jwk_from_seed(seed(ATTACKER_SEED))
    p = {
        "schema": identity.MANIFEST_SCHEMA, "version": 1, "account_id": "acct-alpha",
        "manifest_version": 1, "issued_at": T0, "previous_manifest_hash": None,
        "devices": [device_entry("device-a", DEV_A_SEED, T0)],
    }
    signed_wrong = sign(p, ATTACKER_SEED)
    cases.append({"id": "accept/wrong-signer", "root_public": root_jwk, "manifest": signed_wrong,
                  "memory": empty, "decision": "reject", "reason": "REJECT_INVALID_MANIFEST_SIGNATURE",
                  "note": "подпись атакующего при pinned ключе жертвы"})
    return cases


def gen_sas_qr_cases(root_jwk, v1, v2_add):
    attacker_root = identity.jwk_from_seed(seed(ATTACKER_SEED))
    cases = [{
        "id": "sas/kat-1",
        "root_a": root_jwk, "digest_a": identity.manifest_digest(v1),
        "root_b": attacker_root, "digest_b": identity.manifest_digest(v2_add),
        "expected": identity.sas_for_accounts(root_jwk, identity.manifest_digest(v1),
                                              attacker_root, identity.manifest_digest(v2_add)),
    }]
    qr = [{
        "id": "qr/kat-1",
        "account_id": "acct-alpha",
        "manifest_hash": identity.manifest_digest(v1),
        "expected": identity.qr_payload("acct-alpha", identity.manifest_digest(v1)),
    }]
    return cases, qr


def main():
    root_jwk = identity.jwk_from_seed(seed(ROOT_SEED))
    # Проверка RFC векторов до записи (файл не должен содержать нерабочих KAT)
    for t in RFC8032:
        assert identity.ed25519_public_key(bytes.fromhex(t["seed"])).hex() == t["public"], t["id"]
        assert identity.ed25519_sign(bytes.fromhex(t["seed"]), bytes.fromhex(t["message"])).hex() == t["signature"], t["id"]
        assert identity.ed25519_verify(bytes.fromhex(t["public"]), bytes.fromhex(t["message"]),
                                       bytes.fromhex(t["signature"])), t["id"]
    print("RFC 8032 TEST1-3: подписи и ключи воспроизведены pure-Python реализацией")

    manifest_cases = gen_manifest_cases()
    chain_cases, v1, v2_add, v2_revoke, root_jwk = gen_chain_cases()
    accept_cases = gen_accept_cases(v1, v2_add, v2_revoke, root_jwk)
    sas_cases, qr_cases = gen_sas_qr_cases(root_jwk, v1, v2_add)

    vectors = {
        "profile": {
            "schema": identity.MANIFEST_SCHEMA,
            "version": 1,
            "generated_by": "make-identity-vectors.py (python side, deterministic Ed25519 seeds)",
            "provenance": "RFC 8032 §7.1 vectors extracted 2026-12-15 from https://www.rfc-editor.org/rfc/rfc8032.txt",
        },
        "ed25519_rfc8032": RFC8032,
        "canonical_cases": gen_canonical_cases(),
        "manifest_cases": manifest_cases,
        "chain_cases": chain_cases,
        "accept_cases": accept_cases,
        "sas_cases": sas_cases,
        "qr_cases": qr_cases,
    }
    out = HERE / "identity-vectors.json"
    out.write_text(json.dumps(vectors, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    n = sum(len(vectors[k]) for k in ("ed25519_rfc8032", "canonical_cases", "manifest_cases",
                                      "chain_cases", "accept_cases", "sas_cases", "qr_cases"))
    print(f"identity-vectors.json записан: {n} кейсов")


if __name__ == "__main__":
    main()
