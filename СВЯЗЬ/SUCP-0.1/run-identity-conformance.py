"""SUCP 0.1 Gate 2 — оркестратор identity-конформанса (аналог run-conformance.py Gate 1).

Запуск:
  python3 run-identity-conformance.py            # полный прогон: py + node + сравнение + interop + LINK store-compat
  python3 run-identity-conformance.py --self     # только python-сторона

Доказательства Gate 2:
  1. Две независимые реализации identity-контракта (identity.py, identity.mjs)
     дают идентичные решения и причины на 47+ векторах (RFC 8032, канон,
     манифесты, цепочки, accept-слой, SAS, QR).
  2. Ed25519 pure-Python воспроизводит RFC 8032 §7.1 и согласен с OpenSSL.
  3. Interop: цепочки/подписи/SAS, порождённые одной реализацией, принимает
     другая (в обе стороны), включая SAS на «чужих» ключах.
  4. LINK store-compat: живой LINK 0.7.0 device-manifest.mjs принимает
     py-манифесты: подпись, дайджест, реестр (append/replay/rollback).
"""
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import identity  # noqa: E402

LINK_DEVICE_MANIFEST = HERE.parent / "SINGULYAR-LINK-0.7.0" / "server" / "sucp" / "device-manifest.mjs"


def _decision(r):
    ok, reason = r
    return ("accept" if ok else "reject"), ("OK" if ok else reason)


def run_python_cases():
    """Прогон векторов python-реализацией. Возвращает вердикт-словарь как у node."""
    V = json.loads((HERE / "identity-vectors.json").read_text(encoding="utf-8"))
    cases = {}
    failures = 0

    # 1. RFC 8032
    rfc_ok = True
    for t in V["ed25519_rfc8032"]:
        seed = bytes.fromhex(t["seed"])
        pub = identity.ed25519_public_key(seed).hex()
        sig = identity.ed25519_sign(seed, bytes.fromhex(t["message"])).hex()
        ver = identity.ed25519_verify(bytes.fromhex(t["public"]), bytes.fromhex(t["message"]),
                                      bytes.fromhex(t["signature"]))
        ok = pub == t["public"] and sig == t["signature"] and ver
        if not ok:
            rfc_ok = False
        cases[t["id"]] = {"pass": ok, "pub_ok": pub == t["public"], "sig_ok": sig == t["signature"],
                          "verify_ok": ver}

    # 2. Канон
    for c in V["canonical_cases"]:
        canon = identity.canonical_json(c["input"])
        ok = canon == c["canonical_utf8"] and identity.sha256_hex(canon) == c["sha256"]
        if not ok:
            failures += 1
        cases[c["id"]] = {"pass": ok, "canonical_equal": canon == c["canonical_utf8"],
                          "sha_equal": identity.sha256_hex(canon) == c["sha256"]}

    # 3. Манифесты
    for c in V["manifest_cases"]:
        d, reason = _decision(identity.verify_account_device_manifest(c["manifest"], c["root_public"]))
        ok = d == c["decision"] and (d == "accept" or reason == c["reason"])
        if not ok:
            failures += 1
        cases[c["id"]] = {"decision": d, "reason": reason, "expected_decision": c["decision"],
                          "expected_reason": c.get("reason"), "pass": ok}

    # 4. Цепочки
    for c in V["chain_cases"]:
        d, reason = _decision(identity.validate_history("acct-alpha", c["history"], c["root_public"]))
        revoked = None
        if d == "accept" and c.get("revoked_device"):
            revoked = identity.is_device_revoked(c["history"][-1], c["revoked_device"])
        ok = d == c["decision"] and (d == "accept" or reason == c["reason"]) \
            and (revoked is None or revoked is True)
        if not ok:
            failures += 1
        cases[c["id"]] = {"decision": d, "reason": reason, "expected_decision": c["decision"],
                          "expected_reason": c.get("reason"), "pass": ok, "revoked_confirmed": revoked}

    # 5. Accept-слой
    for c in V["accept_cases"]:
        d, reason = _decision(identity.accept_device_state(c["manifest"], c["root_public"], c["memory"]))
        ok = d == c["decision"] and (d == "accept" or reason == c["reason"])
        if not ok:
            failures += 1
        cases[c["id"]] = {"decision": d, "reason": reason, "expected_decision": c["decision"],
                          "expected_reason": c.get("reason"), "pass": ok}

    # 6. SAS
    sas_ok = True
    for c in V["sas_cases"]:
        got = identity.sas_for_accounts(c["root_a"], c["digest_a"], c["root_b"], c["digest_b"])
        ok = got == c["expected"]
        if not ok:
            sas_ok = False
        cases[c["id"]] = {"pass": ok, "got": got, "expected": c["expected"]}

    # 7. QR
    qr_ok = True
    for c in V["qr_cases"]:
        got = identity.qr_payload(c["account_id"], c["manifest_hash"])
        ok = got == c["expected"]
        if not ok:
            qr_ok = False
        cases[c["id"]] = {"pass": ok, "got": got, "expected": c["expected"]}

    return {"ok": failures == 0 and rfc_ok and sas_ok and qr_ok, "failures": failures,
            "rfc_ok": rfc_ok, "sas_ok": sas_ok, "qr_ok": qr_ok, "cases": cases,
            "impl": "identity.py (pure-Python RFC 8032)"}


def interop_call(mode, payload, tmp):
    in_path = tmp / ("in-" + mode + ".json")
    out_path = tmp / ("out-" + mode + ".json")
    in_path.write_text(json.dumps(payload), encoding="utf-8")
    subprocess.run(["node", str(HERE / "identity-interop.mjs"), mode, str(in_path), str(out_path)],
                   check=True, capture_output=True, text=True)
    return json.loads(out_path.read_text(encoding="utf-8"))


def run_interop(tmp):
    """Живой interop в обе стороны: py-ключи/цепочки → mjs; mjs-ключи/цепочки → py."""
    results = []

    # A. py строит цепочку → mjs верифицирует
    root_seed = os.urandom(32).hex()
    dev_seeds = [os.urandom(32).hex() for _ in range(2)]
    added = os.urandom(32).hex()
    t0, t1 = 1730000000000, 1730000300000
    v1_payload = {
        "schema": identity.MANIFEST_SCHEMA, "version": 1, "account_id": "acct-interop",
        "manifest_version": 1, "issued_at": t0, "previous_manifest_hash": None,
        "devices": [identity.create_device_entry("device-" + str(i), bytes.fromhex(s), t0)
                    for i, s in enumerate(dev_seeds)],
    }
    v1 = identity.sign_manifest(v1_payload, bytes.fromhex(root_seed))
    v2_payload = {
        "schema": identity.MANIFEST_SCHEMA, "version": 1, "account_id": "acct-interop",
        "manifest_version": 2, "issued_at": t1,
        "previous_manifest_hash": identity.manifest_digest(v1),
        "devices": [identity.create_device_entry("device-" + str(i), bytes.fromhex(s), t0)
                    for i, s in enumerate(dev_seeds)]
        + [identity.create_device_entry("device-added", bytes.fromhex(added), t1)],
    }
    v2 = identity.sign_manifest(v2_payload, bytes.fromhex(root_seed))
    root_jwk = identity.jwk_from_seed(bytes.fromhex(root_seed))

    r = interop_call("verify-chain", {"account_id": "acct-interop", "root_public": root_jwk,
                                      "history": [v1, v2]}, tmp)
    results.append(("py-цепочка → mjs validateHistory", r["ok"]))

    r = interop_call("verify-manifest", {"manifest": v2, "root_public": root_jwk}, tmp)
    results.append(("py-манифест → mjs verifyAccountDeviceManifest", r["ok"]))

    # mjs SAS на py-ключах
    py_sas = identity.sas_for_accounts(root_jwk, identity.manifest_digest(v1), root_jwk, identity.manifest_digest(v2))
    r = interop_call("sas", {"root_a": root_jwk, "digest_a": identity.manifest_digest(v1),
                             "root_b": root_jwk, "digest_b": identity.manifest_digest(v2)}, tmp)
    results.append(("SAS py==mjs на py-ключах", r["sas"] == py_sas))

    # B. mjs строит цепочку → py верифицирует
    m_root_seed = os.urandom(32).hex()
    m_dev = [os.urandom(32).hex() for _ in range(1)]
    m_added = os.urandom(32).hex()
    r = interop_call("make-chain", {"root_seed_hex": m_root_seed, "device_seeds_hex": m_dev,
                                    "added_seed_hex": m_added, "times": [t0, t1],
                                    "account_id": "acct-interop-b"}, tmp)
    m_root = r["root_public"]
    m_history = r["history"]
    ok_py = identity.validate_history("acct-interop-b", m_history, m_root)[0]
    results.append(("mjs-цепочка → py validateHistory", ok_py))
    ok_sig = identity.verify_account_device_manifest(m_history[1], m_root)[0]
    results.append(("mjs-подпись → py verifyAccountDeviceManifest", ok_sig))
    m_sas_mjs = interop_call("sas", {"root_a": m_root, "digest_a": r["manifest_digests"][0],
                                     "root_b": m_root, "digest_b": r["manifest_digests"][1]}, tmp)["sas"]
    py_sas2 = identity.sas_for_accounts(m_root, r["manifest_digests"][0], m_root, r["manifest_digests"][1])
    results.append(("SAS py==mjs на mjs-ключах", py_sas2 == m_sas_mjs))

    # C. Отрицательный interop: подмена ключа устройства ловится обеими
    tampered = json.loads(json.dumps(m_history[1]))
    tampered["devices"][0]["signing_public_key"] = identity.jwk_from_seed(os.urandom(32))
    ok_neg_py = identity.verify_account_device_manifest(tampered, m_root)[0] is False
    r = interop_call("verify-manifest", {"manifest": tampered, "root_public": m_root}, tmp)
    results.append(("подмена device-ключа отвергается обеими", ok_neg_py and not r["ok"]))

    return results


def run_link_compat(tmp):
    """Живой LINK 0.7.0 device-manifest.mjs принимает py-манифесты (store-compat)."""
    if not LINK_DEVICE_MANIFEST.exists():
        return [("LINK device-manifest.mjs не найден", False)]
    root_seed = os.urandom(32).hex()
    dev = os.urandom(32).hex()
    t0, t1 = 1730000100000, 1730000400000
    v1 = identity.sign_manifest({
        "schema": identity.MANIFEST_SCHEMA, "version": 1, "account_id": "acct-link",
        "manifest_version": 1, "issued_at": t0, "previous_manifest_hash": None,
        "devices": [identity.create_device_entry("device-0", bytes.fromhex(dev), t0)],
    }, bytes.fromhex(root_seed))
    v2 = identity.sign_manifest({
        "schema": identity.MANIFEST_SCHEMA, "version": 1, "account_id": "acct-link",
        "manifest_version": 2, "issued_at": t1,
        "previous_manifest_hash": identity.manifest_digest(v1),
        "devices": [identity.create_device_entry("device-0", bytes.fromhex(dev), t0),
                    identity.create_device_entry("device-1", os.urandom(32), t1)],
    }, bytes.fromhex(root_seed))
    # Свежий v1' (никогда не виденный дайджест, версия 1) — настоящий stale после v2.
    stale_unknown = identity.sign_manifest({
        "schema": identity.MANIFEST_SCHEMA, "version": 1, "account_id": "acct-link",
        "manifest_version": 1, "issued_at": t0 + 3, "previous_manifest_hash": None,
        "devices": [identity.create_device_entry("device-0", bytes.fromhex(dev), t0)],
    }, bytes.fromhex(root_seed))
    root_jwk = identity.jwk_from_seed(bytes.fromhex(root_seed))
    r = interop_call("link-verify", {
        "link_module_path": str(LINK_DEVICE_MANIFEST),
        "account_id": "acct-link", "root_public": root_jwk,
        "manifest": v1, "history": [v1, v2],
        "stale_unknown_manifest": stale_unknown,
        "manifest_digest_py": identity.manifest_digest(v1),
    }, tmp)
    checks = []
    checks.append(("LINK: подпись py-манифеста", r["link_signature_ok"]))
    checks.append(("LINK: manifestDigest == py", r["digest_equal"]))
    applied_ok = (len(r["applied"]) == 2
                  and r["applied"][0].get("ok") is True and not r["applied"][0].get("duplicate")
                  and r["applied"][1].get("ok") is True)
    checks.append(("LINK: appendManifest v1,v2", applied_ok))
    checks.append(("LINK: replay → duplicate=true", r["replayResult"].get("duplicate") is True))
    checks.append(("LINK: точный повтор v1 → duplicate (idempotent)",
                   r["staleKnownResult"].get("duplicate") is True))
    checks.append(("LINK: свежий stale v1' → отказ",
                   isinstance(r["staleUnknownError"], str)
                   and "increase" in r["staleUnknownError"]))
    return checks


def main():
    self_only = "--self" in sys.argv
    py = run_python_cases()
    n_cases = len(py["cases"])
    print(f"Python cases: {n_cases} | failures: {py['failures']} | rfc={py['rfc_ok']} sas={py['sas_ok']} qr={py['qr_ok']} ok={py['ok']}")

    if self_only:
        print("GATE 2 (self):", "PASS" if py["ok"] else "FAIL")
        return 0 if py["ok"] else 1

    tmp = Path(tempfile.mkdtemp(prefix="sucp-gate2-"))
    try:
        out = tmp / "verdict-mjs.json"
        node = subprocess.run(["node", str(HERE / "run-identity-conformance.mjs"), str(out)],
                              capture_output=True, text=True)
        print(node.stdout.strip())
        if node.returncode != 0:
            print("Node runner FAILED:", node.stderr.strip()[-1500:])
            print("GATE 2: FAIL")
            return 1
        mjs = json.loads(out.read_text(encoding="utf-8"))

        diffs = []
        for case_id, p in py["cases"].items():
            m = mjs["cases"].get(case_id)
            if m is None:
                diffs.append(case_id + ": нет в node-вердикте")
                continue
            for key in ("decision", "reason", "pass", "got", "expected"):
                if key in p and key in m and p[key] != m[key]:
                    diffs.append(f"{case_id}: {key} py={p[key]!r} mjs={m[key]!r}")
        for case_id in mjs["cases"]:
            if case_id not in py["cases"]:
                diffs.append(case_id + ": нет в py-вердикте")

        print(f"Кросс-сравнение решений: {len(diffs)} расхождений")
        interop = run_interop(tmp)
        for name, ok in interop:
            print(("  OK  " if ok else "  FAIL") + " " + name)
        link_checks = run_link_compat(tmp)
        for name, ok in link_checks:
            print(("  OK  " if ok else "  FAIL") + " " + name)

        all_interop = all(ok for _, ok in interop)
        all_link = all(ok for _, ok in link_checks)
        if diffs or not py["ok"] or not mjs["ok"] or not all_interop or not all_link:
            for d in diffs[:20]:
                print("  -", d)
            print("GATE 2: FAIL")
            return 1
        print(f"GATE 2: PASS — {n_cases} векторов: две реализации согласованы, "
              f"interop py↔mjs {len(interop)}/{len(interop)}, LINK store-compat {len(link_checks)}/{len(link_checks)}")
        return 0
    finally:
        pass


if __name__ == "__main__":
    sys.exit(main())
