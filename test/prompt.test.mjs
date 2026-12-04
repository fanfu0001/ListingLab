import test from "node:test";
import assert from "node:assert/strict";
import { buildInternalPrompt } from "../server/prompt.mjs";

test("用户填写尺寸后会加入内部提示词", () => {
  const prompt = buildInternalPrompt({
    productName: "露营灯",
    marketplace: "美国站",
    packId: "listing6",
    slots: ["合规白底主图", "使用场景"],
    sizeRequirement: "主图 2000×2000 px；场景图 1600×1600 px"
  });
  assert.match(prompt, /必须遵守的图片尺寸要求：主图 2000×2000 px；场景图 1600×1600 px/);
});

test("用户不填写尺寸时内部提示词不添加尺寸约束", () => {
  const prompt = buildInternalPrompt({
    productName: "露营灯",
    marketplace: "美国站",
    packId: "listing6",
    slots: ["合规白底主图"],
    sizeRequirement: ""
  });
  assert.equal(prompt.includes("必须遵守的图片尺寸要求"), false);
});
