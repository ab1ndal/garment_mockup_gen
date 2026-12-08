import { test } from "node:test";
import assert from "node:assert/strict";
import { frameIsCurrent } from "./shotReady.ts";

const base = {
  isDrive: true,
  frameSrc: "data:new",
  measuredSrc: "data:new",
  previewParamsKey: '{"hue":0}',
  paramsKey: '{"hue":0}',
};

test("current when the shown image is measured and rendered from these params", () => {
  assert.equal(frameIsCurrent(base), true);
});

test("not current while the new preview's size is still being measured", () => {
  assert.equal(frameIsCurrent({ ...base, measuredSrc: "data:old" }), false);
});

test("not current when the preview was rendered from older params", () => {
  // e.g. a straighten still debouncing, or its preview request failed
  assert.equal(frameIsCurrent({ ...base, paramsKey: '{"hue":0,"straighten_deg":1}' }), false);
});

test("an attached image ignores edit params", () => {
  assert.equal(
    frameIsCurrent({ ...base, isDrive: false, previewParamsKey: null, paramsKey: "x" }),
    true,
  );
});

test("nothing to show is not current", () => {
  assert.equal(frameIsCurrent({ ...base, frameSrc: null, measuredSrc: null }), false);
});
