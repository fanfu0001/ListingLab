import sharp from "sharp";

export async function generateWithGrsAI(
  {
    prompt,
    images = [],
    size = "1024x1024",
    quality = "low",
    model = process.env.GRSAI_IMAGE_MODEL || "gpt-image-2",
  },
  request = fetch,
) {
  if (!process.env.GRSAI_API_KEY)
    throw new Error("请先在 .env 填写 GRSAI_API_KEY 并重启服务");
  let response;
  try {
    response = await request(
      `${(process.env.GRSAI_BASE_URL || "https://grsai.dakka.com.cn").replace(/\/$/, "")}/v1/api/generate`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${process.env.GRSAI_API_KEY}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model,
          prompt,
          images,
          aspectRatio: size,
          quality,
          replyType: "json",
        }),
        signal: AbortSignal.timeout(600_000),
      },
    );
  } catch (error) {
    throw new Error(
      `连接 GrsAI 失败（${error.cause?.code || error.name || "网络异常"}）。任务是否已被受理尚不确定，请先检查 GrsAI 后台记录，避免重复计费。`,
    );
  }
  if (!response.ok) {
    let detail = "";
    try {
      const body = await response.json();
      const message =
        body.error?.message ||
        body.message ||
        body.msg ||
        (typeof body.error === "string" ? body.error : "");
      if (typeof message === "string") {
        detail = message
          .replaceAll(process.env.GRSAI_API_KEY, "[REDACTED]")
          .replace(/data:image\/[^;]+;base64,[A-Za-z0-9+/=]+/g, "[图片数据]")
          .replace(/Bearer\s+\S+/gi, "Bearer [REDACTED]")
          .replace(/sk-[A-Za-z0-9_-]+/g, "[REDACTED]")
          .slice(0, 500);
      }
    } catch {
      /* Ignore non-JSON gateway error pages. */
    }
    throw new Error(
      `GrsAI 请求失败（HTTP ${response.status}）${detail ? `：${detail}` : "：服务商未提供具体原因，请检查模型、参数和账号配置"}`,
    );
  }
  const payload = await response.json();
  if (payload.status !== "succeeded" || !payload.results?.[0]?.url)
    throw new Error(
      "GrsAI 未返回成功图片，请在 GrsAI 后台检查任务；不要立即重复提交以免重复计费",
    );
  const buffer = await downloadGrsAIImage(payload.results[0].url, request);
  const metadata = await sharp(buffer).metadata();
  return {
    buffer,
    usage: payload.usage || null,
    taskId: payload.id,
    width: metadata.width,
    height: metadata.height,
    model,
    requestedSize: size,
    quality,
  };
}

export function safeProviderError(value) {
  return String(value ?? "供应商请求失败")
    .replaceAll(process.env.GRSAI_API_KEY || "__unset__", "[REDACTED]")
    .replaceAll(process.env.OPENAI_API_KEY || "__openai_unset__", "[REDACTED]")
    .replace(/Bearer\s+\S+|sk-[A-Za-z0-9_-]+/gi, "[REDACTED]")
    .slice(0, 800);
}
const providerBase = () =>
  (process.env.GRSAI_BASE_URL || "https://grsai.dakka.com.cn").replace(
    /\/$/,
    "",
  );
async function providerJSON(route, options, request) {
  if (!process.env.GRSAI_API_KEY) throw new Error("GrsAI密钥未配置");
  const response = await request(providerBase() + route, {
    ...options,
    headers: {
      Authorization: `Bearer ${process.env.GRSAI_API_KEY}`,
      "Content-Type": "application/json",
    },
    signal: AbortSignal.timeout(60_000),
  });
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`供应商HTTP ${response.status}，返回无法解析`);
  }
  if (!response.ok) {
    const error = new Error(
      safeProviderError(
        `供应商HTTP ${response.status}：${payload.error?.message || payload.message || payload.error || "请求失败"}`,
      ),
    );
    error.definitive = [400, 401, 403, 422, 429].includes(response.status);
    throw error;
  }
  return payload;
}
export async function submitGrsAIImage(
  { prompt, images, size, quality, model },
  request = fetch,
) {
  const payload = await providerJSON(
    "/v1/api/generate",
    {
      method: "POST",
      body: JSON.stringify({
        prompt,
        images,
        aspectRatio: size,
        quality,
        model,
        replyType: "async",
      }),
    },
    request,
  );
  if (!payload.id) throw new Error("供应商未返回任务编号，禁止自动重新生成");
  return payload;
}
export async function queryGrsAITask(id, request = fetch) {
  return providerJSON(
    `/v1/api/result?id=${encodeURIComponent(id)}`,
    { method: "GET" },
    request,
  );
}
export async function downloadGrsAIImage(value, request = fetch) {
  const url = new URL(value);
  // A recovered URL is privileged server-side input. Disallow arbitrary hosts and redirects.
  const extra = (process.env.GRSAI_RESULT_HOSTS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const hosts = [
    "aitohumanize.com",
    "grsai.com",
    "grsai.ai",
    "grsaiapi.com",
    ...extra,
  ];
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !hosts.some(
      (host) => url.hostname === host || url.hostname.endsWith("." + host),
    )
  )
    throw new Error("供应商结果地址不在允许的HTTPS域名范围内");
  const image = await request(url, {
    redirect: "error",
    signal: AbortSignal.timeout(60_000),
  });
  if (!image.ok)
    throw new Error(
      `图片已生成，下载HTTP ${image.status}；可重试下载，不要重新生成`,
    );
  if (Number(image.headers.get("content-length")) > 30 * 1024 * 1024)
    throw new Error("结果图片过大");
  const reader = image.body.getReader();
  const chunks = [];
  let bytes = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.length;
    if (bytes > 30 * 1024 * 1024) {
      await reader.cancel();
      throw new Error("结果图片过大");
    }
    chunks.push(value);
  }
  return sharp(Buffer.concat(chunks), { limitInputPixels: 20_000_000 })
    .png()
    .toBuffer();
}
