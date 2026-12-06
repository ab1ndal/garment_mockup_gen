"""Shared publish path for approved mockups.

Uploads the display WEBP and 150/600/1200px WEBP size variants to the public
``mockups`` bucket (plus a full-size WEBP when the output is larger than the
display cap; no PNG is kept) and *appends* a new
``productimages`` row — every approve is kept, so multiple designs for the same
``(productid, color, phototheme)`` coexist instead of overwriting one another.
The display order (the next append position) is baked into the Storage key, so
each design also gets its own permanent object. Also writes a
``mockup_variations`` audit row and flips ``mockups.base_mockup``. Used by both
``/generate/approve`` (Phase 3) and the Phase 7 backfill flow — one publish
path, no duplication.
"""

from __future__ import annotations

import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from io import BytesIO

from PIL import Image

from mockup_generator.db import productimages_repo, publish_repo
from mockup_generator.integrations import storage_client
from mockup_generator.timing import format_timings, timed

log = logging.getLogger(__name__)

_WEBP_QUALITY = 85

# Longest side of the web display variant. A larger output also keeps a
# full-size ``_full`` copy (below); this display copy only ever feeds an <img>
# on the storefront, where 2048 is already generous. Beyond it the encode cost
# climbs faster than the value: a 4K re-encode holds the decoded RGB buffer
# plus libwebp's own ARGB copy at once, ~227 MB per call against a 512 MB
# instance.
_WEBP_MAX_SIDE = 2048

# Approvals arrive on FastAPI's request threadpool, which is far wider than this
# box can afford for full-resolution image work — two concurrent 4K encodes plus
# the batch drainers is what tripped the memory limit. Two at a time keeps the
# peak bounded without making a reviewer wait on a queue in practice, since
# approvals are hand-driven one card at a time.
_ENCODE_SLOTS = threading.Semaphore(2)

# An output larger than _WEBP_MAX_SIDE also keeps a full-size copy as
# ``{key}_full.webp`` for promotional material, the only use beyond the
# storefront (owner, 2026-12-06). It replaces the archival PNG, which cost ~5 MB
# a publish and was never read. Quality 92 keeps it print-grade at a tenth of the
# PNG size. A full-size encode is the memory peak the cap above avoids, so only
# one runs at a time across approvals.
_FULL_SUFFIX = "_full"
_FULL_QUALITY = 92
_FULL_ENCODE_SLOT = threading.Semaphore(1)

# Fixed-width copies the storefront requests as ``{key}_{width}.webp`` instead of
# resizing on the fly. The naming is a contract with the storefront and the
# backfill script — do not change one side alone.
_VARIANT_WIDTHS = (150, 600, 1200)
_VARIANT_QUALITY = 80
# Keys carry a per-publish random suffix and are never rewritten, so browsers
# and the CDN can cache them for a year.
_VARIANT_CACHE_CONTROL = "31536000"


# Google requires AI-generated images to carry this IPTC value, and Pillow keeps no
# metadata through a re-encode, so every WEBP copy gets it written explicitly.
# https://support.google.com/merchants/answer/14743464
AI_IMAGE_XMP = (
    '<?xpacket begin="\ufeff" id="W5M0MpCehiHzreSzNTczkc9d"?>'
    '<x:xmpmeta xmlns:x="adobe:ns:meta/">'
    '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
    '<rdf:Description rdf:about="" '
    'xmlns:Iptc4xmpExt="http://iptc.org/std/Iptc4xmpExt/2008-02-29/" '
    'Iptc4xmpExt:DigitalSourceType='
    '"http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia"/>'
    '</rdf:RDF></x:xmpmeta><?xpacket end="r"?>'
).encode("utf-8")


def _webp_bytes(img: Image.Image, quality: int, xmp: bytes = b"") -> bytes:
    buf = BytesIO()
    img.save(buf, format="WEBP", quality=quality, xmp=xmp)
    return buf.getvalue()


def _encode_webp(png: bytes) -> bytes:
    """Re-encode PNG bytes to lossy WEBP (quality 85) for web display,
    downscaled to ``_WEBP_MAX_SIDE``. Smaller images are left as they are."""
    with _ENCODE_SLOTS, Image.open(BytesIO(png)) as img:
        img.thumbnail((_WEBP_MAX_SIDE, _WEBP_MAX_SIDE))
        return _webp_bytes(img, _WEBP_QUALITY)


def _encode_web_images(png: bytes, key: str, xmp: bytes = b"") -> list[tuple[str, bytes, str | None]]:
    """Encode the display WEBP and its size variants as ``(key, bytes,
    cache_control)``, display first, then the full-size copy when the source
    is larger than ``_WEBP_MAX_SIDE``.

    The PNG is decoded once, capped at ``_WEBP_MAX_SIDE``, and every encode
    derives from that copy; only one resized copy is alive at a time. Holds an
    encode slot for the decode only — the results are small enough to keep while
    they upload.
    """
    with _ENCODE_SLOTS, Image.open(BytesIO(png)) as img:
        full = None
        if max(img.size) > _WEBP_MAX_SIDE:
            with _FULL_ENCODE_SLOT:
                full = (f"{key}{_FULL_SUFFIX}", _webp_bytes(img, _FULL_QUALITY, xmp),
                        _VARIANT_CACHE_CONTROL)
        img.thumbnail((_WEBP_MAX_SIDE, _WEBP_MAX_SIDE))
        encoded = [(key, _webp_bytes(img, _WEBP_QUALITY, xmp), None)]
        # Palette images would resize with NEAREST (Pillow forces it for "P").
        src = img.convert("RGBA") if img.mode in ("P", "1") else img
        for width in _VARIANT_WIDTHS:
            # Never enlarge: a narrower source keeps its own size under this key.
            if src.width > width:
                height = max(1, round(src.height * width / src.width))
                variant = src.resize((width, height), Image.LANCZOS)
            else:
                variant = src
            encoded.append((f"{key}_{width}", _webp_bytes(variant, _VARIANT_QUALITY, xmp),
                            _VARIANT_CACHE_CONTROL))
            del variant
    if full:
        encoded.append(full)
    return encoded


def upload_web_images(productid: str, png: bytes, key: str,
                      timings: dict[str, int] | None = None,
                      *, ai_generated: bool = False) -> str:
    """Upload the display WEBP ``{key}.webp`` plus its fixed-width variants and
    return the display WEBP's public URL.

    ``ai_generated`` marks every copy as AI-made. The Drive product shot import
    publishes real photos, so it leaves this off.

    Call before inserting the ``productimages`` row so a live row always has its
    variants. Uploads run in parallel, outside the encode slot; every one settles
    before this returns or raises, so a failure leaves nothing still running.
    Stage durations go into ``timings`` when given.
    """
    t = {} if timings is None else timings

    def upload(k: str, data: bytes, cache: str | None):
        # "upload_webp" for the display copy, "upload_webp_600" for a variant.
        with timed(t, f"upload_webp{k[len(key):]}"):
            return storage_client.upload_mockup(productid, data, k, ext="webp",
                                                content_type="image/webp",
                                                cache_control=cache)

    with timed(t, "encode_webp"):
        encoded = _encode_web_images(png, key, AI_IMAGE_XMP if ai_generated else b"")
    with timed(t, "upload_webp_all"), ThreadPoolExecutor(max_workers=len(encoded)) as pool:
        futures = [pool.submit(upload, k, data, cache) for k, data, cache in encoded]
    _path, public_url = futures[0].result()
    for f in futures[1:]:
        f.result()
    return public_url


def build_photo_theme(theme_name: str | None, aspect_ratio: str | None) -> str:
    """Dedup photo-theme string: label, plus ``·<aspect>`` for non-1:1."""
    label = (theme_name or productimages_repo.DEFAULT_THEME).strip() \
        or productimages_repo.DEFAULT_THEME
    if aspect_ratio and aspect_ratio != "1:1":
        return f"{label}·{aspect_ratio}"
    return label


def publish_image(
    db, *, productid: str, png: bytes, color: str | None,
    theme_name: str | None, aspect_ratio: str | None, created_by: str | None,
    prompt_text: str | None = None, prompt_id: int | None = None,
    display_order: int | None = None,
) -> dict:
    """Publish ``png`` for ``productid`` + ``color``. Returns
    ``{"image_url", "variation_id"}``.

    ``display_order`` lets a caller that already holds it (fetched while it was
    waiting on something else) skip the lookup. Logs one line with every
    stage's duration, success or failure."""
    timings: dict[str, int] = {}
    start = time.perf_counter()
    outcome = "failed"
    try:
        result = _publish_image(
            db, timings, productid=productid, png=png, color=color,
            theme_name=theme_name, aspect_ratio=aspect_ratio, created_by=created_by,
            prompt_text=prompt_text, prompt_id=prompt_id, display_order=display_order,
        )
        outcome = "ok"
        return result
    finally:
        timings["total"] = round((time.perf_counter() - start) * 1000)
        log.info("publish timing productid=%s outcome=%s png_bytes=%d %s",
                 productid, outcome, len(png), format_timings(timings))


def _publish_image(
    db, timings: dict[str, int], *, productid: str, png: bytes, color: str | None,
    theme_name: str | None, aspect_ratio: str | None, created_by: str | None,
    prompt_text: str | None, prompt_id: int | None, display_order: int | None,
) -> dict:
    theme = build_photo_theme(theme_name, aspect_ratio)

    # Append: never overwrite a prior design. The next display order goes into
    # the Storage key so each variant gets its own permanent object.
    if display_order is None:
        with timed(timings, "next_order"):
            order = productimages_repo.next_display_order(db, productid)
    else:
        order = display_order
    slug = storage_client.slugify(color)
    stem = "_".join(p for p in (slug, str(order)) if p)
    key = f"{stem}_{storage_client.short_hex()}"
    public_url = upload_web_images(productid, png, key, timings, ai_generated=True)

    with timed(timings, "write_rows"):
        variation_id = publish_repo.write_rows(
            db, productid=productid, imageurl=public_url, color=color, theme=theme,
            displayorder=order, prompt_text=prompt_text, prompt_id=prompt_id,
            created_by=created_by,
        )
    return {"image_url": public_url, "variation_id": variation_id}
