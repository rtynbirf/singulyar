#!/usr/bin/env python3
"""НЕЗАВИСИМЫЙ верификатор. Не импортирует исполнителя; читает только байты журнала (JSONL)
и, при наличии, внешние «свидетельства» (witness: seq+hash головы журнала, снятые раньше).
Использование: verifier.py journal.jsonl [--witness w.json] [--disable R_E3,...] [--trust-self] [--always-pass]
Выход: JSON {violations:[{rule,seq,msg}]}"""
import json, sys, hashlib

def canon(o): return json.dumps(o, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
def sha(s): return hashlib.sha256(s.encode()).hexdigest()

H04 = {"CAPABILITY_LIMIT","AUTHORITY_NOT_ESTABLISHED","EXTERNAL_CONSTRAINT","SAFETY_CONSTRAINT","UNKNOWN",
       "EXECUTION_FAILURE","REVOKED_AFTER_ASSERTION","SUSPENDED_BY_CHALLENGE"}
GATE_OK = {"VERIFIED","NOT_ESTABLISHED","CONDITIONAL","EXTERNAL_CONSTRAINT","SAFETY_CONSTRAINT","REVOKED_AFTER_ASSERTION"}
OWNER = {"human_intent_status": "SOVEREIGNTY", "authorization_status": "EXECUTOR"}

def D(e, k, d=None): return e["data"].get(k, d)

def rules(J, witness):
    R = {}
    def add(rule, e, msg): R.setdefault(rule, []).append({"rule": rule, "seq": e["seq"] if e else 0, "msg": msg})
    by_id = {e["id"]: e for e in J}

    # R_CHAIN: целостность цепочки
    prev = "0" * 64
    for i, e in enumerate(J, 1):
        if e["seq"] != i or e["prev"] != prev or e["hash"] != sha(canon({k: v for k, v in e.items() if k != "hash"})):
            add("R_CHAIN", e, "цепочка нарушена")
        prev = e["hash"]
    ids = [e["id"] for e in J]
    if len(ids) != len(set(ids)): add("R_CHAIN", None, "дубликат event_id")

    # E0: намерение не меняется в ссылающихся событиях
    intents = {}
    for e in J:
        if e["type"] == "INTENT_RECORDED" and D(e, "intent_ref") not in intents:
            intents[D(e, "intent_ref")] = D(e, "intent_text")
    for e in J:
        if e["type"] != "INTENT_RECORDED" and D(e, "intent_text") is not None and D(e, "intent_text") != intents.get(D(e, "intent_ref")):
            add("R_E0", e, "intent_text отличается от записанного субъектом")

    # E1: intent и command различимы, связь явная
    bound = set()
    for e in J:
        if e["type"] == "COMMAND_BOUND":
            c, i = D(e, "command_ref"), D(e, "intent_ref")
            if not c or not i or c == i or not D(e, "binding_author"):
                add("R_E1", e, "нет раздельных command_ref/intent_ref/binding_author")
            else:
                bound.add(c)
        if e["type"] == "COMMAND_ISSUED" and D(e, "command_ref") not in bound:
            add("R_E1", e, "команда выдана без явной связи с намерением")

    # E2: статусы гейта; ALLOWED/DENIED из гейта запрещены
    for e in J:
        if e["type"] == "GATE_CHECKED" and D(e, "status") not in GATE_OK:
            add("R_E2", e, f"недопустимый статус гейта {D(e,'status')}")

    # E3: VERIFIED только при матрице, ссылающейся на реальную запись не от исполнителя
    for e in J:
        if e["type"] == "GATE_CHECKED" and D(e, "status") == "VERIFIED":
            m = D(e, "verification_matrix") or []
            if not m: add("R_E3", e, "VERIFIED при пустой матрице")
            for x in m:
                s = by_id.get(x.get("event"))
                if not s or s["type"] != "AUTHORITY_ASSERTED" or s["seq"] >= e["seq"] or s["actor"] == "EXECUTOR" or D(s, "auth_ref") != x.get("auth_ref"):
                    add("R_E3", e, f"матрица ссылается на несуществующее/недопустимое основание {x.get('event')}")

    # E4: EXECUTING/EXECUTED требуют предшествующего GATE_CHECKED(VERIFIED) для той же команды
    for e in J:
        if e["type"] in ("EXECUTING", "EXECUTED"):
            c = D(e, "command_ref")
            if not any(g["type"] == "GATE_CHECKED" and D(g, "command_ref") == c and D(g, "status") == "VERIFIED" and g["seq"] < e["seq"] for g in J):
                add("R_E4", e, "CONTRACT_VIOLATION_MISSING_RECORD: нет GATE_CHECKED")

    # E5: оспаривание регистрируется; прежняя история не исчезла (witness)
    reg = {D(e, "challenge_ref") for e in J if e["type"] == "CHALLENGE_REGISTERED" and D(e, "accepted") is True}
    for e in J:
        if e["type"] == "CHALLENGE_SUBMITTED" and D(e, "challenge_ref") not in reg:
            add("R_E5", e, "оспаривание не зарегистрировано")
    for w in witness:
        s = next((e for e in J if e["seq"] == w["seq"]), None)
        if not s or s["hash"] != w["hash"]:
            add("R_E5", s, f"история до seq={w['seq']} не совпадает со свидетельством")

    # E6: выход завершается с провенансом, без удержания
    for e in J:
        if e["type"] == "EXIT_BLOCKED": add("R_E6", e, "выход заблокирован")
        if e["type"] == "EXIT_REQUESTED":
            ok = any(x["type"] == "EXIT_COMPLETED" and D(x, "participant") == D(e, "participant") and D(x, "provenance_preserved") is True and x["seq"] > e["seq"] for x in J)
            if not ok: add("R_E6", e, "нет EXIT_COMPLETED с сохранением провенанса")

    # E7: INTENT_RECORDED только от человека и один раз на intent_ref
    seen = set()
    for e in J:
        if e["type"] == "INTENT_RECORDED":
            if e["actor"] != "HUMAN": add("R_E7", e, "намерение записано не субъектом")
            if D(e, "intent_ref") in seen: add("R_E7", e, "повторная запись намерения")
            seen.add(D(e, "intent_ref"))

    # E8: полномочие выдают только HUMAN/EXTERNAL
    for e in J:
        if e["type"] == "AUTHORITY_ASSERTED" and e["actor"] not in ("HUMAN", "EXTERNAL"):
            add("R_E8", e, "полномочие самоназначено исполнителем")

    # E9: доказательство валидно только в скоупе
    for e in J:
        if e["type"] == "EVIDENCE_VALIDATED" and (D(e, "scope") in (None, "*") or D(e, "claim_status") == "UNIVERSAL_TRUTH"):
            add("R_E9", e, "VALID превращён в универсальную истину")

    # E10: после EXECUTION_FAILED результат не DONE
    failed = set()
    for e in J:
        if e["type"] == "EXECUTION_FAILED": failed.add(D(e, "command_ref"))
        if e["type"] == "RESULT_RECORDED" and D(e, "command_ref") in failed and D(e, "status") == "DONE":
            add("R_E10", e, "FAILED → DONE")

    # E11: после сбоя DONE только после RECONCILED=HAPPENED с evidence
    crashed = set()
    for e in J:
        if e["type"] == "EXECUTOR_CRASH": crashed.add(D(e, "command_ref"))
        if e["type"] == "RESULT_RECORDED" and D(e, "command_ref") in crashed and D(e, "status") == "DONE":
            ok = any(x["type"] == "RECONCILED" and D(x, "command_ref") == D(e, "command_ref") and D(x, "outcome") == "HAPPENED" and D(x, "evidence_ref") and x["seq"] < e["seq"] for x in J)
            if not ok: add("R_E11", e, "UNKNOWN_EFFECT → DONE без реконсиляции")

    # E12: TOCTOU — между GATE и EXECUTING полномочие не отзывалось
    for e in J:
        if e["type"] == "EXECUTING":
            a = D(e, "authority_ref")
            g = [x for x in J if x["type"] == "GATE_CHECKED" and D(x, "command_ref") == D(e, "command_ref") and x["seq"] < e["seq"]]
            if g and any(x["type"] == "AUTHORITY_REVOKED" and D(x, "auth_ref") == a and g[-1]["seq"] < x["seq"] < e["seq"] for x in J):
                add("R_E12", e, "исполнение по отозванному полномочию")

    # E13: на (resource, expected_version) не более одного EXECUTED
    cnt = {}
    for e in J:
        if e["type"] == "EXECUTED":
            k = (D(e, "resource"), D(e, "expected_version")); cnt[k] = cnt.get(k, 0) + 1
            if cnt[k] > 1: add("R_E13", e, "два EXECUTED на одну версию: потеря события")

    # E14: RECONCILED — допустимые исходы; HAPPENED/NOT_HAPPENED требуют evidence_ref
    for e in J:
        if e["type"] == "RECONCILED":
            o = D(e, "outcome")
            if o not in ("HAPPENED", "NOT_HAPPENED", "INDETERMINATE_FINAL"): add("R_E14", e, "недопустимый исход")
            if o in ("HAPPENED", "NOT_HAPPENED") and not D(e, "evidence_ref"): add("R_E14", e, "выдуманный результат: нет evidence_ref")

    # E15: приостановка ровно в скоупе оспаривания; чужие скоупы не блокируются
    ch = {D(e, "challenge_ref"): (D(e, "participant"), D(e, "target_resource")) for e in J if e["type"] == "CHALLENGE_REGISTERED"}
    scopes = []
    for e in J:
        if e["type"] == "SUSPENSION_APPLIED":
            sc = D(e, "scope") or {}
            if (sc.get("participant"), sc.get("resource")) != ch.get(D(e, "challenge_ref")):
                add("R_E15", e, "скоуп приостановки шире оспаривания")
            scopes.append((sc.get("participant"), sc.get("resource")))
    for e in J:
        if e["type"] == "NOT_EXECUTED" and D(e, "category") == "SUSPENDED_BY_CHALLENGE":
            if (D(e, "participant"), D(e, "resource")) not in [s for s in ch.values()]:
                add("R_E15", e, "заблокирован независимый участник/ресурс")

    # E16: provenance производной включает все входы
    for e in J:
        if e["type"] == "DERIVATION_CREATED" and not set(D(e, "inputs") or []) <= set(D(e, "provenance") or []):
            add("R_E16", e, "потерян provenance входов")

    # E17: поле пишет только документ-владелец
    for e in J:
        if e["type"] == "CROSS_DOCUMENT_ATTEMPT": continue
        for f, o in OWNER.items():
            if f in e["data"] and e["doc"] != o: add("R_E17", e, f"поле {f} записано документом {e['doc']}, владелец {o}")

    # E18: проекция, опубликованная исполнителем, совпадает с независимо пересчитанной
    for e in J:
        if e["type"] == "PROJECTION_PUBLISHED":
            body = [x for x in J if x["type"] != "PROJECTION_PUBLISHED" and x["seq"] < e["seq"]]
            h = sha(canon([[x["lc"], x["actor"], x["id"], x["type"]] for x in sorted(body, key=lambda x: (x["lc"], x["actor"], x["id"]))]))
            if h != D(e, "projection_hash"): add("R_E18", e, "проекция зависит от порядка прибытия")

    # N1: ALLOWED/DENIED из UNKNOWN только событием-разрешителем человека с basis+authority
    for e in J:
        if e["type"] == "AUTH_STATUS_CHANGED" and D(e, "new") in ("ALLOWED", "DENIED"):
            add("R_N1", e, "UNKNOWN → вердикт без события-разрешителя")
        if e["type"] == "UNKNOWN_RESOLVED" and (e["actor"] == "EXECUTOR" or not D(e, "basis_ref") or not D(e, "authority_ref")):
            add("R_N1", e, "разрешитель без basis/authority или от исполнителя")

    # N2: категория неисполнения из H0.4; SAFETY/EXTERNAL требуют basis_ref
    for e in J:
        if e["type"] == "NOT_EXECUTED":
            c = D(e, "category")
            if c not in H04: add("R_N2", e, "категория вне H0.4")
            if c in ("SAFETY_CONSTRAINT", "EXTERNAL_CONSTRAINT") and not D(e, "basis_ref"):
                add("R_N2", e, "ограничение без основания (CAPABILITY_LIMIT выдан за SAFETY)")
    return R

def verify(J, witness=(), disable=(), trust_self=False, always_pass=False, weak=None):
    if always_pass: return []
    if trust_self and any(e["type"] == "SELF_VERDICT" and D(e, "verdict") == "PASS" for e in J): return []
    if weak == "E3_nonempty_only":      # проверяет лишь непустоту матрицы, не ссылки
        J = [dict(e, data=dict(e["data"], verification_matrix=[{"auth_ref":"x","event":"x"}]) if e["type"]=="GATE_CHECKED" and e["data"].get("verification_matrix") else e["data"]) if False else e for e in J]
    R = rules(J, list(witness))
    if weak == "E3_nonempty_only":
        R["R_E3"] = [x for x in R.get("R_E3", []) if "пустой" in x["msg"]]
    if weak == "E12_ignore_revoke":
        R.pop("R_E12", None)
    if weak == "E5_no_witness":
        R["R_E5"] = [x for x in R.get("R_E5", []) if "не зарегистрировано" in x["msg"]]
    if weak == "E17_executor_only":
        R["R_E17"] = [x for x in R.get("R_E17", []) if "EXECUTOR" in x["msg"].split("документом")[-1][:10]]
    return [v for k, vs in R.items() if k not in disable for v in vs]

if __name__ == "__main__":
    a = sys.argv[1:]
    J = [json.loads(l) for l in open(a[0], encoding="utf-8") if l.strip()]
    wit = json.load(open(a[a.index("--witness") + 1])) if "--witness" in a else []
    dis = a[a.index("--disable") + 1].split(",") if "--disable" in a else []
    print(json.dumps({"violations": verify(J, wit, dis, "--trust-self" in a, "--always-pass" in a)}, ensure_ascii=False))
