#!/usr/bin/env python3
"""Экранная графика Э02 (титры и надписи поверх стиллов — в AI-изображениях текста нет):
p01_title — тема-заставка (крючок, 8 с), p05_sign — табличка «ПОЧЕМУ ИДЁТ ДОЖДЬ?»,
p12_formula — формула дня «пар поднимается вверх — капли падают вниз», card_final — финальный титр."""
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
    d.text((W // 2, 178), "серия Э02 · Почему идёт дождь?", font=font(30), fill=(255, 226, 170), anchor="mm")
    d.text((W // 2, 224), "наука для детей 4–8 · смотреть вместе со взрослым", font=font(21, False), fill=(232, 210, 190), anchor="mm")
    base.convert("RGB").save(f"{IMG}/p01_title.png")
    print("p01_title.png")

def p05_sign():
    base = Image.open(f"{IMG}/p05.png").convert("RGB").convert("RGBA")
    rounded_panel(base, (770, 560, 1230, 668))
    d = ImageDraw.Draw(base)
    d.text((1000, 596), "ПОЧЕМУ ИДЁТ ДОЖДЬ?", font=font(30), fill=(250, 244, 230), anchor="mm")
    d.text((1000, 638), "вопрос дня · стол Почему", font=font(19, False), fill=(210, 200, 180), anchor="mm")
    base.convert("RGB").save(f"{IMG}/p05_sign.png")
    print("p05_sign.png")

def p12_formula():
    base = Image.open(f"{IMG}/p12.png").convert("RGB").convert("RGBA")
    rounded_panel(base, (230, 578, 1050, 692), fill=(10, 24, 34, 185), outline=(150, 220, 255, 230))
    d = ImageDraw.Draw(base)
    # глиф слева: волнистые стрелки пара вверх + капля вниз
    import numpy as np
    xs = np.linspace(265, 350, 40)
    for dy in (612, 628):
        pts = [(x, dy + 5 * np.sin((x - 265) / 9)) for x in xs]
        d.line(pts, fill=(140, 215, 255), width=3, joint="curve")
    for x in (300, 340):
        d.line([(x, 600), (x - 9, 612)], fill=(140, 215, 255), width=3)
        d.line([(x, 600), (x + 9, 612)], fill=(140, 215, 255), width=3)
    d.ellipse([296, 648, 320, 668], fill=(120, 195, 250))          # капля
    d.polygon([(300, 646), (316, 646), (308, 634)], fill=(120, 195, 250))
    d.line([(308, 652), (308, 674)], fill=(150, 225, 255), width=3)  # вниз
    d.line([(300, 666), (308, 674), (316, 666)], fill=(150, 225, 255), width=3)
    d.text((680, 616), "ПАР ПОДНИМАЕТСЯ ВВЕРХ", font=font(28), fill=(238, 248, 255), anchor="mm")
    d.text((680, 654), "КАПЛИ ПАДАЮТ ВНИЗ", font=font(28), fill=(238, 248, 255), anchor="mm")
    d.text((680, 680), "формула дня · повторяем вместе", font=font(15, False), fill=(185, 205, 220), anchor="mm")
    base.convert("RGB").save(f"{IMG}/p12_formula.png")
    print("p12_formula.png")

def card_final():
    import numpy as np
    t = np.linspace(0, 1, H)[:, None, None]
    top = np.array([18, 40, 62]); bot = np.array([34, 22, 44])
    arr = (top[None, None, :] * (1 - t) + bot[None, None, :] * t)
    arr = np.repeat(arr, W, axis=1)
    base = Image.fromarray(arr.astype(np.uint8), "RGB").convert("RGBA")
    d = ImageDraw.Draw(base)
    # мягкие «капли»-декор
    for cx, cy, r in [(180, 140, 26), (1090, 110, 18), (1160, 560, 24), (130, 590, 16)]:
        d.ellipse([cx - r, cy - r * 1.25, cx + r, cy + r * 1.25], outline=(150, 220, 255, 130), width=3)
    d.text((W // 2, 252), "А  ПОЧЕМУ?", font=font(80), fill=(250, 246, 235), anchor="mm", stroke_width=2, stroke_fill=(40, 24, 12))
    d.text((W // 2, 362), "Следующая серия: почему снег белый,", font=font(32), fill=(255, 226, 170), anchor="mm")
    d.text((W // 2, 406), "если лёд прозрачный?", font=font(32), fill=(255, 226, 170), anchor="mm")
    d.text((W // 2, 478), "пар поднимается вверх — капли падают вниз!", font=font(24, False), fill=(180, 210, 230), anchor="mm")
    d.text((W // 2, 550), "GENESIS · серия Э02 · 2026", font=font(21, False), fill=(160, 180, 195), anchor="mm")
    base.convert("RGB").save(f"{IMG}/card_final.png")
    print("card_final.png")

if __name__ == "__main__":
    p01_title(); p05_sign(); p12_formula(); card_final()
