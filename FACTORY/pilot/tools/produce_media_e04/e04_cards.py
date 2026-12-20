#!/usr/bin/env python3
"""Экранная графика Э04 (титры и надписи поверх стиллов — в AI-изображениях текста нет):
p01_title — тема-заставка (крючок, 8 с), p05_sign — табличка «ПОЧЕМУ МЯЧ ПРЫГАЕТ?»,
p12_formula — формула дня «сжимается и толкает обратно — мяч прыгает», card_final — финальный титр."""
import os
from PIL import Image, ImageDraw, ImageFont, ImageFilter

HERE = os.path.dirname(os.path.abspath(__file__))
IMG = f"{HERE}/img"
W, H = 1280, 720

def font(size, bold=True):
    p = "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf" if bold else "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"
    return ImageFont.truetype(p, size)

def fit_cover(im, w, h):
    s = max(w / im.width, h / im.height)
    im = im.resize((int(im.width * s + 0.5), int(im.height * s + 0.5)), Image.LANCZOS)
    x = (im.width - w) // 2; y = (im.height - h) // 2
    return im.crop((x, y, x + w, y + h))

def rounded_panel(img, box, fill=(12, 22, 30, 170), outline=(255, 226, 150, 220), width=4, radius=26):
    ov = Image.new("RGBA", img.size, (0, 0, 0, 0))
    d = ImageDraw.Draw(ov)
    d.rounded_rectangle(box, radius=radius, fill=fill, outline=outline, width=width)
    img.alpha_composite(ov.filter(ImageFilter.GaussianBlur(0.6)))

def ball_glyph(d, cx, cy, r, color=(235, 90, 70), width=3):
    """Глиф мяча: круг + две дуги-швы + стрелки сжатия/отскока."""
    import math
    d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=color, width=width)
    d.arc([cx - r, cy - r, cx + r, cy + r], start=210, end=330, fill=(250, 240, 220), width=max(2, width - 1))
    d.arc([cx - r, cy - r, cx + r, cy + r], start=30, end=150, fill=(250, 240, 220), width=max(2, width - 1))

def p01_title():
    base = fit_cover(Image.open(f"{IMG}/p01.png").convert("RGB"), W, H).convert("RGBA")
    sh = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    d = ImageDraw.Draw(sh)
    for i in range(H // 2):
        a = int(120 * (1 - i / (H / 2)) ** 1.4)
        d.line([(0, i), (W, i)], fill=(6, 10, 18, a))
    base.alpha_composite(sh)
    d = ImageDraw.Draw(base)
    d.text((W // 2, 92), "А  ПОЧЕМУ?", font=font(76), fill=(250, 246, 235), anchor="mm", stroke_width=2, stroke_fill=(40, 24, 12))
    d.text((W // 2, 178), "серия Э04 · Почему мяч прыгает?", font=font(30), fill=(255, 226, 170), anchor="mm")
    d.text((W // 2, 224), "наука для детей 4–8 · смотреть вместе со взрослым", font=font(21, False), fill=(232, 210, 190), anchor="mm")
    base.convert("RGB").save(f"{IMG}/p01_title.png")
    print("p01_title.png")

def p05_sign():
    base = Image.open(f"{IMG}/p05.png").convert("RGB").convert("RGBA")
    rounded_panel(base, (770, 560, 1230, 668))
    d = ImageDraw.Draw(base)
    d.text((1000, 596), "ПОЧЕМУ МЯЧ ПРЫГАЕТ?", font=font(30), fill=(250, 244, 230), anchor="mm")
    d.text((1000, 638), "вопрос дня · стол Почему", font=font(19, False), fill=(210, 200, 180), anchor="mm")
    base.convert("RGB").save(f"{IMG}/p05_sign.png")
    print("p05_sign.png")

def p12_formula():
    base = Image.open(f"{IMG}/p12.png").convert("RGB").convert("RGBA")
    rounded_panel(base, (230, 578, 1050, 692), fill=(10, 24, 34, 185), outline=(255, 200, 160, 230))
    d = ImageDraw.Draw(base)
    # глиф слева: мяч + стрелка сжатия вниз и стрелка отскока вверх
    ball_glyph(d, 300, 620, 26, color=(240, 110, 85), width=3)
    import math
    ax, ay = 300, 620
    d.line([(ax + 42, ay - 6), (ax + 42, ay + 26)], fill=(255, 210, 140), width=3)  # вниз (сжал)
    d.polygon([(ax + 42, ay + 34), (ax + 36, ay + 24), (ax + 48, ay + 24)], fill=(255, 210, 140))
    d.line([(ax + 62, ay + 26), (ax + 62, ay - 22)], fill=(170, 230, 255), width=3)  # вверх (прыг)
    d.polygon([(ax + 62, ay - 30), (ax + 56, ay - 20), (ax + 68, ay - 20)], fill=(170, 230, 255))
    d.text((680, 616), "СЖИМАЕТСЯ И ТОЛКАЕТ ОБРАТНО", font=font(26), fill=(238, 248, 255), anchor="mm")
    d.text((680, 654), "МЯЧ ПРЫГАЕТ", font=font(28), fill=(238, 248, 255), anchor="mm")
    d.text((680, 680), "формула дня · повторяем вместе", font=font(15, False), fill=(185, 205, 220), anchor="mm")
    base.convert("RGB").save(f"{IMG}/p12_formula.png")
    print("p12_formula.png")

def card_final():
    import numpy as np
    t = np.linspace(0, 1, H)[:, None, None]
    top = np.array([16, 34, 56]); bot = np.array([36, 26, 46])
    arr = (top[None, None, :] * (1 - t) + bot[None, None, :] * t)
    arr = np.repeat(arr, W, axis=1)
    base = Image.fromarray(arr.astype(np.uint8), "RGB").convert("RGBA")
    d = ImageDraw.Draw(base)
    # мягкие «капли»-декор (оттепель)
    for cx, cy, r in [(180, 140, 12), (1090, 110, 8), (1160, 560, 11), (130, 590, 7)]:
        d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=(200, 226, 250, 120), width=2)
    ball_glyph(d, 200, 250, 20, color=(240, 110, 85, 140), width=2)
    ball_glyph(d, 1080, 480, 16, color=(240, 110, 85, 120), width=2)
    d.text((W // 2, 252), "А  ПОЧЕМУ?", font=font(80), fill=(250, 246, 235), anchor="mm", stroke_width=2, stroke_fill=(40, 24, 12))
    d.text((W // 2, 362), "Следующая серия: почему шарик улетает вверх?", font=font(32), fill=(255, 226, 170), anchor="mm")
    d.text((W // 2, 478), "сжимается и толкает обратно — мяч прыгает!", font=font(24, False), fill=(190, 214, 234), anchor="mm")
    d.text((W // 2, 550), "GENESIS · серия Э04 · 2026", font=font(21, False), fill=(160, 180, 195), anchor="mm")
    base.convert("RGB").save(f"{IMG}/card_final.png")
    print("card_final.png")

if __name__ == "__main__":
    p01_title(); p05_sign(); p12_formula(); card_final()
