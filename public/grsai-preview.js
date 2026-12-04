const status = document.querySelector("#status");
const button = document.querySelector("#generate");
let csrfToken;
let previewUrl;
document.querySelector("#image").addEventListener("change", (event) => {
  const file = event.target.files[0];
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  const preview = document.querySelector("#reference-preview");
  preview.hidden = !file;
  document.querySelector("#upload-hint").hidden = Boolean(file);
  document.querySelector("#file-name").textContent = file ? `${file.name} · ${(file.size / 1024 / 1024).toFixed(2)} MB` : "建议上传背景干净、商品结构清晰的图片。";
  if (file) { previewUrl = URL.createObjectURL(file); preview.src = previewUrl; }
});
async function api(url, options = {}) {
  const response = await fetch(url, options);
  const text = await response.text();
  let data;
  try { data = JSON.parse(text); }
  catch { throw new Error(`服务器返回了非预期响应（HTTP ${response.status}）。请检查服务日志和 GrsAI 任务记录。`); }
  if (!response.ok) throw new Error(data.message || data.error?.message || data.error || "请求失败");
  return data;
}
try {
  const session = await api("/api/auth/me");
  if (!session.authenticated || session.user.role !== "admin") throw new Error("请先在工作台使用管理员账号登录，再打开此页");
  csrfToken = session.csrfToken;
  const config = await api("/api/admin/grsai-test");
  status.textContent = config.configured ? `已配置，测试模型：${config.model}` : "尚未配置 GRSAI_API_KEY，请在本地 .env 填写并重启服务";
  button.disabled = !config.configured;
} catch (error) { status.textContent = error.message; }
document.querySelector("#test-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  button.disabled = true;
  button.textContent = "正在生成，请稍候…";
  document.querySelector("#empty-result").hidden = false;
  document.querySelector("#result").hidden = true;
  status.textContent = "正在生成，请保持页面打开。可能需要数分钟，请勿重复提交。";
  try {
    const file = document.querySelector("#image").files[0];
    let referenceUploadIds = [];
    if (file) {
      const body = new FormData(); body.append("images", file);
      const uploaded = await api("/api/uploads", { method: "POST", headers: { "x-csrf-token": csrfToken }, body });
      referenceUploadIds = uploaded.uploads.map((item) => item.id);
    }
    const data = await api("/api/admin/grsai-test", { method: "POST", headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken }, body: JSON.stringify({ prompt: document.querySelector("#prompt").value, referenceUploadIds }) });
    document.querySelector("#preview").src = data.url;
    document.querySelector("#download").href = data.url;
    document.querySelector("#usage").textContent = JSON.stringify({ taskId: data.taskId, usage: data.usage }, null, 2);
    document.querySelector("#result").hidden = false;
    document.querySelector("#empty-result").hidden = true;
    status.textContent = "已生成并私有保存。实际费用请核对 GrsAI 后台。";
  } catch (error) { status.textContent = error.message; }
  finally { button.disabled = false; button.textContent = "生成 1 张图片 ↗"; }
});
