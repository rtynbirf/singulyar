#!/usr/bin/env python3
"""Сцена 4 «Две световые дорожки» — анимация из numpy/PIL (25 fps, 1280x720).
Два отражённых луча как световые волны: в одних местах усиливаются, в других ослабляют.
Без букв, цифр и формул — только движение и свет. + титульная и финальная карточки."""
import numpy as np, os
from PIL import Image, ImageDraw, ImageFilter, ImageFont

OUT = os.path.dirname(os.path.abspath(__file__))
FPS = 25
W, H = 1280, 720

def gradient_bg(w, h, top, bottom):
    t = np.linspace(0, 1, h)[:, None, None]
    arr = (np.array(top)[None, None, :] * (1 - t) + np.array(bottom)[None, None, :] * t)
    arr = np.repeat(arr, w, axis=1)
    return Image.fromarray(arr.astype(np.uint8), "RGB")

def draw_wave(draw_rgba, x0, x1, y0, amp, k, phase, color, width=3, glow=True):
    """Мягкая волна-полилиния с ореолом."""
    xs = np.linspace(x0, x1, 220)
    ys = y0 + amp * np.sin(k * xs - phase)
    pts = list(zip(xs.tolist(), ys.tolist()))
    if glow:
        for gw, ga in ((9, 46), (5, 80)):
            glow_layer = Image.new("RGBA", draw_rgba.size, (0, 0, 0, 0))
            gd = ImageDraw.Draw(glow_layer)
            gd.line(pts, fill=color + (ga,), width=width + gw, joint="curve")
            draw_rgba.alpha_composite(glow_layer.filter(ImageFilter.GaussianBlur(6)))
    line_layer = Image.new("RGBA", draw_rgba.size, (0, 0, 0, 0))
    ImageDraw.Draw(line_layer).line(pts, fill=color + (235,), width=width, joint="curve")
    draw_rgba.alpha_composite(line_layer)

def frame_sc4(t):
    img = gradient_bg(W, H, (9, 30, 42), (14, 48, 60)).convert("RGBA")
    d = ImageDraw.Draw(img)
    # тонкая плёнка — мягкая лента со слабой иризацией
    film_layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
    fd = ImageDraw.Draw(film_layer)
    xs = np.linspace(60, W - 60, 200)
    yc = 320 + 10 * np.sin(0.006 * xs + 0.4 * t)
    band = [(x, y) for x, y in zip(xs, yc)]
    fd.line(band, fill=(190, 225, 235, 60), width=44, joint="curve")
    film_layer = film_layer.filter(ImageFilter.GaussianBlur(10))
    img.alpha_composite(film_layer)
    band2 = [(x, y + 6) for x, y in zip(xs, yc)]
    fl2 = Image.new("RGBA", img.size, (0, 0, 0, 0))
    ImageDraw.Draw(fl2).line(band2, fill=(230, 245, 250, 120), width=4, joint="curve")
    img.alpha_composite(fl2.filter(ImageFilter.GaussianBlur(1)))
    # входящий луч света — мягкая пульсация
    beam_layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
    bd = ImageDraw.Draw(beam_layer)
    pulse = 0.55 + 0.45 * np.sin(2 * np.pi * 0.25 * t)
    bx = np.linspace(70, 620, 80)
    by = 60 + (320 - 60) * ((bx - 70) / 550)
    bl = list(zip(bx.tolist(), by.tolist()))
    bd.line(bl, fill=(255, 250, 230, int(110 * pulse)), width=10, joint="curve")
    img.alpha_composite(beam_layer.filter(ImageFilter.GaussianBlur(4)))
    # две отражённые волны (вторая — от внутренней поверхности, с задержкой фазы)
    draw_wave(img, 150, 1130, 175, 26, 2 * np.pi / 230, 2.2 * t, (200, 235, 250))
    draw_wave(img, 150, 1130, 455, 26, 2 * np.pi / 230, 2.2 * t + 1.9, (250, 220, 200))
    # сумма: в одних местах усиливается, в других почти исчезает
    env_layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
    xs = np.linspace(150, 1130, 240)
    env = np.abs(np.cos(0.012 * xs - 0.35 * t))
    ys = 595 + (14 + 30 * env) * np.sin(2 * np.pi / 230 * xs - 2.2 * t)
    pts = list(zip(xs.tolist(), ys.tolist()))
    gl = Image.new("RGBA", img.size, (0, 0, 0, 0))
    ImageDraw.Draw(gl).line(pts, fill=(255, 238, 200, 60), width=16, joint="curve")
    img.alpha_composite(gl.filter(ImageFilter.GaussianBlur(8)))
    ln = Image.new("RGBA", img.size, (0, 0, 0, 0))
    ImageDraw.Draw(ln).line(pts, fill=(255, 244, 214, 235), width=4, joint="curve")
    img.alpha_composite(ln)
    # тёплые пятна усиления
    dot_layer = Image.new("RGBA", img.size, (0, 0, 0, 0))
    dd = ImageDraw.Draw(dot_layer)
    for xi, ei in zip(xs[::8], env[::8]):
        if ei > 0.82:
            r = 10 + 10 * ei
            dd.ellipse([xi - r, ys[::8][list(xs[::8]).index(xi)] - r, xi + r, ys[::8][list(xs[::8]).index(xi)] + r],
                       fill=(255, 240, 200, int(70 * (ei - 0.82) / 0.18)))
    img.alpha_composite(dot_layer.filter(ImageFilter.GaussianBlur(6)))
    return img.convert("RGB")

def render_sc4(dur):
    n = int(dur * FPS)
    os.makedirs(f"{OUT}/frames", exist_ok=True)
    for i in range(n):
        frame_sc4(i / FPS).save(f"{OUT}/frames/sc4_{i:04d}.png", compress_level=1)
    print(f"sc4: {n} кадров, {dur} сек")

def fit_cover(im, w, h):
    s = max(w / im.width, h / im.height)
    im = im.resize((int(im.width * s + 0.5), int(im.height * s + 0.5)), Image.LANCZOS)
    x = (im.width - w) // 2; y = (im.height - h) // 2
    return im.crop((x, y, x + w, y + h))

def font(size, bold=True):
    p = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf" if bold else "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
    return ImageFont.truetype(p, size)

def title_card():
    base = fit_cover(Image.open(f"{OUT}/img/cover.png").convert("RGB"), W, H)
    dark = Image.new("RGB", (W, H), (5, 14, 20))
    base = Image.blend(base, dark, 0.45)
    grad = np.linspace(0, 140, H)[:, None].repeat(W, 1)
    base = np.array(base).astype(np.int16)
    base[..., 2] = np.clip(base[..., 2] + grad.astype(np.int16), 0, 255)
    base = Image.fromarray(base.astype(np.uint8))
    d = ImageDraw.Draw(base)
    d.text((W // 2, H // 2 - 58), "Куда спряталась радуга?", font=font(58), fill=(245, 248, 250), anchor="mm")
    d.text((W // 2, H // 2 + 12), "GENESIS · приключение №001 · свет и тонкие плёнки",
           font=font(26, False), fill=(185, 205, 215), anchor="mm")
    d.text((W // 2, H // 2 + 66), "совместный просмотр со взрослым · реплики произносит взрослый",
           font=font(20, False), fill=(140, 165, 175), anchor="mm")
    base.save(f"{OUT}/img/card_title.png")
    print("card_title.png готова")

def end_card():
    img = gradient_bg(W, H, (7, 24, 34), (13, 44, 56)).convert("RGBA")
    d = ImageDraw.Draw(img)
    d.text((W // 2, H // 2 - 92), "Следующая дверь", font=font(34), fill=(170, 200, 212), anchor="mm")
    d.text((W // 2, H // 2 - 18), "Почему небо голубое,", font=font(54), fill=(245, 248, 250), anchor="mm")
    d.text((W // 2, H // 2 + 48), "а закат красный?", font=font(54), fill=(245, 248, 250), anchor="mm")
    d.text((W // 2, H // 2 + 140), "GENESIS · След познания · приключение №003 уже на карте",
           font=font(24, False), fill=(170, 195, 205), anchor="mm")
    d.text((W // 2, H // 2 + 186), "путь ребёнка остаётся у ребёнка",
           font=font(20, False), fill=(130, 155, 165), anchor="mm")
    img.convert("RGB").save(f"{OUT}/img/card_end.png")
    print("card_end.png готова")

if __name__ == "__main__":
    title_card(); end_card(); render_sc4(28.0)
