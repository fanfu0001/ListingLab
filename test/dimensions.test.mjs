import assert from "node:assert/strict";
import {
  GPT_IMAGE_2_LIMITS,
  isNativeGptImage2Size,
  planImageDimensions
} from "../server/dimensions.mjs";

assert.equal(isNativeGptImage2Size(2000, 2000), true);
assert.equal(isNativeGptImage2Size(970, 600), false);
assert.equal(isNativeGptImage2Size(3840, 2160), true);
assert.equal(isNativeGptImage2Size(4096, 2160), false);

const square = planImageDimensions({ presetId: "amazon-square" });
assert.equal(square.finalSize, "2000x2000");
assert.equal(square.apiSize, "2000x2000");
assert.equal(square.requiresPostProcessing, false);

const aplus = planImageDimensions({ presetId: "aplus-standard", targetWidth: 970, targetHeight: 600 });
assert.equal(aplus.finalSize, "970x600");
assert.equal(aplus.apiSize, "1024x640");
assert.equal(aplus.requiresPostProcessing, true);

const custom = planImageDimensions({ presetId: "custom", targetWidth: 1464, targetHeight: 600 });
assert.equal(custom.apiWidth % GPT_IMAGE_2_LIMITS.multiple, 0);
assert.equal(custom.apiHeight % GPT_IMAGE_2_LIMITS.multiple, 0);
assert.equal(isNativeGptImage2Size(custom.apiWidth, custom.apiHeight), true);

assert.throws(
  () => planImageDimensions({ targetWidth: 99, targetHeight: 600 }),
  /100到10000像素/
);

console.log("dimension planning passed");
