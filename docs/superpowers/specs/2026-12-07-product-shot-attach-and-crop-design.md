# Product Shots: attach an image, crop it as the website shows it

Date: 2026-12-07. Status: implemented (branch feat/product-shot-attach-crop).

## Intent

On the Product Shots tab the owner wants to:

1. Attach an image from their computer, not only use the product's Drive photos.
2. See it the way the website will show it, and crop/zoom it there.
3. Approve, and only then have it uploaded to Supabase: exactly the cropped
   view they saw, so the website shows it as-is.

An attached image is treated as already finished (owner, 2026-12-07): it skips
every adjustment (no preset, no auto-contrast, no colour/rotate controls). Only
crop/zoom applies. Drive photos keep today's adjustments and also gain the crop.

Why: today the editor previews in a 1:1 box, but the storefront shows every
product image in a **3:4 portrait frame**. What the owner sees here is not what
customers see, and there is no way to choose the framing, and no way to publish
a photo that isn't in Drive.

## How the website frames images (the rule we must match)

`retail-inventory/src/storefront/components/BlurFillImage.jsx` with `fit="auto"`
(product cards and the product page, both `aspect-[3/4]`), decided by
`retail-inventory/src/storefront/lib/imageFit.js` `chooseFit`:

- photo as wide as 3:4 or wider (incl. square) → `object-cover object-top`: fills
  the frame, anchored to the top, sides trimmed;
- photo taller than 3:4 by more than 2% (`TALL_TOLERANCE`) → shown whole
  (`object-contain`) over a blurred copy of itself.

Consequence: an image published at exactly 3:4 is shown by the website exactly
as cropped, with nothing trimmed. Every image this feature publishes is 3:4.
When the user zooms out so part of the frame is empty (e.g. a 9:16 photo shown
whole), the empty part is filled the way the website fills it: a blurred,
enlarged copy of the photo (owner choice, 2026-12-07). That fill is baked into
the published 3:4 image, so the site then shows it edge to edge, unchanged.

## Goals

- "Attach image" entry in Product Shots, next to the Drive photos.
- One editor layout for both sources: a 3:4 crop frame with pan and zoom. Drive
  photos also show the existing colour/rotate controls; attached images do not.
- Live "on the website" preview: product card and product-page main image.
- Approve publishes the cropped, edited image through the existing publish path
  (WEBP + 150/600/1200 variants, `productimages` row, "Product Shot" theme,
  20+ display band), plus the existing title-detail save.

## Non-goals

- No adjustments on attached images, not even optional ones.
- No storage of attachments before Approve. Not in Drive (the service account
  cannot create files there, see `tasks/lessons.md` 2026-07-15), not in Supabase.
- No change to the storefront or retail-inventory.
- No crop for other tabs (Backfill, Batch, Quick Generate).
- No free aspect ratio. The crop is locked to 3:4.
- No "AI-generated" option for attached images (owner, 2026-12-07: attachments
  are real photos; they publish with `ai_generated=False` like Drive shots).
- No crop in presets (presets stay colour/rotation; a crop is specific to one photo).

## Anti-goals (failure even if it "works")

- Published image differs from what the preview showed.
- An attached image is altered in any way other than the crop and the WEBP
  encode (e.g. a default preset or auto-contrast sneaking in).
- The backend's memory blows up on a large phone photo.

## Approaches considered

| | Approach | Trade-off | Verdict |
|---|---|---|---|
| A | Browser sends a crop rectangle; server crops (after rotate/straighten for Drive photos). An attached file is sent only on Approve, together with its crop, in one request. | Server does the crop for both sources; no pre-Approve storage or cache. | **Chosen.** |
| B | Browser crops on a canvas and uploads finished pixels. | Splits logic (colour on server, crop in browser); preview can drift; Drive photos need a second path. | Rejected. |
| C | Zoom slider only, always top-anchored, no pan. | Simplest UI; can't place an off-centre garment. | Rejected. |

UI options considered (owner picked the first of each):

- Attach: **tile at the head of the Drive grid** (click / drop / paste) vs. a separate Upload tab.
- Crop: **fixed 3:4 frame, image moves underneath** (Instagram/Shopify style) vs.
  resizable crop box over the full image vs. position buttons only.
- Website view: **live card + product-page preview beside the editor** vs. an Edit/Website toggle.

## Design

### Flow

```
Product picked
 └ grid: [ + Attach image ] [drive1] [drive2] ...
      click/drop/paste file ──► kept in the browser (File + object URL); nothing sent
      click Drive photo ──────► existing warm/preview path
 └ editor
      left:  3:4 crop frame (drag to pan, zoom slider/wheel/pinch, Reset)
      right: Drive photo only: Adjust controls (existing)
             both: On the website (card + product page) · colour · title detail
             · [Approve & publish]
 └ Approve
      Drive photo ──► POST /api/import/publish        { file_id, params, crop, ... }
      Attached    ──► POST /api/import/publish-upload  multipart: file + crop + fields
```

### Crop rectangle (shared)

- `CropModel { x, y, w, h }`: floats, the frame's position in fractions of the
  image the frame shows (Drive: the rendered, post rotate/straighten image;
  attached: the EXIF-oriented file). Fractions make it independent of the
  pixel size the browser displayed. The frame may extend past the image when
  zoomed out, so `x`, `y` may be negative and `w`, `h` may exceed 1.
  Validation: `w > 0`, `h > 0`; the frame is 3:4 in pixels (`h*H / (w*W)`
  within 1% of 4/3); its size lies between 4x zoom (a quarter of cover) and
  "whole photo fits" (contain); along each axis the photo either covers the
  frame or sits inside it (1e-6 slack). Out of bounds -> 422.
- `edit_pipeline.crop_to_frame(img, rect) -> Image`: pure. Output size =
  frame in source pixels, forced to exact 3:4 (height = `round(width * 4/3)`).
  - Frame fully inside the image -> plain crop.
  - Otherwise -> canvas of that size: background = the photo scaled to cover
    the canvas, enlarged 1.25x around the centre, Gaussian blur with radius
    about 10% of canvas width, composited at 80% opacity over `#FAFAF9`
    (storefront-cream); the sharp photo pasted at its frame position on top.
    This mirrors `BlurFillImage` (`object-cover scale-125 blur-2xl opacity-80`
    over `bg-storefront-cream`). Exact blur radius is a builder call; it only
    has to look like the site, not match it pixel for pixel.
  Unit-tested.
- The browser and the server use the same rect on the same image, so the
  published crop is what the frame showed.

### Backend

- **Drive photos:** `ImportPublishRequest` gains optional `crop: CropModel | None`.
  Present → `_render` → `crop_to_frame` → existing publish. Absent → unchanged
  behaviour. Crop is **not** an `EditParams` field, so presets never store it.
  `/preview` is unchanged: it returns the full edited image and the browser
  draws the frame over it.
- **Attached images:** new `POST /api/import/publish-upload` (plain `def`, see
  lessons 2026-10-21; read via `UploadFile.file.read()`). Multipart fields:
  `file`, `productid`, `color`, `crop` (JSON, required), and the title-detail
  fields `TitleDetailFields` carries. Steps:
  1. Reject > 25 MB (413) before decoding.
  2. Decode with Pillow; non-image/undecodable → 415 with a message naming the
     accepted types; `DecompressionBombError` → 413. Keep `MAX_IMAGE_PIXELS` on.
  3. `normalize_source` (EXIF orientation, RGB). **No other edit.**
  4. `crop_to_frame` → PNG → existing `publish.upload_web_images` →
     `productimages_repo.insert` (theme "Product Shot", next 20+ order) →
     `save_title_detail`. Same response model as `/publish`.
  Nothing is stored before step 4, and nothing is cached.
- Peak memory: one decoded image plus its crop. A 48 MP phone photo is ~150 MB
  RGB; acceptable on HF, and publish already caps the display WEBP at 2048 px.
  Builder may downscale to a 4096 px long side after the crop if measurement
  says it's needed.

### Frontend (`frontend/src/components/ProductShotsTab.tsx`)

- **Attach tile:** first cell of the Drive grid, same size as thumbnails, dashed
  border, upload icon, "Attach image · drop or paste". Click (picker,
  `image/jpeg,image/png,image/webp`), drop, or Cmd/Ctrl+V while the grid is
  shown. Client-side check of type and 25 MB with an inline message. The file
  stays in browser memory as a grid item (object URL thumbnail, "attached"
  badge, filename) so it can be reopened; object URLs are revoked when the
  product changes or the tab unmounts.
- **Editor for an attached image:** frame shows the object URL directly (browsers
  apply EXIF orientation by default, matching `normalize_source`). No server
  preview, no Adjust panel, no preset applied.
- **Crop frame (both sources):** 3:4 box; image positioned with CSS `transform`
  (translate + scale); outside dimmed.
  - Default = what the website does today (`chooseFit` rule, 2% tolerance):
    photo as wide as 3:4 or wider -> cover, top-anchored, centred
    horizontally; taller photo -> whole photo, centred, blur-filled sides. An
    untouched crop publishes what the site would have shown anyway.
  - Min zoom = whole photo visible (contain); max 4x cover. Below cover, the
    empty area shows the blur fill live (CSS, same recipe as the storefront)
    in the frame and in both website previews.
  - Pan by drag (pointer events, 3 px threshold); zoom by slider, wheel,
    trackpad pinch (Ctrl+wheel) and touch pinch. Clamp per axis: where the
    photo is bigger than the frame it must cover it; where smaller it must
    stay inside it.
  - Visible zoom slider with value and a Reset button. Frame is focusable:
    arrows pan (Shift = bigger step), +/− zoom. Controls ≥ 44 px, visible focus.
  - Drive photos only: rotate/straighten change the image's shape, so they
    reset the crop. Colour changes don't.
  - Low-res warning when the crop's source width is under 1200 px (largest
    storefront variant width; 1600 px tall at 3:4): "Crop is N px wide — may
    look soft on the website."
- **On the website:** two renderings reusing the crop transform: a product card
  (3:4 image, product name, muted price placeholder, ~180 px wide) and the
  product-page main image (~280 px wide). Heading "On the website".
- **Approve & publish:** the existing Publish button, renamed. Disabled while a
  preview renders or a publish is in flight; spinner while publishing (an
  attached file uploads now, so it can take a few seconds). Success: existing
  notice, item marked done, back to grid.
- `api.ts`: `CropRect` type, `crop` on `publishImportShot`, new
  `publishAttachedShot(file, fields)`.

### Error handling

- Wrong type / too big: inline at the tile before any request; server repeats
  the checks (413/415) and the message is shown in the existing alert.
- Publish failure: unchanged (error shown, editor stays open, file still held,
  so Approve can be retried).

## Tests

- Unit: `crop_to_frame` (rect → pixel box, exact 3:4, clamping at edges,
  full-width rect); `CropModel` validation.
- API (`tests/test_import_shots_api.py` style, storage/DB faked as that file
  already does):
  - `/publish` with crop → uploaded image is 3:4 and is the expected region
    (synthetic image with distinct coloured quadrants); without crop →
    unchanged.
  - `/publish-upload` happy path; output pixels equal the cropped input (no
    autocontrast or other edit: compare against a crop of the original);
    EXIF-rotated JPEG is cropped in its displayed orientation; a zoomed-out
    frame on a 9:16 image gives a 3:4 output whose centre strip equals the
    photo and whose sides are blur fill; > 25 MB → 413;
    non-image → 415; missing/invalid crop → 422.
- Frontend: crop math (transform ↔ rect) as a pure function with tests if the
  frontend has a runner (check `frontend/package.json`). Manual: Playwright CLI
  screenshots of both editor variants at desktop and 375 px.

## Calls made after the builder review (designer's calls, owner may override)

- **Title detail draft** for an attached image keeps drafting from the
  product's Drive originals (`AutoTitleDetailField` unchanged). The attached
  file is not stored before Approve, so it cannot feed a draft.
- **Products with no Drive folder:** the Attach tile still shows. The
  `drive-images` 404 becomes a quiet note in the grid ("No Drive folder —
  attach an image") instead of an error alert.
- **Straighten corners (Drive photos):** the crop may include the white wedges
  that straightening adds, as publishing does today. No inscribed-rectangle math.
- **HEIC:** not supported (would need `pillow-heif`). The tile's message says
  "JPEG, PNG or WEBP"; iPhone shares usually convert to JPEG.

## Left to the builder

- Component split (e.g. `CropFrame.tsx`, `StorefrontPreview.tsx`).
- Exact styling within the existing design tokens.
- Whether to reuse `DropZone` directly or only its helpers.
- Exact limit for any post-crop downscale (see Peak memory).
- Zoom step sizes and the pan step for arrow keys.
