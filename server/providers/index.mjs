import { generateWithOpenAI } from "./openai.mjs";

export async function generateWithProvider(modelId, payload) {
  if (modelId === "gpt-image-2") return generateWithOpenAI(payload);
  if (modelId === "wan-2.7") throw new Error("阿里云百炼接口尚未配置");
  if (modelId === "hunyuan-image-3") throw new Error("腾讯混元接口尚未配置");
  throw new Error(`暂不支持模型：${modelId}`);
}
