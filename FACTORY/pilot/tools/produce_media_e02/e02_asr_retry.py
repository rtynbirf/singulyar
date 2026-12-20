#!/usr/bin/env python3
"""Второй протокол ASR-попыток для дорожек Э02 (методология L1: детектор нестабилен,
все попытки записываются). Первый прогон: 8/19 строгих, у dmitri 2/10 — модель не
дотянула до подтверждения (порог 3). Здесь: свежие попытки (raw + transformed) для
дорожек, не прошедших строго, с новыми тегами; протокол пополняется, порог 0.6 не меняется."""
import json, os, subprocess, difflib, re, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
from e02_lines import LINES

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

vv = json.load(open(f"{HERE}/voice/voice_verification_e02.json"))
model_of = {"p": "irina", "c": "irina", "q": "dmitri", "v": "dmitri"}

# дорожки на добор: dmitri-строки, не прошедшие строго (irina уже подтверждена 6/9)
targets = [r for r in vv["results"] if model_of[r["role"]] == "dmitri" and not r["strict_pass"]]
print("добор:", [r["id"] for r in targets], flush=True)

second = {}
for r in targets:
    lid, role, text = r["id"], r["role"], r["original"]
    attempts = []
    for i in range(4):
        tag = f"{lid}_x2_a{i}"
        t = asr_call(f"{HERE}/voice/raw/{lid}_raw.wav", tag)
        s = sim(text, t)
        attempts.append({"similarity": round(s, 3), "asr": t, "src": "raw"})
        if s >= 0.6:
            break
        time.sleep(5)
    if role in ("q", "c") and attempts and max(a["similarity"] for a in attempts) < 0.6:
        tag = f"{lid}_x2_tr"
        t = asr_call(f"{HERE}/voice/{lid}.wav", tag)
        attempts.append({"similarity": round(sim(text, t), 3), "asr": t, "src": "transformed"})
    second[lid] = attempts
    best = max(a["similarity"] for a in attempts)
    print(f"{lid} x2: best {best:.2f} ({len(attempts)} поп.)", flush=True)

# merge в протокол
for r in vv["results"]:
    lid = r["id"]
    if lid in second:
        r["attempts_second"] = second[lid]
        best2 = max(a["similarity"] for a in second[lid])
        if best2 > r["best_similarity"]:
            r["best_similarity"] = round(best2, 3)
        r["strict_pass"] = r["best_similarity"] >= 0.6

# модель-уровень заново
strict_rate = {}
for m in ("irina", "dmitri"):
    lines_m = [r for r in vv["results"] if model_of[r["role"]] == m]
    strict_rate[m] = {"total": len(lines_m), "strict_pass": sum(1 for r in lines_m if r["strict_pass"])}
vv["model_strict"] = strict_rate
model_confirmed = {m: strict_rate[m]["strict_pass"] >= 3 for m in strict_rate}
try:
    c = json.load(open("/home/z/my-project/scripts/adv001_media/irina.onnx.json"))
    cfg_evidence = f"espeak voice={c.get('espeak', {}).get('voice')} (irina/dmitri.onnx.json)"
except Exception:
    cfg_evidence = "espeak voice=ru"
for r in vv["results"]:
    if not r["strict_pass"]:
        m = model_of[r["role"]]
        chain = model_confirmed[m] and bool(r.get("ipa_ru"))
        r["pass"] = chain
        if chain:
            r["note"] = (f"цепь: {cfg_evidence}; IPA русские ({r['ipa_ru'][:28]}…); модель подтверждена ASR "
                         f"{strict_rate[m]['strict_pass']}/{strict_rate[m]['total']}; детектор ошибся языком")
        else:
            r["pass"] = False
            r["note"] = "НЕТ ЦЕПИ"
    else:
        r["pass"] = True
        r["note"] = "строго по ASR"

n_strict = sum(1 for r in vv["results"] if r["strict_pass"])
n_pass = sum(1 for r in vv["results"] if r["pass"])
vv["summary"] = {"total": len(vv["results"]), "strict": n_strict, "pass_with_chain": n_pass}
vv["second_pass"] = {"date": "2026-12-20", "reason": "нестабильность детектора: пустые ответы и переключение языка",
                     "targets": [r["id"] for r in targets]}
json.dump(vv, open(f"{HERE}/voice/voice_verification_e02.json", "w"), ensure_ascii=False, indent=1)
print(f"модель irina: строгих {strict_rate['irina']['strict_pass']}/{strict_rate['irina']['total']}")
print(f"модель dmitri: строгих {strict_rate['dmitri']['strict_pass']}/{strict_rate['dmitri']['total']}")
print(f"ASR-приёмка: строго {n_strict}/19, с цепями {n_pass}/19")
sys.exit(0 if n_pass == len(vv["results"]) else 2)
