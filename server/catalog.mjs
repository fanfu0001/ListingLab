export const PACKS = {
  listing6: {
    id: "listing6",
    name: "亚马逊主副图",
    shortName: "主副图",
    count: 7,
    baseCredits: 120,
    slots: ["合规白底主图", "核心卖点图", "功能与优势图", "使用场景图", "尺寸与结构图", "细节与材质图", "包装与补充卖点图"]
  },
  aplus: {
    id: "aplus",
    name: "标准 A+ 页面",
    shortName: "A+ 页面",
    count: 5,
    baseCredits: 150,
    slots: ["品牌横幅", "核心价值", "功能细节", "使用场景", "规格对比"]
  },
  main1: {
    id: "main1",
    name: "合规白底主图",
    shortName: "白底主图",
    count: 1,
    baseCredits: 100,
    slots: ["合规白底主图"]
  }
};

export const MODEL_DEFINITIONS = [
  {
    id: "auto",
    provider: "router",
    name: "智能推荐",
    eyebrow: "新手推荐",
    description: "系统根据产品、速度和预算自动选择，并在生成前告知最终模型。",
    speed: "智能",
    quality: "智能",
    factor: 1,
    accent: "violet"
  },
  {
    id: "gpt-image-2",
    provider: "openai",
    name: "GPT Image 2",
    eyebrow: "高质量",
    description: "适合复杂设计、欧美电商风格和高保真参考图编辑。",
    speed: "约 1–2 分钟/张",
    quality: "旗舰",
    factor: 1.35,
    accent: "green"
  },
  {
    id: "wan-2.7",
    provider: "aliyun",
    name: "通义万相 2.7",
    eyebrow: "大陆稳定",
    description: "适合多参考图、商品换景和批量生成，作为国内主力与备用通道。",
    speed: "约 30–90 秒/张",
    quality: "专业",
    factor: 0.82,
    accent: "blue"
  },
  {
    id: "hunyuan-image-3",
    provider: "tencent",
    name: "腾讯混元生图 3.0",
    eyebrow: "快速备选",
    description: "作为第三通道，用于速度优先和接口故障时的备用生产。",
    speed: "待实测",
    quality: "待实测",
    factor: 0.72,
    accent: "orange"
  }
];

export function getRuntimeModels(env = process.env) {
  const configured = {
    openai: Boolean(env.OPENAI_API_KEY),
    aliyun: Boolean(env.ALIYUN_DASHSCOPE_API_KEY),
    tencent: Boolean(env.TENCENT_SECRET_ID && env.TENCENT_SECRET_KEY),
    router: true
  };

  return MODEL_DEFINITIONS.map((model) => ({
    ...model,
    configured: configured[model.provider],
    status: model.provider === "router" ? "demo" : configured[model.provider] ? "online" : "setup"
  }));
}

export function selectBackendModelIds(env = process.env) {
  const models = getRuntimeModels(env);
  const priority = ["gpt-image-2", "wan-2.7", "hunyuan-image-3"];
  const configured = priority.find((id) => models.find((model) => model.id === id)?.configured);
  return [configured || "gpt-image-2"];
}

function normalizeImageCount(value, fallback) {
  const count = Number.parseInt(value, 10);
  if (!Number.isFinite(count)) return fallback;
  return Math.min(30, Math.max(1, count));
}

function buildSlots(pack, count) {
  const slots = pack.slots.slice(0, count);
  const fallbackName = pack.id === "aplus" ? "A+ 补充模块" : pack.id === "main1" ? "主图备选方案" : "补充卖点图";
  while (slots.length < count) slots.push(`${fallbackName} ${slots.length + 1}`);
  return slots;
}

export function calculateQuote({ packId, modelIds, imageCount }) {
  const pack = PACKS[packId] || PACKS.listing6;
  const ids = modelIds?.length ? modelIds : ["auto"];
  const requestedCount = normalizeImageCount(imageCount, pack.count);
  const subtotal = ids.reduce((sum, id) => {
    const model = MODEL_DEFINITIONS.find((item) => item.id === id) || MODEL_DEFINITIONS[0];
    return sum + Math.round(pack.baseCredits * requestedCount * model.factor);
  }, 0);
  const comparisonDiscount = ids.length > 1 ? Math.round(subtotal * 0.08) : 0;
  return {
    packId: pack.id,
    imageCount: requestedCount * ids.length,
    subtotal,
    discount: comparisonDiscount,
    total: subtotal - comparisonDiscount,
    slots: buildSlots(pack, requestedCount)
  };
}
