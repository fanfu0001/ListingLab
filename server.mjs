import {resultFilename} from "./server/slot-blueprints.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import Fastify from "fastify";
import cookie from "@fastify/cookie";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import fastifyStatic from "@fastify/static";
import multipart from "@fastify/multipart";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { generateWithGrsAI } from "./server/providers/grsai.mjs";
import {
  resultRoot,
  startGenerationWorker,
} from "./server/generation-worker.mjs";
import { analyzeMaterials, reuseMaterialAnalysis } from "./server/material-analysis.mjs";
import { paidAnalysis } from "./server/analysis-billing.mjs";
import {simulateRecharge,simulatedRechargeEnabled,RECHARGE_PACKS} from './server/recharge.mjs';
import {saveDraft,getDraft,draftIdentity,distinctDrafts,pruneSubmittedDrafts} from './server/drafts.mjs';
import {clientError} from './server/errors.mjs';
import { assertProductionReady, deploymentReadiness, generationUsage } from "./server/readiness.mjs";
import { resultArchive } from "./server/result-archive.mjs";
import {
  queueOverview,
  updateQueue,
  handleTask,
  cancelQueued,
  redoTask,
  saveQualitySample,
} from "./server/task-operations.mjs";
import {
  assertCsrf,
  clearSessionCookie,
  createSession,
  destroySession,
  issueVerificationCode,
  loginWithCode,
  loginWithPassword,
  registerUser,
  resolveSession,
  setSessionCookie,
} from "./server/auth.mjs";
import { getDb } from "./server/db.mjs";
import { loadEnvFile } from "./server/env.mjs";
import {
  bootstrap,
  createProject,
  getAdminOverview,
  getJob,
  quote,
} from "./server/store.mjs";
import {
  saveUserUploads,
  validateUserUploads,
  resolveUploadPath,
} from "./server/uploads.mjs";

const root = path.dirname(fileURLToPath(import.meta.url));
await loadEnvFile(path.join(root, ".env"));
const publicDir = path.join(root, "public");

function escapeXml(value = "") {
  return String(value).replace(
    /[<>&'\"]/g,
    (char) =>
      ({
        "<": "&lt;",
        ">": "&gt;",
        "&": "&amp;",
        "'": "&apos;",
        '\"': "&quot;",
      })[char],
  );
}

function demoSvg(url) {
  const slot = escapeXml(url.searchParams.get("slot") || "图片方案");
  const product = escapeXml(url.searchParams.get("product") || "示例产品");
  const width = Math.min(
    10_000,
    Math.max(100, Number.parseInt(url.searchParams.get("width"), 10) || 1200),
  );
  const height = Math.min(
    10_000,
    Math.max(100, Number.parseInt(url.searchParams.get("height"), 10) || 1200),
  );
  const palette = [
    ["#f6f1e7", "#f29d49", "#172033"],
    ["#e8f0eb", "#2b766d", "#14211f"],
    ["#eef1f8", "#536ea8", "#172033"],
    ["#f8ece8", "#d76d4b", "#291b18"],
    ["#eee9f6", "#7a5bb4", "#21182f"],
    ["#edf2f3", "#2f6973", "#152327"],
  ];
  const index =
    Math.max(0, Number(url.pathname.match(/(\d+)\.svg$/)?.[1] || 1) - 1) %
    palette.length;
  const [bg, accent, ink] = palette[index];
  return `<?xml version="1.0" encoding="UTF-8"?>
  <svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 1200 1200" preserveAspectRatio="xMidYMid slice">
    <rect width="1200" height="1200" rx="48" fill="${bg}"/>
    <circle cx="955" cy="190" r="250" fill="${accent}" opacity=".18"/>
    <circle cx="170" cy="1050" r="310" fill="${accent}" opacity=".12"/>
    <rect x="90" y="80" width="250" height="54" rx="27" fill="${ink}"/>
    <text x="215" y="116" fill="white" font-size="24" text-anchor="middle" font-family="Arial, sans-serif" font-weight="700">LISTINGLAB DEMO</text>
    <g transform="translate(600 555)">
      <ellipse cx="0" cy="300" rx="300" ry="65" fill="${ink}" opacity=".12"/>
      <rect x="-235" y="-205" width="470" height="470" rx="105" fill="white" stroke="${ink}" stroke-width="10"/>
      <rect x="-175" y="-145" width="350" height="235" rx="48" fill="${accent}" opacity=".92"/>
      <circle cx="0" cy="-28" r="72" fill="white" opacity=".88"/>
      <path d="M-120 150h240" stroke="${ink}" stroke-width="18" stroke-linecap="round" opacity=".75"/>
      <path d="M-75 205h150" stroke="${ink}" stroke-width="14" stroke-linecap="round" opacity=".4"/>
    </g>
    <text x="90" y="1010" fill="${ink}" font-size="52" font-family="Arial, 'Microsoft YaHei', sans-serif" font-weight="800">${slot}</text>
    <text x="90" y="1070" fill="${ink}" font-size="30" font-family="Arial, 'Microsoft YaHei', sans-serif" opacity=".7">${product}</text>
    <text x="1110" y="1070" fill="${accent}" font-size="24" font-family="Arial, sans-serif" text-anchor="end">${width}×${height}</text>
  </svg>`;
}

function httpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

export async function buildApp() {
  assertProductionReady();
  const db = await getDb();
  const app = Fastify({
    logger: process.env.NODE_ENV === "production",
    bodyLimit: 1_000_000,
    trustProxy: process.env.NODE_ENV === "production" ? ['127.0.0.1','::1'] : false,
  });

  await app.register(cookie);
  await app.register(multipart, {
    limits: { files: 10, fileSize: 15 * 1024 * 1024, parts: 10 },
  });
  await app.register(rateLimit, {
    global: true,
    max: 300,
    timeWindow: "1 minute",
  });
  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", "data:", "blob:"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        scriptSrc: ["'self'"],
        connectSrc: ["'self'"],
      },
    },
  });

  app.decorateRequest("auth", null);

  async function authenticate(request) {
    const auth = await resolveSession(db, request);
    if (!auth) throw httpError(401, "请先登录");
    request.auth = auth;
  }

  async function requireAdmin(request) {
    await authenticate(request);
    if (request.auth.user.role !== "admin")
      throw httpError(403, "你没有管理员权限");
  }

  async function csrfGuard(request) {
    assertCsrf(request);
  }

  app.get("/api/health", async () => ({
    ok: true,
    service: "ListingLab",
    database: db.kind || "ready",
    time: new Date().toISOString(),
  }));

  app.get("/api/auth/me", async (request) => {
    const auth = await resolveSession(db, request);
    return auth
      ? { authenticated: true, user: auth.user, csrfToken: auth.csrfToken }
      : { authenticated: false };
  });

  app.post(
    "/api/auth/send-code",
    {
      config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    },
    async (request) => issueVerificationCode(db, request.body || {}),
  );

  app.post("/api/auth/register", async (request, reply) => {
    const user = await registerUser(db, request.body || {});
    const session = await createSession(db, user.id);
    setSessionCookie(reply, session);
    reply.code(201);
    return { authenticated: true, user, csrfToken: session.csrfToken };
  });

  app.post("/api/auth/login/code", async (request, reply) => {
    const user = await loginWithCode(db, request.body || {});
    const session = await createSession(db, user.id);
    setSessionCookie(reply, session);
    return { authenticated: true, user, csrfToken: session.csrfToken };
  });

  app.post("/api/auth/login/password", async (request, reply) => {
    const user = await loginWithPassword(db, request.body || {});
    const session = await createSession(db, user.id);
    setSessionCookie(reply, session);
    return { authenticated: true, user, csrfToken: session.csrfToken };
  });

  app.get('/api/recharge/packs',{preHandler:authenticate},async()=>({enabled:simulatedRechargeEnabled(),packs:RECHARGE_PACKS}));
  app.get('/api/project-draft',{preHandler:authenticate},async request=>getDraft(db,request.auth.user));
  app.get('/api/project-draft/archives',{preHandler:authenticate},async request=>{await pruneSubmittedDrafts(db,request.auth.user);return {drafts:distinctDrafts((await db.query("SELECT id,payload,created_at FROM project_draft_archives WHERE user_id=$1 AND COALESCE(payload->>'completed','false')!='true' ORDER BY created_at DESC",[request.auth.user.id])).rows).slice(0,30)};});
  app.post('/api/project-draft/archive',{preHandler:[authenticate,csrfGuard]},async request=>{
    const current=await getDraft(db,request.auth.user);
    if(current.pending)throw clientError('分析正在进行，请等待结果后再新建项目');
    const meaningful=current.draft?.analysis || current.draft?.referenceIds?.length || current.draft?.quickFiles?.length || Object.entries(current.draft?.fields||{}).some(([key,value])=>['product-name','category','selling-points','audience','analysis-notes','quick-product-name'].includes(key)&&String(value||'').trim());
    if(current.draft&&!current.draft.completed&&meaningful){
      const archives=(await db.query('SELECT id,payload FROM project_draft_archives WHERE user_id=$1 ORDER BY created_at DESC',[request.auth.user.id])).rows;
      const existing=archives.find(item=>draftIdentity(item.payload)===draftIdentity(current.draft)||item.id===current.draft.draftOriginId);
      const id=existing?.id||'draft_'+randomUUID();
      const payload={...current.draft,draftOriginId:current.draft.draftOriginId||id};
      await db.query("INSERT INTO project_draft_archives(id,user_id,payload) VALUES($1,$2,$3::jsonb) ON CONFLICT(id) DO UPDATE SET payload=EXCLUDED.payload,created_at=NOW() WHERE project_draft_archives.user_id=EXCLUDED.user_id",[id,request.auth.user.id,JSON.stringify(payload)]);
    }
    await saveDraft(db,request.auth.user,{completed:true,referenceIds:[],clientSavedAt:new Date().toISOString()});
    return {ok:true};
  });
  app.put('/api/project-draft',{preHandler:[authenticate,csrfGuard]},async request=>saveDraft(db,request.auth.user,request.body));
  app.delete('/api/project-draft',{preHandler:[authenticate,csrfGuard]},async request=>{await db.query('DELETE FROM project_drafts WHERE user_id=$1',[request.auth.user.id]);return {ok:true};});
  app.get('/api/uploads/:id/content',{preHandler:authenticate},async(request,reply)=>{
    const [upload]=await validateUserUploads(db,request.auth.user.id,[request.params.id],{required:true});
    return reply.type(upload.mime_type).header('Cache-Control','private, no-store').header('X-Content-Type-Options','nosniff').send(await readFile(resolveUploadPath(upload.storage_path)));
  });
  app.post('/api/recharge/simulate',{preHandler:[authenticate,csrfGuard],config:{rateLimit:{max:10,timeWindow:'1 minute'}}},async request=>simulateRecharge(db,request.auth.user,request.body||{}));
  app.post(
    "/api/auth/logout",
    { preHandler: [authenticate, csrfGuard] },
    async (request, reply) => {
      await destroySession(db, request.auth.sessionId, request.auth.user.id);
      clearSessionCookie(reply);
      return { ok: true };
    },
  );

  app.get("/api/bootstrap", { preHandler: authenticate }, async (request) =>
    bootstrap(db, request.auth.user),
  );
  app.post("/api/quote", { preHandler: authenticate }, async (request) =>
    quote(request.body || {}),
  );
  app.post(
    "/api/uploads",
    { preHandler: [authenticate, csrfGuard] },
    async (request, reply) => {
      const uploads = await saveUserUploads(db, request.auth.user, request);
      reply.code(201);
      return { uploads };
    },
  );
  app.post(
    "/api/projects",
    { preHandler: [authenticate, csrfGuard] },
    async (request, reply) => {
      const created = await createProject(
        db,
        request.auth.user,
        request.body || {},
      );
      reply.code(201);
      return created;
    },
  );
  app.post(
    "/api/material-analysis",
    {
      preHandler: [authenticate, csrfGuard],
      config: { rateLimit: { max: 5, timeWindow: "1 minute" } },
    },
    async (request) =>
      paidAnalysis(db, request.auth.user, request.body || {}, () => analyzeMaterials(db, request.auth.user, request.body || {})),
  );
  app.get('/api/deleted-jobs',{preHandler:authenticate},async request=>({jobs:(await db.query("SELECT id,product_name,deleted_at FROM jobs WHERE user_id=$1 AND deleted_at IS NOT NULL ORDER BY deleted_at DESC",[request.auth.user.id])).rows}));
  app.post('/api/jobs/:id/visibility',{preHandler:[authenticate,csrfGuard]},async request=>{
    const restore=request.body?.restore===true;
    if(!restore){
      const versions=(await db.query("SELECT id,status FROM jobs WHERE parent_job_id=$1 AND user_id=$2 AND settled=FALSE",[request.params.id,request.auth.user.id])).rows;
      if(versions.some(v=>v.status!=='queued'))throw httpError(409,'任务正在重新生成，不能删除');
      for(const version of versions)await cancelQueued(db,request.auth.user,version.id);
      const job=(await db.query("SELECT status,settled FROM jobs WHERE id=$1 AND user_id=$2",[request.params.id,request.auth.user.id])).rows[0];
      if(!job)throw httpError(404,"任务不存在");
      if(!job.settled){
        if(job.status!=="queued")throw httpError(409,"任务正在运行，不能删除");
        await cancelQueued(db,request.auth.user,request.params.id);
      }
    }
    const row=(await db.query("UPDATE jobs SET deleted_at=CASE WHEN $3 THEN NULL ELSE NOW() END WHERE id=$1 AND user_id=$2 AND settled=TRUE RETURNING id",[request.params.id,request.auth.user.id,restore])).rows[0];
    if(!row)throw httpError(400,'任务不存在或尚未结束，不能删除');
    return {ok:true};
  });
  app.post('/api/jobs/:id/delivery-version',{preHandler:[authenticate,csrfGuard]},async request=>{
    const job=await getJob(db,request.auth.user,request.params.id);
    const index=Number(request.body?.slotIndex);const source=String(request.body?.sourceJobId||'');
    if(!job||!job.imageVersions?.[index]?.some(v=>v.sourceJobId===source))throw httpError(400,'图片版本不存在');
    await db.query("UPDATE jobs SET delivery_versions=jsonb_set(delivery_versions,ARRAY[$1::text],to_jsonb($2::text)) WHERE id=$3 AND user_id=$4",[String(index),source,job.id,request.auth.user.id]);
    return {ok:true};
  });
  app.get("/api/jobs/:id", { preHandler: authenticate }, async (request) => {
    const job = await getJob(db, request.auth.user, request.params.id);
    if (!job) throw httpError(404, "任务不存在");
    return job;
  });
  app.post("/api/jobs/:id/reuse-analysis", { preHandler: [authenticate, csrfGuard] }, async (request) => {
    const job = await getJob(db, request.auth.user, request.params.id);
    if (!job) throw httpError(404, "任务不存在");
    return reuseMaterialAnalysis(db, request.auth.user, job);
  });
  app.get("/api/admin/overview", { preHandler: requireAdmin }, async () =>
    getAdminOverview(db),
  );
  app.get("/api/admin/tasks", { preHandler: requireAdmin }, async () =>
    queueOverview(db),
  );
  app.get('/api/admin/tasks/:id/images/:index',{preHandler:requireAdmin},async(request,reply)=>{
    const row=(await db.query('SELECT user_id FROM jobs WHERE id=$1',[request.params.id])).rows[0];
    if(!row)throw httpError(404,'任务不存在');
    const job=await getJob(db,{id:row.user_id},request.params.id);
    const index=Number(request.params.index);
    if(!Number.isInteger(index)||!job.results.some((r,i)=>(r.slotIndex??i)+1===index)||!['grsai','openai'].includes(job.generationProvider))throw httpError(404,'图片尚未保存');
    return reply.type('image/png').header('Cache-Control','private, no-store').header('Content-Disposition',`attachment; filename="image-${index}.png"`).send(await readFile(path.join(resultRoot,row.user_id,job.id,`${index}.png`)));
  });
  app.get('/api/admin/readiness',{preHandler:requireAdmin},async()=>({...deploymentReadiness(),usage:await generationUsage(db)}));
  app.post(
    "/api/admin/queue",
    { preHandler: [requireAdmin, csrfGuard] },
    async (request) => updateQueue(db, request.auth.user, request.body || {}),
  );
  app.post(
    "/api/admin/tasks/:id/handle",
    { preHandler: [requireAdmin, csrfGuard] },
    async (request) =>
      handleTask(db, request.auth.user, request.params.id, request.body || {}),
  );
  app.post(
    "/api/jobs/:id/cancel",
    { preHandler: [authenticate, csrfGuard] },
    async (request) => cancelQueued(db, request.auth.user, request.params.id),
  );
  app.post(
    "/api/jobs/:id/redo-quote",
    { preHandler: authenticate },
    async (request) =>
      redoTask(db, request.auth.user, request.params.id, request.body || {}),
  );
  app.post(
    "/api/jobs/:id/redo",
    { preHandler: [authenticate, csrfGuard] },
    async (request) =>
      redoTask(
        db,
        request.auth.user,
        request.params.id,
        request.body || {},
        true,
      ),
  );
  app.post(
    "/api/jobs/:id/quality-sample",
    { preHandler: [authenticate, csrfGuard] },
    async (request) =>
      saveQualitySample(
        db,
        request.auth.user,
        request.params.id,
        request.body || {},
      ),
  );
  app.get(
    "/api/admin/quality-samples",
    { preHandler: requireAdmin },
    async () =>
      (
        await db.query(
          "SELECT s.*,j.product_name,j.acceptance FROM quality_samples s JOIN jobs j ON j.id=s.job_id ORDER BY s.created_at DESC LIMIT 100",
        )
      ).rows,
  );
  app.get(
    "/api/admin/quality-samples/:id",
    { preHandler: requireAdmin },
    async (request) => {
      const sample = (
        await db.query(
          "SELECT s.*,j.user_id AS owner FROM quality_samples s JOIN jobs j ON j.id=s.job_id WHERE s.id=$1",
          [request.params.id],
        )
      ).rows[0];
      if (!sample) throw httpError(404, "样本不存在");
      const job = await getJob(db, { id: sample.owner }, sample.job_id);
      return {
        sample,
        job: {
          ...job,
          results: job.results.map((r, i) => ({
            ...r,
            url: `/api/admin/sample-images/${sample.id}/${(r.slotIndex ?? i) + 1}`,
          })),
        },
      };
    },
  );
  app.get(
    "/api/admin/sample-images/:id/:index",
    { preHandler: requireAdmin },
    async (request, reply) => {
      const row = (
        await db.query(
          "SELECT j.* FROM quality_samples s JOIN jobs j ON j.id=s.job_id WHERE s.id=$1",
          [request.params.id],
        )
      ).rows[0];
      if (!row) throw httpError(404, "样本不存在");
      const job = await getJob(db, { id: row.user_id }, row.id);
      const index = Number(request.params.index);
      if (
        !Number.isInteger(index) ||
        !job.results.some((r, i) => (r.slotIndex ?? i) + 1 === index) ||
        !["grsai", "openai"].includes(job.generationProvider)
      )
        throw httpError(404, "样本图片不存在");
      return reply
        .type("image/png")
        .header("Cache-Control", "private, no-store")
        .send(
          await readFile(
            path.join(resultRoot, row.user_id, row.id, `${index}.png`),
          ),
        );
    },
  );
  app.get(
    "/api/jobs/:id/archive",
    { preHandler: authenticate },
    async (request, reply) => {
      const job = await getJob(db, request.auth.user, request.params.id);
      if (!job) throw httpError(404, "任务不存在");
      const stream = await resultArchive(job, request.auth.user.id);
      return reply
        .type("application/zip")
        .header("Cache-Control", "private, no-store")
        .header(
          "Content-Disposition",
          `attachment; filename="${job.id}.zip"; filename*=UTF-8''${encodeURIComponent(job.productName)}.zip`,
        )
        .send(stream);
    },
  );
  app.post(
    "/api/jobs/:id/acceptance",
    { preHandler: [authenticate, csrfGuard] },
    async (request) => {
      const job = await getJob(db, request.auth.user, request.params.id);
      if (!job) throw httpError(404, "任务不存在");
      if (!["completed", "failed"].includes(job.status) || !job.results.length)
        throw httpError(400, "任务结束后才能记录验收");
      const keys = ["appearance", "text", "style", "download"];
      if (keys.some((key) => typeof request.body?.[key] !== "boolean"))
        throw httpError(400, "请填写完整验收项");
      const technicalPassed =
        job.status === "completed" &&
        job.results.length === job.imageCount &&
        job.results.every((result) => result.sizeMatched !== false);
      const acceptance = {
        ...Object.fromEntries(keys.map((key) => [key, request.body[key]])),
        technicalPassed,
        notes: String(request.body.notes || "").slice(0, 2000),
        reviewedAt: new Date().toISOString(),
        state:
          technicalPassed && keys.every((key) => request.body[key])
            ? "passed"
            : "needs-review",
      };
      await db.query(
        "UPDATE jobs SET acceptance=$1::jsonb WHERE id=$2 AND user_id=$3",
        [JSON.stringify(acceptance), job.id, request.auth.user.id],
      );
      return acceptance;
    },
  );
  app.get(
    "/api/jobs/:id/references/:uploadId",
    { preHandler: authenticate },
    async (request, reply) => {
      const job = (
        await db.query(
          "SELECT reference_upload_ids FROM jobs WHERE id=$1 AND user_id=$2",
          [request.params.id, request.auth.user.id],
        )
      ).rows[0];
      const ids = job
        ? typeof job.reference_upload_ids === "string"
          ? JSON.parse(job.reference_upload_ids)
          : job.reference_upload_ids
        : [];
      if (!ids?.includes(request.params.uploadId))
        throw httpError(404, "参考图不存在");
      const upload = (
        await db.query(
          "SELECT storage_path,mime_type,original_name FROM uploads WHERE id=$1 AND user_id=$2",
          [request.params.uploadId, request.auth.user.id],
        )
      ).rows[0];
      if (!upload) throw httpError(404, "参考图不存在");
      try {
        const buffer = await readFile(resolveUploadPath(upload.storage_path));
        return reply
          .type(upload.mime_type)
          .header("Cache-Control", "private, no-store")
          .header(
            "Content-Disposition",
            `inline; filename*=UTF-8''${encodeURIComponent(upload.original_name)}`,
          )
          .header("X-Content-Type-Options", "nosniff")
          .send(buffer);
      } catch (error) {
        if (error.code === "ENOENT") throw httpError(404, "参考图文件不存在");
        throw error;
      }
    },
  );
  app.get(
    "/api/jobs/:id/images/:index",
    { preHandler: authenticate },
    async (request, reply) => {
      const job = await getJob(db, request.auth.user, request.params.id);
      const index = Number(request.params.index);
      if (
        !job ||
        !Number.isInteger(index) ||
        index < 1 ||
        !job.results.some((r, i) => (r.slotIndex ?? i) + 1 === index) ||
        !["grsai", "openai"].includes(job.generationProvider)
      )
        throw httpError(404, "图片不存在");
      const buffer = await readFile(
        path.join(resultRoot, request.auth.user.id, job.id, `${index}.png`),
      );
      return reply
        .type("image/png")
        .header("Cache-Control", "private, no-store")
        .header("Content-Disposition", `inline; filename="image-${index}.png"; filename*=UTF-8''${encodeURIComponent(resultFilename(job,job.results.find((r,i)=>(r.slotIndex??i)+1===index),index-1))}`)
        .send(buffer);
    },
  );

  const testingUsers = new Set();
  const testRoot = path.join(root, "data", "grsai-tests");
  app.get("/api/admin/grsai-test", { preHandler: requireAdmin }, async () => ({
    configured: Boolean(process.env.GRSAI_API_KEY),
    model: process.env.GRSAI_IMAGE_MODEL || "gpt-image-2",
  }));
  app.post(
    "/api/admin/grsai-test",
    {
      preHandler: [requireAdmin, csrfGuard],
      config: { rateLimit: { max: 3, timeWindow: "1 minute" } },
    },
    async (request) => {
      const userId = request.auth.user.id;
      if (testingUsers.has(userId))
        throw httpError(409, "已有测试任务正在生成，请等待完成");
      const prompt = String(request.body?.prompt || "").trim();
      if (!prompt || prompt.length > 4000)
        throw httpError(400, "请填写4000字以内的提示词");
      const ids = request.body?.referenceUploadIds || [];
      if (!Array.isArray(ids) || ids.length > 1)
        throw httpError(400, "单张测试最多使用1张参考图");
      testingUsers.add(userId);
      try {
        const uploads = await validateUserUploads(db, userId, ids);
        const images = await Promise.all(
          uploads.map(
            async (item) =>
              `data:${item.mime_type};base64,${(await readFile(resolveUploadPath(item.storage_path))).toString("base64")}`,
          ),
        );
        const result = await generateWithGrsAI({ prompt, images });
        const id = randomUUID();
        const dir = path.join(testRoot, userId);
        await mkdir(dir, { recursive: true });
        await writeFile(path.join(dir, `${id}.png`), result.buffer, {
          flag: "wx",
        });
        return {
          url: `/api/admin/grsai-test/results/${id}`,
          usage: result.usage,
          taskId: result.taskId,
        };
      } catch (error) {
        // Only retain safe diagnostic fields; never log request headers, API keys or image data.
        await mkdir(testRoot, { recursive: true });
        const { appendFile } = await import("node:fs/promises");
        const message = String(error.message || "未知错误")
          .replaceAll(
            process.env.GRSAI_API_KEY || "__unset_key__",
            "[REDACTED]",
          )
          .slice(0, 1000);
        await appendFile(
          path.join(testRoot, "errors.log"),
          `${new Date().toISOString()} ${error.name}: ${message}\n`,
        ).catch(() => {});
        throw httpError(400, message);
      } finally {
        testingUsers.delete(userId);
      }
    },
  );
  app.get(
    "/api/admin/grsai-test/results/:id",
    { preHandler: requireAdmin },
    async (request, reply) => {
      if (!/^[a-f0-9-]{36}$/.test(request.params.id))
        throw httpError(404, "图片不存在");
      try {
        const image = await readFile(
          path.join(testRoot, request.auth.user.id, `${request.params.id}.png`),
        );
        return reply
          .type("image/png")
          .header("Cache-Control", "private, no-store")
          .send(image);
      } catch (error) {
        if (error.code === "ENOENT") throw httpError(404, "图片不存在");
        throw error;
      }
    },
  );

  app.get(
    "/demo/result/:jobId/:fileName",
    { preHandler: authenticate },
    async (request, reply) => {
      const job = await getJob(db, request.auth.user, request.params.jobId);
      if (!job) throw httpError(404, "图片不存在");
      const url = new URL(request.raw.url, "http://127.0.0.1");
      reply
        .type("image/svg+xml; charset=utf-8")
        .header("Cache-Control", "private, no-store");
      return demoSvg(url);
    },
  );

  await app.register(fastifyStatic, {
    root: publicDir,
    prefix: "/",
    cacheControl: false,
    setHeaders(res,filePath){if(/\.(html|js|css)$/.test(filePath))res.header("Cache-Control","no-store");},
    wildcard: true,
  });

  app.setNotFoundHandler(async (request, reply) => {
    if (
      request.raw.url.startsWith("/api/") ||
      request.raw.url.startsWith("/demo/")
    ) {
      return reply.code(404).send({ error: "接口不存在" });
    }
    return reply.sendFile("index.html");
  });

  app.setErrorHandler((error, _request, reply) => {
    if (
      process.env.NODE_ENV !== "production" &&
      (!error.statusCode || error.statusCode >= 500)
    )
      console.error(error);
    const status = error.statusCode || (error.code === "23505" ? 409 : 500);
    const message =
      error.code === "23505"
        ? "该信息已经存在"
        : status >= 500
          ? "服务器暂时不可用"
          : error.message;
    reply.code(status).send({ error: message || "请求失败" });
  });

  return app;
}

const isDirectRun =
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  const app = await buildApp();
  const stopWorker = await startGenerationWorker(await getDb());
  app.addHook("onClose", stopWorker);
  const host = process.env.HOST || "127.0.0.1";
  const port = Number(process.env.PORT || 4173);
  await app.listen({ host, port });
  console.log(`ListingLab running at http://${host}:${port}`);
  for (const signal of ["SIGINT", "SIGTERM"])
    process.once(signal, async () => {
      await app.close();
      await (await getDb()).close();
      process.exit(0);
    });
}
