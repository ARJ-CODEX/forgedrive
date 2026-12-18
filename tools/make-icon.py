#!/usr/bin/env python3
"""FORGE Drive icon: glossy black frame, gold drive platter with red partition arc.
Standard icon transparent outside frame, artwork inset ~75%. No white anywhere."""
from PIL import Image, ImageDraw
import math, os
ROOT = os.path.join(os.path.dirname(__file__), "..")
S = 1024

def lerp(a, b, t): return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))

def draw_art(size, full_bleed=False):
    img = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if full_bleed:
        box = (0, 0, size, size); radius = 0
    else:
        m = int(size * 0.125); box = (m, m, size - m, size - m); radius = int(size * 0.17)
    # glossy black vertical gradient inside frame
    grad = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    gd = ImageDraw.Draw(grad)
    for y in range(box[1], box[3]):
        t = (y - box[1]) / max(1, box[3] - box[1])
        c = lerp((52, 52, 62), (8, 8, 12), t)
        gd.line([(box[0], y), (box[2], y)], fill=c + (255,))
    mask = Image.new("L", (size, size), 0)
    ImageDraw.Draw(mask).rounded_rectangle(box, radius=radius, fill=255)
    img.paste(grad, (0, 0), mask)
    d = ImageDraw.Draw(img)
    # gold frame edge
    if not full_bleed:
        d.rounded_rectangle(box, radius=radius, outline=(212, 160, 32, 255), width=max(2, size // 128))
    cx = cy = size // 2
    R = int(size * (0.30 if full_bleed else 0.27))
    # platter: concentric gold rings with partition arcs
    for i, (r_frac, col, w_frac) in enumerate([
        (1.00, (240, 190, 60), 0.055), (0.82, (190, 140, 30), 0.045),
        (0.64, (240, 190, 60), 0.04), (0.46, (150, 105, 22), 0.035)]):
        r = int(R * r_frac); w = max(2, int(size * w_frac))
        d.ellipse([cx - r, cy - r, cx + r, cy + r], outline=col + (255,), width=w)
    # red partition arc segment (outer ring)
    r = R; w = max(3, int(size * 0.075))
    d.arc([cx - r, cy - r, cx + r, cy + r], start=-35, end=95, fill=(225, 30, 40, 255), width=w)
    d.arc([cx - r, cy - r, cx + r, cy + r], start=150, end=205, fill=(255, 215, 90, 255), width=w)
    # read/write arm
    ax, ay = cx + int(R * 0.95), cy - int(R * 0.95)
    d.line([(ax, ay), (cx + int(R * 0.28), cy - int(R * 0.28))],
           fill=(235, 200, 90, 255), width=max(3, int(size * 0.035)))
    pr = max(4, int(size * 0.045))
    d.ellipse([ax - pr, ay - pr, ax + pr, ay + pr], fill=(225, 30, 40, 255),
              outline=(240, 190, 60, 255), width=max(2, size // 256))
    # spindle
    sr = int(R * 0.20)
    d.ellipse([cx - sr, cy - sr, cx + sr, cy + sr], fill=(30, 30, 38, 255),
              outline=(255, 215, 90, 255), width=max(2, int(size * 0.02)))
    hr = max(3, int(R * 0.07))
    d.ellipse([cx - hr, cy - hr, cx + hr, cy + hr], fill=(225, 30, 40, 255))
    # gloss highlight
    gloss = Image.new("RGBA", (size, size), (0, 0, 0, 0))
    ImageDraw.Draw(gloss).ellipse([box[0], box[1] - int(size * 0.28), box[2], box[1] + int(size * 0.30)],
                                  fill=(255, 235, 180, 42))
    gloss.putalpha(Image.composite(gloss.split()[3], Image.new("L", (size, size), 0), mask))
    return Image.alpha_composite(img, gloss)

master = draw_art(S)
master.save(os.path.join(ROOT, "icon-1024.png"))
for name, sz in [("icon-512.png", 512), ("icon-192.png", 192)]:
    master.resize((sz, sz), Image.LANCZOS).save(os.path.join(ROOT, name))
draw_art(512, full_bleed=True).save(os.path.join(ROOT, "icon-maskable-512.png"))
draw_art(180, full_bleed=True).save(os.path.join(ROOT, "apple-touch-icon.png"))
master.resize((48, 48), Image.LANCZOS).save(
    os.path.join(ROOT, "favicon.ico"), sizes=[(16, 16), (32, 32), (48, 48)])
# contact sheet: sizes + masks on dark checker
sheet = Image.new("RGBA", (1200, 520), (24, 24, 30, 255))
sd = ImageDraw.Draw(sheet)
x = 30
for sz in (256, 128, 64, 48, 32):
    ic = master.resize((sz, sz), Image.LANCZOS)
    sheet.paste(ic, (x, 40), ic); sd.text((x, 40 + sz + 8), f"{sz}px", fill=(240, 200, 90, 255)); x += sz + 36
for i, kind in enumerate(("circle", "squircle", "rounded")):
    sz = 200; ic = master.resize((sz, sz), Image.LANCZOS)
    m = Image.new("L", (sz, sz), 0); md = ImageDraw.Draw(m)
    if kind == "circle": md.ellipse([0, 0, sz, sz], fill=255)
    elif kind == "squircle": md.rounded_rectangle([0, 0, sz, sz], radius=70, fill=255)
    else: md.rounded_rectangle([0, 0, sz, sz], radius=44, fill=255)
    bg = Image.new("RGBA", (sz, sz), (60, 60, 72, 255)); bg.paste(ic, (0, 0), ic)
    bg.putalpha(m); px = 30 + i * 240
    sheet.paste(bg, (px, 300), bg); sd.text((px, 508 - 4), kind, fill=(240, 200, 90, 255))
sheet.convert("RGB").save(os.path.join(ROOT, "icon-contact-sheet.png"))
print("icons written")
