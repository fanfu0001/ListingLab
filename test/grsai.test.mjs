import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { generateWithGrsAI } from "../server/providers/grsai.mjs";

test("GrsAI 单张请求参数、结果下载及错误处理", async () => {
  const previous = process.env.GRSAI_API_KEY;
  process.env.GRSAI_API_KEY = "test-only";
  try {
    const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: "white" } }).png().toBuffer();
    let calls = 0;
    const result = await generateWithGrsAI({ prompt: "商品", images: ["data:image/png;base64,test"], model: "gpt-image-2-vip", size: "1024x640", quality: "medium" }, async (url, options) => {
      calls++;
      if (calls === 1) {
        const body = JSON.parse(options.body);
        assert.equal(body.aspectRatio, "1024x640");
        assert.equal(body.quality, "medium");
        assert.equal(body.model, "gpt-image-2-vip");
        assert.equal(body.replyType, "json");
        assert.equal(body.images.length, 1);
        return Response.json({ id: "test-job", status: "succeeded", results: [{ url: "https://file1.aitohumanize.com/image.png" }], usage: { credits: 1 } });
      }
      return new Response(png);
    });
    assert.equal(result.taskId, "test-job");
    assert.equal((await sharp(result.buffer).metadata()).format, "png");
    await assert.rejects(generateWithGrsAI({ prompt: "商品" }, async () => new Response("secret", { status: 401 })), /HTTP 401/);
    await assert.rejects(generateWithGrsAI({ prompt: "商品" }, async () => Response.json({ status: "failed" })), /未返回成功图片/);
  } finally {
    if (previous === undefined) delete process.env.GRSAI_API_KEY; else process.env.GRSAI_API_KEY = previous;
  }
});
