process.env.GENERATION_IMAGE_CONCURRENCY="1";
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { tmpdir } from "node:os";
import sharp from "sharp";
import { unzipSync } from "fflate";
process.env.DATABASE_DIR = path.join(
  tmpdir(),
  "listinglab-reliability-" + Date.now(),
);
process.env.GENERATION_PROVIDER = "grsai";
process.env.GRSAI_API_KEY = "test-only";
process.env.MATERIAL_ANALYSIS_ENABLED = "false";
const { getDb } = await import("../server/db.mjs");
const { createProject, getJob } = await import("../server/store.mjs");
const { processGeneration, claimGeneration, settleGeneration } = await import(
  "../server/generation-worker.mjs"
);
const { updateQueue, cancelQueued, redoTask, saveQualitySample, handleTask } =
  await import("../server/task-operations.mjs");
const db = await getDb();
const user = (await db.query("SELECT * FROM users WHERE role='admin'")).rows[0];
const png = await sharp({
  create: { width: 1024, height: 1024, channels: 3, background: "white" },
})
  .png()
  .toBuffer();
const create = (name, count = 1, extra = {}) =>
  createProject(db, user, {
    productName: name,
    sellingPoints: "轻便易收纳",
    packId: "listing6",
    imageCount: count,
    targetWidth: 1024,
    targetHeight: 1024,
    ...extra,
  });
const row = async (id) =>
  (await db.query("SELECT * FROM jobs WHERE id=$1", [id])).rows[0];
const wallet = async () =>
  (await db.query("SELECT * FROM wallets WHERE user_id=$1", [user.id])).rows[0];
const fail = () => {
  const e = new Error("供应商拒绝");
  e.definitive = true;
  throw e;
};
test("同提交编号并发提交只建一个任务且冻结一次，改参数拒绝，配额与暂停有效", async () => {
  const key = "idempotent-request-0001";
  const [a, b] = await Promise.all([
    create("去重", 1, { requestKey: key }),
    create("去重", 1, { requestKey: key }),
  ]);
  assert.equal(a.job.id, b.job.id);
  assert.equal(Number((await wallet()).frozen), a.job.quote.total);
  await assert.rejects(create("改参数", 1, { requestKey: key }), /参数已改变/);
  await updateQueue(db, user, {
    paused: false,
    concurrency: 2,
    perUserLimit: 1,
  });
  await assert.rejects(create("超额"), /最多允许1/);
  await cancelQueued(db, user, a.job.id);
  assert.equal(Number((await wallet()).frozen), 0);
  await updateQueue(db, user, {
    paused: true,
    concurrency: 2,
    perUserLimit: 3,
  });
  await assert.rejects(create("暂停"), /暂停/);
  await updateQueue(db, user, {
    paused: false,
    concurrency: 2,
    perUserLimit: 3,
  });
});
test("持久编号在重启后仅查询；下载断网重试不再生成，结算不重复", async () => {
  const before = Number((await wallet()).balance);
  const created = await create("重启恢复");
  let submits = 0,
    queries = 0,
    downloads = 0;
  const client = {
    submit: async () => {
      submits++;
      return { id: "restart-task-001", status: "running" };
    },
    query: async () => {
      queries++;
      return queries === 1
        ? { status: "running" }
        : {
            status: "succeeded",
            results: [{ url: "https://file1.aitohumanize.com/result.png" }],
            usage: { credits: 600 },
          };
    },
    download: async () => {
      downloads++;
      if (downloads === 1) throw new Error("下载断网");
      return png;
    },
  };
  const first = await processGeneration(db, await row(created.job.id), client);
  assert.equal(first.waiting, true);
  assert.equal(
    (
      await db.query("SELECT supplier_id FROM supplier_tasks WHERE job_id=$1", [
        created.job.id,
      ])
    ).rows[0].supplier_id,
    "restart-task-001",
  );
  await processGeneration(db, await row(created.job.id), client);
  await processGeneration(db, await row(created.job.id), client);
  assert.equal(submits, 1);
  assert.equal(downloads, 2);
  assert.equal((await row(created.job.id)).status, "completed");
  const after = Number((await wallet()).balance);
  assert.equal(after, before - created.job.quote.total);
  assert.equal(Number((await wallet()).frozen), 0);
  await processGeneration(db, await row(created.job.id), client);
  assert.equal(Number((await wallet()).balance), after);
  assert.equal(submits, 1);
});
test("提交响应丢失和提交中崩溃不自动重发，释放冻结；查询超时有终态", async () => {
  let submits = 0;
  const client = {
    submit: async () => {
      submits++;
      throw new Error("网络中断");
    },
    query: async () => {
      throw new Error("不可达");
    },
    download: async () => png,
  };
  const a = await create("响应丢失");
  await processGeneration(db, await row(a.job.id), client);
  await processGeneration(db, await row(a.job.id), client);
  assert.equal(submits, 1);
  assert.equal((await row(a.job.id)).status, "failed");
  assert.equal(Number((await wallet()).frozen), 0);
  const b = await create("提交中崩溃");
  await db.query(
    "INSERT INTO supplier_tasks(job_id,slot_index,state) VALUES($1,0,'submitting')",
    [b.job.id],
  );
  await processGeneration(db, await row(b.job.id), client);
  assert.equal(submits, 1);
  assert.match((await row(b.job.id)).error_message, /中断/);
  const c = await create("查询超时");
  await db.query(
    "INSERT INTO supplier_tasks(job_id,slot_index,state,supplier_id,submitted_at) VALUES($1,0,'running','expired-task-001',NOW()-INTERVAL '36 minutes')",
    [c.job.id],
  );
  await processGeneration(db, await row(c.job.id), client);
  assert.equal((await row(c.job.id)).status, "failed");
  assert.equal(Number((await wallet()).frozen), 0);
});
test("中间图失败仍保留后续成功图，下载索引和ZIP正确，找回不重新生成不补扣", async () => {
  const a = await create("部分成功", 3);
  let submits = 0;
  const client = {
    submit: async () => {
      submits++;
      if (submits === 2) return fail();
      return {
        id: "partial-task-" + submits,
        status: "succeeded",
        results: [
          { url: "https://file1.aitohumanize.com/" + submits + ".png" },
        ],
      };
    },
    query: async () => ({
      status: "succeeded",
      results: [{ url: "https://file1.aitohumanize.com/recover.png" }],
    }),
    download: async () => png,
  };
  const before = Number((await wallet()).balance);
  await processGeneration(db, await row(a.job.id), client);
  const ended = await row(a.job.id);
  assert.equal(ended.status, "failed");
  assert.deepEqual(
    ended.results.map((r) => r.slotIndex),
    [0, 2],
  );
  assert.equal(
    Number((await wallet()).balance),
    before - Math.round((a.job.quote.total * 2) / 3),
  );
  assert.equal(Number((await wallet()).frozen), 0);
  const { buildApp } = await import("../server.mjs");
  const app = await buildApp();
  const sent = await app.inject({
    method: "POST",
    url: "/api/auth/send-code",
    payload: { phone: user.phone, purpose: "login" },
  });
  const login = await app.inject({
    method: "POST",
    url: "/api/auth/login/code",
    payload: { phone: user.phone, code: sent.json().devCode },
  });
  const cookie = String(login.headers["set-cookie"]).split(";")[0];
  const headers = { cookie, "x-csrf-token": login.json().csrfToken };
  assert.equal(
    (await app.inject({ url: `/api/jobs/${a.job.id}/images/3`, headers }))
      .statusCode,
    200,
  );
  assert.equal(
    (await app.inject({ url: `/api/jobs/${a.job.id}/images/2`, headers }))
      .statusCode,
    404,
  );
  const archive = await app.inject({
    url: `/api/jobs/${a.job.id}/archive`,
    headers,
  });
  assert.equal(archive.statusCode, 200);
  assert.equal(
    Object.keys(unzipSync(archive.rawPayload)).filter((n) => n.endsWith(".png"))
      .length,
    2,
  );
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/admin/queue",
        payload: { paused: true, concurrency: 1, perUserLimit: 3 },
      })
    ).statusCode,
    401,
  );
  await db.query(
    "UPDATE supplier_tasks SET state='download_pending',supplier_id='recovered-task-002',result_url='https://file1.aitohumanize.com/recover.png' WHERE job_id=$1 AND slot_index=1",
    [a.job.id],
  );
  process.env.ENABLE_IMAGE_MODEL_COMPARISON="true";
  const switched=await redoTask(db,user,a.job.id,{retryFailed:true,testModel:"gpt-image-2-vip"});
  assert.equal(switched.generationSettings.model,"gpt-image-2-vip");
  delete process.env.ENABLE_IMAGE_MODEL_COMPARISON;
  const missingQuote=await redoTask(db,user,a.job.id,{retryFailed:true});
  assert.equal(missingQuote.imageCount,1);
  const retryJob=await redoTask(db,user,a.job.id,{retryFailed:true,requestKey:"retry-missing-request-001"},true);
  assert.equal(retryJob.job.id,a.job.id);
  assert.equal(retryJob.job.isRetry,true);
  assert.ok(new Date(retryJob.job.lastSubmittedAt)>=new Date(retryJob.job.createdAt));
  assert.equal(retryJob.job.imageCount,3);
  assert.equal(retryJob.job.results.length,2);
  assert.equal(retryJob.job.generationAttempts.length,1);
  await db.query("INSERT INTO supplier_tasks(job_id,slot_index,state,supplier_id,result_url) VALUES($1,1,'download_pending','recovered-task-002','https://file1.aitohumanize.com/recover.png')",[a.job.id]);
  const replay=await redoTask(db,user,a.job.id,{retryFailed:true,requestKey:"retry-missing-request-001"},true);
  assert.equal(replay.replayed,true);
  const balance = Number((await wallet()).balance);
  await processGeneration(db, await row(a.job.id), client, { recovery: true });
  assert.equal(submits, 3);
  assert.equal((await row(a.job.id)).results.length, 3);
  const timing=(await row(a.job.id)).results[0];
  assert.equal(timing.timingVersion,2);
  assert.ok(Date.parse(timing.savedAt)>=Date.parse(timing.submittedAt));
  assert.ok(Math.abs(timing.elapsedMs-(Date.parse(timing.savedAt)-Date.parse(timing.submittedAt)))<1000);
  assert.equal(Number((await wallet()).balance), balance-missingQuote.total);
  assert.equal((await getJob(db,user,a.job.id)).generationAttempts.length,2);
  const job = await getJob(db, user, a.job.id);
  assert.equal(job.supplierTasks.length, 3);
  const estimate = await redoTask(db, user, a.job.id, { slotIndex: 2 });
  assert.equal(estimate.imageCount, 1);
  await assert.rejects(redoTask(db,user,a.job.id,{slotIndex:2,baseVersion:"unknown",editPrompt:"调整背景"},true),/原图版本不存在/);
  const redo = await redoTask(
    db,
    user,
    a.job.id,
    { slotIndex: 2, baseVersion:a.job.id, editPrompt:"背景改成浅灰色", requestKey: "redo-idempotent-request-001" },
    true,
  );
  assert.equal(redo.job.id,a.job.id);
  const child=(await db.query("SELECT * FROM jobs WHERE parent_job_id=$1 ORDER BY created_at DESC LIMIT 1",[a.job.id])).rows[0];
  assert.equal(child.project_settings.redoSlotIndex,2);
  let revisionRequest;
  await processGeneration(db,child,{...client,submit(request){
    revisionRequest=request;
    return client.submit(request);
  }});
  assert.match(revisionRequest.prompt,/背景改成浅灰色/);
  assert.match(revisionRequest.images[0],/^data:image\/png;base64,/);
  const combined=await getJob(db,user,a.job.id);
  assert.equal(combined.results.length,3);
  assert.equal(combined.imageVersions[2].length,2);
  assert.equal(combined.imageVersions[2][0].original,true);
  assert.equal(combined.imageVersions[2][1].editPrompt,"背景改成浅灰色");
  assert.equal(combined.imageVersions[2][1].baseVersion,a.job.id);
  assert.equal(combined.imageVersions[0][0].editPrompt,undefined);
  assert.equal(combined.results.find(r=>r.slotIndex===2).sourceJobId,child.id);
  assert.equal(combined.deliveryResults.find(r=>r.slotIndex===2).sourceJobId,a.job.id);
  await db.query("UPDATE jobs SET delivery_versions=$1::jsonb WHERE id=$2",[JSON.stringify({2:child.id}),a.job.id]);
  const selected=await getJob(db,user,a.job.id);
  assert.equal(selected.deliveryResults.find(r=>r.slotIndex===2).sourceJobId,child.id);
  const {resultArchive}=await import('../server/result-archive.mjs');
  const versionArchive=await resultArchive(selected,user.id);for await(const chunk of versionArchive){};
  assert.equal((await row(a.job.id)).results.length,3);
  await assert.rejects(
    saveQualitySample(db, user, a.job.id, { category: "五金" }),
    /先保存/,
  );
  await app.close();
});
test("七图任务同时提交最多三张，未完成前不超额填充，不重复提交，全部保存后结算",async()=>{
  process.env.GENERATION_IMAGE_CONCURRENCY='3';
  try{
    const a=await create('并行七图验证',7);let submits=0,inflight=0,peak=0,ready=false;
    const client={submit:async()=>{const serial=++submits;inflight++;peak=Math.max(peak,inflight);await new Promise(r=>setTimeout(r,25));inflight--;return {id:'parallel-'+serial,status:'running'};},query:async()=>ready?{status:'succeeded',results:[{url:'https://file1.aitohumanize.com/parallel.png'}]}:{status:'running'},download:async()=>png};
    await processGeneration(db,await row(a.job.id),client);
    assert.equal(submits,3);assert.equal(peak,3);assert.equal((await row(a.job.id)).settled,false);
    await processGeneration(db,await row(a.job.id),client);assert.equal(submits,3);
    ready=true;await processGeneration(db,await row(a.job.id),client);
    assert.equal(submits,7);assert.equal((await row(a.job.id)).results.length,7);assert.equal((await row(a.job.id)).settled,true);
    const balance=Number((await wallet()).balance);await processGeneration(db,await row(a.job.id),client);assert.equal(submits,7);assert.equal(Number((await wallet()).balance),balance);
  }finally{process.env.GENERATION_IMAGE_CONCURRENCY='1';}
});
test("管理员补录编号仅查询下载并审计，不补扣积分；关闭等待释放冻结", async () => {
  const pending = await create("管理员等待");
  await db.query(
    "INSERT INTO supplier_tasks(job_id,slot_index,state,supplier_id) VALUES($1,0,'running','admin-close-001')",
    [pending.job.id],
  );
  await handleTask(db, user, pending.job.id, {
    action: "close",
    notes: "测试长时间异常",
  });
  assert.equal(Number((await wallet()).frozen), 0);
  let generated = 0;
  const client = {
    submit: async () => {
      generated++;
      throw new Error("禁止生成");
    },
    query: async () => ({
      status: "succeeded",
      results: [{ url: "https://file1.aitohumanize.com/admin-recovered.png" }],
    }),
    download: async () => png,
  };
  const before = Number((await wallet()).balance);
  await handleTask(
    db,
    user,
    pending.job.id,
    { action: "recover", slotIndex: 0, notes: "核对供应商编号后找回" },
    client,
  );
  assert.equal(generated, 0);
  assert.equal((await row(pending.job.id)).results.length, 1);
  assert.equal(Number((await wallet()).balance), before);
  assert.ok(
    (
      await db.query(
        "SELECT id FROM audit_logs WHERE target_id=$1 AND action='task.recover'",
        [pending.job.id],
      )
    ).rows.length,
  );
  await db.query("UPDATE jobs SET acceptance=$1::jsonb WHERE id=$2", [
    JSON.stringify({
      state: "needs-review",
      appearance: false,
      text: false,
      style: true,
      download: true,
    }),
    pending.job.id,
  ]);
  await saveQualitySample(db, user, pending.job.id, {
    category: "家具五金",
    notes: "文字待核对",
  });
  await saveQualitySample(db, user, pending.job.id, {
    category: "家具五金",
    notes: "补充说明",
  });
  assert.equal(
    Number(
      (
        await db.query(
          "SELECT COUNT(*)::int AS n FROM quality_samples WHERE job_id=$1",
          [pending.job.id],
        )
      ).rows[0].n,
    ),
    1,
  );
});
test("供应商等待期间仍占用并发，同账号下一任务不会抢跑，已提交任务仍能查询", async () => {
  await updateQueue(db, user, {
    paused: false,
    concurrency: 1,
    perUserLimit: 3,
  });
  const a = await create("供应商等待A");
  const b = await create("同账号排队B");
  await db.query(
    "INSERT INTO users(id,phone,display_name,terms_accepted_at,privacy_accepted_at) VALUES('user_concurrency','13600000009','并发测试用户',NOW(),NOW())",
  );
  await db.query(
    "INSERT INTO wallets(user_id,balance) VALUES('user_concurrency',5000)",
  );
  const c = await createProject(
    db,
    { id: "user_concurrency" },
    {
      productName: "其他账号C", sellingPoints: "轻便",
      packId: "main1",
      imageCount: 1,
      targetWidth: 1024,
      targetHeight: 1024,
    },
  );
  const first = await claimGeneration(db, "waiting-owner");
  assert.equal(first.id, a.job.id);
  await db.query(
    "INSERT INTO supplier_tasks(job_id,slot_index,state,supplier_id) VALUES($1,0,'running','concurrency-waiting-001')",
    [a.job.id],
  );
  await db.query(
    "UPDATE jobs SET status='waiting',lease_owner=NULL,lease_until=NULL,next_attempt_at=NOW()+INTERVAL '1 minute' WHERE id=$1",
    [a.job.id],
  );
  assert.equal(await claimGeneration(db, "another-owner"), null);
  await db.query("UPDATE jobs SET next_attempt_at=NOW() WHERE id=$1", [
    a.job.id,
  ]);
  const resumed = await claimGeneration(db, "resume-owner");
  assert.equal(resumed.id, a.job.id);
  await db.query(
    "UPDATE jobs SET lease_owner=NULL,lease_until=NULL,next_attempt_at=NOW()+INTERVAL '1 minute' WHERE id=$1",
    [a.job.id],
  );
  await updateQueue(db, user, {
    paused: false,
    concurrency: 2,
    perUserLimit: 3,
  });
  const other = await claimGeneration(db, "other-account-owner");
  assert.equal(other.id, c.job.id);
  await db.query(
    "INSERT INTO supplier_tasks(job_id,slot_index,state,supplier_id) VALUES($1,0,'running','concurrency-waiting-002')",
    [c.job.id],
  );
  await db.query(
    "UPDATE jobs SET lease_owner=NULL,lease_until=NULL,next_attempt_at=NOW()+INTERVAL '1 minute' WHERE id=$1",
    [c.job.id],
  );
  assert.equal(await claimGeneration(db, "must-not-start-B"), null);
  await settleGeneration(db, await row(a.job.id), [], "测试结束");
  await cancelQueued(db, user, b.job.id);
  await settleGeneration(db, await row(c.job.id), [], "测试结束");
});
test("数据库租约控制全站并发且同账号串行，不会被另一个工作进程重复领取", async () => {
  const a = await create("租约A");
  const b = await create("租约B");
  const first = await claimGeneration(db, "worker-A");
  assert.ok(first);
  assert.equal(await claimGeneration(db, "worker-B"), null);
  await db.query(
    "UPDATE jobs SET lease_until=NOW()-INTERVAL '1 second' WHERE id=$1",
    [first.id],
  );
  const recovered = await claimGeneration(db, "worker-B");
  assert.equal(recovered.id, first.id);
  await db.query(
    "UPDATE jobs SET lease_until=NULL,lease_owner=NULL WHERE id=$1",
    [first.id],
  );
  await cancelQueued(db, user, a.job.id);
  await cancelQueued(db, user, b.job.id);
  assert.equal(Number((await wallet()).frozen), 0);
  await db.close();
});
