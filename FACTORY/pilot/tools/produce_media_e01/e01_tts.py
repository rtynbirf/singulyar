#!/usr/bin/env python3
"""Синтез голосов Э01 (Piper): Поя = irina-medium; Вопросик = dmitri-medium с подъёмом
тона (кот-робот); закадровый = dmitri-medium; детский голос = irina с подъёмом тона.
Текст реплик — дословно из сценария E01-script-g06. Выход: voice/<id>.wav, 44100 моно."""
import os, json, subprocess, sys, wave

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = "/home/z/my-project/scripts/adv001_media"  # голосовые модели
os.makedirs(f"{HERE}/voice/raw", exist_ok=True)

LINES = [
    # id, роль, текст (дословно из сценария)
    ("l02_q", "q",  "Небо было голубое! А стало красное! Почему??"),
    ("l03_p", "p",  "Смотри, Вопросик! Кусочки неба!"),
    ("l04_p", "p",  "Вопросик, ты же боишься луж!"),
    ("l04_q", "q",  "ВОТ! Это почему??"),
    ("l05_p", "p",  "Шары лопаются. А небо остаётся голубым. Почему?"),
    ("l06_q", "q",  "ВОТ! Небо — огромный стакан лимонада!"),
    ("l07_p", "p",  "Может быть! Проверим. У нас есть стакан."),
    ("l08_q", "q",  "Лимонад не работает!"),
    ("l09_p", "p",  "Я знаю, что делать! Капля молока — и вода как воздух!"),
    ("l10_q", "q",  "ВОТ! Закат в стакане!"),
    ("l10_p", "p",  "Смотри! Свет поменял цвет в воде!"),
    ("l11_v", "v",  "Полка Знаний: луч — это радуга волн, и воздух рассеивает синие волны сильнее всех."),
    ("l12_v", "v",  "Синие волны рассеиваются — небо синее!"),
    ("l13_p", "p",  "На закате свет идёт через много воздуха — остаются красные!"),
    ("l13_c", "c",  "Синие волны рассеиваются — небо синее!"),
    ("l14_q", "q",  "Вол-вол-волны улетают в стороны!"),
    ("l14_p", "p",  "А ты сможешь повторить? Попробуй!"),
    ("l15_q", "q",  "Капли? Дождь? Это почему??"),
    ("l15_v", "v",  "А почему идёт дождь? Увидимся!"),
]

def load_voice(onnx):
    try:
        from piper.voice import PiperVoice  # piper-tts 1.2
    except Exception:
        from piper import PiperVoice       # piper-tts 1.3+
    return PiperVoice.load(os.path.join(SRC, onnx), config_path=os.path.join(SRC, onnx + ".json"))

def synth(voice, text, out_wav):
    """Совместимость 1.2/1.3: пишем моно int16 WAV нативной частоты."""
    if hasattr(voice, "synthesize_wav"):
        with wave.open(out_wav, "wb") as w:
            voice.synthesize_wav(text, w)
        return
    if hasattr(voice, "synthesize_stream_raw"):
        sr = getattr(getattr(voice, "config", None), "sample_rate", 22050)
        data = voice.synthesize_stream_raw(text)
        with wave.open(out_wav, "wb") as w:
            w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr)
            w.writeframes(data)
        return
    chunks = []
    for ch in voice.synthesize(text):
        chunks.append(getattr(ch, "audio_int16_bytes", getattr(ch, "audio", None)))
    sr = getattr(getattr(voice, "config", None), "sample_rate", 22050)
    data = b"".join(x for x in chunks if x)
    with wave.open(out_wav, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(sr)
        w.writeframes(data)

def run(cmd):
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        print("FFMPEG FAIL:", " ".join(cmd)[:300]); print(r.stderr[-800:]); sys.exit(1)

def transform(raw, out, role, native_sr):
    """Ролевые трансформы: Вопросик — подъём тона 1.13 (кот-робот),
    детский — 1.22; остальные — ровные, 44100 моно."""
    if role == "q":
        af = f"asetrate={native_sr}*1.13,aresample=44100,atempo=0.93,highpass=f=180"
    elif role == "c":
        af = f"asetrate={native_sr}*1.22,aresample=44100,atempo=0.90,highpass=f=250"
    else:
        af = "aresample=44100"
    run(["ffmpeg", "-y", "-v", "error", "-i", raw, "-af", af, "-ac", "1", "-ar", "44100", out])

def wav_dur(path):
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                        "-of", "csv=p=0", path], capture_output=True, text=True)
    return float(r.stdout.strip())

if __name__ == "__main__":
    irina = load_voice("irina.onnx")
    dmitri = load_voice("dmitri.onnx")
    out_info = {}
    for lid, role, text in LINES:
        raw = f"{HERE}/voice/raw/{lid}_raw.wav"
        out = f"{HERE}/voice/{lid}.wav"
        if os.path.exists(out) and os.environ.get("NOCACHE") != "1":
            out_info[lid] = {"role": role, "dur": round(wav_dur(out), 3)}
            print(f"{lid} ({role}): кэш {out_info[lid]['dur']}s", flush=True)
            continue
        voice = dmitri if role in ("q", "v") else irina
        synth(voice, text, raw)
        with wave.open(raw, "rb") as w:
            native_sr = w.getframerate()
        transform(raw, out, role, native_sr)
        out_info[lid] = {"role": role, "dur": round(wav_dur(out), 3), "text": text}
        print(f"{lid} ({role}): {out_info[lid]['dur']}s «{text[:40]}…»", flush=True)
    json.dump(out_info, open(f"{HERE}/voice/lines_info.json", "w"), ensure_ascii=False, indent=1)
    total = sum(v["dur"] for v in out_info.values())
    print(f"итого {len(out_info)} реплик, {total:.1f}s речи")
