import { createHash } from "node:crypto";
import {retailPrice} from './pricing.mjs';
import {
  calculateQuote,
  getRuntimeModels,
  PACKS,
  selectBackendModelIds,
} from "./catalog.mjs";
import { planImageDimensions, SIZE_PRESETS } from "./dimensions.mjs";
import { createId, writeAudit } from "./db.mjs";
import { maskPhone } from "./auth.mjs";
import { createMockResults } from "./providers/mock.mjs";
import { buildInternalPrompt } from "./prompt.mjs";
import {
  attachUploadsToProject,
  resolveUploadPath,
  validateUserUploads,
} from "./uploads.mjs";
import { clientError } from "./errors.mjs";
import {editAnalysisPlan} from './plan-edits.mjs';
import { analysisPrice, recoverAnalysisCharges } from "./analysis-billing.mjs";
import { generationOptions,modelComparisonEnabled,TEST_IMAGE_MODELS } from "./generation-options.mjs";
import { visionConfig } from "./vision-config.mjs";

function jsonValue(value, fallback) {
  if (value === null || value === undefined) return fallback;
  if (typeof value === "string") {
    try {
      return JSON.parse(value);
    } catch {
      return fallback;
    }
  }
  return value;
}

function iso(value) {
  return value instanceof Date
    ? value.toISOString()
    : new Date(value).toISOString();
}

function statusLabel(status) {
  return (
    {
      queued: "排队中",
      analyzing: "分析产品",
      generating: "生成图片",
      completed: "已完成",
      failed: "失败",
    }[status] || status
  );
}

function mapProject(row) {
  return {
    id: row.id,
    name: row.name,
    marketplace: row.marketplace,
    packId: row.pack_id,
    imageCount: Number(row.image_count),
    dimensionPlan: jsonValue(row.dimension_plan, {}),
    modelIds: jsonValue(row.model_ids, []),
    status: row.status,
    sellingPoints: row.selling_points,
    sizeRequirement: row.size_requirement,
    referenceUploadIds: jsonValue(row.reference_upload_ids, []),
    quickMode: Boolean(row.quick_mode),
    createdAt: iso(row.created_at),
  };
}

function mapJob(row) {
  return {
    startedAt: row.started_at ? iso(row.started_at) : null,
    completedAt: row.completed_at ? iso(row.completed_at) : null,
    id: row.id,
    deletedAt:row.deleted_at?iso(row.deleted_at):null,
    projectId: row.project_id,
    productName: row.product_name,
    packId: row.pack_id,
    imageCount: Number(row.image_count),
    dimensionPlan: jsonValue(row.dimension_plan, {}),
    modelIds: jsonValue(row.model_ids, []),
    sizeRequirement: row.size_requirement,
    referenceUploadIds: jsonValue(row.reference_upload_ids, []),
    quickMode: Boolean(row.quick_mode),
    quote: jsonValue(row.quote, {}),
    status: row.status,
    statusLabel: row.status_label || statusLabel(row.status),
    progress: Number(row.progress),
    settled: Boolean(row.settled),
    generationProvider: row.generation_provider || "mock",
    errorMessage: row.error_message || "",
    generationSettings: jsonValue(row.generation_settings, null),
    acceptance: jsonValue(row.acceptance, null),
    projectSettings: jsonValue(row.project_settings, {}),
    parentJobId: row.parent_job_id || null,
    generationAttempts:jsonValue(row.generation_attempts,[]),
    deliveryVersions:jsonValue(row.delivery_versions,{}),
    reservedCredits:Number(row.reserved_credits),
    attemptTargetCount:row.attempt_target_count?Number(row.attempt_target_count):null,
    confirmedPlan: jsonValue(row.generation_plan, null),
    results: jsonValue(row.results, []).map((result) => ({
      ...result,
      url:
        typeof result.url === "string"
          ? result.url.replace(
              /^\/demo\/result\/(\d+\.svg\?)/,
              `/demo/result/${encodeURIComponent(row.id)}/$1`,
            )
          : result.url,
    })),
    lastSubmittedAt:iso(row.last_submitted_at||row.created_at),
    isRetry:Boolean(row.retry_request_key),
    createdAt: iso(row.created_at),
  };
}

function buildQuote(input, modelIds = selectBackendModelIds()) {
  const baseQuote = calculateQuote({
    packId: input.packId,
    imageCount: input.imageCount,
    modelIds,
  });
  const dimensionPlan = planImageDimensions({
    packId: input.packId,
    presetId: input.sizePresetId,
    targetWidth: input.targetWidth,
    targetHeight: input.targetHeight,
  });
  const settings = generationOptions(
    { ...input, imageCount: baseQuote.imageCount },
    dimensionPlan,
  );
  const pricing=retailPrice(settings,baseQuote.imageCount);
  const total=pricing.total;
  return {
    ...baseQuote,
    slots:settings.slotBlueprints?.map(p=>p.title)||baseQuote.slots,
    ...pricing,
    total,
    subtotal: total,
    discount: 0,
    generationSettings: settings,
    dimensionPlan,
    pricingNote:
      `${pricing.priceTier} ${pricing.unitCredits} 积分 × ${baseQuote.imageCount} 张＝${total} 积分，约 ¥${pricing.retailYuan.toFixed(2)}（1 元＝100 积分；赠送积分另计）。`,
  };
}

export function quote(input) {
  return buildQuote(input);
}

async function refreshJob(db, userId, row) {
  if (!row || ["completed", "failed"].includes(row.status)) return row;
  if (row.generation_provider !== "mock") return row;
  const elapsed = Date.now() - new Date(row.created_at).getTime();
  let nextStatus = "queued";
  let progress = 12;
  if (elapsed >= 1_800 && elapsed < 4_200) {
    nextStatus = "analyzing";
    progress = 34;
  } else if (elapsed >= 4_200 && elapsed < 8_000) {
    nextStatus = "generating";
    progress = 72;
  } else if (elapsed >= 8_000) {
    nextStatus = "completed";
    progress = 100;
  }

  if (nextStatus !== "completed") {
    await db.query(
      `UPDATE jobs SET status = $1, status_label = $2, progress = $3
       WHERE id = $4 AND user_id = $5 AND settled = FALSE`,
      [nextStatus, statusLabel(nextStatus), progress, row.id, userId],
    );
    return (
      await db.query("SELECT * FROM jobs WHERE id = $1 AND user_id = $2", [
        row.id,
        userId,
      ])
    ).rows[0];
  }

  const dimensionPlan = jsonValue(row.dimension_plan, {});
  const modelIds = jsonValue(row.model_ids, []);
  const quoteData = jsonValue(row.quote, {});
  const results = createMockResults({
    jobId: row.id,
    slots: quoteData.slots || [],
    modelIds,
    productName: row.product_name,
    internalPrompt: row.internal_prompt,
    dimensionPlan,
  });

  await db.transaction(async (tx) => {
    const claimed = await tx.query(
      `UPDATE jobs SET status = 'completed', status_label = '已完成', progress = 100,
                       results = $1::jsonb, settled = TRUE
       WHERE id = $2 AND user_id = $3 AND settled = FALSE
       RETURNING reserved_credits, project_id, product_name, pack_id`,
      [JSON.stringify(results), row.id, userId],
    );
    if (!claimed.rows.length) return;

    const reservation = Number(claimed.rows[0].reserved_credits);
    const walletResult = await tx.query(
      "SELECT balance, frozen FROM wallets WHERE user_id = $1 FOR UPDATE",
      [userId],
    );
    const wallet = walletResult.rows[0];
    if (!wallet || Number(wallet.balance) < reservation)
      throw clientError("积分结算失败：余额不足");
    const nextBalance = Number(wallet.balance) - reservation;
    const nextFrozen = Math.max(0, Number(wallet.frozen) - reservation);
    await tx.query(
      "UPDATE wallets SET balance = $1, frozen = $2, updated_at = NOW() WHERE user_id = $3",
      [nextBalance, nextFrozen, userId],
    );
    await tx.query(
      `INSERT INTO credit_ledger (id, user_id, type, amount, balance_after, title, project_id)
       VALUES ($1, $2, 'debit', $3, $4, $5, $6)`,
      [
        createId("led"),
        userId,
        -reservation,
        nextBalance,
        `${claimed.rows[0].product_name} · ${quoteData.imageCount}张${PACKS[claimed.rows[0].pack_id]?.shortName || "图片"}`,
        claimed.rows[0].project_id,
      ],
    );
    await tx.query(
      "UPDATE projects SET status = 'completed' WHERE id = $1 AND user_id = $2",
      [claimed.rows[0].project_id, userId],
    );
  });

  return (
    await db.query("SELECT * FROM jobs WHERE id = $1 AND user_id = $2", [
      row.id,
      userId,
    ])
  ).rows[0];
}

export async function getAdminOverview(db) {
  const metricsResult = await db.query(`
    SELECT
      (SELECT COUNT(*)::int FROM users) AS users,
      (SELECT COUNT(*)::int FROM projects) AS projects,
      (SELECT COUNT(*)::int FROM jobs WHERE status NOT IN ('completed', 'failed')) AS generating,
      (SELECT COALESCE(ABS(SUM(amount)), 0)::int FROM credit_ledger
       WHERE type = 'debit' AND created_at >= CURRENT_DATE) AS consumed_today
  `);
  const usersResult = await db.query(
    `SELECT u.id, u.phone, u.display_name, u.role, u.status, u.created_at,
            w.balance, w.frozen
     FROM users u JOIN wallets w ON w.user_id = u.id
     ORDER BY u.created_at DESC LIMIT 20`,
  );
  const jobsResult = await db.query("SELECT model_ids, image_count FROM jobs");
  const modelUsage = {};
  for (const job of jobsResult.rows) {
    const ids = jsonValue(job.model_ids, []);
    for (const id of ids)
      modelUsage[id] =
        (modelUsage[id] || 0) +
        Math.round(Number(job.image_count) / Math.max(ids.length, 1));
  }
  return {
    operations: await (await import("./task-operations.mjs")).queueOverview(db),
    metrics: metricsResult.rows[0],
    modelUsage,
    users: usersResult.rows.map((row) => ({
      id: row.id,
      name: row.display_name,
      phone: maskPhone(row.phone),
      role: row.role,
      status: row.status,
      balance: Number(row.balance) - Number(row.frozen),
      createdAt: iso(row.created_at),
    })),
  };
}

export async function bootstrap(db, user) {
  const activeJobs = await db.query(
    "SELECT * FROM jobs WHERE user_id = $1 AND status NOT IN ('completed', 'failed') ORDER BY created_at DESC",
    [user.id],
  );
  for (const row of activeJobs.rows) await refreshJob(db, user.id, row);

  await recoverAnalysisCharges(db, user.id);
  const [walletResult, projectsResult, jobsResult, ledgerResult, countsResult] =
    await Promise.all([
      db.query("SELECT balance, frozen FROM wallets WHERE user_id = $1", [
        user.id,
      ]),
      db.query(
        "SELECT * FROM projects WHERE user_id = $1 AND NOT EXISTS(SELECT 1 FROM jobs j WHERE j.project_id=projects.id AND (j.deleted_at IS NOT NULL OR (j.parent_job_id IS NOT NULL AND j.image_count=1))) ORDER BY created_at DESC LIMIT 100",
        [user.id],
      ),
      db.query(
        "SELECT * FROM jobs WHERE user_id = $1 AND deleted_at IS NULL AND NOT(parent_job_id IS NOT NULL AND image_count=1) ORDER BY COALESCE(last_submitted_at,created_at) DESC,id DESC LIMIT 100",
        [user.id],
      ),
      db.query(
        "SELECT * FROM credit_ledger WHERE user_id = $1 ORDER BY created_at DESC LIMIT 100",
        [user.id],
      ),
      db.query(
        `
      SELECT
        COUNT(*)::int AS projects,
        (SELECT COALESCE(SUM(jsonb_array_length(results)), 0)::int FROM jobs WHERE user_id=$1) AS completed_images,
        COUNT(*) FILTER (WHERE status = 'completed')::int AS completed_jobs,
        COUNT(*) FILTER (WHERE status = 'failed')::int AS failed_jobs
      FROM projects WHERE user_id = $1`,
        [user.id],
      ),
    ]);

  const wallet = walletResult.rows[0] || { balance: 0, frozen: 0 };
  const counts = countsResult.rows[0];
  const finished = Number(counts.completed_jobs) + Number(counts.failed_jobs);
  const successRate = finished
    ? `${((Number(counts.completed_jobs) / finished) * 100).toFixed(1)}%`
    : "—";
  const models = user.role === "admin" ? getRuntimeModels() : [];
  const activeVersions=(await db.query("SELECT parent_job_id,status,progress FROM jobs WHERE user_id=$1 AND parent_job_id IS NOT NULL AND image_count=1 AND settled=FALSE",[user.id])).rows;
  return {
    account: {
      id: user.id,
      name: user.name,
      phone: user.phone,
      role: user.role,
      balance: Number(wallet.balance) - Number(wallet.frozen),
      totalBalance: Number(wallet.balance),
      frozen: Number(wallet.frozen),
      plan: user.role === "admin" ? "管理员" : "正式用户",
    },
    materialAnalysis: {
      credits: analysisPrice(),
      configured: visionConfig().configured,
      required: false,
    },
    generationConfigured:
      ["grsai", "openai"].includes(process.env.GENERATION_PROVIDER)
        ? Boolean(process.env.GENERATION_PROVIDER === "openai" ? process.env.OPENAI_API_KEY : process.env.GRSAI_API_KEY)
        : false,
    generationProvider: process.env.GENERATION_PROVIDER || "mock",
    modelComparison:{enabled:modelComparisonEnabled(),models:TEST_IMAGE_MODELS},
    models,
    packs: Object.values(PACKS),
    sizePresets: SIZE_PRESETS,
    projects: projectsResult.rows.map(mapProject),
    jobs: jobsResult.rows.map(row=>{const job=mapJob(row);const active=activeVersions.find(c=>c.parent_job_id===job.id);return active?{...job,status:active.status,statusLabel:"单张重做中",settled:false,progress:Number(active.progress)}:job;}),
    ledger: ledgerResult.rows.map((row) => ({
      id: row.id,
      type: row.type,
      title: row.title,
      amount: Number(row.amount),
      balanceAfter: Number(row.balance_after),
      createdAt: iso(row.created_at),
    })),
    stats: {
      projects: Number(counts.projects),
      completedImages: Number(counts.completed_images),
      successRate,
      savedHours: Math.round(Number(counts.completed_images) * 0.25),
    },
    ...(user.role === "admin" ? { admin: await getAdminOverview(db) } : {}),
  };
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (value && typeof value === "object")
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .filter((k) => k !== "requestKey")
        .map((k) => [k, stableValue(value[k])]),
    );
  return value;
}
export async function createProject(db, user, input, options = {}) {
  const requestKey = input.requestKey ? String(input.requestKey) : null;
  if (requestKey && !/^[A-Za-z0-9_-]{16,100}$/.test(requestKey))
    throw clientError("提交编号格式无效");
  const requestHash = createHash("sha256")
    .update(
      JSON.stringify(
        stableValue({
          ...input,
          parent: options.parentJobId || null,
          slot: options.redoSlotIndex ?? null,
        }),
      ),
    )
    .digest("hex");
  const repeated = async (tx) => {
    if (!requestKey) return null;
    const row = (
      await tx.query("SELECT * FROM jobs WHERE user_id=$1 AND request_key=$2", [
        user.id,
        requestKey,
      ])
    ).rows[0];
    if (!row) return null;
    if (row.request_hash !== requestHash)
      throw clientError("同一提交编号的参数已改变，请刷新报价后重新提交", 409);
    const project = (
      await tx.query("SELECT * FROM projects WHERE id=$1", [row.project_id])
    ).rows[0];
    return { project: mapProject(project), job: mapJob(row), replayed: true };
  };
  const existing = await repeated(db);
  if (existing) return existing;
  const provider = process.env.GENERATION_PROVIDER || "mock";
  if (!["mock", "grsai", "openai"].includes(provider))
    throw clientError("生图服务配置无效");
  if (provider === "grsai" && !process.env.GRSAI_API_KEY)
    throw clientError("GrsAI 密钥尚未配置");
  if (provider === "openai" && !process.env.OPENAI_API_KEY)
    throw clientError("OpenAI API密钥尚未配置，请由负责人配置独立测试项目");
  if (input.quickMode) throw clientError("一键铺货生图已停用，请使用标准创建");
  if (!options.parentJobId && !String(input.sellingPoints || "").trim()) throw clientError("请详细填写核心卖点");
  const quickMode = false;
  let analysis;
  if (
    input.analysisId &&
    ["grsai", "openai"].includes(provider)
  ) {
    if (!input.analysisId || input.confirmedPlan !== true)
      throw clientError("请先分析素材并确认商品资料和套图方案");
    const record = (
      await db.query(
        "SELECT * FROM material_analyses WHERE id=$1 AND user_id=$2",
        [input.analysisId, user.id],
      )
    ).rows[0];
    if (!record || record.project_id)
      throw clientError("分析方案不存在或已使用，请重新分析");
    analysis = {
      ...record,
      plan: jsonValue(record.plan, {}),
      upload_ids: jsonValue(record.upload_ids, []),
    };
    analysis.plan=editAnalysisPlan(analysis.plan,input.analysisEdits);
    if (input.imageCount && Number(input.imageCount) !== analysis.plan.slots.length) throw clientError("生成张数与已确认方案不同，请按所选张数重新分析");
    if (quickMode && analysis.plan.slots.length !== 7) throw clientError("一键生图固定七张，请重新分析生成七图方案");
    if (!analysis.plan.ready)
      throw clientError("素材仍有待确认问题，请补充资料后重新分析");
    const ids = Array.isArray(input.referenceUploadIds)
      ? input.referenceUploadIds
      : [];
    if (
      ids.length !== analysis.upload_ids.length ||
      ids.some((id) => !analysis.upload_ids.includes(id))
    )
      throw clientError("素材已变化，请重新分析");
  }
  const effectiveInput = quickMode
    ? {
        ...input,
        packId: "listing6",
        imageCount: analysis ? analysis.plan.slots.length : 7,
        sizePresetId: "amazon-square",
        targetWidth: Number(input.targetWidth) === 1024 ? 1024 : 2000,
        targetHeight: Number(input.targetWidth) === 1024 ? 1024 : 2000,
      }
    : input;
  if (analysis) effectiveInput.imageCount = analysis.plan.slots.length;
  const productName = String(
    effectiveInput.productName || analysis?.plan.productName || "",
  ).trim();
  if (!productName) throw clientError("请填写产品名称");
  if (productName.length > 100) throw clientError("产品名称不能超过100个字符");
  const uploadRows = await validateUserUploads(
    db,
    user.id,
    effectiveInput.referenceUploadIds,
    { required: quickMode || provider === "openai" },
  );
  const referenceUploadIds = uploadRows.map((row) => row.id);
  const modelIds = selectBackendModelIds();
  const projectQuote = buildQuote(effectiveInput, modelIds);
  if (analysis)
    projectQuote.slots = analysis.plan.slots.map((slot) => slot.title);
  if (options.redoSlot) projectQuote.slots = [options.redoSlot];
  if (options.redoSlots) projectQuote.slots = options.redoSlots;
  if(options.slotBlueprints?.every(Boolean))projectQuote.generationSettings.slotBlueprints=options.slotBlueprints;
  const dimensionPlan = projectQuote.dimensionPlan;
  const canvas =
    ["grsai", "openai"].includes(provider)
      ? projectQuote.generationSettings
      : { width: dimensionPlan.apiWidth, height: dimensionPlan.apiHeight };
  const sizeRequirement = `最终交付 ${dimensionPlan.targetWidth}×${dimensionPlan.targetHeight} 像素；生成画布 ${canvas.width}×${canvas.height} 像素；所有主体、文字和卖点必须放在安全区域内，方便最终裁剪和缩放。`;
  const projectId = createId("prj");
  const jobId = createId("job");
  const marketplace = String(effectiveInput.marketplace || "美国站").slice(
    0,
    30,
  );
  const packId = PACKS[effectiveInput.packId]
    ? effectiveInput.packId
    : "listing6";
  const sellingPoints = String(effectiveInput.sellingPoints || "").slice(
    0,
    2_000,
  );
  const productFacts = Object.fromEntries(
    ["dimensions", "material", "packageContents", "certifications"].map(
      (key) => [
        key,
        String(input[key] || "")
          .trim()
          .slice(0, 1500),
      ],
    ),
  );
  const settingsSnapshot = {
    productName,
    marketplace,
    category: String(input.category || "").slice(0, 200),
    audience: String(input.audience || "").slice(0, 500),
    sellingPoints,
    ...productFacts,
    factsSource: String(input.factsSource || "用户填写并确认").slice(0, 500),
    packId,
    imageCount: projectQuote.imageCount,
    targetWidth: dimensionPlan.targetWidth,
    targetHeight: dimensionPlan.targetHeight,
    sizePresetId: input.sizePresetId,
    quality: projectQuote.generationSettings.quality,
    generationMode: projectQuote.generationSettings.mode,
    testModel:input.testModel||null,
    promptVersion:projectQuote.generationSettings.promptVersion,
    slotBlueprints:projectQuote.generationSettings.slotBlueprints,
    referenceUploadIds,
    revision: options.revision,
    redoSlotIndex: options.redoSlotIndex,
    redoSlotIndexes: options.redoSlotIndexes,
    draftOriginId:typeof input.draftOriginId==='string'?input.draftOriginId.slice(0,100):null,
  };
  const internalPrompt = buildInternalPrompt({
    productName,
    marketplace,
    category: input.category,
    audience: input.audience,
    sellingPoints: analysis
      ? analysis.plan.facts.map((fact) => fact.text).join("；")
      : sellingPoints,
    productFacts,
    factsSource: settingsSnapshot.factsSource,
    sizeRequirement,
    packId,
    slots: projectQuote.slots,
  });

  const replayed = await db.transaction(async (tx) => {
    const control = (
      await tx.query("SELECT * FROM queue_control WHERE id=1 FOR UPDATE")
    ).rows[0];
    const walletResult = await tx.query(
      "SELECT balance, frozen FROM wallets WHERE user_id = $1 FOR UPDATE",
      [user.id],
    );
    const duplicate = await repeated(tx);
    if (duplicate) return duplicate;
    if (["grsai", "openai"].includes(provider)) {
      if (control.paused)
        throw clientError("管理员已暂停新任务，请稍后再提交", 503);
      const pending = Number(
        (
          await tx.query(
            "SELECT COUNT(*)::int AS n FROM jobs WHERE user_id=$1 AND settled=FALSE",
            [user.id],
          )
        ).rows[0].n,
      );
      if (pending >= control.per_user_limit)
        throw clientError(
          `当前账号最多允许${control.per_user_limit}个未结束任务，请等待或取消排队任务`,
          429,
        );
    }
    if (analysis) {
      const claimed = await tx.query(
        "UPDATE material_analyses SET project_id=$1 WHERE id=$2 AND user_id=$3 AND project_id IS NULL RETURNING id",
        [projectId, analysis.id, user.id],
      );
      if (!claimed.rows.length)
        throw clientError("方案已用于创建任务，请勿重复提交");
    }
    const wallet = walletResult.rows[0];
    const available = wallet
      ? Number(wallet.balance) - Number(wallet.frozen)
      : 0;
    if (available < projectQuote.total)
      throw clientError("积分不足，请充值后再创建任务");
    await tx.query(
      "UPDATE wallets SET frozen = frozen + $1, updated_at = NOW() WHERE user_id = $2",
      [projectQuote.total, user.id],
    );
    await tx.query(
      `INSERT INTO projects
       (id, user_id, name, marketplace, pack_id, image_count, dimension_plan, model_ids, status,
        selling_points, size_requirement, reference_upload_ids, quick_mode)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, 'queued', $9, $10, $11::jsonb, $12)`,
      [
        projectId,
        user.id,
        productName,
        marketplace,
        packId,
        projectQuote.imageCount,
        JSON.stringify(dimensionPlan),
        JSON.stringify(modelIds),
        sellingPoints,
        sizeRequirement,
        JSON.stringify(referenceUploadIds),
        quickMode,
      ],
    );
    await tx.query(
      `INSERT INTO jobs
       (id, user_id, project_id, product_name, pack_id, image_count, dimension_plan, model_ids,
        size_requirement, quote, internal_prompt, reserved_credits, status, status_label, progress,
        reference_upload_ids, quick_mode)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10::jsonb, $11, $12, 'queued', '排队中', 8, $13::jsonb, $14)`,
      [
        jobId,
        user.id,
        projectId,
        productName,
        packId,
        projectQuote.imageCount,
        JSON.stringify(dimensionPlan),
        JSON.stringify(modelIds),
        sizeRequirement,
        JSON.stringify(projectQuote),
        internalPrompt,
        projectQuote.total,
        JSON.stringify(referenceUploadIds),
        quickMode,
      ],
    );
    await tx.query(
      "UPDATE jobs SET generation_provider=$1,request_key=$2,request_hash=$3,project_settings=$4::jsonb,parent_job_id=$5 WHERE id=$6",
      [
        provider,
        requestKey,
        requestHash,
        JSON.stringify(settingsSnapshot),
        options.parentJobId || null,
        jobId,
      ],
    );
    if (["grsai", "openai"].includes(provider))
      await tx.query(
        "UPDATE jobs SET generation_settings=$1::jsonb WHERE id=$2",
        [JSON.stringify(projectQuote.generationSettings), jobId],
      );
    if (analysis)
      await tx.query("UPDATE jobs SET generation_plan=$1::jsonb WHERE id=$2", [
        JSON.stringify({ ...analysis.plan, uploadIds: analysis.upload_ids }),
        jobId,
      ]);
    if (options.confirmedPlan)
      await tx.query("UPDATE jobs SET generation_plan=$1::jsonb WHERE id=$2", [
        JSON.stringify(options.confirmedPlan),
        jobId,
      ]);
    await attachUploadsToProject(tx, user.id, projectId, referenceUploadIds);
    if(!options.parentJobId&&settingsSnapshot.draftOriginId){
      await tx.query("UPDATE project_drafts SET payload=jsonb_set(payload,'{completed}','true'::jsonb),updated_at=NOW() WHERE user_id=$1 AND payload->>'draftOriginId'=$2",[user.id,settingsSnapshot.draftOriginId]);
      await tx.query("UPDATE project_draft_archives SET payload=jsonb_set(payload,'{completed}','true'::jsonb) WHERE user_id=$1 AND (id=$2 OR payload->>'draftOriginId'=$2)",[user.id,settingsSnapshot.draftOriginId]);
    }
    await writeAudit(tx, {
      actorUserId: user.id,
      action: "project.create",
      targetType: "project",
      targetId: projectId,
      metadata: { jobId, credits: projectQuote.total },
    });
  });

  if (replayed) return replayed;
  const project = (
    await db.query("SELECT * FROM projects WHERE id = $1 AND user_id = $2", [
      projectId,
      user.id,
    ])
  ).rows[0];
  const job = (
    await db.query("SELECT * FROM jobs WHERE id = $1 AND user_id = $2", [
      jobId,
      user.id,
    ])
  ).rows[0];
  return { project: mapProject(project), job: mapJob(job) };
}

export async function getJob(db, user, id) {
  const result = await db.query(
    "SELECT * FROM jobs WHERE id = $1 AND user_id = $2",
    [id, user.id],
  );
  if (!result.rows.length) return null;
  const job = mapJob(await refreshJob(db, user.id, result.rows[0]));
  job.supplierTasks = (
    await db.query(
      "SELECT slot_index,state,supplier_id,error,attempts,created_at,submitted_at,updated_at FROM supplier_tasks WHERE job_id=$1 ORDER BY slot_index",
      [id],
    )
  ).rows;
  job.results=job.results.map((image,i)=>{
    if(image.timingVersion===2)return image;
    const task=job.supplierTasks.find(t=>t.slot_index===(image.slotIndex??i));
    if(!task||!image.elapsedMs||job.generationProvider!=='grsai')return {...image,legacyTiming:true};
    const savedAt=new Date(new Date(task.created_at).getTime()+image.elapsedMs).toISOString();
    return {...image,legacyTiming:true,submittedAt:task.submitted_at?iso(task.submitted_at):null,savedAt,processingMs:task.submitted_at?Math.max(0,new Date(savedAt)-new Date(task.submitted_at)):null};
  });
  job.chargedCredits = Number(
    (
      await db.query(
        "SELECT COALESCE(-SUM(amount),0)::int AS charged FROM credit_ledger WHERE project_id=$1 AND user_id=$2 AND type='debit'",
        [job.projectId, user.id],
      )
    ).rows[0].charged,
  );
  if(!job.parentJobId){
    const children=(await db.query("SELECT * FROM jobs WHERE parent_job_id=$1 AND user_id=$2 AND image_count=1 ORDER BY created_at",[id,user.id])).rows.map(mapJob);
    job.imageVersions={};job.deliveryResults=[];
    const all=[...job.results.map((r,i)=>({...r,sourceJobId:id,original:true,sourceSlotIndex:r.slotIndex??i})),...children.filter(child=>!child.deletedAt).flatMap(child=>child.results.map(r=>({...r,slotIndex:child.projectSettings.redoSlotIndex??0,sourceSlotIndex:r.slotIndex??0,sourceJobId:child.id,editPrompt:child.projectSettings.revision?.prompt || "",baseVersion:child.projectSettings.revision?.jobId})))];
    for(const r of all){const key=r.slotIndex; (job.imageVersions[key]||=[]).push(r);}
    job.results=Object.entries(job.imageVersions).map(([key,versions])=>{
      const selected=versions.find(v=>job.deliveryVersions[key]===v.sourceJobId)||versions[0];
      job.deliveryResults.push(selected);
      return {...versions.at(-1),selectedSourceJobId:selected.sourceJobId};
    }).sort((a,b)=>a.slotIndex-b.slotIndex);
    job.chargedCredits+=Number((await db.query("SELECT COALESCE(-SUM(l.amount),0)::int AS charged FROM credit_ledger l JOIN jobs j ON j.project_id=l.project_id WHERE j.parent_job_id=$1 AND j.user_id=$2 AND j.image_count=1 AND l.type='debit'",[id,user.id])).rows[0].charged);
    job.generationAttempts.push(...children.flatMap(c=>c.generationAttempts.map(a=>({...a,kind:'重做',slot:c.quote.slots[0]}))));
    const latest=children.filter(c=>!c.deletedAt).at(-1);
    if(latest?.settled && !latest.results.length)job.latestRedoError=latest.errorMessage||"本次重新生成失败，旧版本保留";
    const active=children.find(c=>!c.settled);
    if(active){job.settled=false;job.status=active.status;job.statusLabel='单张重做中';job.progress=active.progress;}
  }
  return job;
}

export async function getGenerationPayload(db, user, id) {
  const result = await db.query(
    "SELECT * FROM jobs WHERE id = $1 AND user_id = $2",
    [id, user.id],
  );
  const row = result.rows[0];
  if (!row) return null;
  const dimensionPlan = jsonValue(row.dimension_plan, {});
  const quoteData = jsonValue(row.quote, {});
  const referenceUploadIds = jsonValue(row.reference_upload_ids, []);
  let references = [];
  if (referenceUploadIds.length) {
    const placeholders = referenceUploadIds
      .map((_, index) => `$${index + 2}`)
      .join(", ");
    const uploadResult = await db.query(
      `SELECT id, original_name, storage_path, mime_type FROM uploads
       WHERE user_id = $1 AND id IN (${placeholders}) ORDER BY created_at`,
      [user.id, ...referenceUploadIds],
    );
    references = uploadResult.rows.map((upload) => ({
      id: upload.id,
      name: upload.original_name,
      mimeType: upload.mime_type,
      path: resolveUploadPath(upload.storage_path),
    }));
  }
  return {
    prompt: row.internal_prompt,
    size: dimensionPlan.apiSize,
    count: quoteData.imageCount,
    dimensionPlan,
    references,
    quickMode: Boolean(row.quick_mode),
  };
}
