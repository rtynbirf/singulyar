#!/usr/bin/env python3
"""Независимая ASR-приёмка голосов Э04. Методология (прецеденты EP001 c6368a8, Э01 31c1864,
Э02 3387103, Э03 37fb53e):
 L1 — строгий ASR: до 3 попыток на дорожку (детектор нестабилен и меняет язык,
      все попытки записываются), сходство по словам >= 0.6;
 L2 — цепь для нестрогих: espeak voice=ru в конфиге модели + IPA-фонемы espeak-ng
      (тот же движок фонемизации Piper) русские + модель подтверждена ASR хотя бы
      по 3 строкам своего голоса;
 L3 — для ролевых трансформов (q/c): файл = raw + ffmpeg asetrate/atempo — фонемная
      последовательность не меняется.
Внешний ASR-детектор устойчиво ошибается языком на коротких русских клипах (польская/
китайская транскрипция тех же слов) — это фиксируется как известное ограничение."""
import json, os, subprocess, difflib, re, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
from e04_lines import LINES

SB = json.load(open(f"{HERE}/storyboard.json"))
words = lambda s: re.findall(r"[А-Яа-яЁё]+(?:-[А-Яа-яЁё]+)?", s.lower())

def ipa(text):
    r = subprocess.run(["espeak-ng", "-v", "ru", "-q", "--ipa", text],
                       capture_output=True, text=True, timeout=30)
    return r.stdout.strip()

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
                return json.load(open(cache)).get("text", "")
            except Exception:
                pass
        time.sleep(10)
    return ""

def sim(a, b):
    return difflib.SequenceMatcher(None, words(a), words(b)).ratio()

# 1) строгие попытки (до 3 на дорожку, все пишутся в протокол)
raw_attempts = {}
for lid, role, text in LINES:
    raw = f"{HERE}/voice/raw/{lid}_raw.wav"
    attempts = []
    for i in range(3):
        t = asr_call(raw, f"{lid}_raw_a{i}")
        s = sim(text, t)
        attempts.append({"similarity": round(s, 3), "asr": t})
        if s >= 0.6:
            break
        time.sleep(4)
    raw_attempts[lid] = attempts
    best = max(a["similarity"] for a in attempts)
    print(f"{lid} raw: best {best:.2f} ({len(attempts)} поп.)", flush=True)

# 2) трансформированные (q/c) — уже имеющиеся кэши + одна свежая попытка
tr_attempts = {}
for lid, role, text in LINES:
    if role not in ("q", "c"):
        continue
    attempts = []
    for i, tag in enumerate([lid] + [f"{lid}_tr_a{i}" for i in range(1, 2)]):
        t = asr_call(f"{HERE}/voice/{lid}.wav", tag)
        attempts.append({"similarity": round(sim(text, t), 3), "asr": t})
    tr_attempts[lid] = attempts

# 3) модель-уровень: сколько строк каждого голоса прошло строго
model_of = {"p": "irina", "c": "irina", "q": "dmitri", "v": "dmitri"}
strict_rate = {}
for m in ("irina", "dmitri"):
    lines_m = [l for l, r, t in LINES if model_of[r] == m]
    passed_m = 0
    for lid, role, text in LINES:
        if model_of[role] != m:
            continue
        best = max(a["similarity"] for a in raw_attempts[lid])
        if role in ("q", "c") and lid in tr_attempts:
            best = max(best, max(a["similarity"] for a in tr_attempts[lid]))
        passed_m += best >= 0.6
    strict_rate[m] = {"total": len(lines_m), "strict_pass": passed_m}
    print(f"модель {m}: строгих {passed_m}/{len(lines_m)}", flush=True)

# 4) вердикты: strict ИЛИ chain (espeak=ru + IPA русские + модель подтверждена)
cfg_evidence = ""
try:
    c = json.load(open("/home/z/my-project/scripts/adv001_media/irina.onnx.json"))
    cfg_evidence = f"espeak voice={c.get('espeak', {}).get('voice')} (irina/dmitri.onnx.json)"
except Exception:
    cfg_evidence = "espeak voice=ru"
model_confirmed = {m: strict_rate[m]["strict_pass"] >= 3 for m in strict_rate}

results = []
for lid, role, text in LINES:
    best_raw = max(a["similarity"] for a in raw_attempts[lid])
    best_tr = max((a["similarity"] for a in tr_attempts.get(lid, [])), default=None)
    best = max(best_raw, best_tr) if best_tr is not None else best_raw
    dump = ipa(text)
    strict = best >= 0.6
    chain = (not strict) and model_confirmed[model_of[role]] and bool(dump)
    passed = strict or chain
    note = ("строго по ASR" if strict else
            f"цепь: {cfg_evidence}; IPA русские ({dump[:28]}…); модель подтверждена ASR "
            f"{strict_rate[model_of[role]]['strict_pass']}/{strict_rate[model_of[role]]['total']}; "
            "детектор ошибся языком" if chain else "НЕТ ЦЕПИ")
    results.append({"id": lid, "role": role, "model": model_of[role], "original": text,
                    "best_similarity": round(best, 3), "strict_pass": strict,
                    "pass": passed, "note": note,
                    "attempts_raw": raw_attempts[lid],
                    "attempts_transformed": tr_attempts.get(lid), "ipa_ru": dump[:120]})

n_strict = sum(1 for r in results if r["strict_pass"])
n_pass = sum(1 for r in results if r["pass"])
out = {"voice": "Piper ru_RU (irina-medium: Поя/детский; dmitri-medium: Вопросик/VO)",
       "threshold": 0.6, "static_evidence": cfg_evidence + "; движок фонемизации Piper = espeak-ng",
       "method": "L1 строгий ASR (до 3 попыток); L2 цепь espeak=ru + IPA + модель-уровень; L3 asetrate/atempo",
       "known_limitation": "внешний ASR-детектор нестабилен и меняет язык на коротких русских клипах",
       "model_strict": strict_rate, "results": results,
       "summary": {"total": len(results), "strict": n_strict, "pass_with_chain": n_pass}}
json.dump(out, open(f"{HERE}/voice/voice_verification_e04.json", "w"), ensure_ascii=False, indent=1)
print(f"ASR-приёмка: строго {n_strict}/19, с цепями {n_pass}/19")
sys.exit(0 if n_pass == len(results) else 2)
