import { clientError } from "./errors.mjs";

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
  const basic = env.GRSAI_IMAGE_MODEL || "gpt-image-2";
  // The VIP channel documents pixel dimensions and low/medium/high support.
  const needsExtended = width !== 1024 || height !== 1024 || quality !== "low";
  const provider = env.GENERATION_PROVIDER === "openai" ? "openai" : "grsai";
  const model = provider === "openai" ? (env.OPENAI_IMAGE_MODEL || "gpt-image-2") : needsExtended ? (env.GRSAI_HIGH_IMAGE_MODEL || "gpt-image-2-vip") : basic;
  const count = Math.max(1, Number(input.imageCount) || 1);
  return {
    provider, model, quality, mode, size: `${width}x${height}`, width, height,
    targetWidth: dimensions.targetWidth, targetHeight: dimensions.targetHeight,
    requiresResize: width !== dimensions.targetWidth || height !== dimensions.targetHeight,
    note: `${model} · ${width}×${height} · ${quality}${width !== dimensions.targetWidth || height !== dimensions.targetHeight ? `，生成后裁切适配 ${dimensions.targetWidth}×${dimensions.targetHeight}` : "，按交付尺寸生成"}`,
    waitEstimate: `约 ${count}–${count * (quality === "high" ? 8 : 5)} 分钟（逐张生成，排队另计，非承诺时间）`
  };
}
