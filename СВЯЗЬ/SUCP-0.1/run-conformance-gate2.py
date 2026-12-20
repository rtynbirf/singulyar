"""SUCP Gate 2 — conformance runner (Python-сторона) + оркестратор сравнения двух реализаций.

Запуск:
  python3 run-conformance-gate2.py              # полный прогон: python + node + сравнение + interop
  python3 run-conformance-gate2.py --self       # только python-сторона

Доказательства Gate 2 (числа, не слова):
  1. Две независимые реализации identity-контракта (identity.py, identity.mjs) воспроизводят
     все выведенные значения (account_id, device_id, ключи, отпечатки, SAS, подписи) байт в байт.
  2. Все valid-пакеты принимаются, все отказные — с ИДЕНТИЧНОЙ причиной (10 одиночных +
     stale_manifest и replay как последовательности).
  3. SAS: 30 цифр (96 бит), порядок сторон не влияет, значения совпадают у реализаций.
  4. QR: канонические байты пакета идентичны; порча QR — честный REJECT_MALFORMED_JSON.
  5. Ed25519-пин: подпись проверяется реализациями; python-реализация к тому же сверена
     с webcrypto Node на тех же семенах (детерминизм RFC 8032).
  6. Interop: живые пакеты, сгенерированные одной реализацией, принимает и канонизирует
     другая; SAS совпадает.
"""
import base64
import json
import secrets
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

import hashlib

from identity import (  # noqa: E402
    Account, Device, VerifyState, ed25519_public, ed25519_sign, ed25519_verify,
    fingerprint, qr_payload, sas, unb64url, verify_package, verify_raw_qr,
)

V = json.loads((HERE / "test-vectors-gate2.json").read_text(encoding="utf-8"))
MSG = bytes.fromhex(V["ed25519_pins"][0]["message_hex"])


def seed_of(label: str) -> bytes:
    return hashlib.sha256(("sucp-gate2-vector-" + label).encode()).digest()


def run_python() -> dict:
    verdict = {"implementation": "identity.py (Python)", "cases": {}, "sas": {}, "qr": {},
               "ed25519_pins": [], "derived_checks": [], "diffs": []}
    d = V["derived"]
    account = Account(seed_of("account"))

    def chk(name, mine, theirs):
        verdict["derived_checks"].append({"name": name, "ok": mine == theirs})
        if mine != theirs:
            verdict["diffs"].append(f"derived/{name}: py={mine} vector={theirs}")

    chk("account_id", account.account_id, d["account_id"])
    chk("account_jwk", json.dumps(account.public_jwk, sort_keys=True), json.dumps(d["account_public_jwk"], sort_keys=True))
    seed_labels = {"A": "device-A", "B": "device-B", "A2": "device-A2", "attacker-device": "attacker-device"}
    for key, ref in d["devices"].items():
        dev = Device(seed_of(seed_labels[key]))
        chk(f"{key}.device_id", dev.device_id, ref["device_id"])
        chk(f"{key}.keys", json.dumps(dev.public_keys, sort_keys=True), json.dumps(ref["public_keys"], sort_keys=True))
    dev_a = Device(seed_of("device-A"))
    dev_b = Device(seed_of("device-B"))
    chk("fp_A", fingerprint(account.account_id, dev_a), d["fingerprints"]["A"])
    chk("fp_B", fingerprint(account.account_id, dev_b), d["fingerprints"]["B"])

    for pin in V["ed25519_pins"]:
        sig = unb64url(pin["signature_b64"])
        impl_verify = ed25519_verify(account.public, MSG, sig)
        impl_sign = ed25519_sign(account.seed, MSG) == sig
        verdict["ed25519_pins"].append({"name": pin["name"], "implVerify": impl_verify, "implSignDeterministic": impl_sign})
        if not (impl_verify and impl_sign):
            verdict["diffs"].append(f"ed25519_pin/{pin['name']}: impl mismatch")

    for c in V["valid"]:
        r = verify_package(c["package"], VerifyState())
        ok = r[0] and r[1] == c["expect"]
        verdict["cases"]["valid/" + c["name"]] = {
            "decision": "accept" if r[0] else "reject", "reason": r[1], "expect": c["expect"], "ok": ok}
        if not ok:
            verdict["diffs"].append(f"valid/{c['name']}: got={r}")
    for c in V["refusals"]:
        st = VerifyState()
        if "sequence" in c:
            last = None
            for p in c["sequence"]:
                last = verify_package(p, st)
            r = last
        else:
            r = verify_package(c["package"], st)
        ok = (not r[0]) and r[1] == c["expect"]
        verdict["cases"]["refusal/" + c["name"]] = {
            "decision": "accept" if r[0] else "reject", "reason": r[1], "expect": c["expect"], "ok": ok}
        if not ok:
            verdict["diffs"].append(f"refusal/{c['name']}: got={r} want={c['expect']}")

    for c in V["sas_cases"]:
        got = sas(c["fps"][0], c["fps"][1])
        ok = got == c["expected"]
        verdict["sas"][c["name"]] = {"got": got, "expected": c["expected"], "ok": ok}
        if not ok:
            verdict["diffs"].append(f"sas/{c['name']}: py={got} vector={c['expected']}")
    if sas(V["sas_cases"][0]["fps"][0], V["sas_cases"][0]["fps"][1]) != sas(V["sas_cases"][0]["fps"][1], V["sas_cases"][0]["fps"][0]):
        verdict["diffs"].append("sas/order-independence: FAIL")

    for c in V["qr_cases"]:
        if "raw" in c:
            r = verify_raw_qr(c["raw"], VerifyState())
            ok = (not r[0]) and r[1] == c["expect"]
            verdict["qr"][c["name"]] = {"canonical_hex": None,
                                        "decision": "accept" if r[0] else "reject", "reason": r[1], "ok": ok}
            if not ok:
                verdict["diffs"].append(f"qr/{c['name']}: got={r} want={c['expect']}")
            continue
        mine = qr_payload(json.loads(c["text"]))
        ok_bytes = mine == c["text"]
        r = verify_raw_qr(c["text"], VerifyState())
        verdict["qr"][c["name"]] = {"canonical_hex": mine.encode().hex(),
                                    "decision": "accept" if r[0] else "reject", "reason": r[1],
                                    "ok": ok_bytes and r[0]}
        if not ok_bytes:
            verdict["diffs"].append(f"qr/{c['name']}: canonical bytes differ from vector")

    return verdict


def live_generation() -> dict:
    generated = []
    for i in range(3):
        acc = Account(secrets.token_bytes(32))
        dev = Device(secrets.token_bytes(32))
        dev2 = Device(secrets.token_bytes(32))
        cert = issue_certificate_local(acc, dev, 1)
        man = issue_manifest_local(acc, [(dev.device_id, "active"), (dev2.device_id, "active")], 1)
        pkg = build_package_local(acc, dev, cert, man)
        fp1 = fingerprint(acc.account_id, dev)
        fp2 = fingerprint(acc.account_id, dev2)
        generated.append({"n": i, "qr_canonical": qr_payload(pkg),
                          "sas_pair_fps": [fp1, fp2], "sas": sas(fp1, fp2)})
    return {"generated": generated}


def issue_certificate_local(acc, dev, epoch):
    from identity import issue_certificate
    return issue_certificate(acc, dev, epoch)


def issue_manifest_local(acc, devices, epoch):
    from identity import issue_manifest
    return issue_manifest(acc, devices, epoch)


def build_package_local(acc, dev, cert, man):
    from identity import build_package
    return build_package(acc, dev, cert, man)


def main() -> None:
    with tempfile.TemporaryDirectory(prefix="sucp-gate2-") as td:
        tmp = Path(td)
        interop_py = tmp / "identity-interop-py.json"
        interop_js = tmp / "identity-interop-js.json"
        verdict_js_path = tmp / "verdict-js.json"
        interop_py.write_text(json.dumps(live_generation()), encoding="utf-8")

        verdict_py = run_python()

        self_only = "--self" in sys.argv
        if self_only:
            cmd = None
            verdict_js = None
        else:
            cmd = ["node", str(HERE / "run-conformance-gate2.mjs"),
                   "--vectors", str(HERE / "test-vectors-gate2.json"),
                   "--interop-in", str(interop_py), "--interop-out", str(interop_js),
                   "--out", str(verdict_js_path)]
            js = subprocess.run(cmd, capture_output=True, text=True, timeout=300)
            print(js.stdout.strip())
            if js.returncode != 0:
                print("JS runner FAILED:", js.stderr.strip()[-1500:])
                sys.exit(1)
            verdict_js = json.loads(verdict_js_path.read_text(encoding="utf-8"))

        interop_ok = True
        interop_report = []
        for item in json.loads(interop_py.read_text(encoding="utf-8"))["generated"]:
            r = verify_raw_qr(item["qr_canonical"], VerifyState())
            sas_ok = sas(item["sas_pair_fps"][0], item["sas_pair_fps"][1]) == item["sas"]
            interop_report.append({"from": "py", "accepted_by_py": r[0], "reason": r[1], "sas_ok": sas_ok})
            interop_ok = interop_ok and r[0] and sas_ok
        if not self_only:
            for item in json.loads(interop_js.read_text(encoding="utf-8"))["generated"]:
                r = verify_raw_qr(item["qr_canonical"], VerifyState())
                sas_ok = sas(item["sas_pair_fps"][0], item["sas_pair_fps"][1]) == item["sas"]
                interop_report.append({"from": "js", "accepted_by_py": r[0], "reason": r[1], "sas_ok": sas_ok})
                interop_ok = interop_ok and r[0] and sas_ok

        diffs = list(verdict_py["diffs"])
        if not self_only and verdict_js is not None:
            keys = set(verdict_py["cases"]) | set(verdict_js["cases"])
            for k in sorted(keys):
                p = verdict_py["cases"].get(k)
                j = verdict_js["cases"].get(k)
                if p is None or j is None:
                    diffs.append({"case": k, "problem": "missing side"})
                    continue
                if p["decision"] != j["decision"] or p["reason"] != j["reason"]:
                    diffs.append({"case": k, "py": (p["decision"], p["reason"]), "js": (j["decision"], j["reason"])})
            for name in verdict_py["sas"]:
                if verdict_py["sas"][name]["got"] != verdict_js["sas"].get(name, {}).get("got"):
                    diffs.append({"case": f"sas/{name}", "problem": "sas differs"})
            for name in verdict_py["qr"]:
                if verdict_py["qr"][name]["canonical_hex"] != verdict_js["qr"].get(name, {}).get("canonical_hex"):
                    diffs.append({"case": f"qr/{name}", "problem": "canonical bytes differ"})
            for pin_js in verdict_js.get("ed25519_pins", []):
                if not (pin_js["implVerify"] and pin_js["implSignDeterministic"] and pin_js["webcryptoVerify"]):
                    diffs.append({"case": f"ed25519_pin/{pin_js['name']}", "problem": "js/webcrypto mismatch"})

        cases_total = len(verdict_py["cases"])
        sas_total = len(verdict_py["sas"])
        print("=" * 60)
        print(f"Python cases: {cases_total} | SAS: {sas_total} | derived checks: "
              f"{sum(1 for c in verdict_py['derived_checks'] if c['ok'])}/{len(verdict_py['derived_checks'])} ok")
        if not self_only:
            print(f"JS cases: {len(verdict_js['cases'])} | JS derived diffs: {len(verdict_js['diffs'])}")
            print(f"Ed25519 pin: python impl ok={all(p['implVerify'] and p['implSignDeterministic'] for p in verdict_py['ed25519_pins'])}, "
                  f"js+webcrypto ok={all(p['implVerify'] and p['implSignDeterministic'] and p['webcryptoVerify'] for p in verdict_js['ed25519_pins'])}")
        print(f"Interop (py<->js живые пакеты + SAS): {interop_ok} ({len(interop_report)} направлений)")
        if diffs:
            print(f"РАСХОЖДЕНИЯ: {len(diffs)}:")
            for d_ in diffs[:20]:
                print("  -", d_)
        if diffs or not interop_ok or any(not c["ok"] for c in verdict_py["cases"].values()):
            print("GATE 2: FAIL")
            sys.exit(1)
        print("GATE 2: PASS — identity-контракт согласован между независимыми реализациями байт в байт")


if __name__ == "__main__":
    main()
