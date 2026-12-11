export function visionConfig(env = process.env) {
  const independent = [env.VISION_API_KEY, env.VISION_BASE_URL, env.VISION_MODEL].some(value => value?.trim());
  const key = (independent ? env.VISION_API_KEY : env.GRSAI_API_KEY)?.trim() || "";
  const model = (independent ? env.VISION_MODEL : env.GRSAI_VISION_MODEL)?.trim() || "";
  const base = (independent ? env.VISION_BASE_URL : env.GRSAI_BASE_URL || "https://grsai.dakka.com.cn")?.trim().replace(/\/+$/, "") || "";
  return { key, model, configured: Boolean(key && model && base), url: `${base}${base.endsWith('/v1') ? '' : '/v1'}/chat/completions` };
}
