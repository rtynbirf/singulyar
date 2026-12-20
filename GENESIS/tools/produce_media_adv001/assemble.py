#!/usr/bin/env python3
"""Монтаж adv-001-rainbow: 9 сегментов (титул + 7 сцен + финал), Ken Burns,
анимация сцены 4 из кадров, кроссфейды 1.0 с, микс голос+SFX+подложка,
loudnorm, MP4 720p 25fps H.264+AAC. После сборки — измерения ffprobe."""
import subprocess, json, os, sys

OUT = os.path.dirname(os.path.abspath(__file__))
MEDIA = f"{OUT}/clips"
GEN = os.environ.get("GEN_DIR", f"{OUT}/../singulyar_wt/GENESIS")
os.makedirs(MEDIA, exist_ok=True)
os.makedirs(f"{GEN}/adventures/media", exist_ok=True)
os.makedirs(f"{GEN}/tools/produce_media_adv001", exist_ok=True)

FPS = 25
V = "1280x720"
XF = 1.0  # кроссфейд, сек

# (имя, длительность, тип видео, картинка/кадры, zoom-вариант, голос, задержка голоса, sfx, bed_start)
PLAN = [
    ("title", 4.5, "card", "img/card_title.png", None, None, 0, "sfx_title.wav", 0.0),
    ("sc1", 25.0, "kb", "img/sc1.png", "in_center", "v_sc1.wav", 1.2, "sfx_sc1.wav", 3.5),
    ("sc2", 25.0, "kb", "img/sc2.png", "in_slow", "v_sc2.wav", 2.0, "sfx_sc2.wav", 27.5),
    ("sc3", 27.0, "kb", "img/sc3.png", "in_deep", "v_sc3.wav", 2.2, "sfx_sc3.wav", 51.5),
    ("sc4", 28.0, "frames", "frames/sc4_%04d.png", None, "v_sc4.wav", 2.0, "sfx_sc4.wav", 77.5),
    ("sc5", 25.0, "kb", "img/sc5.png", "pan", "v_sc5.wav", 2.0, "sfx_sc5.wav", 104.5),
    ("sc6", 26.0, "kb", "img/sc6.png", "in_center", "v_sc6.wav", 2.0, "sfx_sc6.wav", 128.5),
    ("sc7", 29.0, "kb", "img/sc7.png", "out", "v_sc7.wav", 2.0, "sfx_sc7.wav", 153.5),
    ("end", 8.0, "card", "img/card_end.png", None, "v_end.wav", 1.5, "sfx_end.wav", 181.5),
]

def run(cmd):
    r = subprocess.run(cmd, capture_output=True, text=True)
    if r.returncode != 0:
        print("FFMPEG FAIL:", " ".join(cmd)[:400]); print(r.stderr[-1500:]); sys.exit(1)

def probe(path):
    r = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                        "-of", "csv=p=0", path], capture_output=True, text=True)
    return float(r.stdout.strip())

def zoom_expr(kind, n_frames):
    if kind == "in_center":  return "max(1.0,min(1.14,1.0+0.00055*on))", 0
    if kind == "in_slow":    return "max(1.0,min(1.18,1.04+0.00055*on))", 0
    if kind == "in_deep":    return "max(1.0,min(1.24,1.0+0.00085*on))", 0
    if kind == "out":        return "max(1.0,min(1.14,1.14-0.00055*on))", 0
    if kind == "pan":        return "max(1.0,min(1.10,1.04+0.00025*on))", 1
    raise ValueError(kind)

def build_segment(name, dur, vtype, src, zkind, voice, vdelay, sfx, bed_start):
    out = f"{MEDIA}/seg_{name}.mp4"
    av = f"{MEDIA}/av_{name}.mp4"
    if os.path.exists(av) and os.environ.get("NOCACHE") != "1":
        print(f"seg {name}: кэш, {probe(out):.3f} сек", flush=True)
        return probe(out)
    n_frames = int(dur * FPS)
    # --- видео ---
    if vtype == "frames":
        vf = f"-framerate {FPS} -i {OUT}/{src} -frames:v {n_frames}"
        vfilter = []
        vcmd = ["ffmpeg", "-y", "-v", "error", *vf.split(), "-an",
                "-c:v", "libx264", "-crf", "19", "-preset", "medium", "-pix_fmt", "yuv420p", out]
        run(vcmd)
    else:
        img = f"{OUT}/{src}"
        if vtype == "card":
            vcmd = ["ffmpeg", "-y", "-v", "error", "-loop", "1", "-t", str(dur), "-i", img,
                    "-vf", f"scale={V.replace('x', ':')},fps={FPS}", "-frames:v", str(n_frames),
                    "-an", "-c:v", "libx264", "-crf", "19", "-preset", "medium", "-pix_fmt", "yuv420p", out]
            run(vcmd)
        else:
            z, pan = zoom_expr(zkind, n_frames)
            if pan:
                x = f"iw/2-(iw/zoom/2)+({n_frames}/2-on)*0.12"
            else:
                x = "iw/2-(iw/zoom/2)"
            y = "ih/2-(ih/zoom/2)"
            vf = (f"scale=1760:1006:flags=lanczos,crop=1760:990,"
                  f"zoompan=z='{z}':x='{x}':y='{y}':d={n_frames}:s={V}:fps={FPS},"
                  f"format=yuv420p")
            vcmd = ["ffmpeg", "-y", "-v", "error", "-i", img, "-filter_complex", vf,
                    "-frames:v", str(n_frames), "-an",
                    "-c:v", "libx264", "-crf", "19", "-preset", "medium", out]
            run(vcmd)
    # --- аудио: голос + sfx + кусок непрерывной подложки ---
    bed_len = dur + 0.5
    run(["ffmpeg", "-y", "-v", "error", "-i", f"{OUT}/sfx/bed_full.wav",
         "-ss", str(bed_start), "-t", str(bed_len),
         "-ar", "44100", "-ac", "1", f"{MEDIA}/bed_slice.wav"])
    ainputs = ["-i", f"{MEDIA}/bed_slice.wav", "-i", f"{OUT}/sfx/{sfx}"]
    afilters = ["[0:a]volume=0.42[bed]", "[1:a]volume=0.55[sfx]"]
    if voice:
        ainputs += ["-i", f"{OUT}/voice/{voice}"]
        ms = int(vdelay * 1000)
        afilters.append(f"[2:a]volume=1.0,adelay={ms}|{ms}[voice]")
        mixing = f"[bed][sfx][voice]amix=inputs=3:duration=first:normalize=0[mix]"
    else:
        mixing = f"[bed][sfx]amix=inputs=2:duration=first:normalize=0[mix]"
    afilters.append(mixing)
    afilters.append("[mix]aformat=sample_rates=44100:channel_layouts=stereo[aout]")
    vidx = 3 if voice else 2
    run(["ffmpeg", "-y", "-v", "error", *ainputs, "-i", out,
         "-filter_complex", ";".join(afilters),
         "-map", f"{vidx}:v", "-map", "[aout]", "-c:v", "copy",
         "-c:a", "aac", "-b:a", "192k", "-shortest",
         f"{MEDIA}/av_{name}.mp4"])
    return probe(out)

def faded_segments():
    """Фейд через чёрный на границах каждого сегмента (спокойный переход),
    затем concat demuxer без перекодирования. Итог = точная сумма длительностей."""
    names = []
    for name, dur, *_ in PLAN:
        av = f"{MEDIA}/av_{name}.mp4"
        out = f"{MEDIA}/faded_{name}.mp4"
        if os.path.exists(out) and os.environ.get("NOCACHE") != "1":
            print(f"faded {name}: кэш", flush=True)
            names.append(out); continue
        fade_out_st = max(0.0, dur - 0.7)
        vf = f"fade=t=in:st=0:d=0.7,fade=t=out:st={fade_out_st:.3f}:d=0.7"
        af = f"afade=t=in:st=0:d=0.7,afade=t=out:st={fade_out_st:.3f}:d=0.7"
        run(["ffmpeg", "-y", "-v", "error", "-i", av,
             "-vf", vf, "-af", af,
             "-c:v", "libx264", "-crf", "19", "-preset", "faster", "-pix_fmt", "yuv420p",
             "-c:a", "aac", "-b:a", "192k", out])
        print(f"faded {name}: {probe(out):.3f} сек", flush=True)
        names.append(out)
    with open(f"{MEDIA}/list.txt", "w") as f:
        for p in names:
            f.write(f"file '{p}'\n")
    total = sum(p[1] for p in PLAN)
    run(["ffmpeg", "-y", "-v", "error", "-f", "concat", "-safe", "0",
         "-i", f"{MEDIA}/list.txt", "-c", "copy", f"{MEDIA}/concat.mp4"])
    got = probe(f"{MEDIA}/concat.mp4")
    print(f"concat готов: {got:.3f} сек (план {total:.3f})", flush=True)

def final_only():
    total_plan = sum(p[1] for p in PLAN)
    final = f"{GEN}/adventures/media/adv-001-rainbow.mp4"
    if os.path.exists(final):
        os.remove(final)
    run(["ffmpeg", "-y", "-v", "error", "-i", f"{MEDIA}/concat.mp4",
         "-map", "0:v", "-map", "0:a",
         "-af", "loudnorm=I=-16:TP=-1.5:LRA=11",
         "-c:v", "copy", "-c:a", "aac", "-b:a", "192k",
         "-movflags", "+faststart", final])
    meas = {"final": {"plan": round(total_plan, 3), "actual": round(probe(final), 3)},
            "total_plan": round(total_plan, 3)}
    json.dump(meas, open(f"{OUT}/measurements_final.json", "w"), indent=1, ensure_ascii=False)
    print(json.dumps(meas, indent=1, ensure_ascii=False), flush=True)

def main():
    argv = sys.argv[1:]
    if argv and argv[0] == "faded":
        faded_segments()
        return
    if argv and argv[0] == "concat":
        concat_only()
        return
    if argv and argv[0] == "final":
        final_only()
        return
    if argv and argv[0] == "seg":
        only = set(argv[1:])
        todo = [p for p in PLAN if p[0] in only]
    else:
        todo = PLAN
    measured = {}
    for name, dur, vtype, src, zkind, voice, vdelay, sfx, bed_start in todo:
        got = build_segment(name, dur, vtype, src, zkind, voice, vdelay, sfx, bed_start)
        measured[name] = {"plan": dur, "actual": round(got, 3)}
        print(f"seg {name}: план {dur} факт {got:.3f}", flush=True)
    if argv and argv[0] == "seg":
        return

    # --- конкатенация с кроссфейдами (видео xfade, аудио acrossfade) ---
    n = len(PLAN)
    inputs = []
    for name, *_ in PLAN:
        inputs += ["-i", f"{MEDIA}/av_{name}.mp4"]
    chains, vcur, acur, cum = [], "0:v", "0:a", 0.0
    for i in range(1, n):
        cum += PLAN[i - 1][1] - XF  # видимое время после предыдущего слияния
        off = cum
        vlabel, alabel = f"v{i}", f"a{i}"
        chains.append(f"[{vcur}][{i}:v]xfade=transition=fade:duration={XF}:offset={off:.3f}[{vlabel}]")
        chains.append(f"[{acur}][{i}:a]acrossfade=d={XF}:c1=tri:c2=tri[{alabel}]")
        vcur, acur = vlabel, alabel
    graph = ";".join(chains)
    total_plan = sum(p[1] for p in PLAN) - XF * (n - 1)
    concat_out = f"{MEDIA}/concat.mp4"
    run(["ffmpeg", "-y", "-v", "error", *inputs,
         "-filter_complex", graph, "-map", f"[{vcur}]", "-map", f"[{acur}]",
         "-c:v", "libx264", "-crf", "20", "-preset", "medium", "-pix_fmt", "yuv420p",
         "-c:a", "aac", "-b:a", "192k", "-t", f"{total_plan:.3f}", concat_out])
    # --- финальная нормализация громкости + faststart ---
    final = f"{GEN}/adventures/media/adv-001-rainbow.mp4"
    run(["ffmpeg", "-y", "-v", "error", "-i", concat_out,
         "-af", "loudnorm=I=-16:TP=-1.5:LRA=11",
         "-c:v", "libx264", "-crf", "20", "-preset", "medium", "-pix_fmt", "yuv420p",
         "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", final])
    measured["final"] = {"plan": round(total_plan, 3), "actual": round(probe(final), 3)}
    measured["total_plan"] = round(total_plan, 3)
    json.dump(measured, open(f"{OUT}/measurements.json", "w"), indent=1, ensure_ascii=False)
    print(json.dumps(measured, indent=1, ensure_ascii=False))

if __name__ == "__main__":
    main()
