export const GPT_IMAGE_2_LIMITS = Object.freeze({
  maxEdge: 3840,
  multiple: 16,
  maxRatio: 3,
  minPixels: 655_360,
  maxPixels: 8_294_400,
  experimentalPixels: 3_686_400
});

export const SIZE_PRESETS = Object.freeze([
  { id: "amazon-square", label: "亚马逊主副图（推荐）", width: 2000, height: 2000, apiWidth: 2000, apiHeight: 2000 },
  { id: "square-standard", label: "标准正方形", width: 1024, height: 1024, apiWidth: 1024, apiHeight: 1024 },
  { id: "aplus-standard", label: "A+ 标准横图", width: 970, height: 600, apiWidth: 1024, apiHeight: 640 },
  { id: "aplus-wide", label: "A+ 宽幅横图", width: 1464, height: 600, apiWidth: 1472, apiHeight: 608 },
  { id: "landscape-2k", label: "2K 横图", width: 2048, height: 1152, apiWidth: 2048, apiHeight: 1152 },
  { id: "portrait", label: "竖版图片", width: 1024, height: 1536, apiWidth: 1024, apiHeight: 1536 }
]);

export const DEFAULT_PRESET_BY_PACK = Object.freeze({
  listing6: "amazon-square",
  aplus: "aplus-standard",
  main1: "amazon-square"
});

function integer(value, fallback) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function isNativeGptImage2Size(width, height) {
  const limits = GPT_IMAGE_2_LIMITS;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) return false;
  const pixels = width * height;
  const ratio = Math.max(width, height) / Math.min(width, height);
  return width <= limits.maxEdge
    && height <= limits.maxEdge
    && width % limits.multiple === 0
    && height % limits.multiple === 0
    && ratio <= limits.maxRatio
    && pixels >= limits.minPixels
    && pixels <= limits.maxPixels;
}

function nearestNativeSize(targetWidth, targetHeight) {
  const limits = GPT_IMAGE_2_LIMITS;
  const targetRatio = Math.min(limits.maxRatio, Math.max(1 / limits.maxRatio, targetWidth / targetHeight));
  const preferNoUpscale = targetWidth <= limits.maxEdge && targetHeight <= limits.maxEdge;
  let best = null;

  for (let height = limits.multiple; height <= limits.maxEdge; height += limits.multiple) {
    const idealWidth = height * targetRatio;
    const snapped = Math.round(idealWidth / limits.multiple) * limits.multiple;
    for (let offset = -2; offset <= 2; offset += 1) {
      const width = snapped + offset * limits.multiple;
      if (!isNativeGptImage2Size(width, height)) continue;
      const aspectError = Math.abs(Math.log((width / height) / (targetWidth / targetHeight)));
      const scaleDistance = Math.abs(Math.log(width / targetWidth)) + Math.abs(Math.log(height / targetHeight));
      const upscalePenalty = preferNoUpscale && (width < targetWidth || height < targetHeight) ? 2 : 0;
      const score = aspectError * 50 + scaleDistance + upscalePenalty;
      if (!best || score < best.score) best = { width, height, score };
    }
  }

  if (!best) throw clientError("无法为该尺寸找到可用的GPT Image 2生成画布");
  return best;
}

export function planImageDimensions(input = {}) {
  const preset = SIZE_PRESETS.find((item) => item.id === input.presetId);
  const defaultPresetId = DEFAULT_PRESET_BY_PACK[input.packId] || "amazon-square";
  const fallbackPreset = SIZE_PRESETS.find((item) => item.id === defaultPresetId) || SIZE_PRESETS[0];
  const targetWidth = integer(input.targetWidth, preset?.width || fallbackPreset.width);
  const targetHeight = integer(input.targetHeight, preset?.height || fallbackPreset.height);

  if (targetWidth < 100 || targetHeight < 100 || targetWidth > 10_000 || targetHeight > 10_000) {
    throw clientError("图片宽度和高度必须在100到10000像素之间");
  }

  let apiWidth;
  let apiHeight;
  if (isNativeGptImage2Size(targetWidth, targetHeight)) {
    apiWidth = targetWidth;
    apiHeight = targetHeight;
  } else if (preset?.apiWidth && preset?.apiHeight && preset.width === targetWidth && preset.height === targetHeight) {
    apiWidth = preset.apiWidth;
    apiHeight = preset.apiHeight;
  } else {
    const nearest = nearestNativeSize(targetWidth, targetHeight);
    apiWidth = nearest.width;
    apiHeight = nearest.height;
  }

  const requiresPostProcessing = apiWidth !== targetWidth || apiHeight !== targetHeight;
  const apiPixels = apiWidth * apiHeight;
  return {
    presetId: preset?.id || "custom",
    targetWidth,
    targetHeight,
    finalSize: `${targetWidth}x${targetHeight}`,
    apiWidth,
    apiHeight,
    apiSize: `${apiWidth}x${apiHeight}`,
    requiresPostProcessing,
    experimental: apiPixels > GPT_IMAGE_2_LIMITS.experimentalPixels,
    modeLabel: requiresPostProcessing ? "生成后自动适配" : "GPT原生尺寸",
    note: requiresPostProcessing
      ? `GPT先生成 ${apiWidth}×${apiHeight}，系统再自动处理为 ${targetWidth}×${targetHeight}`
      : `GPT直接生成 ${targetWidth}×${targetHeight}`
  };
}
import { clientError } from "./errors.mjs";
