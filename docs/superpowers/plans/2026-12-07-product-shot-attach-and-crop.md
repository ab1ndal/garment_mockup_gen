# Product Shots: Attach and Crop Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** In Product Shots, crop any photo (Drive or attached from the computer) in a 3:4 website-shaped frame with a live storefront preview, and publish exactly that view on Approve.

**Architecture:** The browser keeps a crop frame as fractions of the image (`CropRect`) and draws it with CSS. On Approve the server validates the frame against the real image size and produces the 3:4 output with a pure Pillow function (`crop_to_frame`), blur-filling any empty area the way the storefront does, then reuses the existing WEBP publish path. Drive photos keep their adjustment pipeline (`/api/import/publish` + `crop`); attached files go to a new multipart route (`/api/import/publish-upload`) that applies no adjustment.

**Tech Stack:** FastAPI, Pydantic, Pillow, pytest; React 18 + TypeScript + Vite + Tailwind 4; Vitest (new, dev only).

**Spec:** `docs/superpowers/specs/2026-12-07-product-shot-attach-and-crop-design.md`

## Global Constraints

- Every published image from this feature is exactly 3:4 (height = `round(width * 4 / 3)`).
- Attached images: no preset, no auto-contrast, no adjustment of any kind. Only EXIF orientation (`edit_pipeline.normalize_source`), crop, and the existing WEBP encode.
- Nothing is stored before Approve. No Drive writes. No server-side cache for attachments.
- Upload limit 25 MB (reuse the value `25 * 1024 * 1024`); accepted types JPEG, PNG, WEBP. HEIC is not supported.
- Blur fill recipe (mirrors storefront `BlurFillImage`): photo scaled to cover the canvas, enlarged 1.25× around the centre, blurred (radius ≈ 10% of canvas width), at 80% opacity over `#FAFAF9`.
- Default frame follows storefront `chooseFit` with `TALL_TOLERANCE = 0.02`: photo with `H/W > (4/3)·1.02` → whole photo (contain), centred; otherwise cover, top-anchored, centred horizontally.
- Zoom range: min = contain (whole photo visible), max = 4× cover.
- Attached images publish with `ai_generated=False` (no AI flag, no checkbox).
- Crop is not part of `EditParams`; presets never store it.
- Routes doing sync work are plain `def` (lessons 2026-10-21); read uploads with `UploadFile.file.read()`.
- Low-resolution warning when the frame's source width < 1200 px.
- UI: touch targets ≥ 44 px, visible focus rings, every gesture has a visible control or key alternative.

## Review Focus

1. **Browser float rounding on a frame at the edge** (e.g. `x + w = 1.0000003`): must be accepted and clamped, not 422. Test in Task 1 (`test_validate_frame_clamps_float_slack`).
2. **EXIF-rotated phone JPEG**: the crop must apply to the image as displayed (portrait), not as stored. Test in Task 3 (`test_publish_upload_respects_exif_orientation`).
3. **Rotate/straighten after cropping a Drive photo**: the image changes shape, so an old frame would be out of bounds; the UI must reset the frame, and the server must reject a stale one with 422 instead of publishing a wrong crop. Test in Task 2 (`test_publish_rejects_frame_out_of_bounds`).
4. **Image smaller than the frame on one axis only** (a 9:16 photo zoomed out between contain and cover): the blur fill must cover just the empty side strips. Test in Task 1 (`test_crop_to_frame_blur_fills_sides_of_tall_photo`).
5. **Switching product with attached files still listed**: object URLs must be revoked and the attached items dropped, so they can't be published against the wrong product. Covered by Task 5 Step 4 manual check (no frontend component test harness).

## File Structure

- `mockup_generator/generation/crop_frame.py` (create): `CropRect`, `validate_frame`, `default_frame`, `crop_to_frame`. Pure geometry + Pillow; no I/O. Separate from `edit_pipeline.py` because it serves both sources and has its own rules.
- `backend/schemas.py` (modify): `CropModel`; `crop` on `ImportPublishRequest`.
- `backend/routers/import_shots.py` (modify): crop on `/publish`; new `/publish-upload`.
- `frontend/src/components/cropMath.ts` (create): the same frame geometry for the browser.
- `frontend/src/components/cropMath.test.ts` (create): Vitest tests.
- `frontend/src/components/CropFrame.tsx` (create): the 3:4 pan/zoom editor.
- `frontend/src/components/StorefrontPreview.tsx` (create): card + product-page renderings of a frame.
- `frontend/src/components/ProductShotsTab.tsx` (modify): attach tile, attached items, editor wiring.
- `frontend/src/api.ts` (modify): `CropRect`, `crop` on `publishImportShot`, `publishAttachedShot`.
- `frontend/package.json` (modify): `vitest` dev dependency, `"test": "vitest run"`.

---

### Task 1: Frame geometry and crop on the server

**Files:**
- Create: `mockup_generator/generation/crop_frame.py`
- Test: `tests/test_crop_frame.py`

**Interfaces:**
- Produces:
  - `@dataclass(frozen=True) class CropRect: x: float; y: float; w: float; h: float` — frame position/size as fractions of the image (may be < 0 or > 1 when zoomed out).
  - `SLACK = 1e-4`, `MAX_ZOOM = 4.0`, `TALL_TOLERANCE = 0.02`, `CREAM = (250, 250, 249)`.
  - `class FrameError(ValueError)`.
  - `validate_frame(rect: CropRect, width: int, height: int) -> CropRect` — returns the rect clamped within `SLACK`, raises `FrameError(message)` otherwise.
  - `default_frame(width: int, height: int) -> CropRect`.
  - `crop_to_frame(img: Image.Image, rect: CropRect) -> Image.Image` — RGB, exactly 3:4; calls `validate_frame` first.

Geometry (pixels; `W, H` image size): `cover_w = min(W, H*3/4)`, `contain_w = max(W, H*3/4)`; frame `fw = w*W`, `fh = h*H`. Valid when: `abs(fh/fw - 4/3) <= 0.01 * 4/3`; `cover_w / MAX_ZOOM <= fw <= contain_w` (±SLACK·W); per axis, if the frame is not larger than the image on that axis it lies inside it (`0 <= x`, `x + w <= 1`), else the image lies inside the frame (`x <= 0`, `x + w >= 1`); same for y.

- [ ] **Step 1: Write the failing tests** in `tests/test_crop_frame.py`. Use a synthetic image with four solid quadrants (red TL, green TR, blue BL, white BR) so regions are checkable by sampling pixels.

```python
def test_default_frame_square_is_cover_top_anchored():
    r = default_frame(1000, 1000)
    assert r == pytest.approx(CropRect(x=0.125, y=0.0, w=0.75, h=1.0))

def test_default_frame_9x16_is_contain_centred():
    r = default_frame(900, 1600)          # H/W 1.78 > 4/3*1.02
    assert r.y == pytest.approx(0.0) and r.h == pytest.approx(1.0)
    assert r.w == pytest.approx(1200 / 900) and r.x == pytest.approx(-(1200 - 900) / 2 / 900)

def test_default_frame_near_3x4_is_cover():
    r = default_frame(750, 1010)          # within 2% of 3:4
    assert 0 <= r.x and r.x + r.w <= 1 + 1e-9

def test_crop_to_frame_inside_is_plain_crop():
    img = quadrants(800, 800)
    out = crop_to_frame(img, CropRect(x=0.0, y=0.0, w=0.375, h=0.5))  # 300x400 top-left
    assert out.size == (300, 400)
    assert out.getpixel((150, 200)) == (255, 0, 0)

def test_crop_to_frame_output_is_exact_3x4():
    out = crop_to_frame(quadrants(1001, 999), default_frame(1001, 999))
    assert out.height == round(out.width * 4 / 3)

def test_crop_to_frame_blur_fills_sides_of_tall_photo():
    img = quadrants(900, 1600)
    out = crop_to_frame(img, default_frame(900, 1600))
    assert out.size == (1200, 1600)
    assert out.getpixel((150 + 450 // 2, 400)) == (255, 0, 0)      # sharp photo in centre strip
    side = out.getpixel((20, 400))
    assert side != (255, 0, 0) and side != CREAM                    # blurred, tinted fill

def test_validate_frame_clamps_float_slack():
    r = validate_frame(CropRect(x=0.25, y=0.0, w=0.7500003, h=1.0000002), 1000, 1000)
    assert r.x + r.w <= 1.0 and r.h <= 1.0

@pytest.mark.parametrize("rect", [
    CropRect(0, 0, 0.5, 0.5),        # 1:1 frame, not 3:4
    CropRect(0.5, 0, 0.75, 1.0),     # runs off the right edge while smaller than image
    CropRect(0, 0, 0.1, 0.1333),     # zoom beyond 4x
    CropRect(-1, -1, 3, 4),          # larger than contain
])
def test_validate_frame_rejects(rect):
    with pytest.raises(FrameError):
        validate_frame(rect, 1000, 1000)
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `poetry run pytest tests/test_crop_frame.py -q`
Expected: FAIL with `ModuleNotFoundError: mockup_generator.generation.crop_frame`.

- [ ] **Step 3: Implement `crop_frame.py`** with the interfaces above.
  - `validate_frame`: check, then clamp each coordinate into its allowed range when the overshoot is ≤ SLACK; the error message names which rule failed and the values (e.g. `"frame runs past the right edge: x+w=1.25"`).
  - `crop_to_frame`: `out_w = round(rect.w * W)`, `out_h = round(out_w * 4 / 3)`, frame origin `(round(rect.x * W), round(rect.y * H))`. If the frame is inside the image on both axes → `img.crop(box)` then resize to `(out_w, out_h)` only if rounding left it off by ≥ 1 px. Otherwise build the blur fill: compute the background from a downscaled copy (long side ≤ 256 px) — cover-scale to canvas, ×1.25 centred, `GaussianBlur(radius=0.1 * small_w)`, resize up to `(out_w, out_h)` — then `Image.blend(Image.new("RGB", size, CREAM), bg, 0.8)`, then paste `img` at `(-origin_x, -origin_y)`. Blurring the small copy keeps it fast on a 4000 px canvas.

- [ ] **Step 4: Run tests to verify they pass**

Run: `poetry run pytest tests/test_crop_frame.py -q`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add mockup_generator/generation/crop_frame.py tests/test_crop_frame.py
git commit -m "Add 3:4 crop frame with storefront-style blur fill"
```

---

### Task 2: Crop on the Drive publish route

**Files:**
- Modify: `backend/schemas.py` (near `ImportPublishRequest`, ~line 434)
- Modify: `backend/routers/import_shots.py` (`publish_shot`)
- Test: `tests/test_import_shots_api.py`

**Interfaces:**
- Consumes: `CropRect`, `crop_to_frame`, `FrameError` (Task 1).
- Produces: `class CropModel(BaseModel): x: float; y: float; w: float = Field(gt=0); h: float = Field(gt=0)` (finite floats; `allow_inf_nan=False`); `ImportPublishRequest.crop: CropModel | None = None`. Task 3 reuses `CropModel`.

- [ ] **Step 1: Write the failing tests** (same fixture style as the file: monkeypatch `_render` to return PNG bytes of a known image, e.g. `quadrants(800, 800)` encoded; capture `upload_web_images`'s `png`).

```python
def test_publish_with_crop_uploads_3x4_region(client, monkeypatch):
    # crop {x:0, y:0, w:0.375, h:0.5} on 800x800 quadrants
    ...
    assert r.status_code == 200
    out = Image.open(BytesIO(calls["upload"]["png"]))
    assert out.size == (300, 400) and out.getpixel((150, 200)) == (255, 0, 0)

def test_publish_without_crop_is_unchanged(client, monkeypatch):
    # existing behaviour: uploaded png == _render output, byte for byte

def test_publish_rejects_frame_out_of_bounds(client, monkeypatch):
    # crop {x:0.5, y:0, w:0.75, h:1.0} on 800x800
    assert r.status_code == 422
    assert "edge" in r.json()["detail"]
    # upload_web_images and productimages_repo.insert not called
```

- [ ] **Step 2: Run to verify they fail**

Run: `poetry run pytest tests/test_import_shots_api.py -q`
Expected: the crop test FAILS (crop ignored, uploaded image is 800×800); the 422 test FAILS (200).

- [ ] **Step 3: Implement.** Add `CropModel` and `crop` field. In `publish_shot`, when `req.crop` is set: decode `_render`'s PNG, `crop_to_frame`, re-encode PNG; `FrameError` → `HTTPException(422, detail=str(exc))`. Do this before `next_product_shot_order` so a bad frame touches nothing.

- [ ] **Step 4: Run to verify they pass**

Run: `poetry run pytest tests/test_import_shots_api.py tests/test_crop_frame.py -q`
Expected: all PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/schemas.py backend/routers/import_shots.py tests/test_import_shots_api.py
git commit -m "Crop Drive product shots to the chosen 3:4 frame on publish"
```

---

### Task 3: Publish an attached image

**Files:**
- Modify: `backend/routers/import_shots.py`
- Test: `tests/test_import_shots_api.py`

**Interfaces:**
- Consumes: `CropModel` (Task 2), `crop_to_frame`, `FrameError`, `CropRect` (Task 1), `edit_pipeline.normalize_source`, `publish.upload_web_images`, `productimages_repo.next_product_shot_order` / `insert`, `save_title_detail`.
- Produces: `POST /api/import/publish-upload` (plain `def`), multipart fields `file: UploadFile`, `productid: str`, `color: str | None`, `crop: str` (JSON of `CropModel`), `title_detail: str | None`, `expected_title_detail: str | None`, `title_detail_edited: bool = False`. Response `ImportPublishResponse`. Constants `_MAX_ATTACH_BYTES = 25 * 1024 * 1024`, `_ATTACH_FORMATS = {"JPEG", "PNG", "WEBP"}`.

- [ ] **Step 1: Write the failing tests** (monkeypatch `upload_web_images`, `next_product_shot_order`, `insert`, `save_title_detail` as the existing test does; build uploads in memory with Pillow).

```python
def test_publish_upload_crops_without_any_adjustment(client, monkeypatch):
    # low-contrast 600x800 JPEG→ use PNG to avoid JPEG loss; crop = full frame {0,0,1,1}
    out = Image.open(BytesIO(calls["upload"]["png"]))
    assert list(out.getdata()) == list(src.getdata())   # autocontrast would change these

def test_publish_upload_respects_exif_orientation(client, monkeypatch):
    # 800x600 JPEG with EXIF Orientation=6 (displays as 600x800); crop {0,0,1,1}
    assert Image.open(BytesIO(calls["upload"]["png"])).size == (600, 800)

def test_publish_upload_blur_fills_tall_photo(client, monkeypatch):
    # 900x1600 PNG, crop = default_frame(900, 1600) → output 1200x1600

def test_publish_upload_too_large_is_413(client, monkeypatch):
    monkeypatch.setattr(im, "_MAX_ATTACH_BYTES", 10)

def test_publish_upload_non_image_is_415(client): ...
def test_publish_upload_gif_is_415(client): ...           # decodable but not an accepted type
def test_publish_upload_bad_crop_json_is_422(client): ...
def test_publish_upload_frame_out_of_bounds_is_422(client): ...  # nothing uploaded or inserted
```

- [ ] **Step 2: Run to verify they fail**

Run: `poetry run pytest tests/test_import_shots_api.py -q -k publish_upload`
Expected: FAIL with 404 (route absent).

- [ ] **Step 3: Implement `publish_upload`.** Order: read bytes → size check (413 "Image is larger than 25 MB.") → `Image.open` + `verify()`; format not in `_ATTACH_FORMATS` or any decode error → 415 "Attach a JPEG, PNG or WEBP image."; `Image.DecompressionBombError` → 413 → parse `crop` with `CropModel.model_validate_json` (`ValidationError` → 422) → `normalize_source(raw)` → `crop_to_frame` (`FrameError` → 422) → PNG → `upload_web_images(productid, png, key)` (key built exactly as `publish_shot` builds it; leave `ai_generated` at its default False) → `insert(... theme=_PRODUCT_SHOT_THEME ...)` → `save_title_detail`. Factor the shared key/upload/insert/title tail of `publish_shot` into one private helper `_publish_png(db, productid, color, png, title fields) -> ImportPublishResponse` and call it from both routes.

- [ ] **Step 4: Run to verify they pass**

Run: `poetry run pytest -q`
Expected: whole suite PASS.

- [ ] **Step 5: Commit**

```bash
git add backend/routers/import_shots.py tests/test_import_shots_api.py
git commit -m "Publish an attached product shot cropped to its 3:4 frame"
```

---

### Task 4: Crop frame and storefront preview components

**Files:**
- Modify: `frontend/package.json` (add `vitest` devDependency, script `"test": "vitest run"`)
- Create: `frontend/src/components/cropMath.ts`, `frontend/src/components/cropMath.test.ts`
- Create: `frontend/src/components/CropFrame.tsx`, `frontend/src/components/StorefrontPreview.tsx`

**Interfaces:**
- Produces (`cropMath.ts`, same geometry and constants as Task 1):
  - `export interface CropRect { x: number; y: number; w: number; h: number }`
  - `defaultFrame(W: number, H: number): CropRect`
  - `zoomOf(rect: CropRect, W: number, H: number): number` — `cover_w / (rect.w * W)`; 1 = cover, < 1 zoomed out.
  - `zoomBounds(W: number, H: number): { min: number; max: number }` — min = cover_w/contain_w, max = 4.
  - `setZoom(rect: CropRect, W: number, H: number, zoom: number, anchor?: { fx: number; fy: number }): CropRect` — anchor in frame fractions, default centre; result clamped.
  - `pan(rect: CropRect, W: number, H: number, dxFrame: number, dyFrame: number): CropRect` — deltas in frame fractions (drag px / box px); clamped.
  - `clampFrame(rect: CropRect, W: number, H: number): CropRect` — per-axis rule from Task 1.
  - `imageStyle(rect: CropRect, boxW: number): { width: number; left: number; top: number }` — px for an absolutely positioned `<img>` inside a box of width `boxW` (image width `boxW / rect.w`, left `-rect.x * width`, top `-rect.y * height` with height from W/H).
  - `sourceWidth(rect: CropRect, W: number): number` — `round(rect.w * W)`, for the low-res warning.
- Produces (components):
  - `CropFrame({ src, naturalW, naturalH, value, onChange, label }: { src: string; naturalW: number; naturalH: number; value: CropRect; onChange: (r: CropRect) => void; label: string })`
  - `StorefrontPreview({ src, naturalW, naturalH, frame, productName }: {...; frame: CropRect; productName: string })`
  - `FramedImage({ src, naturalW, naturalH, frame, width })` (exported from `StorefrontPreview.tsx`, used by both components): renders the frame at `width` px: cream background, blurred cover copy (`object-cover`, `scale-125`, `blur-2xl`, `opacity-80`) shown only when `zoomOf < 1`, sharp image positioned with `imageStyle`.

- [ ] **Step 1: Add Vitest and write the failing tests** in `cropMath.test.ts`, mirroring Task 1's cases so both sides agree:

```ts
test("square default is cover, top-anchored", () =>
  expect(defaultFrame(1000, 1000)).toEqual({ x: 0.125, y: 0, w: 0.75, h: 1 }));
test("9:16 default is contain, centred", () => {
  const r = defaultFrame(900, 1600);
  expect(r.h).toBeCloseTo(1); expect(r.w).toBeCloseTo(1200 / 900); expect(r.x).toBeCloseTo(-150 / 900);
});
test("zoom bounds: square min 0.75, max 4", () =>
  expect(zoomBounds(1000, 1000)).toEqual({ min: 0.75, max: 4 }));
test("pan cannot leave the image when zoomed in", () => {
  const r = pan(setZoom(defaultFrame(1000, 1000), 1000, 1000, 2), 1000, 1000, 5, 5);
  expect(r.x + r.w).toBeLessThanOrEqual(1); expect(r.y + r.h).toBeLessThanOrEqual(1);
});
test("pan keeps a smaller photo inside the frame", () => {
  const r = pan(defaultFrame(900, 1600), 900, 1600, 5, 0);
  expect(r.x).toBeLessThanOrEqual(0); expect(r.x + r.w).toBeGreaterThanOrEqual(1);
});
test("setZoom keeps the anchor point fixed", ...);   // image point under anchor same before/after
test("frame stays 3:4 in pixels after any op", ...); // (r.h*H)/(r.w*W) ≈ 4/3
```

- [ ] **Step 2: Run to verify they fail**

Run: `cd frontend && npm install -D vitest && npm test`
Expected: FAIL, cannot resolve `./cropMath`.

- [ ] **Step 3: Implement `cropMath.ts`** to the interfaces.

- [ ] **Step 4: Run to verify they pass**

Run: `cd frontend && npm test`
Expected: all PASS.

- [ ] **Step 5: Implement `CropFrame.tsx` and `StorefrontPreview.tsx`.** Use the existing design tokens and classes in `index.css` (`card`, `img-frame`, `section-label`, `btn-ghost`, `--accent`).
  - CropFrame: a `role="group"` 3:4 box (`aspect-ratio: 3/4`, `touch-action: none`, `tabIndex=0`, `aria-label={label}`, focus ring) holding `FramedImage` at the measured box width (`ResizeObserver`). The area outside the frame is dimmed. Pointer drag pans after a 3 px threshold (pointer capture); two pointers pinch-zoom anchored at their midpoint; wheel with `ctrlKey` zooms at the cursor, plain wheel is left for page scroll. Keys: arrows pan 2% of the frame (Shift 10%); `+`/`=` and `-` zoom by 10%. Below the box: labelled zoom `<input type="range">` from `zoomBounds` with value read-out (e.g. `1.40×`), and a Reset button (`defaultFrame`). Low-res warning text when `sourceWidth < 1200`: `Crop is {n} px wide — may look soft on the website.`
  - StorefrontPreview: heading "On the website"; a product card (FramedImage at 180 px, product name, muted "₹ —" price line) and a product-page main image (FramedImage at 280 px). Read-only, `aria-hidden` on the duplicate images with one visually hidden sentence describing the preview.

- [ ] **Step 6: Verify the build**

Run: `cd frontend && npm run build`
Expected: exits 0, no TypeScript errors.

- [ ] **Step 7: Commit**

```bash
git add frontend/package.json frontend/package-lock.json frontend/src/components/cropMath.ts frontend/src/components/cropMath.test.ts frontend/src/components/CropFrame.tsx frontend/src/components/StorefrontPreview.tsx
git commit -m "Add 3:4 crop frame and storefront preview components"
```

---

### Task 5: Wire attach + crop into Product Shots

**Files:**
- Modify: `frontend/src/api.ts` (near `publishImportShot`, ~line 870)
- Modify: `frontend/src/components/ProductShotsTab.tsx`

**Interfaces:**
- Consumes: `CropRect`, `defaultFrame` (Task 4), `CropFrame`, `StorefrontPreview` (Task 4), `/api/import/publish` `crop` (Task 2), `/api/import/publish-upload` (Task 3).
- Produces (`api.ts`): `export type { CropRect }` re-exported from `cropMath`; `publishImportShot` body gains `crop?: CropRect`; `publishAttachedShot(file: File, b: TitleDetailFields & { productid: string; color: string | null; crop: CropRect })` via `apiUpload` to `/api/import/publish-upload` (append `crop` as `JSON.stringify`, booleans as `String`).

- [ ] **Step 1: Add the API functions** in `api.ts` as above.

- [ ] **Step 2: Change `ProductShotsTab.tsx`.**
  - Local type `type Attached = { id: string; file: File; url: string; name: string }` (`id = crypto.randomUUID()`); state `attached: Attached[]`; editor source becomes a union `{ kind: "drive"; img: ImportImage } | { kind: "attached"; item: Attached }`. The existing warm/preview/release effects run only for `kind === "drive"`.
  - State `frame: CropRect | null` and `natural: { w: number; h: number } | null`. Drive: natural size from the preview `<img>`'s `onLoad` (`naturalWidth/Height`); attached: from the object URL `<img>` `onLoad`. When natural size first arrives or changes (rotate/straighten change the preview's shape) set `frame = defaultFrame(w, h)`. Colour changes keep the frame.
  - Grid: first cell is the Attach tile (same size as thumbnails, dashed border, `UploadIcon`, "Attach image", sub-line "Drop, paste or click · JPEG, PNG or WEBP"). Click opens a hidden `<input type="file" accept="image/jpeg,image/png,image/webp">`; drop on the tile; paste (`window` `paste` listener active while the grid shows and a product is selected). Reject other types or > 25 MB inline under the tile. Each attached file shows as a grid card with its object URL thumbnail, file name and an "attached" pill; clicking opens the editor.
  - On product change (`pickProduct`) and unmount: revoke all object URLs and clear `attached`.
  - `drive-images` 404 (product has no Drive folder): show a quiet note in the grid, "No Drive folder for this product — attach an image.", instead of the error alert. Other errors keep the alert.
  - Editor layout: left = `CropFrame` (Drive: `src={preview}`; attached: `src={item.url}`), with the Original thumbnail kept small above it for Drive only. Right column: Drive only — existing Adjust controls and presets; both — `StorefrontPreview`, colour select, `AutoTitleDetailField`, primary button **Approve & publish**, and (Drive only) "Save current as preset". For attached, the default preset is never applied.
  - Approve: Drive → `publishImportShot({ ..., params, crop: frame })`; attached → `publishAttachedShot(item.file, { productid, color, crop: frame, ...titleFields(...) })`. Disabled while `publishing`, while a Drive preview is rendering, or while `frame` is null. On success, mark done (Drive id or attached id in `published`), show the existing notice, return to grid. On failure keep the editor open and the file held.

- [ ] **Step 3: Verify the build and tests**

Run: `cd frontend && npm run build && npm test`
Expected: both exit 0.

- [ ] **Step 4: Manual check in the running app** (backend `poetry run uvicorn backend.main:app`, frontend `npm run dev`), screenshots with the Playwright CLI (`npx playwright screenshot`) at 1440 px and 375 px:
  - Drive photo: frame defaults to top-anchored cover; drag, slider, Ctrl+wheel and arrow keys move/zoom; rotate resets the frame; previews update live.
  - Attached 9:16 photo: opens whole with blurred sides; zoom in fills; no Adjust panel; Approve publishes. Open the published WEBP URL: it is 3:4 and matches the frame.
  - Attach, then switch product: the attached item is gone.
  - Product with no Drive folder: note shown, Attach works.
  - Keyboard only: tile, frame, slider, Reset, Approve all reachable with visible focus.

- [ ] **Step 5: Update docs.** In `CLAUDE.md`, "Product Title Detail" lists Product Shots as a publishing screen; add one sentence after it: "Product Shots crops every published shot to a 3:4 frame (`mockup_generator/generation/crop_frame.py`), and can publish an attached file, which gets no adjustment." Mark the spec `Status: implemented`.

- [ ] **Step 6: Commit**

```bash
git add frontend/src/api.ts frontend/src/components/ProductShotsTab.tsx CLAUDE.md docs/superpowers/specs/2026-12-07-product-shot-attach-and-crop-design.md
git commit -m "Attach and crop product shots in a website-shaped frame"
```
