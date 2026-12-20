#!/usr/bin/env python3
"""Экранная графика Э03 (титры и надписи поверх стиллов — в AI-изображениях текста нет):
p01_title — тема-заставка (крючок, 8 с), p05_sign — табличка «ПОЧЕМУ СНЕГ БЕЛЫЙ?»,
p12_formula — формула дня «тысячи граней ловят свет — снег белый», card_final — финальный титр."""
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

def snowflake(d, cx, cy, r, color=(235, 246, 255), width=3):
    """Шести лучей с веточками — глиф снежинки."""
    import math
    for i in range(6):
        a = math.radians(i * 60)
        x2, y2 = cx + r * math.cos(a), cy + r * math.sin(a)
        d.line([(cx, cy), (x2, y2)], fill=color, width=width)
        for frac in (0.55, 0.78):
            bx, by = cx + r * frac * math.cos(a), cy + r * frac * math.sin(a)
            for da in (math.radians(40), math.radians(-40)):
                x3 = bx + r * 0.22 * math.cos(a + da)
                y3 = by + r * 0.22 * math.sin(a + da)
                d.line([(bx, by), (x3, y3)], fill=color, width=max(2, width - 1))
    d.ellipse([cx - 4, cy - 4, cx + 4, cy + 4], fill=color)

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
    d.text((W // 2, 178), "серия Э03 · Почему снег белый?", font=font(30), fill=(255, 226, 170), anchor="mm")
    d.text((W // 2, 224), "наука для детей 4–8 · смотреть вместе со взрослым", font=font(21, False), fill=(232, 210, 190), anchor="mm")
    base.convert("RGB").save(f"{IMG}/p01_title.png")
    print("p01_title.png")

def p05_sign():
    base = Image.open(f"{IMG}/p05.png").convert("RGB").convert("RGBA")
    rounded_panel(base, (770, 560, 1230, 668))
    d = ImageDraw.Draw(base)
    d.text((1000, 596), "ПОЧЕМУ СНЕГ БЕЛЫЙ?", font=font(30), fill=(250, 244, 230), anchor="mm")
    d.text((1000, 638), "вопрос дня · стол Почему", font=font(19, False), fill=(210, 200, 180), anchor="mm")
    base.convert("RGB").save(f"{IMG}/p05_sign.png")
    print("p05_sign.png")

def p12_formula():
    base = Image.open(f"{IMG}/p12.png").convert("RGB").convert("RGBA")
    rounded_panel(base, (230, 578, 1050, 692), fill=(10, 24, 34, 185), outline=(190, 225, 255, 230))
    d = ImageDraw.Draw(base)
    # глиф слева: снежинка + лучи со всех сторон
    snowflake(d, 300, 622, 30, color=(225, 240, 255), width=3)
    import math
    for i in range(8):
        a = math.radians(i * 45 + 12)
        x1 = 300 + 40 * math.cos(a); y1 = 622 + 40 * math.sin(a)
        x2 = 300 + 54 * math.cos(a); y2 = 622 + 54 * math.sin(a)
        d.line([(x1, y1), (x2, y2)], fill=(255, 236, 170), width=3)
    d.text((680, 616), "ГРАНИ ЛОВЯТ СВЕТ", font=font(28), fill=(238, 248, 255), anchor="mm")
    d.text((680, 654), "СНЕГ БЕЛЫЙ", font=font(28), fill=(238, 248, 255), anchor="mm")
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
    # мягкие «снежинки»-декор
    for cx, cy, r in [(180, 140, 24), (1090, 110, 16), (1160, 560, 22), (130, 590, 14)]:
        snowflake(d, cx, cy, r, color=(200, 226, 250, 120), width=2)
    d.text((W // 2, 252), "А  ПОЧЕМУ?", font=font(80), fill=(250, 246, 235), anchor="mm", stroke_width=2, stroke_fill=(40, 24, 12))
    d.text((W // 2, 362), "Следующая серия: почему мяч подпрыгивает?", font=font(32), fill=(255, 226, 170), anchor="mm")
    d.text((W // 2, 478), "тысячи граней ловят свет — снег белый!", font=font(24, False), fill=(190, 214, 234), anchor="mm")
    d.text((W // 2, 550), "GENESIS · серия Э03 · 2026", font=font(21, False), fill=(160, 180, 195), anchor="mm")
    base.convert("RGB").save(f"{IMG}/card_final.png")
    print("card_final.png")

if __name__ == "__main__":
    p01_title(); p05_sign(); p12_formula(); card_final()
