import assert from "node:assert/strict";
import test from "node:test";
import { createMockResults } from "../server/providers/mock.mjs";

test("演示结果地址包含所属任务，且保留图片参数", () => {
  const [result] = createMockResults({
    jobId: "job_test",
    slots: ["白底主图"],
    modelIds: ["demo"],
    productName: "测试商品",
    internalPrompt: "demo",
    dimensionPlan: { targetWidth: 2000, targetHeight: 2000 }
  });
  const url = new URL(result.url, "http://localhost");
  assert.equal(url.pathname, "/demo/result/job_test/1.svg");
  assert.equal(url.searchParams.get("product"), "测试商品");
  assert.equal(url.searchParams.get("slot"), "白底主图");
});
