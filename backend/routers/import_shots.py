"""No-Gemini import path: edit a product's Drive photos and publish them WEBP-only.

Stateless and product-scoped. Publishes into the reserved 20+ display band as
"Product Shot" rows (productimages only). See
docs/superpowers/specs/2026-07-12-drive-product-shot-import-design.md.
"""

from __future__ import annotations

import base64
import logging
import threading
from collections import OrderedDict
from io import BytesIO

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from PIL import Image
from pydantic import ValidationError
from supabase import Client

from backend.auth import CurrentUser, get_current_user
from backend.deps import get_db
from backend.services.title_detail import save_title_detail
from backend.schemas import (
    CreatePresetRequest, CropModel, ImportDriveImagesResponse, ImportPublishRequest,
    ImportPublishResponse, PresetModel, PresetsResponse, PreviewRequest,
    PreviewResponse, ReleaseRequest, WarmRequest,
)
from mockup_generator.db import edit_presets_repo, productimages_repo, products_repo
from mockup_generator.generation import crop_frame, edit_pipeline, publish
from mockup_generator.generation.edit_pipeline import EditParams
from mockup_generator.integrations import drive_client, storage_client
from mockup_generator.integrations.drive_client import DriveNotConfigured

router = APIRouter(prefix="/api/import", tags=["import"])
log = logging.getLogger(__name__)

_PRODUCT_SHOT_THEME = "Product Shot"
_MAX_ATTACH_BYTES = 25 * 1024 * 1024
# A 25 MB JPEG can still decode to 100+ MP (~450 MB per RGB copy); cap it before decoding.
_MAX_ATTACH_PIXELS = 50_000_000
_ATTACH_FORMATS = {"JPEG", "PNG", "WEBP"}


def _download(file_id: str) -> bytes:
    try:
        return drive_client.download_file(file_id)
    except DriveNotConfigured as exc:
        raise HTTPException(status_code=503, detail="Drive access is not configured on the server") from exc
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=502, detail=f"Could not load the image: {exc}") from exc


_SOURCE_CACHE: "OrderedDict[str, bytes]" = OrderedDict()  # file_id -> PNG-encoded RGB source
_CACHE_CAP = 12
_CACHE_LOCK = threading.Lock()
_INFLIGHT: "dict[str, threading.Event]" = {}


def _decode(png: bytes) -> Image.Image:
    return Image.open(BytesIO(png)).convert("RGB")


def _get_source(file_id: str) -> Image.Image:
    """Return the EXIF-normalised RGB source for a Drive file, downloading and
    caching it (as PNG bytes) on a miss. Concurrent misses on the same file_id
    share ONE download via an in-flight event, so warm + preview never double-hit
    Drive. Rendering itself is cheap now; the Drive download is the cost worth
    caching across a slider-drag's many previews.
    """
    while True:
        with _CACHE_LOCK:
            cached = _SOURCE_CACHE.get(file_id)
            if cached is not None:
                _SOURCE_CACHE.move_to_end(file_id)
                return _decode(cached)
            event = _INFLIGHT.get(file_id)
            if event is None:
                event = threading.Event()
                _INFLIGHT[file_id] = event
                break  # we own the download for this file_id
        # another request is already downloading this file_id; wait, then re-check
        event.wait()
    # owner path: download outside the lock so cache hits / other keys aren't blocked
    try:
        source = edit_pipeline.normalize_source(_download(file_id))
        buf = BytesIO()
        source.save(buf, format="PNG")
        png = buf.getvalue()
    except BaseException:
        with _CACHE_LOCK:
            _INFLIGHT.pop(file_id, None)
        event.set()
        raise
    with _CACHE_LOCK:
        _SOURCE_CACHE[file_id] = png
        _SOURCE_CACHE.move_to_end(file_id)
        while len(_SOURCE_CACHE) > _CACHE_CAP:
            _SOURCE_CACHE.popitem(last=False)
        _INFLIGHT.pop(file_id, None)
    event.set()
    return source


def _release_source(file_id: str) -> None:
    with _CACHE_LOCK:
        _SOURCE_CACHE.pop(file_id, None)


def _render(file_id: str, params_model) -> bytes:
    return edit_pipeline.render(_get_source(file_id),
                                EditParams(**params_model.model_dump()))


def _crop_png(img: Image.Image, crop) -> bytes:
    """Crop to the reviewer's 3:4 frame; a frame that doesn't fit this image is a 422."""
    try:
        out = crop_frame.crop_to_frame(img, crop_frame.CropRect(**crop.model_dump()))
    except crop_frame.FrameError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    buf = BytesIO()
    out.save(buf, format="PNG")
    return buf.getvalue()


@router.get("/products/{productid}/drive-images", response_model=ImportDriveImagesResponse)
def drive_images(productid: str, user: CurrentUser = Depends(get_current_user),
                 db: Client = Depends(get_db)):
    product = products_repo.get_product(db, productid)
    producturl = getattr(product, "producturl", None) if product else None
    if not producturl:
        raise HTTPException(status_code=404, detail="Product has no Drive folder URL")
    fid = drive_client.extract_folder_id(producturl)
    if not fid:
        raise HTTPException(status_code=404, detail="Could not parse the Drive folder from the product URL")
    try:
        return drive_client.list_folder_image_groups(fid)
    except DriveNotConfigured as exc:
        raise HTTPException(status_code=503, detail="Drive access is not configured on the server") from exc


@router.post("/preview", response_model=PreviewResponse)
def preview(req: PreviewRequest, user: CurrentUser = Depends(get_current_user),
            db: Client = Depends(get_db)):
    png = _render(req.file_id, req.params)
    return PreviewResponse(preview="data:image/png;base64," + base64.b64encode(png).decode("ascii"))


@router.post("/warm")
def warm(req: WarmRequest, user: CurrentUser = Depends(get_current_user)):
    """Pre-download + cache the source so the first adjustment is instant too."""
    _get_source(req.file_id)
    return {"status": "ok"}


@router.post("/release")
def release(req: ReleaseRequest, user: CurrentUser = Depends(get_current_user)):
    """Drop the cached source once the user is done editing that image."""
    _release_source(req.file_id)
    return {"status": "ok"}


@router.post("/publish", response_model=ImportPublishResponse)
def publish_shot(req: ImportPublishRequest, user: CurrentUser = Depends(get_current_user),
                 db: Client = Depends(get_db)):
    png = _render(req.file_id, req.params)
    if req.crop is not None:
        png = _crop_png(_decode(png), req.crop)
    return _publish_png(db, req.productid, req.color, png, req.title_detail,
                        req.expected_title_detail, req.title_detail_edited)


@router.post("/publish-upload", response_model=ImportPublishResponse)
def publish_upload(
    productid: str = Form(...),
    color: str | None = Form(None),
    crop: str = Form(...),
    title_detail: str | None = Form(None),
    expected_title_detail: str | None = Form(None),
    title_detail_edited: bool = Form(False),
    file: UploadFile = File(...),
    user: CurrentUser = Depends(get_current_user),
    db: Client = Depends(get_db),
):
    """Publish an attached image exactly as framed: orientation and crop only,
    no adjustment. Nothing is stored before this call."""
    raw = file.file.read(_MAX_ATTACH_BYTES + 1)  # never hold more than the limit
    if len(raw) > _MAX_ATTACH_BYTES:
        raise HTTPException(status_code=413, detail="Image is larger than 25 MB.")
    try:
        with Image.open(BytesIO(raw)) as probe:
            fmt, (pw, ph) = probe.format, probe.size
            probe.verify()
        if fmt not in _ATTACH_FORMATS:
            raise ValueError(f"format {fmt}")
    except Image.DecompressionBombError as exc:
        raise HTTPException(status_code=413, detail="Image has too many pixels.") from exc
    except Exception as exc:  # noqa: BLE001 - any decode failure means "not an image we take"
        raise HTTPException(status_code=415, detail="Attach a JPEG, PNG or WEBP image.") from exc
    if pw * ph > _MAX_ATTACH_PIXELS:
        raise HTTPException(status_code=413, detail=(
            f"Image is {pw * ph / 1e6:.0f} megapixels; the limit is "
            f"{_MAX_ATTACH_PIXELS / 1e6:.0f}. Resize it and attach again."))
    try:
        source = edit_pipeline.normalize_source(raw)
    except Image.DecompressionBombError as exc:
        raise HTTPException(status_code=413, detail="Image has too many pixels.") from exc
    except Exception as exc:  # noqa: BLE001 - any decode failure means "not an image we take"
        raise HTTPException(status_code=415, detail="Attach a JPEG, PNG or WEBP image.") from exc
    try:
        frame = CropModel.model_validate_json(crop)
    except ValidationError as exc:
        raise HTTPException(status_code=422, detail=f"Invalid crop: {exc.errors()[0]['msg']}") from exc
    png = _crop_png(source, frame)
    return _publish_png(db, productid, color, png, title_detail,
                        expected_title_detail, title_detail_edited)


def _publish_png(db: Client, productid: str, color: str | None, png: bytes,
                 title_detail: str | None, expected_title_detail: str | None,
                 title_detail_edited: bool) -> ImportPublishResponse:
    """Upload the web images, add the Product Shot row, then save the title."""
    order = productimages_repo.next_product_shot_order(db, productid)
    slug = storage_client.slugify(color)
    stem = "_".join(p for p in (productid, slug, str(order)) if p)
    key = f"{stem}_{storage_client.short_hex()}"
    url = publish.upload_web_images(productid, png, key)
    productimages_repo.insert(db, productid=productid, imageurl=url,
                              productcolor=color, theme=_PRODUCT_SHOT_THEME,
                              displayorder=order)
    title_warning = save_title_detail(db, productid, title_detail,
                                      expected_title_detail, title_detail_edited)
    return ImportPublishResponse(image_url=url, displayorder=order, title_warning=title_warning)


@router.get("/presets", response_model=PresetsResponse)
def list_presets(user: CurrentUser = Depends(get_current_user), db: Client = Depends(get_db)):
    return PresetsResponse(presets=edit_presets_repo.list_all(db))


@router.post("/presets", response_model=PresetModel)
def create_preset(req: CreatePresetRequest, user: CurrentUser = Depends(get_current_user),
                  db: Client = Depends(get_db)):
    return edit_presets_repo.insert(db, name=req.name, params=req.params.model_dump(),
                                    is_default=req.is_default, created_by=user.id)


@router.put("/presets/{preset_id}/default")
def mark_default(preset_id: int, user: CurrentUser = Depends(get_current_user),
                 db: Client = Depends(get_db)):
    edit_presets_repo.set_default(db, preset_id)
    return {"status": "ok"}


@router.delete("/presets/{preset_id}")
def delete_preset(preset_id: int, user: CurrentUser = Depends(get_current_user),
                  db: Client = Depends(get_db)):
    edit_presets_repo.delete(db, preset_id)
    return {"status": "ok"}
