#!/usr/bin/env python3
"""Builds the desktop app's icons from the PWA icon (public/pwa-512x512.png).

    python3 desktop/packaging/icons/make-icons.py

Writes, next to this script:
  nexow.png   512x512, Linux (.desktop / AppImage), used as is
  nexow.icns  macOS: Apple's icon grid, a rounded square at 824/1024 with a margin
  nexow.ico   Windows: 16..256 px in one file

Needs Pillow. The outputs are checked in, so packaging never needs Pillow; run this
again only when the PWA icon changes.
"""
from pathlib import Path

from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
SOURCE = HERE.parents[2] / "public" / "pwa-512x512.png"


def mac_icon(src: Image.Image) -> Image.Image:
    """The art as a macOS app icon: a 1024 canvas, a rounded square of 824 centred in it."""
    canvas = Image.new("RGBA", (1024, 1024), (0, 0, 0, 0))
    body = 824
    art = src.convert("RGBA").resize((body, body), Image.LANCZOS)
    mask = Image.new("L", (body, body), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, body - 1, body - 1), radius=185, fill=255)
    canvas.paste(art, ((1024 - body) // 2, (1024 - body) // 2), mask)
    return canvas


def main() -> None:
    src = Image.open(SOURCE).convert("RGBA")
    src.save(HERE / "nexow.png")
    mac_icon(src).save(HERE / "nexow.icns")
    src.save(HERE / "nexow.ico", sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    for name in ("nexow.png", "nexow.icns", "nexow.ico"):
        print(f"wrote {HERE / name} ({(HERE / name).stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
