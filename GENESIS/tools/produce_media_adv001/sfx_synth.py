#!/usr/bin/env python3
"""Синтез звука для adv-001-rainbow по полям sound из канонических данных.
Эмбиент-подложка (камерная, любопытная) + SFX каждой сцены + тихое лопание.
Всё производится внутри проекта — лицензионно чистое собственное производство."""
import numpy as np, wave, os

SR = 44100
OUT = os.path.dirname(os.path.abspath(__file__))
rng = np.random.default_rng(20261218)

def save(name, sig, peak=0.5):
    sig = np.asarray(sig, dtype=np.float64)
    m = np.max(np.abs(sig))
    if m > 0: sig = sig * (peak / m)
    pcm = (sig * 32767).astype(np.int16)
    with wave.open(os.path.join(OUT, name), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR)
        w.writeframes(pcm.tobytes())
    print(f"{name}: {len(sig)/SR:.2f} сек, пик {peak}")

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

def lowpass(sig, alpha):
    out = np.zeros_like(sig); acc = 0.0
    for i, v in enumerate(sig):
        acc += alpha * (v - acc); out[i] = acc
    return out

def lowpass_fast(sig, cutoff):
    # Баттерворт-подобный фильтр через FFT (быстрее цикла)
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

# ---------- ЭМБИЕНТ-ПОДЛОЖКА ----------
def bed(total_dur):
    """Камерная тёплая подложка: медленные аккорды, мягкие обертоны, воздух."""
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
    # воздух
    air = bandpass_noise(total_dur, 300, 1200, seed=7) * 0.045
    lfo_air = 0.6 + 0.4 * np.sin(2 * np.pi * 0.05 * t_axis(total_dur) + 1.2)
    bed_sig += air * lfo_air
    return bed_sig

# ---------- SFX СЦЕН (по полям sound из данных) ----------
def sfx_sc1(dur):
    """Лёгкий вдох, мягкий звук воздуха, птицы вдали."""
    n = int(dur * SR); s = np.zeros(n)
    breath = bandpass_noise(1.4, 250, 900, seed=11) * env_adsr(int(1.4 * SR), 0.35, 0.8) * 0.5
    s[:len(breath)] += breath
    r = np.random.default_rng(42)
    tt = 1.5
    while tt < dur - 3:
        f0 = r.uniform(2200, 3400); chirp_dur = r.uniform(0.10, 0.22)
        k = int(chirp_dur * SR); i0 = int(tt * SR)
        if i0 + k < n:
            ph = 2 * np.pi * (f0 * t_axis(chirp_dur) + 900 * t_axis(chirp_dur) ** 2)
            s[i0:i0 + k] += np.sin(ph) * np.hanning(k) * r.uniform(0.05, 0.11)
        tt += r.uniform(2.2, 4.5)
    s += lowpass_fast(bandpass_noise(dur, 100, 500, seed=3), 500) * 0.06
    return s

def sfx_sc2(dur):
    """Тихий музыкальный акцент, без резкого звукового удара."""
    n = int(dur * SR); s = np.zeros(n)
    for i, (f, t0, g) in enumerate([(523.25, 1.0, .30), (659.26, 1.8, .26), (783.99, 2.6, .22), (1046.5, 3.6, .16)]):
        d = 2.2; k = int(d * SR); i0 = int(t0 * SR)
        if i0 + k < n:
            tone = sine(f, d) + 0.3 * sine(2 * f, d) + 0.12 * sine(3 * f, d)
            s[i0:i0 + k] += tone * np.exp(-3.2 * t_axis(d)) * g
    return s

def sfx_sc3(dur):
    """Приглушённый ambient, шёпот воздуха."""
    s = lowpass_fast(bandpass_noise(dur, 200, 1000, seed=21), 800)
    lfo = 0.5 + 0.5 * np.sin(2 * np.pi * 0.09 * t_axis(dur))
    return s * lfo * 0.5 + sine(196, dur) * 0.05 * env_adsr(int(dur * SR), 3, 3)

def sfx_sc4(dur):
    """Два мягких тона, сливаясь, то усиливаются, то затихают (4 Гц биения + медленные всплески)."""
    t = t_axis(dur)
    a = sine(330.0, dur) * (0.5 + 0.5 * np.sin(2 * np.pi * 0.125 * t))
    b = sine(334.0, dur) * (0.5 + 0.5 * np.sin(2 * np.pi * 0.125 * t + 2.2))
    return (a + b) * 0.5

def sfx_sc5(dur):
    """Тихая вариация темы: те же тоны, всё время чуть разные (медленный дрейф)."""
    t = t_axis(dur)
    f1 = 330 + 2.0 * np.sin(2 * np.pi * 0.05 * t)
    f2 = 334 + 2.2 * np.sin(2 * np.pi * 0.043 * t + 1.0)
    ph1 = 2 * np.pi * np.cumsum(f1) / SR; ph2 = 2 * np.pi * np.cumsum(f2) / SR
    return (np.sin(ph1) + np.sin(ph2)) * 0.45 * env_adsr(int(dur * SR), 2, 2)

def sfx_sc6(dur):
    """Городской шорох, мягкий финал темы."""
    murmur = lowpass_fast(bandpass_noise(dur, 80, 350, seed=33), 350)
    am = 0.55 + 0.45 * np.sin(2 * np.pi * 0.21 * t_axis(dur) + 0.7)
    s = murmur * am * 0.4
    for f, t0, g in [(659.26, dur - 6.5, .18), (523.25, dur - 4.6, .15), (392.00, dur - 2.8, .12)]:
        d = 2.6; k = int(d * SR); i0 = int(t0 * SR)
        if 0 <= i0 and i0 + k < int(dur * SR):
            s[i0:i0 + k] += (sine(f, d) + 0.25 * sine(2 * f, d)) * np.exp(-2.6 * t_axis(d)) * g
    return s

def sfx_sc7(dur):
    """Тихий мягкий акцент на лопании (без испуга) + блеск перед ним."""
    n = int(dur * SR); s = np.zeros(n)
    for f, t0, g in [(783.99, dur - 8.0, .10), (987.77, dur - 6.6, .08)]:
        d = 1.8; k = int(d * SR); i0 = int(t0 * SR)
        s[i0:i0 + k] += (sine(f, d) + 0.2 * sine(2 * f, d)) * np.exp(-3.5 * t_axis(d)) * g
    pop_t = dur - 4.0; k = int(0.09 * SR); i0 = int(pop_t * SR)
    tt = t_axis(0.09)
    drop = np.sin(2 * np.pi * (600 - 4200 * tt) * tt)
    s[i0:i0 + k] += drop * np.exp(-60 * tt) * 0.85
    click = bandpass_noise(0.05, 500, 2500, seed=5) * np.hanning(int(0.05 * SR)) * 0.5
    s[i0:i0 + len(click)] += click
    tail = bandpass_noise(1.2, 900, 3000, seed=9)
    s[i0 + k:i0 + k + len(tail)] += tail * np.exp(-5 * t_axis(1.2)) * 0.12
    return s

def sfx_title(dur):
    """Мягкое вступление темы."""
    d = dur; s = np.zeros(int(d * SR))
    for f, g in [(261.63, .2), (329.63, .16), (392.00, .13), (523.25, .1)]:
        s += (sine(f, d) + 0.3 * sine(2 * f, d)) * env_adsr(int(d * SR), 1.2, 1.8) * g
    return s

def sfx_end(dur):
    """Финал: тема уходит вдаль + тёплая последняя нота."""
    t = t_axis(dur)
    s = sine(261.63, dur) * (0.5 + 0.5 * np.sin(2 * np.pi * 0.15 * t)) * 0.16
    for f, t0, g in [(523.25, 0.8, .14), (659.26, 2.0, .11), (783.99, 3.2, .09)]:
        d = 2.4; k = int(d * SR); i0 = int(t0 * SR)
        if i0 + k < int(dur * SR):
            s[i0:i0 + k] += (sine(f, d) + 0.25 * sine(2 * f, d)) * np.exp(-2.8 * t_axis(d)) * g
    return s

if __name__ == "__main__":
    save("bed_full.wav", bed(212), peak=0.30)
    plan = {
        "sfx_sc1": (sfx_sc1, 25), "sfx_sc2": (sfx_sc2, 25), "sfx_sc3": (sfx_sc3, 27),
        "sfx_sc4": (sfx_sc4, 28), "sfx_sc5": (sfx_sc5, 25), "sfx_sc6": (sfx_sc6, 26),
        "sfx_sc7": (sfx_sc7, 29), "sfx_title": (sfx_title, 4.5), "sfx_end": (sfx_end, 8),
    }
    for name, (fn, dur) in plan.items():
        save(f"{name}.wav", fn(dur), peak=0.34)
    print("звук готов")
