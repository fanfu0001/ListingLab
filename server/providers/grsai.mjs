import sharp from "sharp";

export async function generateWithGrsAI({ prompt, images = [], size = "1024x1024", quality = "low", model = process.env.GRSAI_IMAGE_MODEL || "gpt-image-2" }, request = fetch) {
  if (!process.env.GRSAI_API_KEY) throw new Error("请先在 .env 填写 GRSAI_API_KEY 并重启服务");
  let response;
  try {
  response = await request(`${(process.env.GRSAI_BASE_URL || "https://grsai.dakka.com.cn").replace(/\/$/, "")}/v1/api/generate`, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.GRSAI_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ model, prompt, images, aspectRatio: size, quality, replyType: "json" }),
    signal: AbortSignal.timeout(600_000)
  });
  } catch (error) {
    throw new Error(`连接 GrsAI 失败（${error.cause?.code || error.name || "网络异常"}）。任务是否已被受理尚不确定，请先检查 GrsAI 后台记录，避免重复计费。`);
  }
  if (!response.ok) {
    let detail = "";
    try {
      const body = await response.json();
      const message = body.error?.message || body.message || body.msg || (typeof body.error === "string" ? body.error : "");
      if (typeof message === "string") {
        detail = message.replaceAll(process.env.GRSAI_API_KEY, "[REDACTED]")
          .replace(/data:image\/[^;]+;base64,[A-Za-z0-9+/=]+/g, "[图片数据]")
          .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
          .replace(/sk-[A-Za-z0-9_-]+/g, "[REDACTED]").slice(0, 500);
      }
    } catch { /* Ignore non-JSON gateway error pages. */ }
    throw new Error(`GrsAI 请求失败（HTTP ${response.status}）${detail ? `：${detail}` : "：服务商未提供具体原因，请检查模型、参数和账号配置"}`);
  }
  const payload = await response.json();
  if (payload.status !== "succeeded" || !payload.results?.[0]?.url) throw new Error("GrsAI 未返回成功图片，请在 GrsAI 后台检查任务；不要立即重复提交以免重复计费");
  const url = new URL(payload.results[0].url);
  if (url.protocol !== "https:") throw new Error("GrsAI 返回的图片地址无效");
  const image = await request(url, { signal: AbortSignal.timeout(60_000) });
  if (!image.ok) throw new Error("图片已生成，但下载失败，请到 GrsAI 后台取回结果，避免重复生成");
  if (Number(image.headers.get("content-length")) > 30 * 1024 * 1024) throw new Error("结果图片过大");
  const reader = image.body.getReader();
  const chunks = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > 30 * 1024 * 1024) { await reader.cancel(); throw new Error("结果图片过大"); }
    chunks.push(value);
  }
  const buffer = await sharp(Buffer.concat(chunks), { limitInputPixels: 20_000_000 }).png().toBuffer();
  const metadata = await sharp(buffer).metadata();
  return { buffer, usage: payload.usage || null, taskId: payload.id, width: metadata.width, height: metadata.height, model, requestedSize: size, quality };
}
