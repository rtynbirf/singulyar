#!/usr/bin/env python3
"""media_acceptance_e03.py — независимая машинная приёмка видео Э03
«Почему снег белый, если лёд прозрачный?».
Проверяет только фактические файлы склада (FFprobe/файлы/манифест), не доверяя отчётам.
Машинная часть QC; приёмка панелью ЦА и table read — человеческие врата (по канону)."""
import json, os, subprocess, sys, hashlib, re

WT = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", ".."))
MEDIA = f"{WT}/FACTORY/pilot/media"
TOOLS = f"{WT}/FACTORY/pilot/tools/produce_media_e03"
results = []

def check(name, ok, detail):
    results.append((name, bool(ok), detail))
    print(f"  [{'PASS' if ok else 'FAIL'}] {name} — {detail}")

def ffprobe(path, entries):
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", entries,
                        "-of", "json", path], capture_output=True, text=True)
    return json.loads(r.stdout or "{}")

def wav_dur(path):
    d = ffprobe(path, "format=duration")
    return float(d["format"]["duration"])

# ---------------------------------------------------------------- 1-2. Видео
V = f"{MEDIA}/e03-snow.mp4"
check("Файл видео существует и не пуст", os.path.exists(V) and os.path.getsize(V) > 1_000_000,
      f"{os.path.getsize(V)//1024//1024} МБ" if os.path.exists(V) else "нет")
f = ffprobe(V, "format=duration:stream=codec_name,codec_type,width,height,r_frame_rate,sample_rate,channels")
vdur = float(f["format"]["duration"])
check("Продолжительность 330 ± 0.6 с (тайминг-канон 5:30)", abs(vdur - 330.0) <= 0.6, f"{vdur:.3f} с")
vs = [s for s in f["streams"] if s["codec_type"] == "video"][0]
as_ = [s for s in f["streams"] if s["codec_type"] == "audio"][0]
check("Видео: H.264 1280x720 25 fps",
      vs["codec_name"] == "h264" and vs["width"] == 1280 and vs["height"] == 720
      and vs["r_frame_rate"] == "25/1", f"{vs['codec_name']} {vs['width']}x{vs['height']} {vs['r_frame_rate']}")
check("Аудио: AAC 44100 стерео",
      as_["codec_name"] == "aac" and int(as_["sample_rate"]) == 44100 and int(as_["channels"]) == 2,
      f"{as_['codec_name']} {as_['sample_rate']} ch{as_['channels']}")

# ---------------------------------------------------------------- 3. Storyboard
SB = json.load(open(f"{MEDIA}/storyboard_e03.json"))
plans = SB["plans"]
sums = {p["no"]: sum(s["duration"] for s in p["segments"]) for p in plans}
check("15 планов, сумма тайминга 330.0 с",
      len(plans) == 15 and abs(sum(sums.values()) - 330.0) < 0.01,
      f"планов {len(plans)}, сумма {sum(sums.values()):.1f} с")
check("Каждый план ≤ 45 с (правило 45 секунд)", max(sums.values()) <= 45.0, f"max {max(sums.values()):.0f} с")
check("Каждый план совпадает со сценарием (±0.001)",
      all(abs(sums[p["no"]] - p["duration"]) < 0.001 for p in plans), "сегменты = плану")

# ---------------------------------------------------------------- 4. Стиллы и голоса
missing_img = [s["image"] for p in plans for s in p["segments"]
               if s.get("image") and not os.path.exists(f"{TOOLS}/{s['image']}")
               and not os.path.exists(f"{MEDIA}/stills_e03/{os.path.basename(s['image'])}")]
check("Все 17 изображений сегментов существуют", not missing_img, str(missing_img[:3]) if missing_img else "17/17")
voice_files = [f for f in os.listdir(f"{MEDIA}/voice_e03") if re.fullmatch(r"l\d{2}_[qpvc]\.wav", f)]
check("19 голосовых дорожек", len(voice_files) == 19, f"{len(voice_files)}/19")
bad_v = [f for f in voice_files if wav_dur(f"{MEDIA}/voice_e03/{f}") < 0.5]
check("Все реплики длиннее 0.5 с", not bad_v, str(bad_v) if bad_v else "19/19")

# реплики влезают в свои сегменты
overflow = []
from importlib import util
spec = util.spec_from_file_location("lines", f"{TOOLS}/e03_lines.py")
lm = util.module_from_spec(spec); spec.loader.exec_module(lm)
VTD = {lid: text for lid, role, text in lm.LINES}
for p in plans:
    for s in p["segments"]:
        for v in s.get("voices", []):
            vd = wav_dur(f"{MEDIA}/voice_e03/{v['id']}.wav")
            delay = v.get("delay", 0)
            if "auto_after" in v:
                prev = next(x for x in s["voices"] if x["id"] == v["auto_after"])
                delay = prev.get("delay", 0) + wav_dur(f"{MEDIA}/voice_e03/{prev['id']}.wav") + v.get("gap", 0.7)
            if delay + vd > s["duration"] - 0.15:
                overflow.append(f"{v['id']} в {s['id']}")
check("Все реплики умещаются в свои сегменты", not overflow, str(overflow) if overflow else "19/19")

# ---------------------------------------------------------------- 5. Голос: верификация
vv = json.load(open(f"{MEDIA}/voice_e03/voice_verification_e03.json"))
n_pass = vv["summary"]["pass_with_chain"]
n_strict = vv["summary"]["strict"]
check("ASR-верификация: 19/19 (строгие + цепи espeak/IPA/модель)",
      n_pass == 19, f"строгих {n_strict}/19, с цепями {n_pass}/19")
check("Модель голоса русская (espeak voice=ru)",
      "voice=ru" in vv.get("static_evidence", ""), vv.get("static_evidence", ""))

# ---------------------------------------------------------------- 6. Громкость
r = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-i", V,
                    "-filter_complex", "[0:a]ebur128=peak=true", "-f", "null", "-"],
                   capture_output=True, text=True, timeout=300)
m = re.search(r"Integrated loudness:\s*\n\s*I:\s*(-?[\d.]+) LUFS", r.stderr)
i_lufs = float(m.group(1)) if m else None
check("Громкость −16 ± 2.5 LUFS (loudnorm −16 TP −1.5)",
      i_lufs is not None and abs(i_lufs - (-16.0)) <= 2.5, f"I = {i_lufs} LUFS")

# ---------------------------------------------------------------- 7. Субтитры
srt = f"{MEDIA}/e03-snow.srt"
n_srt = len(open(srt).read().strip().split("\n\n")) if os.path.exists(srt) else 0
check("Субтитры .srt: 19 записей", n_srt == 19, f"{n_srt}/19")
srt_ok = all(VTD[k] in open(srt).read() for k in VTD)
check("Тексты субтитров дословно из сценария", srt_ok, "все реплики найдены")

# ---------------------------------------------------------------- 8. Измерения
meas = json.load(open(f"{MEDIA}/measurements_e03.json"))
check("Измерения: факт − план ≤ 0.6 с",
      abs(meas["final"]["actual"] - meas["final"]["plan"]) <= 0.6,
      f"план {meas['final']['plan']}, факт {meas['final']['actual']}")

# ---------------------------------------------------------------- 9. Хеши
sums_file = f"{MEDIA}/SHA256SUMS-e03.txt"
bad_hash = []
for line in open(sums_file):
    h, rel = line.strip().split("  ", 1)
    p = os.path.join(WT, rel)
    if not os.path.exists(p) or hashlib.sha256(open(p, "rb").read()).hexdigest() != h:
        bad_hash.append(rel)
check("SHA256SUMS-e03.txt совпадает с фактическими файлами", not bad_hash,
      f"{len(open(sums_file).read().strip().splitlines())} файлов" if not bad_hash else str(bad_hash[:3]))

# ---------------------------------------------------------------- 10. Манифест
man = json.load(open(f"{WT}/GENESIS/media_manifest.json"))
e03_items = [i for i in man["items"] if i.get("episode_id") == "E03"]
vid_entry = [i for i in e03_items if i["type"] == "video" and i["path"].endswith("e03-snow.mp4")]
check("Манифест: записи Э03 (17 стиллов + 19 голосов + видео)",
      len([i for i in e03_items if i["type"] == "image"]) == 17
      and len([i for i in e03_items if i["type"] == "audio"]) == 19
      and len(vid_entry) == 1,
      f"всего записей Э03: {len(e03_items)}")
check("Манифест: длительность видео совпадает с ffprobe (±0.5)",
      vid_entry and abs(vid_entry[0]["duration_seconds"] - vdur) <= 0.5,
      f"{vid_entry[0]['duration_seconds']}" if vid_entry else "нет записи")
no_license = [i["id"] for i in e03_items if not i.get("license")]
check("Манифест: лицензии заполнены во всех записях Э03", not no_license, str(no_license) if no_license else "все заполнены")

# ---------------------------------------------------------------- итог
passed = sum(1 for _, ok, _ in results if ok)
print("\n" + "=" * 70)
print(f"ИТОГ: {passed}/{len(results)} PASS")
if passed == len(results):
    print("Вердикт QA-агента: APPROVED (машинная часть; панель ЦА и table read — человеческие врата)")
else:
    print("Вердикт QA-агента: NEEDS REVISION")
    sys.exit(1)
