import { finalizeImageBuffer } from "./postprocess.mjs";

const OPENAI_BASE_URL = "https://api.openai.com/v1";
const MAX_IMAGES_PER_REQUEST = 4;

function dataUrlToBlob(dataUrl) {
  const match = /^data:([^;]+);base64,(.+)$/.exec(dataUrl || "");
  if (!match) throw new Error("参考图格式无效");
  return new Blob([Buffer.from(match[2], "base64")], { type: match[1] });
}

async function requestImages({ apiKey, model, prompt, referenceImages, count, size, quality, outputFormat }) {
  let response;
  if (referenceImages.length) {
    const body = new FormData();
    body.set("model", model);
    body.set("prompt", prompt);
    body.set("size", size);
    body.set("quality", quality);
    body.set("output_format", outputFormat);
    body.set("n", String(count));
    referenceImages.forEach((image, index) => {
      body.append("image[]", dataUrlToBlob(image.dataUrl), image.name || `reference-${index + 1}.png`);
    });
    response = await fetch(`${OPENAI_BASE_URL}/images/edits`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}` },
      body
    });
  } else {
    response = await fetch(`${OPENAI_BASE_URL}/images/generations`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ model, prompt, n: count, size, quality, output_format: outputFormat })
    });
  }

  if (!response.ok) {
    const detail = await response.text();
    throw new Error(`OpenAI 图片接口失败（${response.status}）：${detail.slice(0, 300)}`);
  }
  return response.json();
}

export async function generateWithOpenAI({ prompt, referenceImages = [], count = 1, size, dimensionPlan, quality = "high", outputFormat = "png" }) {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("OPENAI_API_KEY 尚未配置");

  const model = process.env.OPENAI_IMAGE_MODEL || "gpt-image-2";
  const apiSize = size || dimensionPlan?.apiSize || "2048x2048";
  const total = Math.min(30, Math.max(1, Number.parseInt(count, 10) || 1));
  const rawImages = [];

  for (let offset = 0; offset < total; offset += MAX_IMAGES_PER_REQUEST) {
    const batchCount = Math.min(MAX_IMAGES_PER_REQUEST, total - offset);
    const payload = await requestImages({ apiKey, model, prompt, referenceImages, count: batchCount, size: apiSize, quality, outputFormat });
    rawImages.push(...payload.data);
  }

  return Promise.all(rawImages.map(async (item, index) => {
    const source = Buffer.from(item.b64_json, "base64");
    const finalized = await finalizeImageBuffer(source, dimensionPlan, outputFormat);
    return {
      id: `openai-${Date.now()}-${index + 1}`,
      base64: finalized.toString("base64"),
      mimeType: `image/${outputFormat === "jpg" ? "jpeg" : outputFormat}`,
      width: dimensionPlan?.targetWidth || Number(apiSize.split("x")[0]),
      height: dimensionPlan?.targetHeight || Number(apiSize.split("x")[1])
    };
  }));
}
