"""The 3:4 frame a product shot is published in, and the crop that fills it.

The storefront shows every product image in a 3:4 frame
(retail-inventory ``BlurFillImage`` with ``fit="auto"``). Publishing exactly
3:4 means the site shows the image as cropped here, with nothing trimmed.

A frame is given as fractions of the image (``CropRect``), so the browser and
the server agree whatever size each one decoded the image at. When the frame is
larger than the photo on an axis (zoomed out, e.g. a 9:16 photo shown whole),
the empty area is filled the way the storefront fills it: a blurred, enlarged
copy of the photo over storefront-cream. See
docs/superpowers/specs/2026-12-07-product-shot-attach-and-crop-design.md.
"""

from __future__ import annotations

from dataclasses import dataclass, replace

from PIL import Image, ImageFilter

ASPECT = 4 / 3                # frame height / width
ASPECT_TOLERANCE = 0.01       # relative, for browser rounding
SLACK = 1e-4                  # fraction of the image a frame may overshoot and be clamped
MAX_ZOOM = 4.0                # relative to "cover"
TALL_TOLERANCE = 0.02         # storefront imageFit.js: a few px off 3:4 still counts as 3:4
CREAM = (250, 250, 249)       # storefront-cream #FAFAF9

# Storefront BlurFillImage: object-cover scale-125 blur-2xl opacity-80.
_FILL_SCALE = 1.25
_FILL_OPACITY = 0.8
_FILL_BLUR = 0.10             # blur radius as a fraction of the canvas width
_FILL_WORK_SIDE = 256         # blur a small copy; the fill is soft anyway


class FrameError(ValueError):
    """The frame is not a valid 3:4 crop of this image."""


@dataclass(frozen=True)
class CropRect:
    x: float
    y: float
    w: float
    h: float


def _cover_contain_w(width: int, height: int) -> tuple[float, float]:
    """Frame widths in px for 'fills the frame' and 'whole photo fits'."""
    return min(width, height / ASPECT), max(width, height / ASPECT)


def _clamp_axis(pos: float, size: float, axis: str) -> tuple[float, float]:
    """Within one axis, a frame no larger than the photo lies inside it; a
    larger one contains it. Overshoot within SLACK is clamped, more is an error."""
    if size <= 1 + SLACK:
        if pos < -SLACK or pos + size > 1 + SLACK:
            edge = "left/right" if axis == "x" else "top/bottom"
            raise FrameError(f"frame runs past the {edge} edge: "
                             f"{axis}={pos:.4f}, {axis}+size={pos + size:.4f}")
        size = min(size, 1.0)
        return min(max(pos, 0.0), 1.0 - size), size
    if pos > SLACK or pos + size < 1 - SLACK:
        raise FrameError(f"photo does not sit inside the frame on {axis}: "
                         f"{axis}={pos:.4f}, {axis}+size={pos + size:.4f}")
    return max(min(pos, 0.0), 1.0 - size), size


def validate_frame(rect: CropRect, width: int, height: int) -> CropRect:
    """Return ``rect`` clamped within SLACK, or raise FrameError naming the rule."""
    if not (rect.w > 0 and rect.h > 0):
        raise FrameError(f"frame has no area: w={rect.w}, h={rect.h}")
    fw, fh = rect.w * width, rect.h * height
    if abs(fh / fw - ASPECT) > ASPECT * ASPECT_TOLERANCE:
        raise FrameError(f"frame is not 3:4: {fw:.0f}x{fh:.0f} px")
    cover_w, contain_w = _cover_contain_w(width, height)
    slack_px = SLACK * width
    if fw < cover_w / MAX_ZOOM - slack_px:
        raise FrameError(f"frame is zoomed in beyond {MAX_ZOOM:g}x: {fw:.0f} px wide")
    if fw > contain_w + slack_px:
        raise FrameError(f"frame is larger than the whole photo: {fw:.0f} px wide")
    x, w = _clamp_axis(rect.x, rect.w, "x")
    y, h = _clamp_axis(rect.y, rect.h, "y")
    return replace(rect, x=x, y=y, w=w, h=h)


def default_frame(width: int, height: int) -> CropRect:
    """What the storefront shows by default (imageFit.js ``chooseFit``): a photo
    taller than 3:4 is shown whole and centred; anything else fills the frame,
    anchored to the top and centred horizontally."""
    if height / width > ASPECT * (1 + TALL_TOLERANCE):
        fw = height / ASPECT
        return CropRect(x=-(fw - width) / 2 / width, y=0.0, w=fw / width, h=1.0)
    fw = min(width, height / ASPECT)
    fh = fw * ASPECT
    return CropRect(x=(width - fw) / 2 / width, y=0.0, w=fw / width, h=fh / height)


def _blur_fill(img: Image.Image, size: tuple[int, int]) -> Image.Image:
    out_w, out_h = size
    k = _FILL_WORK_SIDE / max(out_w, out_h)
    cw, ch = max(1, round(out_w * k)), max(1, round(out_h * k))
    small = img.copy()
    small.thumbnail((_FILL_WORK_SIDE, _FILL_WORK_SIDE))
    s = max(cw / small.width, ch / small.height) * _FILL_SCALE
    big = small.resize((max(cw, round(small.width * s)), max(ch, round(small.height * s))),
                       Image.Resampling.BILINEAR)
    left, top = (big.width - cw) // 2, (big.height - ch) // 2
    bg = big.crop((left, top, left + cw, top + ch))
    bg = bg.filter(ImageFilter.GaussianBlur(radius=_FILL_BLUR * cw))
    bg = bg.resize(size, Image.Resampling.BILINEAR)
    return Image.blend(Image.new("RGB", size, CREAM), bg, _FILL_OPACITY)


def crop_to_frame(img: Image.Image, rect: CropRect) -> Image.Image:
    """The exact 3:4 image the frame shows, at the photo's own resolution."""
    if img.mode != "RGB":  # avoid another full-size copy of a large photo
        img = img.convert("RGB")
    width, height = img.size
    rect = validate_frame(rect, width, height)
    out_w = max(1, round(rect.w * width))
    size = (out_w, max(1, round(out_w * ASPECT)))
    ox, oy = round(rect.x * width), round(rect.y * height)

    inside = rect.x >= 0 and rect.y >= 0 and rect.x + rect.w <= 1 and rect.y + rect.h <= 1
    if inside:
        out = img.crop((ox, oy, min(width, ox + size[0]), min(height, oy + size[1])))
        return out if out.size == size else out.resize(size, Image.Resampling.LANCZOS)

    canvas = _blur_fill(img, size)
    canvas.paste(img, (-ox, -oy))
    return canvas
