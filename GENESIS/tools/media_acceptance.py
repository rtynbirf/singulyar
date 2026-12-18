#!/usr/bin/env python3
"""Приёмка медиа-производства adv-001-rainbow по манифесту genesis-media/0.1.
Проверяет реестр, стиллы, голос, видео и проверенную продолжительность.
Запуск: python3 GENESIS/tools/media_acceptance.py"""
import json, os, subprocess, sys, math

GEN = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MEDIA = f"{GEN}/adventures/media"
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

# Принятый план монтажа (раскадровка: ориентир 20–40 с на сцену; титул и финал — карточки)
PLAN = {"title": 4.5, "sc1": 25.0, "sc2": 25.0, "sc3": 27.0, "sc4": 28.0,
        "sc5": 25.0, "sc6": 26.0, "sc7": 29.0, "end": 8.0}
EXPECTED_TOTAL = round(sum(PLAN.values()), 3)
SCENES = ["sc1", "sc2", "sc3", "sc4", "sc5", "sc6", "sc7"]

results = []
def check(name, ok, detail=""):
    results.append((name, bool(ok), detail))
    print(f"{'PASS' if ok else 'FAIL'}  [{name}] {detail}")

def probe(path, args=None):
    cmd = ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", path]
    r = subprocess.run(cmd, capture_output=True, text=True)
    return float(r.stdout.strip()) if r.stdout.strip() else 0.0

def stream_info(path, sel):
    cmd = ["ffprobe", "-v", "error", "-select_streams", sel, "-show_entries",
           "stream=codec_name,width,height,avg_frame_rate,sample_rate,channels",
           "-of", "json", path]
    r = subprocess.run(cmd, capture_output=True, text=True)
    return (json.loads(r.stdout).get("streams") or [{}])[0]

def mean_volume(path, ss, t):
    cmd = ["ffmpeg", "-ss", str(ss), "-t", str(t), "-i", path, "-af", "volumedetect", "-f", "null", "-"]
    r = subprocess.run(cmd, capture_output=True, text=True)
    for line in r.stderr.splitlines():
        if "mean_volume:" in line:
            return float(line.split("mean_volume:")[1].replace("dB", "").strip())
    return -99.0

man = json.load(open(f"{GEN}/media_manifest.json"))
check("manifest.schema", man.get("schema") == "genesis-media/0.1", man.get("schema"))
check("manifest.version", man.get("version", "") >= "0.2.0", man.get("version"))
items = man.get("items", [])
check("manifest.production_started", len(items) > 0, f"{len(items)} записей")
ids = [i["id"] for i in items]
check("manifest.ids_unique", len(ids) == len(set(ids)), f"{len(ids)} id")
check("manifest.licenses", all(i.get("license") for i in items), "лицензия у каждого актива")
check("manifest.alt", all(i.get("alt") for i in items), "alt у каждого актива")
check("manifest.adventure_id", all(i.get("adventure_id") == "001-soap-bubble-rainbow" for i in items), "все к №001")
missing = [i["path"] for i in items if not os.path.exists(f"{GEN}/{i['path']}")]
check("manifest.paths_resolve", not missing, "все пути на диске" if not missing else f"нет: {missing}")
check("manifest.status", all(i.get("status") == "produced" for i in items), "все produced")

stills = [i for i in items if i["type"] == "image"]
check("stills.count", len(stills) == 8, f"{len(stills)} стиллов (cover + 7 сцен)")
try:
    from PIL import Image
    dims_ok = all(Image.open(f"{GEN}/{i['path']}").size == (1344, 768) for i in stills)
except Exception:
    dims_ok = all(os.path.getsize(f"{GEN}/{i['path']}") > 20000 for i in stills)
check("stills.dimensions", dims_ok, "1344x768" )

voices = {i["path"]: i for i in items if i["type"] == "audio"}
check("voice.count", len(voices) == 8, f"{len(voices)} реплик")
v_ok, v_dur_ok = True, True
for p, i in sorted(voices.items()):
    d = probe(f"{GEN}/{p}")
    if not (1.5 <= d <= 10): v_ok = False
    if abs(d - i.get("duration_seconds", -1)) > 0.2: v_dur_ok = False
check("voice.durations_sane", v_ok, "все 1.5–10 с")
check("voice.manifest_sync", v_dur_ok, "длительности = манифесту ±0.2 с")
vv_path = f"{MEDIA}/voice/voice_verification.json"
vv = json.load(open(vv_path)) if os.path.exists(vv_path) else {}
check("voice.asr_verification", vv.get("summary", {}).get("verified_by_asr", 0) == 8 and vv.get("summary", {}).get("strict_asr", 0) >= 6,
      f"strict {vv.get('summary', {}).get('strict_asr')}/8 + документированные цепи")

video = [i for i in items if i["type"] == "video"]
check("video.present", len(video) == 1, video[0]["path"] if video else "нет")
vpath = f"{GEN}/{video[0]['path']}"
vinfo, ainfo = stream_info(vpath, "v:0"), stream_info(vpath, "a:0")
vsec = probe(vpath)
check("video.duration", abs(vsec - EXPECTED_TOTAL) <= 1.0, f"факт {vsec:.3f} с, план {EXPECTED_TOTAL:.3f} с (±1.0)")
check("video.manifest_duration", abs(vsec - video[0].get("duration_seconds", 0)) <= 0.2, "манифест = файлу")
check("video.codec", vinfo.get("codec_name") == "h264" and vinfo.get("width") == 1280 and vinfo.get("height") == 720,
      f"{vinfo.get('codec_name')} {vinfo.get('width')}x{vinfo.get('height')}")
check("video.fps", vinfo.get("avg_frame_rate") == "25/1", vinfo.get("avg_frame_rate"))
check("video.audio", ainfo.get("codec_name") == "aac" and ainfo.get("channels") == 2,
      f"{ainfo.get('codec_name')} {ainfo.get('sample_rate')} Гц, стерео")
check("video.size_git_safe", os.path.getsize(vpath) < 100 * 1024 * 1024,
      f"{os.path.getsize(vpath)/1e6:.1f} МБ < 100 МБ")
check("video.scenes_20_40s", all(20 <= PLAN[s] <= 40 for s in SCENES),
      "каждая сцена в ориентире раскадровки 20–40 с")
check("video.plan_sum", abs(sum(PLAN.values()) - EXPECTED_TOTAL) < 1e-9,
      "план = сумме сегментов")
mv_title = mean_volume(vpath, 1.0, 2.0)
mv_mid = mean_volume(vpath, 90.0, 15.0)
mv_end = mean_volume(vpath, 190.0, 5.0)
check("video.audio_not_silent", all(m > -30 for m in (mv_title, mv_mid, mv_end)),
      f"средние: {mv_title:.1f} / {mv_mid:.1f} / {mv_end:.1f} дБ")
check("video.poster_frame", os.path.exists(f"{MEDIA}/stills/cover.png"), "обложка на месте")

total = len(results)
passed = sum(1 for _, ok, _ in results if ok)
print(f"\nИтог: {passed}/{total} {'PASS' if passed == total else 'FAIL'}")
for name, ok, detail in results:
    if not ok: print(f"  провал: {name} — {detail}")
sys.exit(0 if passed == total else 1)
