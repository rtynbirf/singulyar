#!/usr/bin/env python3
"""Монтаж Э01 «Почему небо голубое?» по storyboard.json: 17 сегментов (15 планов),
Ken Burns, многоголосый микс (bed + эмбиент + лупы + события + реплики), фейды через
чёрный 0.7 с, concat demuxer (точная сумма), loudnorm −16 LUFS, MP4 720p25 H.264+AAC,
субтитры .srt. Продолжительность проверяется ffprobe по каждому сегменту и по финалу."""
import subprocess, json, os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
MEDIA = f"{HERE}/clips"
SB = json.load(open(f"{HERE}/storyboard.json"))
os.makedirs(MEDIA, exist_ok=True)

FPS = 25
V = "1280x720"
FADE = 0.7
FINAL_NAME = "e01-blue-sky.mp4"

def run(cmd):
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        print("FFMPEG FAIL:", " ".join(cmd)[:500]); print(r.stderr[-1500:]); sys.exit(1)

def probe(path):
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                        "-of", "csv=p=0", path], capture_output=True, text=True)
    return float(r.stdout.strip())

def wav_dur(path):
    return probe(path)

def zoom_expr(kind, n_frames):
    if kind == "in_center": return "max(1.0,min(1.14,1.0+0.00055*on))", 0
    if kind == "in_slow":   return "max(1.0,min(1.18,1.04+0.00055*on))", 0
    if kind == "in_deep":   return "max(1.0,min(1.24,1.0+0.00085*on))", 0
    if kind == "out":       return "max(1.0,min(1.14,1.14-0.00055*on))", 0
    if kind == "pan":       return "max(1.0,min(1.10,1.04+0.00025*on))", 1
    if kind == "pan2":      return "max(1.0,min(1.10,1.04+0.00025*on))", -1
    raise ValueError(kind)

# ---- собрать плоский список сегментов + смещения реплик ----
segs = []
for plan in SB["plans"]:
    for seg in plan["segments"]:
        seg = dict(seg)
        seg["plan_no"] = plan["no"]
        segs.append(seg)

lines_info = json.load(open(f"{HERE}/voice/lines_info.json"))

def resolve_voices(seg):
    """Возвращает [(wav, delay_sec)] с авторасстановкой auto_after."""
    out = []
    resolved = {}
    for v in seg.get("voices", []):
        wav = f"{HERE}/voice/{v['id']}.wav"
        d = wav_dur(wav)
        if "delay" in v:
            delay = v["delay"]
        else:
            prev = resolved[v["auto_after"]]
            delay = prev[1] + prev[2] + v.get("gap", 0.7)
        resolved[v["id"]] = (v["id"], delay, d)
        if delay + d > seg["duration"] - 0.2:
            delay = max(0.8, seg["duration"] - d - 0.4)
            resolved[v["id"]] = (v["id"], delay, d)
        out.append((wav, delay))
    return out, resolved

# ---- сборка сегментов ----
measured = {}
global_srt = []  # (глобальный старт, dur, текст)
cum = 0.0
LINES_TEXT = {}
for plan in SB["plans"]:
    for seg in plan["segments"]:
        for v in seg.get("voices", []):
            pass
cum = 0.0
from e01_lines import LINES  # текст реплик для субтитров
for lid, role, text in LINES:
    LINES_TEXT[lid] = text

for seg in segs:
    name = seg["id"]; dur = seg["duration"]
    out = f"{MEDIA}/seg_{name}.mp4"
    av = f"{MEDIA}/av_{name}.mp4"
    if not (os.path.exists(av) and os.environ.get("NOCACHE") != "1"):
        n_frames = int(dur * FPS)
        # --- видео ---
        if seg.get("zoom") is None:  # карточка
            run(["ffmpeg", "-y", "-v", "error", "-loop", "1", "-t", str(dur), "-i", f"{HERE}/{seg['image']}",
                 "-vf", f"scale=1280:720,fps={FPS}", "-frames:v", str(n_frames), "-an",
                 "-c:v", "libx264", "-crf", "19", "-preset", "medium", "-pix_fmt", "yuv420p", out])
        else:
            z, pan = zoom_expr(seg["zoom"], n_frames)
            if pan == 1:
                x = f"iw/2-(iw/zoom/2)+({n_frames}/2-on)*0.12"
            elif pan == -1:
                x = f"iw/2-(iw/zoom/2)-({n_frames}/2-on)*0.12"
            else:
                x = "iw/2-(iw/zoom/2)"
            y = "ih/2-(ih/zoom/2)"
            vf = (f"scale=1760:1006:flags=lanczos,crop=1760:990,"
                  f"zoompan=z='{z}':x='{x}':y='{y}':d={n_frames}:s={V}:fps={FPS},format=yuv420p")
            run(["ffmpeg", "-y", "-v", "error", "-i", f"{HERE}/{seg['image']}",
                 "-filter_complex", vf, "-frames:v", str(n_frames), "-an",
                 "-c:v", "libx264", "-crf", "19", "-preset", "medium", out])
        # --- аудио ---
        voices, resolved = resolve_voices(seg)
        bed_len = dur + 0.5
        run(["ffmpeg", "-y", "-v", "error", "-i", f"{HERE}/sfx/bed_full.wav",
             "-ss", str(cum), "-t", str(bed_len), "-ar", "44100", "-ac", "1",
             f"{MEDIA}/bed_{name}.wav"])
        ainputs = ["-i", f"{MEDIA}/bed_{name}.wav"]
        af = ["[0:a]volume=0.40[bed]"]
        parts = ["[bed]"]
        if seg.get("amb"):
            ainputs += ["-i", f"{HERE}/sfx/{seg['amb']}.wav"]
            af.append(f"[{len(parts)}:a]volume=0.50[amb]")
            parts.append("[amb]")
        idx = len(parts)
        if seg.get("bg_loop"):
            ainputs += ["-stream_loop", "-1", "-i", f"{HERE}/sfx/{seg['bg_loop']}.wav"]
            af.append(f"[{idx}:a]volume=0.28,atrim=0:{dur}[loop]")
            parts.append("[loop]"); idx += 1
        for ev in seg.get("sfx_events", []):
            ainputs += ["-i", f"{HERE}/sfx/{ev['sfx']}.wav"]
            ms = int(ev["at"] * 1000)
            af.append(f"[{idx}:a]volume=0.55,adelay={ms}:all=1[ev{idx}]")
            parts.append(f"[ev{idx}]"); idx += 1
        for wav, delay in voices:
            ainputs += ["-i", wav]
            ms = int(delay * 1000)
            af.append(f"[{idx}:a]volume=1.0,adelay={ms}:all=1[v{idx}]")
            parts.append(f"[v{idx}]"); idx += 1
        af.append(f"{''.join(parts)}amix=inputs={len(parts)}:duration=first:normalize=0[mix]")
        af.append("[mix]aformat=sample_rates=44100:channel_layouts=stereo[aout]")
        run(["ffmpeg", "-y", "-v", "error", *ainputs, "-i", out,
             "-filter_complex", ";".join(af),
             "-map", f"{idx}:v", "-map", "[aout]", "-c:v", "copy",
             "-c:a", "aac", "-b:a", "192k", "-t", f"{dur:.3f}", av])
        print(f"seg {name}: план {dur} собран", flush=True)
    got = probe(av)
    measured[name] = {"plan": dur, "actual": round(got, 3), "plan_no": seg["plan_no"]}
    # субтитры
    for v in seg.get("voices", []):
        vd = wav_dur(f"{HERE}/voice/{v['id']}.wav")
        delay = v.get("delay", 0)
        if "auto_after" in v:
            prev = next(x for x in seg["voices"] if x["id"] == v["auto_after"])
            pd = wav_dur(f"{HERE}/voice/{prev['id']}.wav")
            delay = prev.get("delay", 0) + pd + v.get("gap", 0.7)
        global_srt.append((cum + delay, vd, LINES_TEXT[v["id"]]))
    cum += dur

print("сегменты:", json.dumps({k: v["actual"] for k, v in measured.items()}, ensure_ascii=False))

# ---- фейды через чёрный + concat (точная сумма) ----
names = []
for seg in segs:
    av = f"{MEDIA}/av_{seg['id']}.mp4"
    out = f"{MEDIA}/faded_{seg['id']}.mp4"
    dur = seg["duration"]
    if not (os.path.exists(out) and os.environ.get("NOCACHE") != "1"):
        fo = max(0.0, dur - FADE)
        run(["ffmpeg", "-y", "-v", "error", "-i", av,
             "-vf", f"fade=t=in:st=0:d={FADE},fade=t=out:st={fo:.3f}:d={FADE}",
             "-af", f"afade=t=in:st=0:d={FADE},afade=t=out:st={fo:.3f}:d={FADE}",
             "-c:v", "libx264", "-crf", "19", "-preset", "faster", "-pix_fmt", "yuv420p",
             "-c:a", "aac", "-b:a", "192k", out])
    got = probe(out)
    measured[out.split('_')[1]] = {"faded": round(got, 3)}
    names.append(out)
    print(f"faded {seg['id']}: {got:.3f}", flush=True)

with open(f"{MEDIA}/list.txt", "w") as f:
    for p in names:
        f.write(f"file '{p}'\n")
total_plan = sum(s["duration"] for s in segs)
run(["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0",
     "-i", f"{MEDIA}/list.txt", "-c", "copy", f"{MEDIA}/concat.mp4"])
print(f"concat: {probe(f'{MEDIA}/concat.mp4'):.3f} (план {total_plan:.3f})", flush=True)

# ---- финал: loudnorm + faststart (аудио 44100) ----
final = f"{HERE}/{FINAL_NAME}"
run(["ffmpeg", "-y", "-v", "error", "-i", f"{MEDIA}/concat.mp4",
     "-af", "loudnorm=I=-16:TP=-1.5:LRA=11", "-ar", "44100",
     "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", final])
final_d = probe(final)
measured["final"] = {"plan": round(total_plan, 3), "actual": round(final_d, 3)}
measured["total_plan"] = round(total_plan, 3)

# ---- субтитры .srt ----
def ts(sec):
    ms = int(round(sec * 1000))
    h, ms = divmod(ms, 3600000); m, ms = divmod(ms, 60000); s, ms = divmod(ms, 1000)
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"
with open(f"{HERE}/{FINAL_NAME.replace('.mp4', '.srt')}", "w") as f:
    for i, (st, d, text) in enumerate(global_srt, 1):
        f.write(f"{i}\n{ts(st)} --> {ts(min(st + d + 0.4, total_plan))}\n{text}\n\n")

json.dump(measured, open(f"{HERE}/measurements.json", "w"), indent=1, ensure_ascii=False)
print(json.dumps(measured["final"], ensure_ascii=False))
print(f"ФИНАЛ: {final} — {final_d:.3f} c (план {total_plan:.3f})")
