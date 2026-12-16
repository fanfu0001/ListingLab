import {HERO_LAYOUTS} from "./prompts/v4.mjs";
import {buildSlotBlueprints} from "./slot-blueprints.mjs";
import { resolvePromptVersion } from "./prompt.mjs";
import { clientError } from "./errors.mjs";
export const TEST_IMAGE_MODELS=['gpt-image-2-vip','gpt-image-2.6-flare','gpt-image-2.6-sunburst'];
export function modelComparisonEnabled(env=process.env){return env.ENABLE_IMAGE_MODEL_COMPARISON==='true'&&env.GENERATION_PROVIDER==='grsai';}

export function imageConcurrency(env=process.env){const n=Number(env.GENERATION_IMAGE_CONCURRENCY);return Number.isFinite(n)&&n>0?Math.min(7,Math.max(1,Math.floor(n))):3;}

export function generationOptions(input, dimensions, env = process.env) {
  const quality = input.quality || "low";
  if (!["low", "medium", "high"].includes(quality)) throw clientError("图片质量只能选择 low、medium 或 high");
  const mode = input.generationMode || "native";
  if (!["native", "economy"].includes(mode)) throw clientError("生成方式无效");
  let width = dimensions.apiWidth;
  let height = dimensions.apiHeight;
  if (mode === "economy") {
    const scale = Math.min(1, 1024 / Math.max(width, height));
    width = Math.max(256, Math.round(width * scale / 16) * 16);
    height = Math.max(256, Math.round(height * scale / 16) * 16);
  }
  const basic = env.GRSAI_IMAGE_MODEL || "gpt-image-2.6-flare";
  // The VIP channel documents pixel dimensions and low/medium/high support.
  const needsExtended = width !== 1024 || height !== 1024 || quality !== "low";
  const provider = env.GENERATION_PROVIDER === "openai" ? "openai" : "grsai";
  let model = provider === "openai" ? (env.OPENAI_IMAGE_MODEL || "gpt-image-2") : needsExtended ? (env.GRSAI_HIGH_IMAGE_MODEL || "gpt-image-2.6-flare") : basic;
  if(input.testModel){
    if(!modelComparisonEnabled(env))throw clientError('内测模型选择已关闭，请刷新后使用自动分配');
    if(!TEST_IMAGE_MODELS.includes(input.testModel))throw clientError('不支持的内测模型');
    model=input.testModel;
  }
  const count = Math.max(1, Number(input.imageCount) || 1);
  const parallel=Math.min(count,imageConcurrency(env));
  const waves=Math.ceil(count/parallel);
  const promptVersion=resolvePromptVersion(input.promptVersion || env.IMAGE_PROMPT_VERSION || "commerce-v4");
  return {
    slotBlueprints:["commerce-v3","commerce-v4"].includes(promptVersion)?buildSlotBlueprints(input.packId||"listing6",count,input.slotBlueprints).map((p,i)=>promptVersion==="commerce-v4"&&!input.slotBlueprints?.[i]?.layout?{...p,layout:p.role==="main"?HERO_LAYOUTS[0]:input.packId==="aplus"?"横幅大幅主视觉，商品与标题形成清楚层级，辅助信息集中排列；"+p.layout:HERO_LAYOUTS[i===0?1:((i-1)%(HERO_LAYOUTS.length-1))+1]}:p):undefined,
    imageConcurrency:parallel,
    promptVersion,
    provider, model, quality, mode, size: `${width}x${height}`, width, height,
    targetWidth: dimensions.targetWidth, targetHeight: dimensions.targetHeight,
    requiresResize: width !== dimensions.targetWidth || height !== dimensions.targetHeight,
    note: `${model} · ${width}×${height} · ${quality}${width !== dimensions.targetWidth || height !== dimensions.targetHeight ? `，生成后裁切适配 ${dimensions.targetWidth}×${dimensions.targetHeight}` : "，按交付尺寸生成"}`,
    waitEstimate: `约 ${waves}–${waves * (quality === "high" ? 8 : 5)} 分钟（最多 ${parallel} 张并行，供应商排队另计，非承诺时间）`
  };
}
