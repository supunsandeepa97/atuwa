"""Generates build/icon.png (512), build/icon-256.png, build/icon-mac.png (1024) and build/icon.ico (16..256) for Atuwa.
The mark: a round store with one grain of rice kept inside. Our own shapes."""
import os
from PIL import Image, ImageDraw

HERE = os.path.dirname(os.path.abspath(__file__))
NAVY, GOLD = "#14213D", "#FFB23E"
S = 2048  # draw large, downsample for smooth edges
K = S / 512


def icon(grain_rx: float, grain_ry: float) -> Image.Image:
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([0, 0, S - 1, S - 1], radius=int(112 * K), fill=NAVY)
    # the mark sits 4 px up and left of centre for optical balance
    cx = cy = 252 * K
    r = 172 * K
    d.ellipse([cx - r, cy - r, cx + r, cy + r], fill=GOLD)
    # the squared corner: only its outer (bottom-right) corner is rounded
    d.rounded_rectangle([cx, cy, cx + r, cy + r], radius=int(32 * K), fill=GOLD, corners=(False, False, True, False))
    # the grain: an ellipse tilted 45 degrees, drawn on its own layer and rotated
    layer = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(layer).ellipse([cx - grain_rx * K, cy - grain_ry * K, cx + grain_rx * K, cy + grain_ry * K], fill=NAVY)
    layer = layer.rotate(45, resample=Image.BICUBIC, center=(cx, cy))
    img.alpha_composite(layer)
    return img


big = icon(92, 40)
small = icon(80, 54)  # fuller grain so it survives at 16 and 24 px
big.resize((512, 512), Image.LANCZOS).save(os.path.join(HERE, "icon.png"))
big.resize((256, 256), Image.LANCZOS).save(os.path.join(HERE, "icon-256.png"))
# a Mac icon leaves a margin around a rounder shape, so it lines up with the others in the Dock
mac = Image.new("RGBA", (1024, 1024), (0, 0, 0, 0))
mac.alpha_composite(big.resize((824, 824), Image.LANCZOS), (100, 100))
mac.save(os.path.join(HERE, "icon-mac.png"))
sizes = [16, 24, 32, 48, 64, 128, 256]
frames = [(small if n <= 24 else big).resize((n, n), Image.LANCZOS) for n in sizes]
frames[-1].save(os.path.join(HERE, "icon.ico"), sizes=[(n, n) for n in sizes], append_images=frames[:-1])
print("ok")
