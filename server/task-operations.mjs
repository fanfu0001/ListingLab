import { createId, writeAudit } from "./db.mjs";
import { clientError } from "./errors.mjs";
import { getJob, quote, createProject } from "./store.mjs";
import { processGeneration, settleGeneration } from "./generation-worker.mjs";
import { modelComparisonEnabled,imageConcurrency } from "./generation-options.mjs";
const json = (v) => (typeof v === "string" ? JSON.parse(v) : v);
export async function queueOverview(db) {
  const control = (await db.query("SELECT * FROM queue_control WHERE id=1"))
    .rows[0];
  const jobs = (
    await db.query(
      `SELECT id,user_id,product_name,status,status_label,error_message,settled,progress,lease_until,created_at FROM jobs WHERE generation_provider IN ('grsai','openai') ORDER BY created_at DESC LIMIT 60`,
    )
  ).rows;
  const tasks = (
    await db.query(
      `SELECT t.* FROM supplier_tasks t JOIN (SELECT id FROM jobs ORDER BY created_at DESC LIMIT 60) j ON j.id=t.job_id ORDER BY t.job_id,t.slot_index`,
    )
  ).rows;
  return {
    control:{...control,imageConcurrency:imageConcurrency()},
    jobs: jobs.map((j) => ({
      ...j,
      tasks: tasks.filter((t) => t.job_id === j.id),
    })),
  };
}
export async function updateQueue(db, actor, input) {
  if (
    typeof input.paused !== "boolean" ||
    !Number.isInteger(input.concurrency) ||
    input.concurrency < 1 ||
    input.concurrency > 4 ||
    !Number.isInteger(input.perUserLimit) ||
    input.perUserLimit < 1 ||
    input.perUserLimit > 20
  )
    throw clientError("并发范围1–4，单账号未结束任务范围1–20，并指定暂停状态");
  await db.query(
    "UPDATE queue_control SET paused=$1,concurrency=$2,per_user_limit=$3 WHERE id=1",
    [input.paused, input.concurrency, input.perUserLimit],
  );
  await writeAudit(db, {
    actorUserId: actor.id,
    action: "queue.configure",
    targetType: "queue",
    targetId: "1",
    metadata: input,
  });
  return queueOverview(db);
}
export async function cancelQueued(db, user, id) {
  await db.transaction(async (tx) => {
    const row = (
      await tx.query(
        "SELECT * FROM jobs WHERE id=$1 AND user_id=$2 FOR UPDATE",
        [id, user.id],
      )
    ).rows[0];
    if (!row) throw clientError("任务不存在", 404);
    if (row.settled) return;
    if (row.lease_until && new Date(row.lease_until) > new Date())
      throw clientError("任务正被处理，暂时无法取消", 409);
    const started = Number(
      (
        await tx.query(
          "SELECT COUNT(*)::int AS n FROM supplier_tasks WHERE job_id=$1 AND state<>'pending'",
          [id],
        )
      ).rows[0].n,
    );
    if (started)
      throw clientError(
        "已提交供应商的任务不能直接取消；请等待查询或管理员处理",
        409,
      );
    // Lock the row across settlement; PGlite transactions are serialized too.
    const reserved = Number(row.reserved_credits);
    await tx.query("UPDATE wallets SET frozen=frozen-$1 WHERE user_id=$2", [
      reserved,
      user.id,
    ]);
    await tx.query(
      "UPDATE jobs SET settled=TRUE,status='failed',status_label='已取消，冻结积分已释放',progress=100,error_message='用户取消尚未提交的排队任务' WHERE id=$1",
      [id],
    );
    await tx.query("UPDATE projects SET status='failed' WHERE id=$1", [
      row.project_id,
    ]);
  });
  return getJob(db, user, id);
}
export async function handleTask(db, actor, id, input, client = undefined) {
  if (!["recover", "close"].includes(input.action))
    throw clientError("不支持的处理动作");
  if (typeof input.notes !== "string" || !input.notes.trim())
    throw clientError("请填写处理原因");
  const owner = createId("admin");
  const row = await db.transaction(async (tx) => {
    const control = (
      await tx.query("SELECT * FROM queue_control WHERE id=1 FOR UPDATE")
    ).rows[0];
    const row = (
      await tx.query("SELECT * FROM jobs WHERE id=$1 FOR UPDATE", [id])
    ).rows[0];
    if (!row || !["grsai", "openai"].includes(row.generation_provider))
      throw clientError("真实任务不存在", 404);
    if (row.lease_until && new Date(row.lease_until) > new Date())
      throw clientError("工作进程正在处理，请稍后刷新", 409);
    const active = Number(
      (
        await tx.query(
          "SELECT COUNT(*)::int AS n FROM jobs WHERE lease_until>NOW()",
        )
      ).rows[0].n,
    );
    if (active >= control.concurrency)
      throw clientError("当前处理并发已满", 409);
    if (input.action === "recover" && !row.settled)
      throw clientError("任务仍在自动处理中，请等待或先结束异常任务", 409);
    await tx.query(
      "UPDATE jobs SET lease_owner=$1,lease_until=NOW()+INTERVAL '120 seconds' WHERE id=$2",
      [owner, id],
    );
    return row;
  });
  const timer = setInterval(
    () =>
      db
        .query(
          "UPDATE jobs SET lease_until=NOW()+INTERVAL '120 seconds' WHERE id=$1 AND lease_owner=$2",
          [id, owner],
        )
        .catch(() => {}),
    30_000,
  );
  try {
    if (input.action === "close") {
      await db.query(
        "UPDATE supplier_tasks SET state=CASE WHEN state='pending' THEN 'cancelled' ELSE 'unknown' END,error='管理员结束等待，禁止自动重复提交' WHERE job_id=$1 AND state NOT IN ('succeeded','failed','cancelled')",
        [id],
      );
      await settleGeneration(
        db,
        row,
        json(row.results) || [],
        "管理员结束异常等待：" + input.notes.slice(0, 500),
      );
    } else {
      const index = Number(input.slotIndex);
      if (!Number.isInteger(index) || index < 0 || index >= row.image_count)
        throw clientError("请选择有效图位");
      const task = (
        await db.query(
          "SELECT * FROM supplier_tasks WHERE job_id=$1 AND slot_index=$2",
          [id, index],
        )
      ).rows[0];
      if (!task)
        throw clientError("此图位没有供应商记录；旧同步任务无法自动查询", 400);
      if (task.state === "succeeded")
        return {
          job: await getJob(db, { id: row.user_id }, id),
          message: "该图已保存，无需重复找回",
        };
      const supplierId = String(input.supplierId || task.supplier_id || "");
      if (!/^[A-Za-z0-9_-]{6,150}$/.test(supplierId))
        throw clientError("缺少供应商编号，请核对后台后补录，不能重新生成");
      if (task.supplier_id && supplierId !== task.supplier_id)
        throw clientError("已有编号不可替换，以免关联错误的结果");
      await db.query(
        "UPDATE supplier_tasks SET supplier_id=$1,state=$2,attempts=0,error='',updated_at=NOW() WHERE job_id=$3 AND slot_index=$4",
        [
          supplierId,
          task.result_url ? "download_pending" : "running",
          id,
          index,
        ],
      );
      // Recovery never calls generation; only query/download. No additional website credit charge.
      const outcome = await processGeneration(
        db,
        { ...row, lease_owner: owner },
        client,
        { recovery: true },
      );
      if (outcome.waiting)
        await db.query(
          "UPDATE jobs SET status_label='供应商仍在处理，可稍后再次查询' WHERE id=$1",
          [id],
        );
    }
    await writeAudit(db, {
      actorUserId: actor.id,
      action: "task." + input.action,
      targetType: "job",
      targetId: id,
      metadata: {
        slotIndex: input.slotIndex,
        notes: input.notes.slice(0, 1000),
        recoveredWithoutCharge: input.action === "recover",
      },
    });
    return { job: await getJob(db, { id: row.user_id }, id) };
  } finally {
    clearInterval(timer);
    await db.query(
      "UPDATE jobs SET lease_owner=NULL,lease_until=NULL WHERE id=$1 AND lease_owner=$2",
      [id, owner],
    );
  }
}
export async function redoTask(db, user, id, input, create = false) {
  const source = await getJob(db, user, id);
  if(create && input.retryFailed===true && input.requestKey){
    const replay=await db.query("SELECT retry_request_key FROM jobs WHERE id=$1 AND user_id=$2",[id,user.id]);
    if(replay.rows[0]?.retry_request_key===input.requestKey)return {job:source,replayed:true};
  }
  if (!source) throw clientError("任务不存在", 404);
  if(create && input.retryFailed!==true && input.requestKey){
    const existing=(await db.query("SELECT id FROM jobs WHERE user_id=$1 AND request_key=$2 AND parent_job_id=$3",[user.id,input.requestKey,source.parentJobId||id])).rows[0];
    if(existing)return {job:source,replayed:true};
  }
  if (!source.settled) throw clientError("原任务结束后才能重做单张");
  const retryFailed = input.retryFailed === true;
  const delivered = new Set((source.results || []).map(r => r.slotIndex ?? Number(r.id?.split("-").at(-1))-1));
  const indexes = retryFailed ? Array.from({length:source.imageCount},(_,i)=>i).filter(i=>!delivered.has(i)) : [Number(input.slotIndex)];
  if (!indexes.length) throw clientError("没有需要继续生成的图位");
  const index = indexes[0];
  if (!Number.isInteger(index) || index < 0 || index >= source.imageCount)
    throw clientError("图位无效");
  const editPrompt = retryFailed ? "" : (input.editPrompt ?? "");
  if (typeof editPrompt !== "string" || editPrompt.length > 1500)
    throw clientError("修改要求最多填写1500个字符");
  let revision;
  if (editPrompt.trim()) {
    const base = source.imageVersions?.[index]?.find(v => v.sourceJobId === input.baseVersion);
    if (!base) throw clientError("原图版本不存在，请刷新后重试");
    revision = { prompt: editPrompt.trim(), jobId: base.sourceJobId, index: base.sourceSlotIndex };
  }
  const snapshot = source.projectSettings || {};
  const payload = {
    ...snapshot,
    quickMode:false,
    analysisId:null,
    productName: `${retryFailed ? "补图" : "重做"} · ${source.productName}`.slice(0, 100),
    referenceUploadIds: source.referenceUploadIds,
    packId: source.packId,
    imageCount: indexes.length,
    targetWidth: source.dimensionPlan.targetWidth,
    targetHeight: source.dimensionPlan.targetHeight,
    promptVersion: source.generationSettings?.promptVersion || "commerce-v1",
    slotBlueprints:source.generationSettings?.slotBlueprints?indexes.map(i=>source.generationSettings.slotBlueprints[i]):undefined,
    quality: source.generationSettings?.quality || "low",
    generationMode: source.generationSettings?.mode || "native",
    testModel:modelComparisonEnabled()?(input.testModel||snapshot.testModel):null,
    requestKey: input.requestKey,
  };
  const estimate = quote(payload);
  if(source.generationSettings?.slotBlueprints)estimate.generationSettings.slotBlueprints=retryFailed?source.generationSettings.slotBlueprints:indexes.map(i=>source.generationSettings.slotBlueprints[i]);
  estimate.slots = indexes.map(i=>source.quote.slots[i]);
  if (!create) return estimate;
  if (!["grsai", "openai"].includes(source.generationProvider))
    throw clientError("演示任务不提供付费重做，请复用设置新建任务");
  if(retryFailed){
    if(!/^[A-Za-z0-9_-]{16,100}$/.test(input.requestKey||""))throw clientError("提交编号格式无效");
    await db.transaction(async tx=>{
      const wallet=(await tx.query("SELECT balance,frozen FROM wallets WHERE user_id=$1 FOR UPDATE",[user.id])).rows[0];
      const current=(await tx.query("SELECT * FROM jobs WHERE id=$1 AND user_id=$2 FOR UPDATE",[id,user.id])).rows[0];
      if(current.retry_request_key===input.requestKey)return;
      if(!current.settled)throw clientError("任务正在生成，请勿重复补图");
      const control=(await tx.query("SELECT * FROM queue_control WHERE id=1")).rows[0];
      if(control.paused)throw clientError("管理员已暂停新任务",503);
      const pending=Number((await tx.query("SELECT COUNT(*)::int AS n FROM jobs WHERE user_id=$1 AND settled=FALSE",[user.id])).rows[0].n);
      if(pending>=control.per_user_limit)throw clientError("未结束任务已达上限",429);
      if(Number(wallet.balance)-Number(wallet.frozen)<estimate.total)throw clientError("积分不足");
      let history=json(current.generation_attempts)||[];
      if(!history.length){
        const charged=source.chargedCredits||0;
        history=[{startedAt:current.started_at||current.created_at,completedAt:current.completed_at,requested:source.imageCount,delivered:source.results.length,reserved:Number(current.reserved_credits),charged,released:Number(current.reserved_credits)-charged,error:current.error_message,model:source.generationSettings?.model}];
      }
      await tx.query("UPDATE wallets SET frozen=frozen+$1 WHERE user_id=$2",[estimate.total,user.id]);
      await tx.query("DELETE FROM supplier_tasks WHERE job_id=$1 AND slot_index=ANY($2::int[])",[id,indexes]);
      await tx.query("UPDATE jobs SET settled=FALSE,status='queued',status_label='补图排队中',last_submitted_at=NOW(),progress=8,reserved_credits=$1,attempt_base_count=$2,attempt_target_count=$3,retry_request_key=$4,generation_attempts=$5::jsonb,generation_settings=$7::jsonb,error_message='',started_at=NULL,completed_at=NULL,lease_owner=NULL,lease_until=NULL,next_attempt_at=NOW() WHERE id=$6",[estimate.total,source.results.length,indexes.length,input.requestKey,JSON.stringify(history),id,JSON.stringify(estimate.generationSettings)]);
      await tx.query("UPDATE projects SET status='queued' WHERE id=$1",[source.projectId]);
    });
    return {job:await getJob(db,user,id)};
  }
  const created=await createProject(db, user, payload, {
    revision,
    parentJobId: source.parentJobId||id,
    redoSlotIndex: snapshot.redoSlotIndex ?? index,
    redoSlots: indexes.map(i=>source.quote.slots[i]),
    slotBlueprints:indexes.map(i=>source.generationSettings?.slotBlueprints?.[i]),
    redoSlotIndexes: indexes.map(i=>snapshot.redoSlotIndexes?.[i] ?? snapshot.redoSlotIndex ?? i),
    confirmedPlan: source.confirmedPlan ? { ...source.confirmedPlan, slots: indexes.map(i=>source.confirmedPlan.slots[i]) } : null,
  });
  await db.query("UPDATE jobs SET last_submitted_at=NOW() WHERE id=$1",[source.parentJobId||id]);
  return {...created,job:await getJob(db,user,source.parentJobId||id)};
}
export async function saveQualitySample(db, user, id, input) {
  const job = await getJob(db, user, id);
  if (!job) throw clientError("任务不存在", 404);
  if (!job.acceptance) throw clientError("请先保存人工验收记录");
  const category = String(input.category || "")
    .trim()
    .slice(0, 100);
  if (!category) throw clientError("请填写商品品类");
  await db.query(
    "INSERT INTO quality_samples(id,job_id,user_id,category,notes) VALUES($1,$2,$3,$4,$5) ON CONFLICT(job_id) DO UPDATE SET category=$4,notes=$5",
    [
      createId("qa"),
      id,
      user.id,
      category,
      String(input.notes || "").slice(0, 2000),
    ],
  );
  return { ok: true };
}
