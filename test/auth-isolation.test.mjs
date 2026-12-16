import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";

process.env.DATABASE_DIR = path.join(tmpdir(), `listinglab-test-${Date.now()}-${process.pid}`);
process.env.UPLOAD_DIR = path.join(tmpdir(), `listinglab-uploads-${Date.now()}-${process.pid}`);
process.env.AUTH_DEV_CODE = "123456";
process.env.GENERATION_PROVIDER = "mock";
process.env.ADMIN_PHONE = "13800000000";
process.env.WELCOME_CREDITS = "3000";

const { buildApp } = await import(`../server.mjs?auth-test=${Date.now()}`);

function createClient(app) {
  let cookie = "";
  let csrfToken = "";
  return {
    get csrfToken() { return csrfToken; },
    async request(method, url, body, { csrf = true, headers: extraHeaders = {} } = {}) {
      const headers = { ...extraHeaders };
      if (cookie) headers.cookie = cookie;
      if (csrf && csrfToken && !["GET", "HEAD"].includes(method)) headers["x-csrf-token"] = csrfToken;
      const response = await app.inject({ method, url, headers, payload: body });
      const setCookie = response.headers["set-cookie"];
      if (setCookie) cookie = String(setCookie).split(";")[0];
      const payload = String(response.headers["content-type"]).includes("application/json") ? response.json() : {};
      if (payload.csrfToken) csrfToken = payload.csrfToken;
      return { status: response.statusCode, payload, headers: response.headers };
    }
  };
}

async function uploadTestImage(client, { csrf = true } = {}) {
  const boundary = `----listinglab-${Date.now()}`;
  const image = await sharp({
    create: { width: 600, height: 600, channels: 3, background: { r: 240, g: 120, b: 60 } }
  }).png().toBuffer();
  const head = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="images"; filename="product.png"\r\nContent-Type: image/png\r\n\r\n`);
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return client.request("POST", "/api/uploads", Buffer.concat([head, image, tail]), {
    csrf,
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` }
  });
}

async function register(client, phone, name) {
  const sent = await client.request("POST", "/api/auth/send-code", { phone, purpose: "register" });
  assert.equal(sent.status, 200);
  assert.equal(sent.payload.devCode, "123456");
  const registered = await client.request("POST", "/api/auth/register", {
    displayName: name,
    phone,
    code: sent.payload.devCode,
    password: "safe-password-123",
    acceptedTerms: true,
    acceptedPrivacy: true
  });
  assert.equal(registered.status, 201);
  assert.equal(registered.payload.authenticated, true);
  return registered.payload;
}

test("注册、登录、用户隔离、CSRF 和管理员权限", async (t) => {
  const app = await buildApp();
  t.after(() => app.close());
  const anonymous = createClient(app);
  const userA = createClient(app);
  const userB = createClient(app);
  const admin = createClient(app);

  assert.equal((await anonymous.request("GET", "/api/bootstrap")).status, 401);

  await register(userA, "13900000001", "测试用户A");
  const bootstrapA = await userA.request("GET", "/api/bootstrap");
  assert.equal(bootstrapA.status, 200);
  assert.equal(bootstrapA.payload.account.balance, 3000);
  assert.equal(bootstrapA.payload.account.role, "user");
  assert.equal(bootstrapA.payload.models.length, 0);
  assert.equal(bootstrapA.payload.admin, undefined);

  assert.equal((await uploadTestImage(userA, { csrf: false })).status, 403);
  const uploaded = await uploadTestImage(userA);
  assert.equal(uploaded.status, 201);
  assert.equal(uploaded.payload.uploads.length, 1);
  assert.equal(uploaded.payload.uploads[0].width, 600);
  const uploadId = uploaded.payload.uploads[0].id;

  const noCsrf = await userA.request("POST", "/api/projects", {
    productName: "无安全令牌项目",
    packId: "main1",
    imageCount: 1,
    sizePresetId: "amazon-square",
    targetWidth: 2000,
    targetHeight: 2000
  }, { csrf: false });
  assert.equal(noCsrf.status, 403);

  const created = await userA.request("POST", "/api/projects", {
    productName: "A用户露营灯",
    marketplace: "美国站",
    packId: "main1",
    imageCount: 1,
    sizePresetId: "amazon-square",
    targetWidth: 2000,
    targetHeight: 2000
  });
  assert.equal(created.status, 201);
  const jobId = created.payload.job.id;

  await register(userB, "13700000002", "测试用户B");
  const bootstrapB = await userB.request("GET", "/api/bootstrap");
  assert.equal(bootstrapB.status, 200);
  assert.equal(bootstrapB.payload.projects.length, 0);
  assert.equal(bootstrapB.payload.jobs.length, 0);
  assert.equal((await userB.request("GET", `/api/jobs/${jobId}`)).status, 404);
  assert.equal((await userB.request("GET", `/demo/result/${jobId}/1.svg`)).status, 404);
  assert.equal((await userB.request("GET", "/api/admin/overview")).status, 403);
  assert.equal((await userB.request("GET", "/api/admin/tasks")).status, 403);
  assert.equal((await userB.request("POST", "/api/admin/queue", { paused: true, concurrency: 1, perUserLimit: 3 })).status, 403);
  assert.equal((await userB.request("GET", "/api/admin/quality-samples")).status, 403);
  const stolenUpload = await userB.request("POST", "/api/projects", {
    quickMode: true,
    productName: "越权一键任务",
    referenceUploadIds: [uploadId]
  });
  assert.equal(stolenUpload.status, 400, JSON.stringify(stolenUpload.payload));

  const quickCreated = await userA.request("POST", "/api/projects", {
    quickMode: true,
    productName: "铺货一键产品",
    referenceUploadIds: [uploadId]
  });
  assert.equal(quickCreated.status, 201);
  assert.equal(quickCreated.payload.job.quickMode, true);
  assert.equal(quickCreated.payload.job.quote.imageCount, 7);
  assert.deepEqual(quickCreated.payload.job.quote.slots, [
    "合规白底主图",
    "商品外观展示图",
    "商品尺寸与比例图",
    "商品结构细节图",
    "商品使用场景图",
    "商品核心卖点图",
    "商品选项与部件总览图"
  ]);
  assert.deepEqual(quickCreated.payload.job.referenceUploadIds, [uploadId]);
  const originalUrl = `/api/jobs/${quickCreated.payload.job.id}/references/${uploadId}`;
  assert.equal((await userA.request("GET", originalUrl)).status, 200);
  assert.equal((await userB.request("GET", originalUrl)).status, 404);
  assert.equal((await anonymous.request("GET", originalUrl)).status, 401);
  assert.equal((await userA.request("GET", `/api/jobs/${jobId}/references/${uploadId}`)).status, 404);

  const adminCode = await admin.request("POST", "/api/auth/send-code", { phone: "13800000000", purpose: "login" });
  assert.equal(adminCode.status, 200);
  const adminLogin = await admin.request("POST", "/api/auth/login/code", { phone: "13800000000", code: adminCode.payload.devCode });
  assert.equal(adminLogin.status, 200);
  const adminBootstrap = await admin.request("GET", "/api/bootstrap");
  assert.equal(adminBootstrap.payload.account.role, "admin");
  assert.ok(adminBootstrap.payload.models.length > 0);
  assert.ok(adminBootstrap.payload.admin.metrics.users >= 3);
  assert.equal((await admin.request("GET", "/api/admin/overview")).status, 200);

  assert.equal((await userA.request('POST',`/api/jobs/${jobId}/visibility`,{})).status,200);
  assert.equal((await userA.request('POST',`/api/jobs/${jobId}/visibility`,{restore:true})).status,200);
  const {getDb}=await import('../server/db.mjs');
  const taskDb=await getDb();
  await taskDb.query("UPDATE jobs SET settled=FALSE,status='generating' WHERE id=$1",[jobId]);
  assert.equal((await userA.request('POST',`/api/jobs/${jobId}/visibility`,{})).status,409);
  await taskDb.query("UPDATE jobs SET settled=TRUE,status='failed' WHERE id=$1",[jobId]);
  assert.equal((await userB.request('POST',`/api/jobs/${jobId}/visibility`,{})).status,404);
  assert.equal((await userA.request('POST',`/api/jobs/${jobId}/visibility`,{})).status,200);
  assert.equal((await userA.request('GET','/api/bootstrap')).payload.jobs.some(j=>j.id===jobId),false);
  assert.equal((await userA.request('GET','/api/deleted-jobs')).payload.jobs.some(j=>j.id===jobId),true);
  assert.equal((await userB.request('GET','/api/deleted-jobs')).payload.jobs.length,0);
  assert.equal((await userA.request('POST',`/api/jobs/${jobId}/visibility`,{restore:true})).status,200);
  assert.equal((await userA.request('GET','/api/bootstrap')).payload.jobs.some(j=>j.id===jobId),true);
  const passwordClient = createClient(app);
  const passwordLogin = await passwordClient.request("POST", "/api/auth/login/password", {
    phone: "13900000001",
    password: "safe-password-123"
  });
  assert.equal(passwordLogin.status, 200);
  assert.equal(passwordLogin.payload.user.name, "测试用户A");
});
