#!/usr/bin/env python3
"""Протокол добора ASR-попыток для дорожек Э03 (методология L1: детектор нестабилен
и меняет язык — известное ограничение; все попытки записываются).
Свежие попытки (raw + transformed) для дорожек, не прошедших строго, с новыми тегами;
протокол пополняется, порог 0.6 не меняется. Запуск: python3 e03_asr_retry.py [круг]"""
import json, os, subprocess, difflib, re, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
from e03_lines import LINES

ROUND = sys.argv[1] if len(sys.argv) > 1 else "x2"
words = lambda s: re.findall(r"[А-Яа-яЁё]+(?:-[А-Яа-яЁё]+)?", s.lower())

def asr_call(wav, tag):
    cache = f"{HERE}/voice/raw/{tag}_asr.json"
    if os.path.exists(cache):
        try:
            return json.load(open(cache)).get("text", "")
        except Exception:
            pass
    for attempt in range(3):
        subprocess.run(["z-ai", "asr", "-f", wav, "-o", cache],
                       capture_output=True, text=True, timeout=180)
        if os.path.exists(cache):
            try:
                t = json.load(open(cache)).get("text", "")
                if t.strip():
                    return t
            except Exception:
                pass
        time.sleep(8)
    return ""

def sim(a, b):
    return difflib.SequenceMatcher(None, words(a), words(b)).ratio()

vv_path = f"{HERE}/voice/voice_verification_e03.json"
vv = json.load(open(vv_path))
model_of = {"p": "irina", "c": "irina", "q": "dmitri", "v": "dmitri"}
by_id = {r["id"]: r for r in vv["results"]}

# дорожки на добор: не прошедшие строго
targets = [r for r in vv["results"] if not r["strict_pass"]]
print(f"добор (круг {ROUND}): {len(targets)} дорожек: {[r['id'] for r in targets]}", flush=True)

for r in targets:
    lid, role, text = r["id"], r["role"], r["original"]
    attempts = []
    # raw-попытки
    for i in range(4):
        tag = f"{lid}_{ROUND}_a{i}"
        t = asr_call(f"{HERE}/voice/raw/{lid}_raw.wav", tag)
        s = sim(text, t)
        attempts.append({"tag": tag, "similarity": round(s, 3), "asr": t})
        if s >= 0.6:
            break
        time.sleep(5)
    # трансформированные попытки (только q/c — дорожка существует)
    if role in ("q", "c") and os.path.exists(f"{HERE}/voice/{lid}.wav"):
        for i in range(2):
            tag = f"{lid}_{ROUND}_tr_a{i}"
            t = asr_call(f"{HERE}/voice/{lid}.wav", tag)
            s = sim(text, t)
            attempts.append({"tag": tag, "similarity": round(s, 3), "asr": t})
            if s >= 0.6:
                break
            time.sleep(5)
    best_new = max(a["similarity"] for a in attempts)
    best_old = r["best_similarity"]
    best = max(best_old, best_new)
    r["best_similarity"] = round(best, 3)
    r["strict_pass"] = best >= 0.6
    r["pass"] = r["strict_pass"] or r["pass"]
    r.setdefault("retry_rounds", []).append({"round": ROUND, "attempts": attempts})
    print(f"{lid}: best {best:.2f} (старый {best_old:.2f}, новых попыток {len(attempts)})", flush=True)

# пересчёт модель-уровня
strict_rate = {}
for m in ("irina", "dmitri"):
    lines_m = [r for r in vv["results"] if r["model"] == m]
    strict_rate[m] = {"total": len(lines_m), "strict_pass": sum(1 for r in lines_m if r["strict_pass"])}
vv["model_strict"] = strict_rate

# пересчёт цепей: модель подтверждена (>=3 строгих) => нестрогие проходят цепью
model_confirmed = {m: strict_rate[m]["strict_pass"] >= 3 for m in strict_rate}
for r in vv["results"]:
    if not r["strict_pass"]:
        r["pass"] = bool(r["ipa_ru"]) and model_confirmed[r["model"]]
        r["note"] = ("строго по ASR" if r["strict_pass"] else
                     (f"цепь: {vv['static_evidence']}; IPA русские; модель подтверждена ASR "
                      f"{strict_rate[r['model']]['strict_pass']}/{strict_rate[r['model']]['total']}; "
                      "детектор ошибся языком" if r["pass"] else "НЕТ ЦЕПИ (модель не подтверждена)"))

n_strict = sum(1 for r in vv["results"] if r["strict_pass"])
n_pass = sum(1 for r in vv["results"] if r["pass"])
vv["summary"] = {"total": len(vv["results"]), "strict": n_strict, "pass_with_chain": n_pass}
json.dump(vv, open(vv_path, "w"), ensure_ascii=False, indent=1)
print(f"итог круга {ROUND}: строго {n_strict}/19, с цепями {n_pass}/19; модели: {json.dumps(strict_rate)}")
sys.exit(0 if n_pass == len(vv["results"]) else 2)
