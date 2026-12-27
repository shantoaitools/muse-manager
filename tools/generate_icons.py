#!/usr/bin/env python3
"""Regenerate every Muse Manager logo/icon asset from the supplied logo.

Usage: python3 tools/generate_icons.py [path-to-source-logo.png]

The supplied logo (blue "M" mark + "Muse Manager" wordmark inside a blue
rounded frame) is used in full at large sizes (>= 256 px, README, docs,
OG card). Below 256 px the wordmark is illegible, so small icons use the
extracted "M" mark alone, composited on a white rounded square with a blue
border matching the supplied artwork. Tray / notification icons use a
monochrome silhouette of the same mark (platform template convention).

Canonical assets written to icons/ (used by the Swift render tools so macOS
builds never redraw the old logo):
  muse-manager-logo.png   1024x1024 full supplied logo
  muse-manager-mark.png   1024x1024 M-mark icon (white squircle, blue border)
  muse-manager-glyph.png  transparent M glyph extracted from the logo
"""
import base64
import io
import os
import re
import struct
import sys

import numpy as np
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_SRC = os.path.expanduser(
    "~/workspace/user/media_library/image/Muse_Manager_Logo_4096px.png"
)

changed = []


def rel(path):
    return os.path.relpath(path, ROOT)


def save(img, path):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    img.save(path, optimize=True)
    changed.append(rel(path))


def resize(img, size):
    return img.resize((size, size), Image.LANCZOS)


def on_background(img, size, scale, bg):
    """Center img (scaled to `scale` of canvas) on an opaque square."""
    canvas = Image.new("RGBA", (size, size), bg)
    inner = max(1, round(size * scale))
    canvas.alpha_composite(resize(img, inner), ((size - inner) // 2,) * 2)
    return canvas


def extract_glyph(src):
    """Pull the blue M + swoosh out of the card interior as transparency.

    Crop stays inside the blue frame and above the wordmark; alpha comes
    from blueness (saturated blue/cyan vs the near-white card interior).
    Coordinates are fractions of the square source.
    """
    w, h = src.size
    # Interior-safe rect: clear of the blue frame on every side (frame
    # fragments would otherwise be extracted), above the wordmark.
    crop = src.crop((int(w * 0.220), int(h * 0.244), int(w * 0.781), int(h * 0.601)))
    a = np.array(crop).astype(np.float32)
    r, g, b = a[:, :, 0], a[:, :, 1], a[:, :, 2]
    sat = b - np.minimum(r, g)
    alpha = np.clip((sat - 18) * 3.2, 0, 255)
    alpha = np.maximum(alpha, np.clip((150 - r) * 2.0, 0, 255) * (sat > 25))
    glyph = Image.fromarray(np.dstack([r, g, b, alpha]).astype(np.uint8), "RGBA")
    return glyph.crop(glyph.getbbox())


def mark_icon(glyph, size):
    """M glyph on a white rounded square with blue border (supplied style)."""
    s = size * 4
    img = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle(
        [s * 0.03, s * 0.03, s * 0.97, s * 0.97],
        radius=s * 0.24,
        fill=(255, 255, 255, 255),
        outline=(0, 104, 232, 255),
        width=max(1, int(s * 0.05)),
    )
    w = int(s * 0.80)
    h = int(w * glyph.height / glyph.width)
    img.alpha_composite(glyph.resize((w, h), Image.LANCZOS), ((s - w) // 2, (s - h) // 2))
    return img.resize((size, size), Image.LANCZOS)


def silhouette(glyph, size, color, width_frac=0.86):
    """Monochrome glyph centered on a transparent square (tray/notification)."""
    s = size * 8
    alpha = glyph.split()[3]
    w = int(s * width_frac)
    h = int(w * glyph.height / glyph.width)
    a = alpha.resize((w, h), Image.LANCZOS)
    canvas = Image.new("RGBA", (s, s), (0, 0, 0, 0))
    solid = Image.new("RGBA", (w, h), color + (255,))
    solid.putalpha(a)
    canvas.alpha_composite(solid, ((s - w) // 2, (s - h) // 2))
    return canvas.resize((size, size), Image.LANCZOS)


def png_bytes(img):
    buf = io.BytesIO()
    img.save(buf, format="PNG", optimize=True)
    return buf.getvalue()


def write_ico(entries, path):
    """entries: list of (size, PIL image). PNG-compressed ICO (Vista+)."""
    payloads = [(size, png_bytes(img)) for size, img in entries]
    header = struct.pack("<HHH", 0, 1, len(payloads))
    offset = 6 + 16 * len(payloads)
    directory, data = b"", b""
    for size, payload in payloads:
        directory += struct.pack(
            "<BBBBHHII", size % 256, size % 256, 0, 0, 1, 32, len(payload), offset
        )
        data += payload
        offset += len(payload)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as fh:
        fh.write(header + directory + data)
    changed.append(rel(path))


def write_icns(entries, path):
    """entries: list of (OSType, PIL image) with PNG payloads."""
    body = b""
    for ostype, img in entries:
        payload = png_bytes(img)
        body += ostype + struct.pack(">I", len(payload) + 8) + payload
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "wb") as fh:
        fh.write(b"icns" + struct.pack(">I", len(body) + 8) + body)
    changed.append(rel(path))


def data_uri(img):
    return "data:image/png;base64," + base64.b64encode(png_bytes(img)).decode()


def main():
    src_path = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_SRC
    src = Image.open(src_path).convert("RGBA")
    assert src.width == src.height, "source logo must be square"
    glyph = extract_glyph(src)
    full1024 = resize(src, 1024)
    mark1024 = mark_icon(glyph, 1024)

    def pick(size):
        """Full logo at large sizes, M mark below 256 px."""
        return resize(full1024, size) if size >= 256 else resize(mark1024, size)

    # --- canonical assets -------------------------------------------------
    save(full1024, f"{ROOT}/icons/muse-manager-logo.png")
    save(mark1024, f"{ROOT}/icons/muse-manager-mark.png")
    gw = 1024
    save(glyph.resize((gw, int(gw * glyph.height / glyph.width)), Image.LANCZOS),
         f"{ROOT}/icons/muse-manager-glyph.png")

    # --- macOS / shared icons ---------------------------------------------
    for size in (16, 32, 48, 128, 256, 512):
        save(pick(size), f"{ROOT}/icons/icon{size}.png")
    iconset = [
        ("icon_16x16.png", 16), ("icon_16x16@2x.png", 32),
        ("icon_32x32.png", 32), ("icon_32x32@2x.png", 64),
        ("icon_128x128.png", 128), ("icon_128x128@2x.png", 256),
        ("icon_256x256.png", 256), ("icon_256x256@2x.png", 512),
        ("icon_512x512.png", 512), ("icon_512x512@2x.png", 1024),
    ]
    for name, size in iconset:  # gitignored; consumed by iconutil at build
        save(pick(size), f"{ROOT}/icons/AppIcon.iconset/{name}")
    write_icns(
        [(b"icp4", pick(16)), (b"ic11", pick(32)), (b"icp5", pick(32)),
         (b"ic12", pick(64)), (b"ic07", pick(128)), (b"ic13", pick(256)),
         (b"ic08", pick(256)), (b"ic14", pick(512)), (b"ic09", pick(512)),
         (b"ic10", pick(1024))],
        f"{ROOT}/icons/AppIcon.icns",
    )
    save(silhouette(glyph, 18, (0, 0, 0)), f"{ROOT}/icons/trayTemplate.png")
    save(silhouette(glyph, 36, (0, 0, 0)), f"{ROOT}/icons/trayTemplate@2x.png")

    # --- Windows (Tauri) ----------------------------------------------------
    win = f"{ROOT}/windows/src-tauri/icons"
    save(pick(32), f"{win}/32x32.png")
    save(pick(128), f"{win}/128x128.png")
    save(pick(256), f"{win}/128x128@2x.png")
    save(pick(512), f"{win}/icon.png")
    write_ico([(s, pick(s)) for s in (16, 24, 32, 48, 64, 128, 256)], f"{win}/icon.ico")

    # --- Android --------------------------------------------------------------
    densities = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
    for density, size in densities.items():
        folder = f"{ROOT}/android/app/src/main/res/mipmap-{density}"
        # Legacy launcher: opaque full-bleed (pre-adaptive launchers mask it)
        save(on_background(mark1024, size, 0.94, (244, 246, 252, 255)),
             f"{folder}/ic_launcher.png")
        # Adaptive foreground: glyph only, inside the 66dp safe zone.
        fg = size * 108 // 48
        canvas = Image.new("RGBA", (fg, fg), (0, 0, 0, 0))
        w = int(fg * 0.54)
        h = int(w * glyph.height / glyph.width)
        canvas.alpha_composite(glyph.resize((w, h), Image.LANCZOS),
                               ((fg - w) // 2, (fg - h) // 2))
        save(canvas, f"{folder}/ic_launcher_foreground.png")
    # Notification small icon: white silhouette (alpha-only convention)
    for density, size in {"mdpi": 24, "hdpi": 36, "xhdpi": 48,
                          "xxhdpi": 72, "xxxhdpi": 96}.items():
        save(silhouette(glyph, size, (255, 255, 255)),
             f"{ROOT}/android/app/src/main/res/drawable-{density}/ic_stat_muse.png")

    # --- PWA / mobile / docs favicons -----------------------------------------
    # Maskable-safe: artwork inset on opaque white (iOS/maskable cropping).
    icon512 = on_background(full1024, 512, 0.90, (255, 255, 255, 255))
    icon192 = on_background(mark1024, 192, 0.92, (255, 255, 255, 255))
    apple180 = on_background(mark1024, 180, 0.92, (255, 255, 255, 255))
    for folder in (f"{ROOT}/src/mobile/public", f"{ROOT}/docs/mobile"):
        save(icon512, f"{folder}/icon-512.png")
        save(icon192, f"{folder}/icon-192.png")
        save(apple180, f"{folder}/apple-touch-icon.png")
        # icon.svg is the small/favicon slot: embed the M mark, not the wordmark
        svg = ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">\n'
               '  <title>Muse Manager</title>\n'
               f'  <image width="256" height="256" href="{data_uri(resize(mark1024, 256))}"/>\n'
               '</svg>\n')
        with open(f"{folder}/icon.svg", "w") as fh:
            fh.write(svg)
        changed.append(rel(f"{folder}/icon.svg"))
    save(apple180, f"{ROOT}/docs/apple-touch-icon.png")
    save(resize(mark1024, 64), f"{ROOT}/docs/favicon.png")

    # --- renderer UI ------------------------------------------------------------
    save(resize(mark1024, 256), f"{ROOT}/src/renderer/logo-mark.png")

    # --- docs banner + OG card: embed the supplied artwork ----------------------
    banner_path = f"{ROOT}/docs/assets/muse-manager-banner.svg"
    with open(banner_path) as fh:
        banner = fh.read()
    old_group = """  <g class="rise rise-1">
    <rect x="72" y="66" width="64" height="64" rx="16" fill="#ffffff"/>
    <path d="M84 108 C87 100, 90.5 90, 92.5 90 C94.5 90, 90.5 109, 91.5 112 C93.5 108, 99.5 92, 101.5 92 C103 92, 100 109, 101 112 C102.5 108, 107 94, 108.5 94 C110 94, 108 108, 109 111 C110 112.5, 114 106, 117 101" fill="none" stroke="#0058d6" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>
  </g>"""
    new_group = ('  <g class="rise rise-1">\n'
                 f'    <image x="72" y="66" width="64" height="64" href="{data_uri(resize(mark1024, 256))}"/>\n'
                 '  </g>')
    if old_group in banner or "data:image/png" in banner:
        if old_group not in banner:  # rerun: refresh the embedded mark
            banner = re.sub(r'href="data:image/png;base64,[^"]+"',
                            f'href="{data_uri(resize(mark1024, 256))}"', banner, count=1)
            with open(banner_path, "w") as fh:
                fh.write(banner)
            changed.append(rel(banner_path))
        else:
            with open(banner_path, "w") as fh:
                fh.write(banner.replace(old_group, new_group))
            changed.append(rel(banner_path))
    elif "data:image/png" not in banner:
        print("WARNING: banner logo group not found; left unchanged")

    og_path = f"{ROOT}/docs/og-card.svg"
    with open(og_path) as fh:
        og = fh.read()
    start, end = og.find('  <g transform="translate(135 205)'), og.find("  </g>\n  <text")
    if start != -1 and end != -1:
        replacement = (f'  <image x="105" y="175" width="280" height="280" '
                       f'href="{data_uri(resize(full1024, 512))}"/>')
        with open(og_path, "w") as fh:
            fh.write(og[:start] + replacement + og[end + len("  </g>"):])
        changed.append(rel(og_path))
    elif "data:image/png" in og:  # rerun: refresh the embedded logo
        og = re.sub(r'href="data:image/png;base64,[^"]+"',
                    f'href="{data_uri(resize(full1024, 512))}"', og, count=1)
        with open(og_path, "w") as fh:
            fh.write(og)
        changed.append(rel(og_path))
    else:
        print("WARNING: og-card logo group not found; left unchanged")

    print(f"source {src_path} {src.size}; glyph {glyph.size}")
    for path in changed:
        print(" ", path)
    print(f"{len(changed)} files written")


if __name__ == "__main__":
    main()
