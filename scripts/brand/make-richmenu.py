"""
LINE のリッチメニューの画像を作る（Rakumy の色。2026-10-26）。

  python3 scripts/brand/make-richmenu.py

assets/line/richmenu-2.png（経費を申請・交通費）と richmenu-2-performance.png（経費を申請・実績を登録）を作り直す。
作った画像を LINE に載せ直すのは構築ツール（npm run setup:line-menu）で、利用者が行う。

色はロゴから: 地は紺（上の帯と同じ）、札は白、絵と下線はロゴの青〜シアン〜ミント。
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[2]
FB = str(ROOT / 'assets/fonts/NotoSansJP-Bold.ttf')
FR = str(ROOT / 'assets/fonts/NotoSansJP-Regular.ttf')
W, H = 2500, 843
NAVY, NAVY2 = (7, 13, 43), (14, 26, 77)
BRAND, CYAN, MINT = (21, 70, 240), (0, 174, 240), (56, 230, 196)
INK, MUTED, TINT = (11, 21, 51), (86, 98, 126), (237, 242, 255)
S = 2  # 2 倍で描いて縮める（線をなめらかにする）


def lerp(a, b, t):
    return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(3))


def gradient_bar(w, h):
    bar = Image.new('RGB', (w, h))
    px = bar.load()
    for x in range(w):
        t = x / max(1, w - 1)
        c = lerp(BRAND, CYAN, t / 0.55) if t < 0.55 else lerp(CYAN, MINT, (t - 0.55) / 0.45)
        for y in range(h):
            px[x, y] = c
    return bar


def background():
    bg = Image.new('RGB', (W * S, H * S))
    px = bg.load()
    for y in range(H * S):
        c = lerp(NAVY2, NAVY, y / (H * S))
        for x in range(W * S):
            px[x, y] = c
    glow = Image.new('RGBA', (W * S, H * S), (0, 0, 0, 0))
    g = ImageDraw.Draw(glow)
    g.ellipse([-400 * S, -500 * S, 1300 * S, 600 * S], fill=(*BRAND, 110))
    g.ellipse([1700 * S, 300 * S, 3000 * S, 1300 * S], fill=(*CYAN, 60))
    glow = glow.filter(ImageFilter.GaussianBlur(220 * S))
    bg = Image.alpha_composite(bg.convert('RGBA'), glow)
    return bg


def icon(d, kind, cx, cy, s):
    w = 15 * S
    c = BRAND
    if kind == 'receipt':
        x0, y0, x1, y1 = cx - s * 0.62, cy - s * 0.9, cx + s * 0.62, cy + s * 0.9
        n = 6
        step = (x1 - x0) / n
        zz = [(x1 - i * step, y1 if i % 2 == 0 else y1 - 26 * S) for i in range(n + 1)]
        d.line([(x0, y1), (x0, y0), (x1, y0), (x1, y1)] + zz, fill=c, width=w, joint='curve')
        for k, yy in enumerate([cy - s * 0.45, cy - s * 0.05, cy + s * 0.35]):
            d.rounded_rectangle([x0 + 34 * S, yy - 8 * S, x1 - 34 * S - (44 * S if k == 2 else 0), yy + 8 * S], radius=8 * S, fill=c)
    elif kind == 'train':
        d.rounded_rectangle([cx - s * 0.66, cy - s * 0.9, cx + s * 0.66, cy + s * 0.62], radius=44 * S, outline=c, width=w)
        d.rounded_rectangle([cx - s * 0.42, cy - s * 0.62, cx + s * 0.42, cy - s * 0.04], radius=16 * S, fill=c)
        for dx in (-0.34, 0.34):
            d.ellipse([cx + dx * s - 17 * S, cy + s * 0.26 - 17 * S, cx + dx * s + 17 * S, cy + s * 0.26 + 17 * S], fill=c)
        d.line([cx - s * 0.4, cy + s * 0.62, cx - s * 0.7, cy + s * 0.95], fill=c, width=w)
        d.line([cx + s * 0.4, cy + s * 0.62, cx + s * 0.7, cy + s * 0.95], fill=c, width=w)
    elif kind == 'chart':
        d.line([cx - s * 0.85, cy + s * 0.85, cx + s * 0.85, cy + s * 0.85], fill=c, width=w)
        for i, hh in enumerate([0.55, 1.0, 1.45]):
            x = cx - s * 0.66 + i * s * 0.5
            d.rounded_rectangle([x, cy + s * 0.85 - hh * s, x + s * 0.32, cy + s * 0.85 - 10 * S], radius=10 * S, fill=c)


def tile(img, d, box, title, sub, kind):
    x0, y0, x1, y1 = box
    shadow = Image.new('RGBA', img.size, (0, 0, 0, 0))
    ImageDraw.Draw(shadow).rounded_rectangle([x0, y0 + 14 * S, x1, y1 + 14 * S], radius=44 * S, fill=(0, 0, 0, 90))
    shadow = shadow.filter(ImageFilter.GaussianBlur(24 * S))
    img.alpha_composite(shadow)
    d.rounded_rectangle(box, radius=44 * S, fill=(255, 255, 255))
    cx = (x0 + x1) // 2
    r = 160 * S
    # 円・表題・説明・下線のまとまりを、札の上下の真ん中に置く
    block = r * 2 + 34 * S + 132 * S + 70 * S + 40 * S
    cy = (y0 + y1) // 2 - block // 2 + r
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=TINT)
    icon(d, kind, cx, cy, 128 * S)
    tf = ImageFont.truetype(FB, 112 * S)
    sf = ImageFont.truetype(FR, 54 * S)
    ty = cy + r + 34 * S
    d.text((cx, ty), title, font=tf, fill=INK, anchor='mt')
    d.text((cx, ty + 140 * S), sub, font=sf, fill=MUTED, anchor='mt')
    bar = gradient_bar(150 * S, 12 * S)
    mask = Image.new('L', bar.size, 0)
    ImageDraw.Draw(mask).rounded_rectangle([0, 0, bar.width - 1, bar.height - 1], radius=6 * S, fill=255)
    img.paste(bar, (cx - bar.width // 2, ty + 232 * S), mask)


def make(tiles, out):
    img = background()
    d = ImageDraw.Draw(img)
    gap = 140 * S
    margin_x = 200 * S
    top, bottom = 34 * S, H * S - 46 * S
    tw = (W * S - margin_x * 2 - gap) // 2
    for i, (title, sub, kind) in enumerate(tiles):
        x0 = margin_x + i * (tw + gap)
        tile(img, d, (x0, top, x0 + tw, bottom), title, sub, kind)
    img = img.convert('RGB').resize((W, H), Image.LANCZOS)
    img.save(out, optimize=True)
    print(out, img.size)


make([('経費を申請', '領収書を撮って送る', 'receipt'), ('交通費', '出勤日ごとにまとめて', 'train')], ROOT / 'assets/line/richmenu-2.png')
make([('経費を申請', '領収書を撮って送る', 'receipt'), ('実績を登録', '件数と交通費を入れる', 'chart')], ROOT / 'assets/line/richmenu-2-performance.png')
