"""Render the XW Code mark with Python 3 and Pillow. Pass --all for all platforms."""

import argparse
from pathlib import Path
from xml.etree import ElementTree

from PIL import Image, ImageDraw


ASSETS = Path(__file__).resolve().parents[1] / "assets"
PUBLIC = ASSETS.parents[1] / "xw-code-web" / "app" / "public"
# Native Windows shell sizes for 16, 24 and 32 DIP at 100–200% scaling.
SIZES = (16, 20, 24, 28, 30, 32, 36, 40, 42, 48, 56, 64, 128, 256)


def render(svg, size, *, scale=1, edge="tile"):
    # Sample the two SVG polylines at each physical size. Only the OS menu
    # template omits the plain background so macOS can tint its silhouette.
    samples = 12 if size <= 64 else 3
    side = size * samples
    units = svg.get("viewBox").split()
    unit = scale * side / float(units[2])
    margin = side * (1 - scale) / 2
    tile = svg.find("{*}rect")
    mark = svg.find("{*}g")
    paper = tile.get("fill")
    ink = mark.get("stroke")
    canvas = Image.new("RGBA", (side, side), paper if edge == "full" else (0, 0, 0, 0))
    draw = ImageDraw.Draw(canvas)
    if edge == "tile":
        draw.rounded_rectangle((margin, margin, side - margin - 1, side - margin - 1),
                               radius=float(tile.get("rx", "0")) * unit, fill=paper)
    if edge == "template":
        ink = "black"
    stroke = max(1.5 * samples, float(mark.get("stroke-width")) * unit)
    radius = stroke / 2
    for polyline in mark.findall("{*}polyline"):
        points = [tuple(margin + float(n) * unit for n in pair.split(","))
                  for pair in polyline.get("points").split()]
        draw.line(points, fill=ink, width=round(stroke))
        for x, y in points:
            draw.ellipse((x - radius, y - radius, x + radius - 1, y + radius - 1), fill=ink)
    return canvas.resize((size, size), Image.Resampling.BOX)


def windows_frame(svg, size):
    frame = render(svg, size)
    if size <= 64:
        # Explorer can apply the rounded tile's alpha twice, leaving a dark
        # fringe on light taskbars. Keep the supersampled lettering intact.
        frame.putalpha(frame.getchannel("A").point(lambda a: 255 if a >= 128 else 0))
    return frame


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--all", action="store_true", help="also generate macOS, tray, and Web icons")
    args = parser.parse_args()
    svg = ElementTree.parse(PUBLIC / "favicon.svg").getroot()
    frames = [windows_frame(svg, size) for size in SIZES]
    frames[-1].save(ASSETS / "icon.ico", sizes=[frame.size for frame in frames],
                    append_images=frames[:-1])
    if args.all:
        render(svg, 1024).save(ASSETS / "icon.png")
        mac = [render(svg, size, scale=0.84) for size in (32, 64, 128, 256, 512, 1024)]
        mac[-1].save(ASSETS / "icon.icns", append_images=mac[:-1])
        render(svg, 32).save(ASSETS / "tray.png")
        for size, suffix in [(18, ""), (36, "@2x")]:
            render(svg, size, scale=1.15, edge="template").save(ASSETS / f"trayTemplate{suffix}.png")
        for size in (192, 512):
            render(svg, size).save(PUBLIC / f"pwa-{size}.png")
        # iOS and Android supply their own mask. Keep the full background
        # opaque and the lettering inside Android's centered 80% safe circle.
        render(svg, 180, edge="full").convert("RGB").save(PUBLIC / "apple-touch-icon.png")
        render(svg, 512, scale=0.94, edge="full").convert("RGB").save(PUBLIC / "pwa-maskable-512.png")


if __name__ == "__main__":
    main()
