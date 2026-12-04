import assert from "node:assert/strict";
import test from "node:test";

const baseUrl = process.env.TEST_BASE_URL;

test("已启动网站的登录与健康检查", { skip: !baseUrl }, async () => {
  const healthResponse = await fetch(`${baseUrl}/api/health`);
  const health = await healthResponse.json();
  assert.equal(healthResponse.status, 200);
  assert.equal(health.ok, true);

  const privateResponse = await fetch(`${baseUrl}/api/bootstrap`);
  assert.equal(privateResponse.status, 401);
});
