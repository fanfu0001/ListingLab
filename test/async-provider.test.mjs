import test from "node:test";
import assert from "node:assert/strict";
import {
  submitGrsAIImage,
  queryGrsAITask,
  downloadGrsAIImage,
} from "../server/providers/grsai.mjs";
test("异步提交使用async且查询只GET任务编号，错误不泄露密钥，拒绝任意下载地址", async () => {
  process.env.GRSAI_API_KEY = "sk-test-secret";
  let submits = 0,
    queries = 0;
  const transport = async (url, options) => {
    if (options.method === "POST") {
      submits++;
      assert.equal(JSON.parse(options.body).replyType, "async");
      return Response.json({ id: "async-test-001", status: "running" });
    }
    queries++;
    assert.ok(String(url).endsWith("/v1/api/result?id=async-test-001"));
    return Response.json({
      id: "async-test-001",
      status: "succeeded",
      results: [{ url: "https://file1.aitohumanize.com/test.png" }],
    });
  };
  const result = await submitGrsAIImage(
    {
      prompt: "test",
      images: [],
      size: "1024x1024",
      quality: "low",
      model: "gpt-image-2",
    },
    transport,
  );
  await queryGrsAITask(result.id, transport);
  assert.equal(submits, 1);
  assert.equal(queries, 1);
  await assert.rejects(
    submitGrsAIImage({}, async () =>
      Response.json({ message: "sk-test-secret invalid" }, { status: 401 }),
    ),
    (e) => e.definitive === true && !e.message.includes("sk-test-secret"),
  );
  await assert.rejects(downloadGrsAIImage("https://127.0.0.1/secret"), /域名/);
  await assert.rejects(
    downloadGrsAIImage("http://file1.aitohumanize.com/image"),
    /域名/,
  );
});
