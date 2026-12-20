#!/usr/bin/env python3
"""Синтез музыки и SFX для Э01 «Почему небо голубое?» (детерминированно, seed 20261220).
По канону библии гл. 8: тема-заставка 8 с (крючок), стингер «ВОТ!» (пл. 7, 10),
луп-арпеджио эксперимента (пл. 8–10), пауза перед ага-моментом, формула-рифф (пл. 12–13),
мягкий аутро-штрих с каплей (пл. 15). Эмбиенты двора/стола/вечера. Всё — собственное
производство проекта, лицензионно чистое."""
import numpy as np, wave, os

SR = 44100
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "sfx")
os.makedirs(OUT, exist_ok=True)
rng = np.random.default_rng(20261220)

def save(name, sig, peak=0.5):
    sig = np.asarray(sig, dtype=np.float64)
    m = np.max(np.abs(sig))
    if m > 0: sig = sig * (peak / m)
    pcm = (sig * 32767).astype(np.int16)
    with wave.open(os.path.join(OUT, name), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
        w.writeframes(pcm.tobytes())
    print(f"{name}: {len(sig)/SR:.2f}s", flush=True)

def t_axis(dur): return np.arange(int(dur * SR)) / SR

def sine(freq, dur, phase=0.0):
    return np.sin(2 * np.pi * freq * t_axis(dur) + phase)

def env_adsr(n, a, r, hold=1.0):
    e = np.ones(n) * hold
    na, nr = int(a * SR), int(r * SR)
    na, nr = min(na, n), min(nr, n)
    e[:na] *= np.linspace(0, 1, na) ** 2
    e[n - nr:] *= np.linspace(1, 0, nr) ** 2
    return e

def lowpass_fast(sig, cutoff):
    S = np.fft.rfft(sig)
    f = np.fft.rfftfreq(len(sig), 1 / SR)
    H = 1 / (1 + (f / max(cutoff, 1)) ** 4)
    return np.fft.irfft(S * H, len(sig))

def bandpass_noise(dur, lo, hi, seed=0):
    r = np.random.default_rng(seed)
    n = r.normal(0, 1, int(dur * SR))
    S = np.fft.rfft(n)
    f = np.fft.rfftfreq(len(n), 1 / SR)
    H = np.exp(-((f - (lo + hi) / 2) / ((hi - lo) / 2 + 1)) ** 2)
    return np.fft.irfft(S * H, len(n))

def pluck(f, dur, g=0.3):
    d = min(dur, 1.6)
    tone = sine(f, d) + 0.35 * sine(2 * f, d) + 0.15 * sine(3 * f, d)
    return tone * np.exp(-4.5 * t_axis(d)) * g

def note_freq(nm):
    """C4=261.63; имена вида C4, D5, G5, A#3."""
    names = {"C":0,"D":2,"E":4,"F":5,"G":7,"A":9,"B":11}
    base = names[nm[0]]; idx = 1
    if nm[1] == "#": base += 1; idx = 2
    octave = int(nm[idx:])
    return 261.63 * 2 ** (base / 12 + (octave - 4))

# ---------- ЭМБИЕНТЫ ----------
def bed(total_dur):
    """Тёплая камерная подложка на весь эпизод (330+ с): медленные аккорды + воздух."""
    chords = [
        [130.81, 164.81, 196.00, 246.94],  # Cmaj7
        [110.00, 130.81, 164.81, 196.00],  # Am7
        [ 87.31, 130.81, 174.61, 220.00],  # Fmaj7
        [ 98.00, 146.83, 196.00, 246.94],  # G6
    ]
    seg = 10.0; xf = 2.5
    n_total = int(total_dur * SR)
    bed_sig = np.zeros(n_total)
    pos = 0.0; ci = 0
    while pos < total_dur:
        dur = min(seg + xf, total_dur - pos)
        n = int(dur * SR); i0 = int(pos * SR)
        chord = chords[ci % len(chords)]; ci += 1
        acc = np.zeros(n)
        for fi, f in enumerate(chord):
            det = 1.0 + 0.0012 * (fi - 1.5)
            tone = sine(f * det, dur) + 0.35 * sine(f * 2 * det, dur) + 0.12 * sine(f * 3 * det, dur)
            lfo = 0.75 + 0.25 * np.sin(2 * np.pi * 0.07 * t_axis(dur) + fi)
            acc += tone * lfo / len(chord)
        acc *= env_adsr(n, xf, xf)
        n_put = min(n, n_total - i0)
        bed_sig[i0:i0 + n_put] += acc[:n_put]
        pos += seg
    air = bandpass_noise(total_dur, 300, 1200, seed=7) * 0.045
    lfo_air = 0.6 + 0.4 * np.sin(2 * np.pi * 0.05 * t_axis(total_dur) + 1.2)
    bed_sig += air * lfo_air
    return bed_sig

def amb_sunset(dur):
    """Закат: тёплый ветер, дальние мягкие тона."""
    s = lowpass_fast(bandpass_noise(dur, 100, 500, seed=13), 500) * (0.5 + 0.5 * np.sin(2 * np.pi * 0.06 * t_axis(dur))) * 0.4
    for f, t0, g in [(196.0, 1.0, .10), (246.94, 3.2, .08), (220.0, 5.4, .07)]:
        d = 2.4; k = int(d * SR); i0 = int(t0 * SR)
        if i0 + k < int(dur * SR):
            s[i0:i0 + k] += (sine(f, d) + 0.25 * sine(2 * f, d)) * np.exp(-2.2 * t_axis(d)) * g
    return s

def birds(dur, seed=42):
    r = np.random.default_rng(seed)
    s = np.zeros(int(dur * SR))
    tt = 1.2
    while tt < dur - 2.5:
        f0 = r.uniform(2200, 3400); cd = r.uniform(0.10, 0.22)
        k = int(cd * SR); i0 = int(tt * SR)
        if i0 + k < len(s):
            ph = 2 * np.pi * (f0 * t_axis(cd) + 900 * t_axis(cd) ** 2)
            s[i0:i0 + k] += np.sin(ph) * np.hanning(k) * r.uniform(0.05, 0.11)
        tt += r.uniform(2.2, 4.5)
    return s

def amb_morning(dur):
    """Утро двора: птицы, светлый воздух."""
    s = birds(dur, seed=42) + birds(dur, seed=99) * 0.6
    s += lowpass_fast(bandpass_noise(dur, 200, 900, seed=3), 800) * 0.10
    return s

def amb_lab(dur):
    """Стол Почему: тихая комната, лёгкое мерцание света."""
    s = lowpass_fast(bandpass_noise(dur, 80, 350, seed=21), 350) * (0.5 + 0.5 * np.sin(2 * np.pi * 0.11 * t_axis(dur) + 0.7)) * 0.30
    s += sine(196.0, dur) * 0.04 * env_adsr(int(dur * SR), 3, 3)
    return s

def amb_evening(dur, seed=55):
    """Вечер двора: мягкий ветер, редкие тихие птицы."""
    s = lowpass_fast(bandpass_noise(dur, 90, 420, seed=seed), 420) * (0.55 + 0.45 * np.sin(2 * np.pi * 0.05 * t_axis(dur) + 1.0)) * 0.35
    s += birds(dur, seed=seed + 3) * 0.35
    return s

def dream_pad(dur):
    """Мечтательная вставка: пастельные колокольчики."""
    n = int(dur * SR); s = np.zeros(n)
    notes = ["E5", "G5", "B5", "A5", "E5", "G5", "C6", "B5"]
    tt = 1.0; ii = 0
    while tt < dur - 2.0:
        f = note_freq(notes[ii % len(notes)]); ii += 1
        k = int(1.5 * SR); i0 = int(tt * SR)
        if i0 + k < n:
            s[i0:i0 + k] += pluck(f, 1.5, 0.16)[:k]
        tt += 1.35
    s += sine(261.63, dur) * 0.05 * env_adsr(n, 2.5, 2.5)
    return s

# ---------- МУЗЫКАЛЬНЫЕ СОБЫТИЯ (канон гл. 8) ----------
def theme(dur=8.0):
    """Тема-заставка 8 с: тёплая мелодия серии."""
    n = int(dur * SR); s = np.zeros(n)
    melody = [("C5", 0.0, 0.9), ("E5", 0.8, 0.8), ("G5", 1.6, 1.2), ("A5", 3.0, 0.8),
              ("G5", 3.9, 0.9), ("E5", 4.9, 0.8), ("C5", 5.8, 1.6), ("G4", 5.8, 2.0)]
    for nm, t0, dd in melody:
        f = note_freq(nm); k = int(dd * SR); i0 = int(t0 * SR)
        if i0 + k <= n:
            tone = sine(f, dd) + 0.4 * sine(2 * f, dd) + 0.12 * sine(3 * f, dd)
            s[i0:i0 + k] += tone * env_adsr(k, 0.08, dd * 0.45) * 0.22
    # тёплая основа
    for f in [130.81, 196.0, 261.63]:
        s += (sine(f, dur) + 0.3 * sine(2 * f, dur)) * env_adsr(n, 1.0, 2.0) * 0.09
    return s

def stinger(dur=1.1):
    """Стингер «ВОТ!»: яркий мягкий удар-аккорд без испуга."""
    n = int(dur * SR); s = np.zeros(n)
    for f, g in [(523.25, .30), (659.26, .24), (783.99, .20), (1046.5, .12)]:
        tone = sine(f, dur) + 0.3 * sine(2 * f, dur)
        e = np.exp(-4.0 * t_axis(dur)) * g
        e[:int(0.01 * SR)] *= np.linspace(0, 1, int(0.01 * SR))
        s += tone * e
    return s

def pose_motif(dur=3.0):
    """Поза-мотив «Я знаю!»: быстрый восходящий арпеджио."""
    n = int(dur * SR); s = np.zeros(n)
    for i, nm in enumerate(["C5", "E5", "G5", "C6"]):
        f = note_freq(nm); t0 = i * 0.18; dd = 1.2
        k = int(dd * SR); i0 = int(t0 * SR)
        if i0 + k <= n: s[i0:i0 + k] += pluck(f, dd, 0.22)[:k]
    return s

def arp_loop(dur=3.0):
    """Луп-арпеджио эксперимента (пл. 8–10): ровные тихие щипки."""
    n = int(dur * SR); s = np.zeros(n)
    seq = ["C4", "E4", "G4", "B4", "C5", "B4", "G4", "E4"]
    step = dur / len(seq)
    for i, nm in enumerate(seq):
        f = note_freq(nm); i0 = int(i * step * SR)
        k = min(int(1.2 * SR), n - i0)
        if k > 0: s[i0:i0 + k] += pluck(f, 1.2, 0.15)[:k]
    return s

def riser(dur=2.2):
    """Пауза перед ага-моментом: мягкое восхождение."""
    t = t_axis(dur)
    f = 220 * 2 ** (t / dur * 1.2)
    ph = 2 * np.pi * np.cumsum(f) / SR
    s = np.sin(ph) * env_adsr(int(dur * SR), dur * 0.5, dur * 0.3) * 0.5
    return lowpass_fast(s, 1200)

def blip(dur=0.4):
    """Перебивка схемы: короткий дружелюбный бип."""
    t = t_axis(dur)
    s = np.sin(2 * np.pi * (880 - 300 * t) * t) * env_adsr(int(dur * SR), 0.01, 0.2)
    return s

def drop(dur=0.8):
    """Капля (молоко/дождь): падающий тон + тихий клик."""
    n = int(dur * SR); s = np.zeros(n)
    tt = t_axis(0.35)
    s[:len(tt)] += np.sin(2 * np.pi * (1400 - 2200 * tt) * tt) * np.exp(-9 * tt) * 0.9
    click = bandpass_noise(0.05, 600, 2600, seed=5) * np.hanning(int(0.05 * SR)) * 0.4
    s[:len(click)] += click
    return s

def pop(dur=1.4):
    """Лопание мыльного шара: мягкое, без испуга (щелчок + 1.2 c тихого хвоста)."""
    n = int(dur * SR); s = np.zeros(n)
    tt = t_axis(0.09)
    s[:len(tt)] += np.sin(2 * np.pi * (600 - 4200 * tt) * tt) * np.exp(-60 * tt) * 0.85
    click = bandpass_noise(0.05, 500, 2500, seed=5) * np.hanning(int(0.05 * SR)) * 0.5
    s[:len(click)] += click
    tail = bandpass_noise(1.2, 900, 3000, seed=9)
    i0 = int(0.09 * SR)
    end = min(i0 + len(tail), n)
    s[i0:end] += tail[:end - i0] * np.exp(-5 * t_axis(1.2))[:end - i0] * 0.12
    return s

def sparks(dur=1.6):
    """Механический дребезг глитча (Ошибка-повтор, пл. 14)."""
    n = int(dur * SR); s = np.zeros(n)
    r = np.random.default_rng(77)
    tt = 0.0
    while tt < dur - 0.1:
        k = int(0.05 * SR); i0 = int(tt * SR)
        if i0 + k < n:
            f = r.uniform(700, 1600)
            s[i0:i0 + k] += sine(f, 0.05) * np.hanning(k) * 0.20
        tt += r.uniform(0.10, 0.16)
    return s

def riff_loop(dur=5.0):
    """Формула-рифф (пл. 12–13): ритмичный дружелюбный мотив."""
    n = int(dur * SR); s = np.zeros(n)
    seq = [("C5", 0.0), ("C5", 0.5), ("E5", 1.0), ("G5", 1.5), ("E5", 2.0), ("G5", 2.5), ("A5", 3.0), ("G5", 3.6), ("E5", 4.2)]
    for nm, t0 in seq:
        f = note_freq(nm); i0 = int(t0 * SR); k = min(int(0.9 * SR), n - i0)
        if k > 0: s[i0:i0 + k] += pluck(f, 0.9, 0.18)[:k]
    s += sine(130.81, dur) * env_adsr(n, 0.5, 1.0) * 0.10
    return s

def outro(dur=6.0):
    """Аутро-штрих с каплей: финальный тёплый аккорд."""
    n = int(dur * SR); s = np.zeros(n)
    for f, t0, g in [(261.63, 0.0, .16), (329.63, 0.1, .13), (392.0, 0.2, .11), (523.25, 0.4, .09)]:
        d = dur - t0 - 0.3; k = int(d * SR); i0 = int(t0 * SR)
        s[i0:i0 + k] += (sine(f, d) + 0.28 * sine(2 * f, d)) * env_adsr(k, 0.15, d * 0.6) * g
    dd = drop(0.8) * 0.7
    i0 = int(1.0 * SR)
    s[i0:i0 + len(dd)] += dd[:n - i0]
    return s

if __name__ == "__main__":
    DURS = {  # длительности сегментов монтажа
        "p01": 8, "p02": 12, "p03": 15, "p04": 20, "p05": 25, "p06": 25, "p07": 25,
        "p08": 20, "p09": 25, "p10": 25, "p11": 20, "p12": 20, "p13a": 20, "p13b": 20,
        "p14": 30, "p15a": 14, "p15b": 6,
    }
    save("bed_full.wav", bed(331), peak=0.30)
    save("theme.wav", theme(8.0), peak=0.40)
    save("stinger.wav", stinger(), peak=0.42)
    save("pose.wav", pose_motif(), peak=0.36)
    save("arp_loop.wav", arp_loop(), peak=0.34)
    save("riser.wav", riser(), peak=0.34)
    save("blip.wav", blip(), peak=0.36)
    save("drop.wav", drop(), peak=0.40)
    save("pop.wav", pop(), peak=0.42)
    save("sparks.wav", sparks(), peak=0.34)
    save("riff_loop.wav", riff_loop(), peak=0.34)
    save("outro.wav", outro(6.0), peak=0.40)
    save("amb_p01.wav", amb_sunset(DURS["p01"]), peak=0.30)
    save("amb_p02.wav", amb_sunset(DURS["p02"]), peak=0.26)
    save("amb_p03.wav", amb_morning(DURS["p03"]), peak=0.30)
    save("amb_p04.wav", amb_morning(DURS["p04"]), peak=0.30)
    save("amb_p05.wav", amb_morning(DURS["p05"]), peak=0.28)
    save("dream_p06.wav", dream_pad(DURS["p06"]), peak=0.30)
    save("amb_p07.wav", amb_lab(DURS["p07"]), peak=0.26)
    save("amb_p08.wav", amb_lab(DURS["p08"]), peak=0.26)
    save("amb_p09.wav", amb_lab(DURS["p09"]), peak=0.26)
    save("amb_p10.wav", amb_lab(DURS["p10"]), peak=0.26)
    save("amb_p11.wav", dream_pad(DURS["p11"]), peak=0.24)
    save("amb_p14.wav", amb_evening(DURS["p14"]), peak=0.26)
    save("amb_p15a.wav", amb_evening(DURS["p15a"], seed=66), peak=0.24)
    print("звук Э01 готов")
