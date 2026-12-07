"""dsh-TSC-MAX 图标预览：把 lib/whale.js 的几何渲染成设计文档要用的图。

用法（Pillow 由 DSH 内置运行时提供，这台机器上装的是
C:/Users/admin/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/python.exe）：

    node scripts/preview/paths.mjs          # 从 lib/whale.js 导出几何到 .preview/whale-spec.json
    python scripts/preview/rasterize.py     # 渲染 docs/icon/*.png

刻意不引第三方库：只解析 M/L/C/Z（大小写、紧凑数字、负号分隔都支持），
贝塞尔采样 16 段 + 8× 超采样多边形填充，用来判断 12~32px 的可读性足够。
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

SS = 8  # 超采样倍数
ROOT = Path(__file__).resolve().parents[2]
SPEC = ROOT / ".preview" / "whale-spec.json"
OUT = ROOT / "docs" / "icon"

LABEL_FG = (203, 213, 235)
LABEL_MUTED = (130, 141, 165)
SHEET_BG = (18, 19, 30)


# --------------------------------------------------------------------------
# 路径解析（只支持 M/L/C/Z，够画图标）
# --------------------------------------------------------------------------
def _bezier(p0, p1, p2, p3, steps=16):
    out = []
    for i in range(1, steps + 1):
        t = i / steps
        u = 1 - t
        out.append(
            (
                u**3 * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t**3 * p3[0],
                u**3 * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t**3 * p3[1],
            )
        )
    return out


def _tokens(d: str):
    tokens, num = [], ""
    for ch in d:
        if ch.isalpha():
            if num:
                tokens.append(float(num))
                num = ""
            tokens.append(ch)
        elif ch in " ,\t\n\r":
            if num:
                tokens.append(float(num))
                num = ""
        else:
            if ch == "-" and num:
                tokens.append(float(num))
                num = ""
            num += ch
    if num:
        tokens.append(float(num))
    return tokens


def path_points(d: str):
    tokens = _tokens(d)
    subpaths, cur, start = [], [], None
    pos = (0.0, 0.0)
    cmd = None
    i, n = 0, len(tokens)
    while i < n:
        tok = tokens[i]
        if isinstance(tok, str):
            cmd = tok
            i += 1
            continue
        relative = cmd.islower()
        op = cmd.upper()

        def take(count):
            nonlocal i
            vals = tokens[i : i + count]
            i += count
            return vals

        if op == "M":
            if cur:
                subpaths.append(cur)
            x, y = take(2)
            pos = (pos[0] + x, pos[1] + y) if relative else (x, y)
            start, cur = pos, [pos]
        elif op == "L":
            x, y = take(2)
            pos = (pos[0] + x, pos[1] + y) if relative else (x, y)
            cur.append(pos)
        elif op == "C":
            vals = take(6)
            pts = [(vals[k], vals[k + 1]) for k in range(0, 6, 2)]
            if relative:
                pts = [(pos[0] + px, pos[1] + py) for px, py in pts]
            cur.extend(_bezier(pos, pts[0], pts[1], pts[2]))
            pos = pts[2]
        elif op == "Z":
            if cur:
                cur.append(start or cur[0])
            cmd = None
        else:
            raise SystemExit(f"unsupported path command {cmd!r}")
    if cur:
        subpaths.append(cur)
    return subpaths


def parse_offset(text: str):
    """translate(tx ty) [scale(k)] -> (tx, ty, k)：官方鲸鱼靠组变换缩放进 24 网格。"""
    body = text.strip()
    factor = 1.0
    if "scale(" in body:
        head, _, rest = body.partition("scale(")
        factor = float(rest.removesuffix(")"))
        body = head
    inner = body.strip().removeprefix("translate(").removesuffix(")").replace(",", " ").split()
    return (float(inner[0]), float(inner[1]), factor)


# --------------------------------------------------------------------------
# 渲染
# --------------------------------------------------------------------------
def render_glyph(paths, offset, viewbox, size, fg, bg, ss=SS):
    """paths = [{"d": ..., "fillRule": "evenodd"|None}]，offset = 组变换（用户单位）。"""
    px = max(1, size) * ss
    x0, y0, vw, vh = viewbox
    scale = px / max(vw, vh)
    tx, ty, group_scale = offset

    def to_px(pt):
        return ((pt[0] * group_scale + tx - x0) * scale, (pt[1] * group_scale + ty - y0) * scale)

    acc = Image.new("1", (px, px), 0)
    for item in paths:
        # 元素内 even-odd（眼洞、下颌洞会互相独立）……
        element = Image.new("1", (px, px), 0)
        for sub in path_points(item["d"]):
            layer = Image.new("1", (px, px), 0)
            ImageDraw.Draw(layer).polygon([to_px(p) for p in sub], fill=1)
            element = Image.frombytes(
                "1", (px, px), bytes(a ^ b for a, b in zip(element.tobytes(), layer.tobytes()))
            )
        # ……元素之间取并集，这才是一个 <path> 接着一个 <path> 画出来的效果。
        acc = Image.frombytes("1", (px, px), bytes(a | b for a, b in zip(acc.tobytes(), element.tobytes())))

    canvas = Image.new("RGB", (px, px), bg)
    canvas.paste(Image.new("RGB", (px, px), fg), (0, 0), acc.convert("L"))
    return canvas.resize((size, size), Image.LANCZOS)


def font(size=12, bold=False):
    names = ("msyhbd.ttc", "msyh.ttc", "simhei.ttf") if bold else ("msyh.ttc", "msyhbd.ttc", "simhei.ttf")
    for name in names + ("segoeui.ttf", "arial.ttf", "DejaVuSans.ttf"):
        path = Path("C:/Windows/Fonts") / name
        if path.exists():
            try:
                return ImageFont.truetype(str(path), size)
            except OSError:
                pass
    return ImageFont.load_default()


def zoom_paste(sheet, img, box, factor):
    """NEAREST 放大后贴进 box（左上角对齐），让像素格看得见。"""
    big = img.resize((img.width * factor, img.height * factor), Image.NEAREST)
    sheet.paste(big, (box[0], box[1]))


# --------------------------------------------------------------------------
# 三张图
# --------------------------------------------------------------------------
def size_matrix(spec, out):
    sizes = spec["sizes"]
    cell, gutter, top = 84, 96, 30
    order = [v for v in ("compact", "detail") if v in spec["variants"]]
    width = gutter + len(sizes) * (cell + 8) + 8
    height = top + len(order) * (cell + 8) + 8
    sheet = Image.new("RGB", (width, height), SHEET_BG)
    draw = ImageDraw.Draw(sheet)
    draw.text((8, 9), "dsh-TSC-MAX · 图标尺寸矩阵（像素级，NEAREST 放大）", font=font(12), fill=LABEL_FG)
    for col, size in enumerate(sizes):
        x = gutter + col * (cell + 8)
        draw.text((x + 4, 9), f"{size}px", font=font(12), fill=LABEL_MUTED)
    for row, variant in enumerate(order):
        y = top + row * (cell + 8)
        draw.text((8, y + 34), variant, font=font(13, bold=True), fill=LABEL_FG)
        draw.text((8, y + 52), spec["offsets"].get(variant, ""), font=font(10), fill=LABEL_MUTED)
        for col, size in enumerate(sizes):
            x = gutter + col * (cell + 8)
            tile = Image.new("RGB", (cell, cell), spec["bg"])
            glyph = render_glyph(
                spec["variants"][variant],
                parse_offset(spec["offsets"].get(variant, "translate(0 0)")),
                spec["viewBox"],
                size,
                spec["fg"],
                spec["bg"],
            )
            factor = max(1, cell // size)
            zoom_paste(tile, glyph, ((cell - size * factor) // 2, (cell - size * factor) // 2), factor)
            sheet.paste(tile, (x, y))
            draw.rectangle([x, y, x + cell - 1, y + cell - 1], outline=(40, 43, 62))
    sheet.save(out)
    print("ok", out)


def variants_sheet(spec, out):
    cell, pad, top = 200, 12, 96
    order = [v for v in ("compact", "detail") if v in spec["variants"]]
    sheet = Image.new("RGB", (pad + len(order) * (cell + pad), top + cell + 120), SHEET_BG)
    draw = ImageDraw.Draw(sheet)
    draw.text((pad, 10), "v3.6.0 官方鲸鱼：同一条 evenodd 路径，compact / detail 两个名字同形", font=font(12), fill=LABEL_FG)
    draw.text((pad, 30), "          detail（≥20px：另加下颌线 + 腹鳍）", font=font(12), fill=LABEL_MUTED)
    for col, variant in enumerate(order):
        x = pad + col * (cell + pad)
        dark = Image.new("RGB", (cell, cell), spec["bg"])
        render = render_glyph(
            spec["variants"][variant],
            parse_offset(spec["offsets"].get(variant, "translate(0 0)")),
            spec["viewBox"],
            120,
            spec["fg"],
            spec["bg"],
        )
        dark.paste(render, ((cell - 120) // 2, (cell - 120) // 2))
        sheet.paste(dark, (x, top))
        draw.text((x + 4, top + cell + 4), variant + " · 120px", font=font(11), fill=LABEL_MUTED)
        # 真实尺寸列：18 / 20 / 24，各自 NEAREST 放大约 4~6 倍，靠左排开
        bx = x + 4
        for size in (18, 20, 24):
            g = render_glyph(
                spec["variants"][variant],
                parse_offset(spec["offsets"].get(variant, "translate(0 0)")),
                spec["viewBox"],
                size,
                spec["fg"],
                spec["bg"],
            )
            factor = max(2, 60 // size)
            tile = Image.new("RGB", (size * factor + 4, size * factor + 22), SHEET_BG)
            zoom_paste(tile, g, (2, 2), factor)
            sheet.paste(tile, (bx, top + cell + 18))
            draw.text((bx + 2, top + cell + 20 + size * factor), f"{size}px", font=font(10), fill=LABEL_MUTED)
            bx += size * factor + 10
    sheet.save(out)
    print("ok", out)


def before_after(spec, out):
    """左：用户截图里的旧图标（裁剪后）；右：新 compact 18px。两边都 NEAREST 放大 5×。

    标题各自居中在列宽里，列间距按最长标题算——之前写死 60px 间距，中英文标题一长就互相压住。
    """
    factor = 5
    cell = 22 * factor
    title_before = "旧：手绘鲸鱼（v2.7.0 · 18px）"
    title_after = "新：v3.6.0 · 官方鲸鱼 · 22px"
    pad, gap, head = 18, 26, 34

    probe = ImageDraw.Draw(Image.new("RGB", (1, 1)))
    w_before = probe.textlength(title_before, font=font(12))
    w_after = probe.textlength(title_after, font=font(12))
    col = max(cell, int(max(w_before, w_after)) + 8)
    width = pad * 2 + col * 2 + gap
    height = head + cell + pad
    sheet = Image.new("RGB", (width, height), SHEET_BG)
    draw = ImageDraw.Draw(sheet)

    left_x = pad + (col - cell) // 2
    right_x = pad + col + gap + (col - cell) // 2

    before = spec.get("before")
    if before and Path(before).exists():
        img = Image.open(before).convert("RGB")
        data = img.load()
        w, h = img.size
        bg = data[0, 0]
        xs, ys = [], []
        for y in range(h):
            for x in range(w):
                r, g, b = data[x, y]
                if abs(r - bg[0]) + abs(g - bg[1]) + abs(b - bg[2]) > 60:
                    xs.append(x)
                    ys.append(y)
        if xs:
            box = (min(xs), min(ys), max(xs) + 1, max(ys) + 1)
            crop = img.crop(box)
            scale = min(cell / crop.width, cell / crop.height)
            crop = crop.resize(
                (max(1, int(crop.width * scale)), max(1, int(crop.height * scale))), Image.LANCZOS
            )
            sheet.paste(crop, (left_x + (cell - crop.width) // 2, head + (cell - crop.height) // 2))
    draw.text((pad + (col - w_before) / 2, 12), title_before, font=font(12), fill=LABEL_MUTED)

    glyph = render_glyph(
        spec["variants"]["compact"],
        parse_offset(spec["offsets"]["compact"]),
        spec["viewBox"],
        22,
        spec["fg"],
        spec["bg"],
    )
    tile = Image.new("RGB", (cell, cell), spec["bg"])
    zoom_paste(tile, glyph, (0, 0), factor)
    sheet.paste(tile, (right_x, head))
    draw.text((pad + col + gap + (col - w_after) / 2, 12), title_after, font=font(12), fill=LABEL_FG)
    sheet.save(out)
    print("ok", out)


# --------------------------------------------------------------------------
# 原稿 vs 渲染（v3.6.0）
# --------------------------------------------------------------------------
def _ink_crop(img):
    """按背景色差裁掉留白，拿到图形本体，交给缩放置信。"""
    data = img.load()
    w, h = img.size
    bg = data[0, 0]
    xs, ys = [], []
    for y in range(h):
        for x in range(w):
            r, g, b = data[x, y]
            if abs(r - bg[0]) + abs(g - bg[1]) + abs(b - bg[2]) > 60:
                xs.append(x)
                ys.append(y)
    if not xs:
        return img
    return img.crop((min(xs), min(ys), max(xs) + 1, max(ys) + 1))


def reference_tile(path, size):
    """图1：取图形本体，等比缩到 size，居中贴进 size 方块。"""
    if not path or not Path(path).exists():
        return None
    crop = _ink_crop(Image.open(path).convert("RGB"))
    scale = min(size / crop.width, size / crop.height)
    crop = crop.resize((max(1, round(crop.width * scale)), max(1, round(crop.height * scale))), Image.LANCZOS)
    # 图1 是白底截图：用亮度当 alpha，贴到深色底上，放大图里才不会出现一块白板
    mask = crop.convert("L").point(lambda v: max(0, min(255, (215 - v) * 3)))
    tile = Image.new("RGB", (size, size), SHEET_BG)
    tile.paste(crop, ((size - crop.width) // 2, (size - crop.height) // 2), mask)
    return tile


def live_size(spec, out):
    """同一颗鲸鱼：图1 原稿 vs 本插件 22px 渲染，各 6 倍像素放大。"""
    glyph_paths = spec["variants"]["detail"]
    offset = parse_offset(spec["offsets"]["detail"])
    viewbox = spec["viewBox"]
    fg, bg, alt = spec["fg"], spec["bg"], spec["altBg"]
    zoom = 6
    glyph_size = 22
    button = 34

    pad = 18
    label_w = 210
    cell = glyph_size * zoom
    width = pad + label_w + button + 16 + cell + pad
    row_h = max(button, cell) + 20
    height = pad + 24 + row_h * 2 + pad

    sheet = Image.new("RGB", (width, height), bg)
    draw = ImageDraw.Draw(sheet)
    draw.text((pad, 4), "v3.6.0 官方鲸鱼：图1 原稿 vs 22px 渲染（6x 像素放大）", font=font(12), fill=LABEL_FG)

    rows = (
        ("图1 原稿（缩到 22px）", reference_tile(spec.get("reference"), glyph_size)),
        (
            "本插件渲染（22px 鲸鱼 / 34px 按钮）",
            render_glyph(glyph_paths, offset, viewbox, glyph_size, fg, bg),
        ),
    )

    for index, (title, glyph) in enumerate(rows):
        top = pad + 24 + index * row_h
        draw.text((pad, top + button // 2 - 8), title, font=font(12, bold=True), fill=LABEL_FG)

        box_x = pad + label_w
        if glyph is not None:
            # 按钮底（命中区 34×34）与图形（22×22）分开画，尺寸关系一眼可见
            draw.rounded_rectangle((box_x, top, box_x + button, top + button), radius=8, fill=alt)
            on_button = glyph
            if index == 0:
                on_button = glyph.resize((glyph_size, glyph_size), Image.LANCZOS)
            sheet.paste(on_button, (box_x + (button - glyph_size) // 2, top + (button - glyph_size) // 2))
            zoom_paste(sheet, glyph, (box_x + button + 16, top), zoom)

    sheet.save(out)
    print("ok", out)


def main():
    if not SPEC.exists():
        raise SystemExit(f"missing {SPEC}; run `node scripts/preview/paths.mjs` first")
    spec = json.loads(SPEC.read_text(encoding="utf-8"))
    # JSON 里的颜色是数组，Pillow 要元组
    spec["fg"] = tuple(spec["fg"])
    spec["bg"] = tuple(spec["bg"])
    spec["altBg"] = tuple(spec["altBg"])
    OUT.mkdir(parents=True, exist_ok=True)
    size_matrix(spec, OUT / "size-matrix.png")
    variants_sheet(spec, OUT / "variants.png")
    before_after(spec, OUT / "before-after.png")
    live_size(spec, OUT / "size-live.png")


if __name__ == "__main__":
    main()
