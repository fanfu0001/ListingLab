import test from "node:test";
import assert from "node:assert/strict";
import { calculateQuote, getRuntimeModels } from "../server/catalog.mjs";

test("用户选择 4 张时按 4 张报价", () => {
  const result = calculateQuote({ packId: "listing6", imageCount: 4, modelIds: ["gpt-image-2"] });
  assert.equal(result.imageCount, 4);
  assert.equal(result.total, 648);
  assert.equal(result.discount, 0);
});

test("最多允许选择 30 张并生成对应图片位", () => {
  const result = calculateQuote({ packId: "listing6", imageCount: 99, modelIds: ["gpt-image-2"] });
  assert.equal(result.imageCount, 30);
  assert.equal(result.slots.length, 30);
});

test("亚马逊默认方案是1张白底主图和6张副图卖点图", () => {
  const result = calculateQuote({ packId: "listing6", imageCount: 7, modelIds: ["gpt-image-2"] });
  assert.equal(result.imageCount, 7);
  assert.deepEqual(result.slots, [
    "合规白底主图",
    "核心卖点图",
    "功能与优势图",
    "使用场景图",
    "尺寸与结构图",
    "细节与材质图",
    "包装与补充卖点图"
  ]);
});

test("模型配置状态不会泄露密钥", () => {
  const models = getRuntimeModels({ OPENAI_API_KEY: "secret-test-key" });
  const openai = models.find((model) => model.id === "gpt-image-2");
  assert.equal(openai.status, "online");
  assert.equal("apiKey" in openai, false);
  assert.equal(JSON.stringify(openai).includes("secret-test-key"), false);
});
