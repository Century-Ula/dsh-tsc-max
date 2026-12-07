"""Context mock: put the glyph where it actually lives.

Two composer-style strips (dark / light) with the 18px compact whale inside a
30px button next to a model-sparkle placeholder, plus one panel-header strip
with the 20px detail whale. Nothing here is decoration for its own sake — it is
the only way to judge whether the icon still reads at the size the user sees.
"""
import importlib.util
import json
import os
import sys

from PIL import Image, ImageDraw, ImageFont

_here = os.path.dirname(os.path.abspath(__file__))
_root = os.path.normpath(os.path.join(_here, "..", ".."))
# rasterize.py 与本文件同目录，复用它的路径光栅化实现（同一份解析器，避免两套）。
_spec = importlib.util.spec_from_file_location("rasterize", os.path.join(_here, "rasterize.py"))
_mod = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_mod)

SPEC = os.path.join(_root, ".preview", "whale-spec.json")


def font(size):
    for candidate in ("C:/Windows/Fonts/msyh.ttc", "C:/Windows/Fonts/msyhbd.ttc", "C:/Windows/Fonts/simhei.ttf"):
        try:
            return ImageFont.truetype(candidate, size)
        except OSError:
            continue
    return ImageFont.load_default()


def glyph(size, variant, fg, bg):
    spec = json.load(open(SPEC, encoding="utf-8"))
    paths = spec["variants"][variant]
    offset = _mod.parse_offset(spec["offsets"][variant])
    # render_glyph 内部已按 SS 倍超采样再降回 size，这里直接要最终尺寸即可
    return _mod.render_glyph(paths, offset, (0, 0, 24, 24), size, fg, bg)


def sparkle(size, color, bg):
    """The host's own model-picker sparkle, approximated, for neighbours only."""
    scale = 8
    img = Image.new("RGB", (size * scale, size * scale), bg)
    draw = ImageDraw.Draw(img)
    c = size * scale / 2
    r = size * scale * 0.40
    thin = size * scale * 0.10
    draw.polygon([(c, c - r), (c + thin, c - thin), (c + r, c), (c + thin, c + thin),
                  (c, c + r), (c - thin, c + thin), (c - r, c), (c - thin, c - thin)], fill=color)
    return img.resize((size, size), Image.LANCZOS)


def composer_row(bg, label_bg, ink, muted, hover=False):
    """One 320x44 strip that mimics the composer's right cluster."""
    width, height = 320, 44
    img = Image.new("RGB", (width, height), bg)
    draw = ImageDraw.Draw(img)
    # model-selector chip on the left, then the host sparkle, then our button
    draw.rounded_rectangle([12, 11, 130, 33], radius=8, outline=muted, width=1)
    draw.text((24, 14), "DeepSeek-V4.1-Flash", font=font(9), fill=ink)

    img.paste(sparkle(16, muted, bg), (width - 96, 14))

    button_x, button_y = width - 62, 7
    if hover:
        draw.rounded_rectangle([button_x, button_y, button_x + 29, button_y + 29], radius=8, fill=label_bg)
    img.paste(glyph(18, "compact", ink, label_bg if hover else bg), (button_x + 6, button_y + 6))
    return img


def header_row(bg, ink, muted):
    """Panel header strip: 20px detail glyph + title + state pill."""
    width, height = 320, 40
    img = Image.new("RGB", (width, height), bg)
    draw = ImageDraw.Draw(img)
    whale = glyph(20, "detail", ink, bg)
    img.paste(whale, (12, 10))
    draw.text((40, 12), "dsh-TSC-MAX", font=font(13), fill=ink)
    draw.ellipse([width - 92, 17, width - 86, 23], fill=(34, 197, 94))
    draw.text((width - 82, 13), "生效中", font=font(10), fill=muted)
    return img


def main(out):
    dark = {"bg": (26, 27, 43), "label_bg": (44, 46, 68), "ink": (214, 222, 240), "muted": (124, 132, 158)}
    light = {"bg": (250, 250, 252), "label_bg": (233, 236, 244), "ink": (28, 32, 44), "muted": (108, 116, 136)}

    tiles = [
        composer_row(dark["bg"], dark["label_bg"], dark["ink"], dark["muted"]),
        composer_row(dark["bg"], dark["label_bg"], dark["ink"], dark["muted"], hover=True),
        header_row(dark["bg"], dark["ink"], dark["muted"]),
        composer_row(light["bg"], light["label_bg"], light["ink"], light["muted"]),
        composer_row(light["bg"], light["label_bg"], light["ink"], light["muted"], hover=True),
        header_row(light["bg"], light["ink"], light["muted"]),
    ]

    gap = 10
    width = max(tile.width for tile in tiles)
    height = sum(tile.height for tile in tiles) + gap * (len(tiles) + 1)
    sheet = Image.new("RGB", (width + gap * 2, height), (14, 15, 24))
    y = gap
    for tile in tiles:
        sheet.paste(tile, (gap, y))
        y += tile.height + gap
    sheet.save(out)
    print("ok", out)


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else os.path.join(_here, "..", "..", "docs", "icon", "context.png"))
