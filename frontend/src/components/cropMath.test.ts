// Run with `npm test` (Node's built-in runner; Node strips the types itself).
// Mirrors tests/test_crop_frame.py so browser and server agree on the frame.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  clampFrame,
  defaultFrame,
  imageStyle,
  pan,
  setZoom,
  sourceWidth,
  zoomBounds,
  zoomOf,
  type CropRect,
} from "./cropMath.ts";

const close = (a: number, b: number, eps = 1e-9) =>
  assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);
const is3x4 = (r: CropRect, W: number, H: number) => close((r.h * H) / (r.w * W), 4 / 3, 1e-6);

test("square default is cover, top-anchored", () => {
  assert.deepEqual(defaultFrame(1000, 1000), { x: 0.125, y: 0, w: 0.75, h: 1 });
});

test("9:16 default is the whole photo, centred", () => {
  const r = defaultFrame(900, 1600);
  close(r.h, 1);
  close(r.y, 0);
  close(r.w, 1200 / 900);
  close(r.x, -150 / 900);
});

test("near-3:4 default fills the frame", () => {
  const r = defaultFrame(750, 1010);
  assert.ok(r.x >= 0 && r.x + r.w <= 1 + 1e-9);
});

test("zoom bounds: square is 0.75 to 4", () => {
  assert.deepEqual(zoomBounds(1000, 1000), { min: 0.75, max: 4 });
});

test("zoomOf is 1 at cover and below 1 when zoomed out", () => {
  close(zoomOf(defaultFrame(1000, 1000), 1000, 1000), 1);
  close(zoomOf(defaultFrame(900, 1600), 900, 1600), 900 / 1200);
});

test("pan cannot leave the image when zoomed in", () => {
  const r = pan(setZoom(defaultFrame(1000, 1000), 1000, 1000, 2), 5, 5);
  assert.ok(r.x + r.w <= 1 + 1e-12 && r.y + r.h <= 1 + 1e-12);
});

test("pan keeps a smaller photo inside the frame", () => {
  const r = pan(defaultFrame(900, 1600), 5, 0);
  assert.ok(r.x <= 0 && r.x + r.w >= 1);
});

test("setZoom keeps the anchor point fixed", () => {
  const W = 1000, H = 1000;
  const before = setZoom(defaultFrame(W, H), W, H, 1.5);
  const anchor = { fx: 0.3, fy: 0.4 };
  const after = setZoom(before, W, H, 2, anchor);
  close(before.x + anchor.fx * before.w, after.x + anchor.fx * after.w, 1e-9);
  close(before.y + anchor.fy * before.h, after.y + anchor.fy * after.h, 1e-9);
});

test("setZoom clamps to the zoom bounds", () => {
  const r = setZoom(defaultFrame(1000, 1000), 1000, 1000, 99);
  close(zoomOf(r, 1000, 1000), 4);
});

test("frame stays 3:4 in pixels after any op", () => {
  for (const [W, H] of [[1000, 1000], [900, 1600], [1600, 900]]) {
    let r = defaultFrame(W, H);
    is3x4(r, W, H);
    r = setZoom(r, W, H, 1.7, { fx: 0.2, fy: 0.9 });
    is3x4(r, W, H);
    r = pan(r, -0.3, 0.6);
    is3x4(r, W, H);
    r = setZoom(r, W, H, zoomBounds(W, H).min);
    is3x4(r, W, H);
  }
});

test("clampFrame pulls an out-of-range frame back inside", () => {
  const r = clampFrame({ x: 0.5, y: 0, w: 0.75, h: 1 });
  close(r.x, 0.25);
});

test("imageStyle positions the image under the frame", () => {
  const s = imageStyle({ x: 0.125, y: 0, w: 0.75, h: 1 }, 300, 1000, 1000);
  close(s.width, 400);
  close(s.height, 400);
  close(s.left, -50);
  close(s.top, 0);
});

test("sourceWidth is the frame width in source pixels", () => {
  assert.equal(sourceWidth(defaultFrame(1000, 1000), 1000), 750);
});
