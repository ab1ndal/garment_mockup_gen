/**
 * The 3:4 frame a product shot is published in, as fractions of the image.
 * Same geometry as the server's mockup_generator/generation/crop_frame.py,
 * which re-checks every frame before cropping.
 *
 * x, y may be negative and w, h may exceed 1 when zoomed out: the frame is then
 * larger than the photo on that axis and the gap is blur-filled, as on the site.
 */
export interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const ASPECT = 4 / 3; // frame height / width
const MAX_ZOOM = 4; // relative to "cover"
// storefront imageFit.js: a photo a few px off 3:4 still fills the frame
const TALL_TOLERANCE = 0.02;

const coverW = (W: number, H: number) => Math.min(W, H / ASPECT);
const containW = (W: number, H: number) => Math.max(W, H / ASPECT);

/** A frame no larger than the photo on an axis stays inside it; a larger one contains it. */
function clampAxis(pos: number, size: number): number {
  return size <= 1 ? Math.min(Math.max(pos, 0), 1 - size) : Math.max(Math.min(pos, 0), 1 - size);
}

export function clampFrame(r: CropRect): CropRect {
  return { ...r, x: clampAxis(r.x, r.w), y: clampAxis(r.y, r.h) };
}

/** What the storefront shows today: a taller-than-3:4 photo whole and centred,
 *  anything else filling the frame, top-anchored and centred horizontally. */
export function defaultFrame(W: number, H: number): CropRect {
  if (H / W > ASPECT * (1 + TALL_TOLERANCE)) {
    const fw = H / ASPECT;
    return { x: -(fw - W) / 2 / W, y: 0, w: fw / W, h: 1 };
  }
  const fw = coverW(W, H);
  return { x: (W - fw) / 2 / W, y: 0, w: fw / W, h: (fw * ASPECT) / H };
}

/** 1 = fills the frame ("cover"), below 1 = zoomed out with blur fill. */
export const zoomOf = (r: CropRect, W: number, H: number) => coverW(W, H) / (r.w * W);

export const zoomBounds = (W: number, H: number) => ({
  min: coverW(W, H) / containW(W, H),
  max: MAX_ZOOM,
});

/** Zoom keeping the image point under `anchor` (fractions of the frame) still. */
export function setZoom(
  r: CropRect,
  W: number,
  H: number,
  zoom: number,
  anchor: { fx: number; fy: number } = { fx: 0.5, fy: 0.5 },
): CropRect {
  const { min, max } = zoomBounds(W, H);
  const fw = coverW(W, H) / Math.min(Math.max(zoom, min), max);
  const w = fw / W;
  const h = (fw * ASPECT) / H;
  const x = r.x + anchor.fx * r.w - anchor.fx * w;
  const y = r.y + anchor.fy * r.h - anchor.fy * h;
  return clampFrame({ x, y, w, h });
}

/** Move the photo by (dx, dy) frame widths/heights; positive moves it right/down. */
export const pan = (r: CropRect, dx: number, dy: number): CropRect =>
  clampFrame({ ...r, x: r.x - dx * r.w, y: r.y - dy * r.h });

/** Size and offset (px) of the photo inside a frame drawn `boxW` px wide. */
export function imageStyle(r: CropRect, boxW: number, W: number, H: number) {
  const width = boxW / r.w;
  const height = (width * H) / W;
  return { width, height, left: -r.x * width, top: -r.y * height };
}

/** Frame width in source pixels, for the low-resolution warning. */
export const sourceWidth = (r: CropRect, W: number) => Math.round(r.w * W);
