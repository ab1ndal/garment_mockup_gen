import pytest
from PIL import Image

from mockup_generator.generation.crop_frame import (
    CREAM, CropRect, FrameError, crop_to_frame, default_frame, validate_frame,
)

RED, GREEN, BLUE, WHITE = (255, 0, 0), (0, 255, 0), (0, 0, 255), (255, 255, 255)


def quadrants(w: int, h: int) -> Image.Image:
    """Red top-left, green top-right, blue bottom-left, white bottom-right."""
    img = Image.new("RGB", (w, h), WHITE)
    img.paste(RED, (0, 0, w // 2, h // 2))
    img.paste(GREEN, (w // 2, 0, w, h // 2))
    img.paste(BLUE, (0, h // 2, w // 2, h))
    return img


def test_default_frame_square_is_cover_top_anchored():
    r = default_frame(1000, 1000)
    assert (r.x, r.y, r.w, r.h) == pytest.approx((0.125, 0.0, 0.75, 1.0))


def test_default_frame_9x16_is_contain_centred():
    r = default_frame(900, 1600)          # H/W 1.78 > 4/3 * 1.02
    assert r.y == pytest.approx(0.0) and r.h == pytest.approx(1.0)
    assert r.w == pytest.approx(1200 / 900)
    assert r.x == pytest.approx(-(1200 - 900) / 2 / 900)


def test_default_frame_near_3x4_is_cover():
    r = default_frame(750, 1010)          # within 2% of 3:4
    assert 0 <= r.x and r.x + r.w <= 1 + 1e-9
    assert 0 <= r.y and r.y + r.h <= 1 + 1e-9


def test_crop_to_frame_inside_is_plain_crop():
    out = crop_to_frame(quadrants(800, 800), CropRect(x=0.0, y=0.0, w=0.375, h=0.5))
    assert out.size == (300, 400)
    assert out.getpixel((150, 200)) == RED


def test_crop_to_frame_output_is_exact_3x4():
    out = crop_to_frame(quadrants(1001, 999), default_frame(1001, 999))
    assert out.height == round(out.width * 4 / 3)


def test_crop_to_frame_blur_fills_sides_of_tall_photo():
    out = crop_to_frame(quadrants(900, 1600), default_frame(900, 1600))
    assert out.size == (1200, 1600)
    assert out.getpixel((150 + 450 // 2, 400)) == RED        # sharp photo in the centre strip
    side = out.getpixel((20, 400))
    assert side not in (RED, CREAM)                           # blurred, tinted fill


def test_validate_frame_clamps_float_slack():
    r = validate_frame(CropRect(x=0.25, y=0.0, w=0.7500003, h=1.0000002), 1000, 1000)
    assert r.x + r.w <= 1.0 and r.h <= 1.0


@pytest.mark.parametrize("rect", [
    CropRect(0, 0, 0.5, 0.5),        # 1:1 frame, not 3:4
    CropRect(0.5, 0, 0.75, 1.0),     # runs off the right edge while smaller than the image
    CropRect(0, 0, 0.1, 0.1333),     # zoomed in beyond 4x
    CropRect(-1, -1, 3, 4),          # larger than "whole photo fits"
])
def test_validate_frame_rejects(rect):
    with pytest.raises(FrameError):
        validate_frame(rect, 1000, 1000)
