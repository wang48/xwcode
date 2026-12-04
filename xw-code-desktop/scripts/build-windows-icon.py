"""Regenerate assets/icon.ico for Windows with Python 3 and Pillow."""

from pathlib import Path

from PIL import Image, ImageDraw


ASSETS = Path(__file__).resolve().parents[1] / "assets"
# Native Windows shell sizes for 16, 24 and 32 DIP at 100–200% scaling.
SIZES = (16, 20, 24, 28, 30, 32, 36, 40, 42, 48, 56, 64, 128, 256)


def taskbar_mark(size):
    # Draw directly for this physical size. The mark uses the same joined X/W
    # as the large app icon, with wider letterforms and no hairline tile border.
    samples = 8
    side = size * samples
    canvas = Image.new("RGBA", (side, side))
    draw = ImageDraw.Draw(canvas)
    draw.rounded_rectangle((0, 0, side - 1, side - 1), radius=side * 0.23,
                           fill="#242424")

    # Snap the cap extents and stroke width to device pixels so there are solid
    # centers even in the smallest frames. Area sampling covers diagonal edges.
    width = max(2, round(size * 0.10)) * samples
    top = round(size * 0.21) * samples + width / 2
    bottom = side - top

    def stroke(points):
        draw.line(points, fill="white", width=width)
        radius = width / 2
        for x, y in points:
            draw.ellipse((x - radius, y - radius, x + radius - 1, y + radius - 1),
                         fill="white")

    stroke([(side * 0.14, top), (side * 0.40, bottom), (side * 0.55, side * 0.43),
            (side * 0.68, bottom), (side * 0.86, top)])
    stroke([(side * 0.14, bottom), (side * 0.40, top)])
    return canvas.resize((size, size), Image.Resampling.BOX)


def main():
    with Image.open(ASSETS / "icon.png") as original:
        frames = [taskbar_mark(size) if size <= 64 else
                  original.convert("RGBA").resize((size, size), Image.Resampling.LANCZOS)
                  for size in SIZES]
    frames[-1].save(ASSETS / "icon.ico", sizes=[frame.size for frame in frames],
                    append_images=frames[:-1])


if __name__ == "__main__":
    main()
