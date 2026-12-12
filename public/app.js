const state = {
  data: null,
  selectedPack: "listing6",
  imageCount: 7,
  sizePresetId: "amazon-square",
  targetWidth: 2000,
  targetHeight: 2000,
  quality: "low",
  generationMode: "native",
  analysis: null,
  reuseReferences: [],
  jobReadVersion: 0,
  currentJobId: null,
  quote: null,
  quickQuote: null,
  createMode: "standard",
  pollTimer: null,
  auth: null,
  existingSession: null,
  csrfToken: null,
  landingControlsBound: false,
  authControlsBound: false,
  workspaceControlsBound: false,
};

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

function bindImagePreview() {
  const dialog = document.createElement("dialog");
  dialog.className = "image-lightbox";
  dialog.setAttribute("aria-label", "图片放大预览");
  dialog.innerHTML =
    '<header class="lightbox-toolbar"><strong id="lightbox-title"></strong><span id="lightbox-count"></span><button type="button" id="lightbox-zoom">原尺寸</button><a id="lightbox-download" download>下载图片</a><button type="button" id="lightbox-close" aria-label="关闭图片预览">×</button></header><div class="lightbox-stage"><img id="lightbox-image" alt=""></div><footer class="lightbox-footer"><button type="button" id="lightbox-prev">← 上一张</button><span>支持右键另存为 · Esc 关闭</span><button type="button" id="lightbox-next">下一张 →</button></footer>';
  document.body.append(dialog);
  let images = [];
  let index = 0;
  let previousOverflow = "";
  let originalSize = false;
  const image = $("#lightbox-image");
  const stage = $(".lightbox-stage", dialog);
  const paint = () => {
    const item = images[index];
    image.src = item.src;
    image.alt = item.alt || "图片预览";
    $("#lightbox-title").textContent = item.alt || "图片预览";
    $("#lightbox-count").textContent = `${index + 1} / ${images.length}`;
    const link = $("#lightbox-download");
    link.href = item.src;
    link.download = item.filename || "图片";
    originalSize = false;
    stage.classList.remove("is-original");
    $("#lightbox-zoom").textContent = "原尺寸";
    $("#lightbox-prev").disabled = images.length < 2;
    $("#lightbox-next").disabled = images.length < 2;
  };
  const change = (delta) => {
    index = (index + delta + images.length) % images.length;
    paint();
  };
  const open = (nodes, selected) => {
    images = nodes.map((node) => ({
      src: node.currentSrc || node.src,
      alt: node.alt,
      filename: node
        .closest(".result-card")
        ?.querySelector("a[download]")
        ?.getAttribute("download"),
    }));
    index = Math.max(0, nodes.indexOf(selected));
    paint();
    previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    dialog.showModal();
  };
  document.addEventListener("click", (event) => {
    if (
      event.button !== 0 ||
      event.ctrlKey ||
      event.metaKey ||
      event.shiftKey ||
      event.altKey
    )
      return;
    const generated = event.target.closest("img[data-image-preview]");
    const anchor = event.target.closest(
      ".upload-preview>a, .original-gallery-grid figure>a, a.comparison-image",
    );
    const selected = generated || anchor?.querySelector("img");
    if (!selected) return;
    event.preventDefault();
    const container = selected.closest(
      ".results-grid, .upload-previews, .original-gallery-grid, .image-comparison-grid",
    );
    const nodes = container
      ? [...container.querySelectorAll("img")]
      : [selected];
    open(nodes, selected);
  });
  document.addEventListener("keydown", (event) => {
    if (dialog.open) {
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        change(-1);
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        change(1);
      }
    } else if (
      (event.key === "Enter" || event.key === " ") &&
      event.target.matches("img[data-image-preview]")
    ) {
      event.preventDefault();
      event.target.click();
    }
  });
  $("#lightbox-close").addEventListener("click", () => dialog.close());
  $("#lightbox-prev").addEventListener("click", () => change(-1));
  $("#lightbox-next").addEventListener("click", () => change(1));
  $("#lightbox-zoom").addEventListener("click", () => {
    originalSize = !originalSize;
    stage.classList.toggle("is-original", originalSize);
    $("#lightbox-zoom").textContent = originalSize ? "适应窗口" : "原尺寸";
  });
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener("close", () => {
    document.body.style.overflow = previousOverflow;
    image.removeAttribute("src");
    images = [];
  });
}

const statusCopy = {
  completed: "已完成",
  generating: "生成中",
  analyzing: "分析中",
  queued: "排队中",
  failed: "失败",
};

function escapeHtml(value = "") {
  return String(value).replace(
    /[&<>'\"]/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        "'": "&#39;",
        '\"': "&quot;",
      })[char],
  );
}

function formatNumber(value) {
  const numeric = Number(value);
  return Number.isFinite(numeric)
    ? new Intl.NumberFormat("zh-CN").format(numeric)
    : String(value ?? "—");
}

function formatDate(value) {
  const date = new Date(value);
  const diff = Date.now() - date.getTime();
  if (diff < 60_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`;
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

async function api(path, options = {}) {
  const { skipAuthHandling = false, ...fetchOptions } = options;
  const method = String(fetchOptions.method || "GET").toUpperCase();
  const isFormData =
    typeof FormData !== "undefined" && fetchOptions.body instanceof FormData;
  const headers = {
    ...(isFormData ? {} : { "Content-Type": "application/json" }),
    ...(fetchOptions.headers || {}),
  };
  if (state.csrfToken && !["GET", "HEAD", "OPTIONS"].includes(method))
    headers["X-CSRF-Token"] = state.csrfToken;
  const response = await fetch(path, {
    ...fetchOptions,
    headers,
  });
  const payload = await response.json().catch(() => ({}));
  if (response.status === 401 && !skipAuthHandling) showAuth();
  if (!response.ok) {
    const error = new Error(
      payload.message || payload.error?.message || payload.error || "请求失败",
    );
    error.status = response.status;
    throw error;
  }
  return payload;
}

let toastTimer;
function showToast(message) {
  const toast = $("#toast");
  toast.textContent = message;
  toast.classList.add("is-visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove("is-visible"), 2800);
}

function showAuth() {
  uploadPickers.forEach((picker) => picker.clear());
  state.currentJobId = null;
  clearInterval(state.pollTimer);
  state.auth = null;
  state.existingSession = null;
  state.csrfToken = null;
  state.data = null;
  $("#loading-screen").hidden = true;
  $("#landing-shell").hidden = true;
  $("#app-shell").hidden = true;
  $("#auth-shell").hidden = false;
  $("#account-menu").hidden = true;
}

function showLanding() {
  uploadPickers.forEach((picker) => picker.clear());
  state.currentJobId = null;
  clearInterval(state.pollTimer);
  state.auth = null;
  state.csrfToken = null;
  state.data = null;
  $("#loading-screen").hidden = true;
  $("#auth-shell").hidden = true;
  $("#app-shell").hidden = true;
  $("#landing-shell").hidden = false;
  $("#account-menu").hidden = true;
  history.replaceState(null, "", location.pathname);
  window.scrollTo({ top: 0, behavior: "smooth" });
}

async function openAuth(panelName = "code-login") {
  if (state.existingSession?.authenticated) {
    await loadWorkspace(state.existingSession);
    return;
  }
  showAuth();
  setAuthPanel(panelName);
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function setAuthPanel(panelName) {
  $$("[data-auth-tab]").forEach((button) =>
    button.classList.toggle("is-active", button.dataset.authTab === panelName),
  );
  $$("[data-auth-panel]").forEach((panel) =>
    panel.classList.toggle("is-active", panel.dataset.authPanel === panelName),
  );
  $("#dev-code-hint").hidden = true;
}

async function submitAuthForm(form, action) {
  const button = form.querySelector('button[type="submit"]');
  const original = button.innerHTML;
  button.disabled = true;
  button.textContent = "正在处理…";
  try {
    const session = await action();
    await loadWorkspace(session);
    showToast("登录成功，欢迎回来");
  } catch (error) {
    showToast(error.message);
  } finally {
    button.disabled = false;
    button.innerHTML = original;
  }
}

function bindAuthControls() {
  if (state.authControlsBound) return;
  state.authControlsBound = true;

  $$("[data-auth-tab]").forEach((button) =>
    button.addEventListener("click", () =>
      setAuthPanel(button.dataset.authTab),
    ),
  );
  $$("[data-send-code]").forEach((button) =>
    button.addEventListener("click", async () => {
      const phone = $(`#${button.dataset.phoneInput}`).value.trim();
      const original = button.textContent;
      button.disabled = true;
      button.textContent = "正在获取…";
      try {
        const result = await api("/api/auth/send-code", {
          method: "POST",
          skipAuthHandling: true,
          body: JSON.stringify({ phone, purpose: button.dataset.sendCode }),
        });
        const hint = $("#dev-code-hint");
        hint.textContent = result.devCode
          ? `本地测试验证码：${result.devCode}（5分钟内有效）`
          : result.message;
        hint.hidden = false;
        showToast(result.message);
      } catch (error) {
        showToast(error.message);
      } finally {
        button.disabled = false;
        button.textContent = original;
      }
    }),
  );

  $("#code-login-form").addEventListener("submit", (event) => {
    event.preventDefault();
    submitAuthForm(event.currentTarget, () =>
      api("/api/auth/login/code", {
        method: "POST",
        skipAuthHandling: true,
        body: JSON.stringify({
          phone: $("#login-code-phone").value,
          code: $("#login-code").value,
        }),
      }),
    );
  });

  $("#password-login-form").addEventListener("submit", (event) => {
    event.preventDefault();
    submitAuthForm(event.currentTarget, () =>
      api("/api/auth/login/password", {
        method: "POST",
        skipAuthHandling: true,
        body: JSON.stringify({
          phone: $("#login-password-phone").value,
          password: $("#login-password").value,
        }),
      }),
    );
  });

  $("#register-form").addEventListener("submit", (event) => {
    event.preventDefault();
    submitAuthForm(event.currentTarget, () =>
      api("/api/auth/register", {
        method: "POST",
        skipAuthHandling: true,
        body: JSON.stringify({
          displayName: $("#register-name").value,
          phone: $("#register-phone").value,
          code: $("#register-code").value,
          password: $("#register-password").value,
          acceptedTerms: $("#register-consent").checked,
          acceptedPrivacy: $("#register-consent").checked,
        }),
      }),
    );
  });

  $("#account-menu-button").addEventListener("click", (event) => {
    event.stopPropagation();
    $("#account-menu").hidden = !$("#account-menu").hidden;
  });
  document.addEventListener("click", (event) => {
    if (!event.target.closest(".account-control"))
      $("#account-menu").hidden = true;
  });
  $("#logout-button").addEventListener("click", async () => {
    try {
      await api("/api/auth/logout", { method: "POST", body: "{}" });
    } catch {
      /* 会话已过期时也返回登录页 */
    }
    state.existingSession = null;
    showLanding();
    showToast("已安全退出登录");
  });
}

function bindLandingControls() {
  if (state.landingControlsBound) return;
  state.landingControlsBound = true;

  $$("[data-public-auth]").forEach((button) =>
    button.addEventListener("click", async () => {
      try {
        await openAuth(button.dataset.publicAuth);
      } catch (error) {
        showToast(error.message);
      }
    }),
  );
  $$("[data-public-home]").forEach((button) =>
    button.addEventListener("click", (event) => {
      event.preventDefault();
      showLanding();
    }),
  );
  $$("[data-landing-scroll]").forEach((button) =>
    button.addEventListener("click", () => {
      document
        .getElementById(button.dataset.landingScroll)
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
    }),
  );

  $$("[data-case-carousel]").forEach((carousel) => {
    const slides = $$("[data-case-slide]", carousel);
    const stage = $(".landing-case-stage", carousel);
    const dotsContainer = $("[data-case-dots]", carousel);
    const currentLabel = $("[data-case-current]", carousel);
    let currentIndex = 0;

    stage.insertAdjacentHTML(
      "beforeend",
      '<button class="landing-stage-arrow landing-stage-prev" type="button" data-case-prev aria-label="上一张完整图片">←</button><button class="landing-stage-arrow landing-stage-next" type="button" data-case-next aria-label="下一张完整图片">→</button>',
    );
    dotsContainer.innerHTML = slides
      .map(
        (_, index) =>
          `<button type="button" class="${index === 0 ? "is-active" : ""}" data-case-to="${index}" aria-label="查看第${index + 1}张图片"></button>`,
      )
      .join("");

    const showSlide = (nextIndex) => {
      currentIndex = (nextIndex + slides.length) % slides.length;
      slides.forEach((slide, index) =>
        slide.classList.toggle("is-active", index === currentIndex),
      );
      $$("[data-case-to]", dotsContainer).forEach((dot, index) =>
        dot.classList.toggle("is-active", index === currentIndex),
      );
      currentLabel.textContent = String(currentIndex + 1).padStart(2, "0");
    };

    carousel.addEventListener("click", (event) => {
      if (event.target.closest("[data-case-prev]")) showSlide(currentIndex - 1);
      if (event.target.closest("[data-case-next]")) showSlide(currentIndex + 1);
      const dot = event.target.closest("[data-case-to]");
      if (dot) showSlide(Number(dot.dataset.caseTo));
    });
  });
}

function getPack(id = state.selectedPack) {
  return state.data.packs.find((pack) => pack.id === id);
}

function modelStatus(model) {
  if (
    model.id === "gpt-image-2" &&
    state.data?.generationProvider === "grsai" &&
    state.data.generationConfigured
  )
    return { label: "GrsAI 已接入", className: "online" };
  if (model.status === "online")
    return { label: "接口在线", className: "online" };
  if (model.status === "demo")
    return { label: "演示可用", className: "online" };
  return { label: "待配置 API", className: "setup" };
}

function switchView(viewName, updateHash = true) {
  state.jobReadVersion++;
  if(viewName !== "tasks")clearInterval(state.pollTimer);
  if (viewName === "admin" && state.data?.account?.role !== "admin") {
    viewName = "dashboard";
    if (state.data) showToast("该页面仅管理员可访问");
  }
  const target = $(`#view-${viewName}`) || $("#view-dashboard");
  $$(".view").forEach((view) =>
    view.classList.toggle("is-active", view === target),
  );
  $$(".nav-item").forEach((item) =>
    item.classList.toggle("is-active", item.dataset.view === viewName),
  );
  $("#page-title").textContent = target.dataset.pageTitle;
  $("#page-eyebrow").textContent = target.dataset.pageEyebrow;
  const nextHash = `#${viewName}${viewName === "tasks" && state.currentJobId ? "?job=" + encodeURIComponent(state.currentJobId) : ""}`;
  if (updateHash && location.hash !== nextHash)
    history.pushState(null, "", nextHash);
  window.scrollTo({ top: 0, behavior: "smooth" });
  if (viewName === "tasks") renderTasks();
}

function readRoute() {
  const [view = "dashboard", query = ""] = location.hash.slice(1).split("?");
  return {
    view: view || "dashboard",
    jobId: new URLSearchParams(query).get("job"),
  };
}
function bindNavigation() {
  const restore = () => {
    if (!state.data) return;
    $$("dialog[open]").forEach((dialog) => dialog.close());
    const route = readRoute();
    if (route.view === "tasks") state.currentJobId = route.jobId;
    switchView(route.view, false);
    if (route.view === "tasks" && route.jobId) openJob(route.jobId, false);
  };
  window.addEventListener("hashchange", restore);
  document.addEventListener("click", (event) => {
    const scrollTrigger = event.target.closest("[data-scroll-target]");
    if (scrollTrigger) {
      event.preventDefault();
      document
        .getElementById(scrollTrigger.dataset.scrollTarget)
        ?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    const trigger = event.target.closest("[data-view]");
    if (!trigger) return;
    event.preventDefault();
    switchView(trigger.dataset.view);
  });
}

function renderStats() {
  const stats = [
    ["累计项目", state.data.stats.projects, "全部项目"],
    [
      "已交付图片",
      state.data.stats.completedImages,
      state.data.generationProvider === "grsai" ? "已完成任务" : "演示结果",
    ],
    ["生成成功率", state.data.stats.successRate, "按已结束任务计算"],
    ["预计节省时间", `${state.data.stats.savedHours}h`, "按人工设计估算"],
  ];
  $("#stats-grid").innerHTML = stats
    .map(
      ([label, value, note]) => `
    <article class="stat-card"><span>${label}</span><strong>${formatNumber(value)}</strong><small>${note}</small></article>
  `,
    )
    .join("");
}

function renderRecentProjects() {
  if (!state.data.projects.length) {
    $("#recent-projects").innerHTML =
      '<div class="empty-state"><span>＋</span><h3>还没有项目</h3><p>点击“新建项目”，创建你的第一套亚马逊图片。</p></div>';
    return;
  }
  $("#recent-projects").innerHTML = state.data.projects
    .slice(0, 4)
    .map((project, index) => {
      const pack = getPack(project.packId);
      return `
      <button class="project-row" type="button" data-project-id="${escapeHtml(project.id)}" aria-label="打开项目：${escapeHtml(project.name)}">
        <div class="project-thumb" style="filter:hue-rotate(${index * 34}deg)"></div>
        <div class="project-main"><strong>${escapeHtml(project.name)}</strong><small>${project.quickMode ? "铺货一键模式 · " : ""}${escapeHtml(project.id)}</small></div>
        <span class="project-meta">${escapeHtml(project.marketplace)}</span>
        <span class="project-meta">${escapeHtml(pack?.shortName || project.packId)}</span>
        <span class="status-badge ${project.status}">${statusCopy[project.status] || project.status}</span>
      </button>`;
    })
    .join("");
}

function renderPacks() {
  $("#pack-grid").innerHTML = state.data.packs
    .map((pack) => {
      const selected = pack.id === state.selectedPack;
      return `
      <button class="pack-card ${selected ? "is-selected" : ""}" data-pack-id="${pack.id}" type="button" aria-pressed="${selected}">
        <strong>${escapeHtml(pack.name)}</strong>
        <small>${pack.slots.slice(0, 3).map(escapeHtml).join(" · ")}${pack.slots.length > 3 ? "…" : ""}</small>
        <span>张数可自行选择</span>
      </button>`;
    })
    .join("");
}

function renderSizePresets() {
  const select = $("#size-preset");
  select.innerHTML = [
    ...state.data.sizePresets.map(
      (preset) =>
        `<option value="${preset.id}">${escapeHtml(preset.label)} · ${preset.width}×${preset.height}</option>`,
    ),
    '<option value="custom">自定义尺寸</option>',
  ].join("");
  select.value = state.data.sizePresets.some(
    (preset) => preset.id === state.sizePresetId,
  )
    ? state.sizePresetId
    : "custom";
  $("#target-width").value = state.targetWidth;
  $("#target-height").value = state.targetHeight;
}

function applySizePreset(presetId, refreshQuote = true) {
  state.sizePresetId = presetId;
  const preset = state.data.sizePresets.find((item) => item.id === presetId);
  if (preset) {
    state.targetWidth = preset.width;
    state.targetHeight = preset.height;
    $("#target-width").value = preset.width;
    $("#target-height").value = preset.height;
  }
  $("#size-preset").value = preset ? presetId : "custom";
  if (refreshQuote) updateQuote();
}

function setCreateMode(mode) {
  state.createMode = mode === "quick" ? "quick" : "standard";
  $$("[data-create-mode]").forEach((button) => {
    const isActive = button.dataset.createMode === state.createMode;
    button.classList.toggle("is-active", isActive);
    button.setAttribute("aria-pressed", String(isActive));
  });
  $("#project-form").hidden = state.createMode !== "standard";
  $("#quick-project-form").hidden = state.createMode !== "quick";
}

async function uploadReferences(fileList) {
  const files = [...fileList];
  if (!files.length) return [];
  if (files.length > 10) throw new Error("一次最多上传10张图片");
  const form = new FormData();
  files.forEach((file) => form.append("images", file, file.name));
  const result = await api("/api/uploads", { method: "POST", body: form });
  return result.uploads.map((upload) => upload.id);
}

async function finishCreatedTask(created, message) {
  state.currentJobId = created.job.id;
  state.data = await api("/api/bootstrap");
  renderAll();
  switchView("tasks");
  await openJob(created.job.id);
  startPolling(created.job.id);
  showToast(message);
}

const uploadPickers = new Map();
function bindUploadPicker(inputId, noteId, quick = false) {
  const input = $(inputId);
  const gallery = document.createElement("div");
  gallery.className = "upload-previews";
  gallery.setAttribute("aria-label", "已选择的图片");
  gallery.hidden = true;
  input.closest(".upload-zone").after(gallery);
  let items = [];
  const render = () => {
    const transfer = new DataTransfer();
    items.forEach((item) => transfer.items.add(item.file));
    input.files = transfer.files;
    gallery.hidden = !items.length;
    gallery.innerHTML = items
      .map(
        (item, index) =>
          `<figure class="upload-preview"><a href="${item.url}" target="_blank" rel="noopener" aria-label="预览 ${escapeHtml(item.file.name)}"><img src="${item.url}" alt="${escapeHtml(item.file.name)}"></a><button class="remove-upload" type="button" data-remove-upload="${index}" aria-label="移除 ${escapeHtml(item.file.name)}">×</button><figcaption title="${escapeHtml(item.file.name)}">${escapeHtml(item.file.name)}<small>${(item.file.size / 1024 / 1024).toFixed(2)} MB</small></figcaption></figure>`,
      )
      .join("");
    $(noteId).textContent = items.length
      ? `已选择 ${items.length}/10 张，可继续添加；点击 × 移除`
      : "支持 JPG、PNG、WEBP，最多10张，单张15MB";
    if (quick) $("#quick-submit-project").disabled = !items.length;
    gallery.querySelectorAll("[data-remove-upload]").forEach((button) =>
      button.addEventListener("click", () => {
        const [item] = items.splice(Number(button.dataset.removeUpload), 1);
        URL.revokeObjectURL(item.url);
        render();
      }),
    );
  };
  input.addEventListener("change", () => {
    const messages = new Set();
    for (const file of input.files) {
      if (!/^(image\/jpeg|image\/png|image\/webp)$/.test(file.type)) {
        messages.add("仅支持 JPG、PNG、WEBP");
        continue;
      }
      if (file.size > 15 * 1024 * 1024) {
        messages.add("单张图片不能超过15MB");
        continue;
      }
      if (
        items.some(
          (item) =>
            item.file.name === file.name &&
            item.file.size === file.size &&
            item.file.lastModified === file.lastModified,
        )
      )
        continue;
      if (items.length >= 10) {
        messages.add("最多选择10张图片");
        continue;
      }
      if (
        items.reduce((sum, item) => sum + item.file.size, 0) + file.size >
        80 * 1024 * 1024
      ) {
        messages.add("图片总大小不能超过80MB");
        continue;
      }
      items.push({ file, url: URL.createObjectURL(file) });
    }
    render();
    if (messages.size) showToast([...messages].join("；"));
  });
  uploadPickers.set(inputId, {
    clear() {
      items.forEach((item) => URL.revokeObjectURL(item.url));
      items = [];
      render();
    },
    busy(value) {
      input.disabled = value;
      gallery.querySelectorAll("button").forEach((button) => {
        button.disabled = value;
      });
    },
  });
  render();
}

function bindProjectControls() {
  bindPhaseControls();
  for (const id of ["#generation-quality", "#generation-mode"])
    $(id).addEventListener("change", () => {
      state.quality = $("#generation-quality").value;
      state.generationMode = $("#generation-mode").value;
      updateQuote();
    });
  for (const id of ["#quick-size", "#quick-quality"])
    $(id).addEventListener("change", updateQuickQuote);
  $$("[data-create-mode]").forEach((button) =>
    button.addEventListener("click", () =>
      setCreateMode(button.dataset.createMode),
    ),
  );

  $("#pack-grid").addEventListener("click", (event) => {
    const card = event.target.closest("[data-pack-id]");
    if (!card) return;
    state.selectedPack = card.dataset.packId;
    state.imageCount = state.data.packs.find(pack => pack.id === state.selectedPack).count;
    $("#image-count").value = String(state.imageCount);
    if (state.analysis) { state.analysis = null; $("#analysis-result").textContent = "交付类型已改变，请重新分析当前方案。"; }
    renderPacks();
    const defaults = {
      listing6: "amazon-square",
      aplus: "aplus-standard",
      main1: "amazon-square",
    };
    applySizePreset(defaults[state.selectedPack] || "amazon-square");
  });

  $("#image-count").addEventListener("change", (event) => {
    state.imageCount = Number(event.target.value);
    updateQuote();
  });

  $("#size-preset").addEventListener("change", (event) => {
    applySizePreset(event.target.value);
  });

  [$("#target-width"), $("#target-height")].forEach((input) =>
    input.addEventListener("change", () => {
      state.sizePresetId = "custom";
      state.targetWidth = Number($("#target-width").value);
      state.targetHeight = Number($("#target-height").value);
      $("#size-preset").value = "custom";
      updateQuote();
    }),
  );

  bindUploadPicker("#reference-files", "#upload-note");
  bindUploadPicker("#quick-reference-files", "#quick-upload-note", true);

  $("#project-form").addEventListener("submit", submitProject);
  $("#quick-project-form").addEventListener("submit", submitQuickProject);
}

let quoteVersion = 0;
let quickQuoteVersion = 0;
async function updateQuote() {
  const version = ++quoteVersion;
  try {
    const quotation = await api("/api/quote", {
      method: "POST",
      body: JSON.stringify({
        packId: state.selectedPack,
        imageCount: state.imageCount,
        sizePresetId: state.sizePresetId,
        targetWidth: state.targetWidth,
        targetHeight: state.targetHeight,
        quality: state.quality,
        generationMode: state.generationMode,
      }),
    });
    if (version !== quoteVersion) return;
    state.quote = quotation;
    const pack = getPack();
    $("#quote-pack").textContent = pack.name;
    $("#quote-count").textContent = `${state.quote.imageCount} 张`;
    const plan = state.quote.dimensionPlan;
    $("#quote-size").textContent =
      `${plan.targetWidth}×${plan.targetHeight} px`;
    $("#dimension-status-badge").textContent =
      state.data.generationProvider === "grsai"
        ? "实际请求画布"
        : plan.modeLabel;
    $("#dimension-status-copy").textContent =
      state.data.generationProvider === "grsai"
        ? state.quote.generationSettings.note
        : plan.note;
    $("#quote-generation").textContent =
      `${state.quote.generationSettings.note}；${state.quote.generationSettings.waitEstimate}。${state.quote.pricingNote}`;
    $(".dimension-status").classList.toggle(
      "is-adapted",
      plan.requiresPostProcessing,
    );
    $("#quote-total").textContent = formatNumber(state.quote.total);
  } catch (error) {
    showToast(error.message);
  }
}

async function updateQuickQuote() {
  const version = ++quickQuoteVersion;
  try {
    const quotation = await api("/api/quote", {
      method: "POST",
      body: JSON.stringify({
        packId: "listing6",
        imageCount: 7,
        sizePresetId: "amazon-square",
        targetWidth: Number($("#quick-size").value),
        targetHeight: Number($("#quick-size").value),
        quality: $("#quick-quality").value,
      }),
    });
    if (version !== quickQuoteVersion) return;
    state.quickQuote = quotation;
    $("#quick-cost").textContent = formatNumber(state.quickQuote.total);
    $("#quick-generation-summary").textContent =
      `${state.quickQuote.generationSettings.note}；${state.quickQuote.generationSettings.waitEstimate}。${state.quickQuote.pricingNote}`;
  } catch (error) {
    $("#quick-cost").textContent = "—";
    showToast(error.message);
  }
}

function confirmGeneration(quotation, title) {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "generation-confirmation";
    const settings = quotation.generationSettings;
    dialog.innerHTML = `<h2>确认生成任务</h2><p>${escapeHtml(title)}</p><dl><dt>张数</dt><dd>${quotation.imageCount} 张，逐张生成</dd><dt>交付尺寸</dt><dd>${quotation.dimensionPlan.finalSize} px</dd><dt>生成尺寸与质量</dt><dd>${settings.width} × ${settings.height} 像素 · ${{ low: "基础", medium: "标准", high: "精细" }[settings.quality] || settings.quality}</dd><dt>本次预留积分</dt><dd>${formatNumber(quotation.total)} 积分</dd><dt>预计等待</dt><dd>${escapeHtml(settings.waitEstimate)}</dd></dl><p class="muted">提交后先从可用积分中预留本次费用，完成后按成功张数扣除，未交付部分自动释放。预留不是额外收费。</p><p class="muted">${title.startsWith("仅重做") ? "本次重做单独计费；原任务已成功交付的费用不退回，原图片继续保留。" : "实际生图也会产生服务商费用，网站积分与服务商余额分别记账。"}</p><div class="confirmation-actions"><button type="button" data-cancel-generation>返回修改</button><button type="button" data-confirm-generation>确认并开始生成</button></div>`;
    let accepted = false;
    dialog
      .querySelector("[data-cancel-generation]")
      .addEventListener("click", () => dialog.close());
    dialog
      .querySelector("[data-confirm-generation]")
      .addEventListener("click", () => {
        accepted = true;
        dialog.close();
      });
    dialog.addEventListener(
      "close",
      () => {
        dialog.remove();
        resolve(accepted);
      },
      { once: true },
    );
    document.body.append(dialog);
    dialog.showModal();
  });
}

async function submitQuickProject(event) {
  event.preventDefault();
  const button = $("#quick-submit-project");
  const files = [...$("#quick-reference-files").files];
  if (!files.length) return showToast("请先上传产品图或参考图");
  const original = button.innerHTML;
  button.disabled = true;
  uploadPickers.get("#quick-reference-files").busy(true);
  try {
    if (await retryPendingTask()) return;
    if (state.data.materialAnalysis?.required)
      throw new Error("当前要求分析确认，请使用标准创建中的素材分析入口");
    const options = {
      packId: "listing6",
      imageCount: 7,
      targetWidth: Number($("#quick-size").value),
      targetHeight: Number($("#quick-size").value),
      quality: $("#quick-quality").value,
    };
    const quotation = await api("/api/quote", {
      method: "POST",
      body: JSON.stringify(options),
    });
    if (!(await confirmGeneration(quotation, "一键七张主副图"))) return;
    button.textContent = "正在安全上传图片…";
    const referenceUploadIds = await uploadReferences(files);
    button.textContent = "正在创建七张套图任务…";
    const baseName =
      files[0].name
        .replace(/\.[^.]+$/, "")
        .trim()
        .slice(0, 70) || "铺货产品";
    const created = await createOnce("/api/projects", {
      ...options,
      quickMode: true,
      productName: "一键生图 · " + baseName,
      referenceUploadIds,
    });
    await finishCreatedTask(
      created,
      created.job.generationProvider === "grsai"
        ? "真实生图任务已排队，将逐张生成七张图片并消耗 GrsAI 余额。"
        : "演示任务已创建。",
    );
  } catch (error) {
    showToast(error.message);
  } finally {
    uploadPickers.get("#quick-reference-files").busy(false);
    button.disabled = files.length === 0 || files.length > 10;
    button.innerHTML = original;
  }
}
async function submitProject(event) {
  event.preventDefault();
  const button = $("#submit-project");
  const original = button.innerHTML;
  button.disabled = true;
  uploadPickers.get("#reference-files").busy(true);
  button.textContent = "正在创建任务…";
  try {
    if (await retryPendingTask()) return;
    const payload = {
      ...productFacts(),
      productName: $("#product-name").value,
      marketplace: $("#marketplace").value,
      category: $("#category").value,
      audience: $("#audience").value,
      sellingPoints: $("#selling-points").value,
      packId: state.selectedPack,
      imageCount: state.imageCount,
      sizePresetId: state.sizePresetId,
      targetWidth: state.targetWidth,
      targetHeight: state.targetHeight,
      quality: state.quality,
      generationMode: state.generationMode,
    };
    const planned =
      state.analysis && state.analysis.signature === materialSignature();
    if (state.data.materialAnalysis?.required && !planned)
      throw new Error("请先分析素材并确认方案");
    if (planned) {
      if (!state.analysis.ready || !$("#analysis-confirmed")?.checked)
        throw new Error("请补充资料并勾选确认可用的生成方案");
      payload.analysisId = state.analysis.id;
      payload.confirmedPlan = true;
      payload.imageCount = state.analysis.slots.length;
    }
    const quotation = await api("/api/quote", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    if (planned)
      quotation.slots = state.analysis.slots.map((item) => item.title);
    if (!(await confirmGeneration(quotation, payload.productName))) return;
    button.textContent = "正在安全上传素材…";
    payload.referenceUploadIds = planned
      ? state.analysis.uploadIds
      : [
          ...state.reuseReferences.map((item) => item.id),
          ...(await uploadReferences($("#reference-files").files)),
        ];
    button.textContent = "正在创建任务…";
    const created = await createOnce("/api/projects", payload);
    await finishCreatedTask(
      created,
      created.job.generationProvider === "grsai"
        ? "真实生图任务已排队，将消耗 GrsAI 余额。"
        : "演示任务已创建。",
    );
  } catch (error) {
    showToast(error.message);
  } finally {
    uploadPickers.get("#reference-files").busy(false);
    button.disabled = false;
    button.innerHTML = original;
  }
}

function renderJobs() {
  const list = $("#job-list");
  $("#nav-task-count").textContent = state.data.jobs.filter(
    (job) => !["completed", "failed"].includes(job.status),
  ).length;
  if (!state.data.jobs.length) {
    list.innerHTML = `<div class="empty-state"><span>＋</span><h3>还没有生成任务</h3><p>从“新建项目”开始创建第一套图片。</p></div>`;
    return;
  }
  list.innerHTML = state.data.jobs
    .map(
      (job) => `
    <button class="job-row ${state.currentJobId === job.id ? "is-active" : ""}" data-job-id="${job.id}" type="button">
      <header><strong>${escapeHtml(job.productName)}</strong><span class="status-badge ${job.status}">${statusCopy[job.status] || job.statusLabel}</span></header>
      <p>${job.quickMode ? "一键生图 · " : ""}${job.quote.imageCount} 张 · ${formatDate(job.createdAt)}</p>
    </button>
  `,
    )
    .join("");
}

function renderTasks() {
  const job =
    state.data.jobs.find((item) => item.id === state.currentJobId) ||
    state.data.jobs[0];
  state.currentJobId = job?.id || null;
  renderJobs();
  if (job) {
    renderJobDetail(job);
    if (!["completed", "failed"].includes(job.status)) startPolling(job.id);
    else openJob(job.id, false);
  } else {
    clearInterval(state.pollTimer);
    $("#job-detail").innerHTML =
      '<div class="empty-state"><span>＋</span><h3>暂无生成任务</h3><p>创建项目后，这里会自动显示最新任务。</p></div>';
  }
}

function bindJobList() {
  $("#recent-projects").addEventListener("click", async (event) => {
    const project = event.target.closest("[data-project-id]");
    if (!project) return;
    const job = state.data.jobs.find(
      (item) => item.projectId === project.dataset.projectId,
    );
    if (!job) return showToast("此项目暂无对应任务，请刷新后重试");
    state.currentJobId = job.id;
    switchView("tasks");
    await openJob(job.id);
  });
  $("#job-list").addEventListener("click", (event) => {
    const row = event.target.closest("[data-job-id]");
    if (row) openJob(row.dataset.jobId);
  });
}

async function openJob(jobId, updateHistory = true) {
  const readVersion=++state.jobReadVersion;
  clearInterval(state.pollTimer);
  try {
    const job = await api(`/api/jobs/${encodeURIComponent(jobId)}`);
    if(readVersion !== state.jobReadVersion || readRoute().view !== "tasks")return;
    state.currentJobId = job.id;
    const taskHash = `#tasks?job=${encodeURIComponent(job.id)}`;
    if (updateHistory && location.hash !== taskHash)
      history.pushState(null, "", taskHash);
    const index = state.data.jobs.findIndex((item) => item.id === job.id);
    if (index >= 0) state.data.jobs[index] = job;
    renderJobs();
    renderJobDetail(job);
    if (!["completed", "failed"].includes(job.status)) startPolling(job.id);
  } catch (error) {
    showToast(error.message);
  }
}

const comparisonSelection = new Map();
function renderJobDetail(job) {
  const pack = getPack(job.packId);
  const dimensions = job.dimensionPlan || job.quote?.dimensionPlan;
  const dimensionLabel = dimensions
    ? `${dimensions.targetWidth}×${dimensions.targetHeight} px · ${job.generationProvider === "grsai" ? (job.generationSettings ? job.generationSettings.size : "旧版1024画布适配") : dimensions.modeLabel}`
    : "系统默认";
  const downloadSize = dimensions
    ? `-${dimensions.targetWidth}x${dimensions.targetHeight}`
    : "";
  const results = job.results?.length
    ? `
    <div class="panel-heading"><div><p class="eyebrow">DELIVERABLES</p><h3>生成结果 · ${job.results.length}/${job.imageCount}</h3></div>${job.generationProvider === "grsai" && ["completed", "failed"].includes(job.status) ? `<a class="button button-small" href="/api/jobs/${encodeURIComponent(job.id)}/archive" download>整套 ZIP 下载</a>` : ""}</div>
    <div class="results-grid">${job.results
      .map(
        (result, index) => `
      <article class="result-card">
        <img class="generated-preview-image" data-image-preview tabindex="0" role="button" aria-label="放大预览：${escapeHtml(result.slot)}" src="${result.url}" alt="${escapeHtml(result.slot)}" />
        <a href="${result.url}" download="${escapeHtml(job.productName)}-${escapeHtml(result.slot)}${downloadSize}.${job.generationProvider === "grsai" ? "png" : "svg"}" title="下载图片">↓</a>
        <footer><strong>${escapeHtml(result.slot)}</strong></footer>
      </article>`,
      )
      .join("")}</div>`
    : `
    <div class="empty-state" style="min-height:320px"><span>✦</span><h3>${escapeHtml(job.statusLabel || statusCopy[job.status])}</h3><p>${job.generationProvider === "grsai" ? "真实图片逐张生成，每张可能需要数分钟，页面会自动更新。" : "演示任务约 8 秒完成。"}</p></div>`;

  $("#job-detail").innerHTML = `
    <div class="panel-heading"><div><p class="eyebrow">${escapeHtml(job.id)}</p><h3>${escapeHtml(job.productName)}</h3></div><span class="muted">${escapeHtml(pack?.name || job.packId)}</span></div>
    <div class="progress-card">
      <div class="progress-head"><strong>${escapeHtml(job.statusLabel || statusCopy[job.status])}</strong><span>${job.progress}%</span></div>
      <div class="progress-bar"><i style="width:${job.progress}%"></i></div>
      <p class="muted">${job.settled ? (job.chargedCredits !== undefined ? `已交付 ${job.results.length} 张 · 实际扣除 ${formatNumber(job.chargedCredits)} 积分 · 本任务预留已解除` : "任务已结算，实际扣分请查看积分流水") : `预计 ${job.quote.imageCount} 张 · 预留 ${formatNumber(job.quote.total)} 积分，按成功张数结算`}</p>
      <p class="muted">最终尺寸：${escapeHtml(dimensionLabel)}</p>
      ${job.generationProvider === "grsai" ? `<p class="muted">${escapeHtml(job.generationSettings?.note || "旧版任务：1024×1024、low 生成后适配")}</p><p class="muted">${escapeHtml(job.generationSettings?.waitEstimate || "")}</p>` : dimensions?.note ? `<p class="muted">${escapeHtml(dimensions.note)}</p>` : ""}
    </div>
    ${job.results?.some((result) => result.sizeMatched === false) ? `<p class="generation-size-warning">服务商返回像素与请求画布不同，系统已适配交付尺寸。请展开生成记录核对实际像素，并检查构图和清晰度；当前不能标记为完整验收通过。</p>` : ""}
    ${job.errorMessage ? `<p class="muted">${escapeHtml(job.errorMessage)}</p>` : ""}
    <section id="image-comparison"></section>
    <div class="task-actions"><button type="button" id="reuse-project" class="button button-small">复用资料与素材</button>${!job.settled ? '<button type="button" id="cancel-task" class="button button-small">取消未提交的排队任务</button>' : ""}</div>
    ${renderReadableProject(job)}
    ${job.settled && job.generationProvider === "grsai" ? `<div class="redo-controls"><label>重做图位 <select id="redo-slot">${job.quote.slots.map((slot, i) => `<option value="${i}">${i + 1}. ${escapeHtml(slot)}</option>`).join("")}</select></label><button type="button" id="redo-image" class="button button-small">查看单张费用并重做</button><p class="muted">仅为所选图位新建任务并单独收费；原任务费用不退回，原图片全部保留。</p></div>` : ""}
    ${results}
    ${renderReadableResults(job)}
    ${
      job.generationProvider === "grsai" &&
      ["completed", "failed"].includes(job.status) &&
      job.results.length
        ? `<form id="acceptance-form" class="acceptance-form"><h3>结果验收</h3><p>请对照原图及实际下载文件检查，勾选表示通过；未通过项保持不勾选并填写说明。</p>${[
            ["appearance", "商品轮廓、孔位与配件一致"],
            ["text", "文字和参数准确，无虚构卖点"],
            ["style", "图位分工明确，整套视觉一致"],
            ["download", "已下载并确认文件格式及像素"],
          ]
            .map(
              ([key, label]) =>
                `<label><input type="checkbox" name="${key}" ${job.acceptance?.[key] ? "checked" : ""}> ${label}</label>`,
            )
            .join(
              "",
            )}<textarea name="notes" maxlength="2000" rows="3" placeholder="记录变形、文字错误或需要调整的图位">${escapeHtml(job.acceptance?.notes || "")}</textarea><button class="button button-small" type="submit">保存验收记录</button><span id="acceptance-status">${job.acceptance ? (job.acceptance.state === "passed" ? "已记录：人工验收通过" : "已记录：待改进") : "尚未人工验收"}</span></form>`
        : ""
    }`;
  bindTaskActions(job);
  $("#acceptance-form")?.insertAdjacentHTML(
    "beforeend",
    '<div class="quality-sample-controls"><label>样本品类 <input id="quality-category" placeholder="例如：家具五金" /></label><button type="button" id="save-quality-sample" class="button button-small">将本次验收收录为质量样本</button></div>',
  );
  $("#save-quality-sample")?.addEventListener("click", async () => {
    try {
      await api(`/api/jobs/${job.id}/quality-sample`, {
        method: "POST",
        body: JSON.stringify({
          category: $("#quality-category").value,
          notes: $("#acceptance-form").elements.notes.value,
        }),
      });
      showToast("已收录，管理员可在质量样本库查看");
    } catch (e) {
      showToast(e.message);
    }
  });
  $("#acceptance-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector("button");
    button.disabled = true;
    try {
      const payload = Object.fromEntries(
        ["appearance", "text", "style", "download"].map((key) => [
          key,
          form.elements[key].checked,
        ]),
      );
      payload.notes = form.elements.notes.value;
      job.acceptance = await api(
        `/api/jobs/${encodeURIComponent(job.id)}/acceptance`,
        { method: "POST", body: JSON.stringify(payload) },
      );
      $("#acceptance-status").textContent =
        job.acceptance.state === "passed"
          ? "已记录：人工验收通过"
          : "已记录：待改进";
    } catch (error) {
      showToast(error.message);
    } finally {
      button.disabled = false;
    }
  });
  const references = job.referenceUploadIds || [];
  if (references.length) {
    const selected = comparisonSelection.get(job.id) || {
      reference: 0,
      result: 0,
    };
    const paintComparison = () => {
      selected.reference = Math.min(selected.reference, references.length - 1);
      selected.result = Math.max(
        0,
        Math.min(selected.result, (job.results?.length || 1) - 1),
      );
      comparisonSelection.set(job.id, selected);
      const originalUrl = `/api/jobs/${encodeURIComponent(job.id)}/references/${encodeURIComponent(references[selected.reference])}`;
      const result = job.results?.[selected.result];
      $("#image-comparison").innerHTML =
        `<details id="original-gallery" class="original-gallery" ${selected.galleryOpen ? "open" : ""}><summary>查看原始图片（${references.length} 张）<small>展开后显示全部上传图</small></summary><div class="original-gallery-grid">${references.map((id, i) => `<figure><a href="/api/jobs/${encodeURIComponent(job.id)}/references/${encodeURIComponent(id)}" target="_blank" rel="noopener"><img src="/api/jobs/${encodeURIComponent(job.id)}/references/${encodeURIComponent(id)}" alt="参考图 ${i + 1}" loading="lazy"></a><figcaption>参考图 ${i + 1}<button type="button" data-original-compare="${i}">并排对照</button></figcaption></figure>`).join("")}</div><details id="single-comparison" class="single-comparison" ${selected.compareOpen ? "open" : ""}><summary>查看单张并排对照</summary><div class="panel-heading"><div><p class="eyebrow">ORIGINAL / GENERATED</p><h3>原图与效果对照</h3></div><span class="muted">点击图片查看原尺寸</span></div><div class="image-comparison-grid"><div class="comparison-pane"><div class="comparison-toolbar"><strong>上传原图</strong><select id="compare-reference" aria-label="选择参考原图">${references.map((id, i) => `<option value="${i}" ${i === selected.reference ? "selected" : ""}>参考图 ${i + 1}</option>`).join("")}</select></div><a class="comparison-image" href="${originalUrl}" target="_blank" rel="noopener"><img src="${originalUrl}" alt="上传原图 ${selected.reference + 1}"></a></div><div class="comparison-pane"><div class="comparison-toolbar"><strong>生成效果</strong>${result ? `<select id="compare-generated" aria-label="选择生成图片">${job.results.map((item, i) => `<option value="${i}" ${i === selected.result ? "selected" : ""}>${i + 1}. ${escapeHtml(item.slot)}</option>`).join("")}</select>` : ""}</div>${result ? `<a class="comparison-image" href="${result.url}" target="_blank" rel="noopener"><img src="${result.url}" alt="生成效果：${escapeHtml(result.slot)}"></a>` : '<div class="comparison-placeholder">生成完成后在这里对照查看</div>'}</div></div><p class="comparison-note">重点核对轮廓、孔位、部件数量、颜色和文字。图片完整显示，未裁切；并排展示不代表实际尺寸相同。</p></details></details>`;
      $("#compare-reference").addEventListener("change", (event) => {
        selected.reference = Number(event.target.value);
        paintComparison();
      });
      $("#compare-generated")?.addEventListener("change", (event) => {
        selected.result = Number(event.target.value);
        paintComparison();
      });
      $("#original-gallery").addEventListener("toggle", (event) => {
        selected.galleryOpen = event.currentTarget.open;
      });
      $("#single-comparison").addEventListener("toggle", (event) => {
        selected.compareOpen = event.currentTarget.open;
      });
      $$("[data-original-compare]", $("#image-comparison")).forEach((button) =>
        button.addEventListener("click", () => {
          selected.reference = Number(button.dataset.originalCompare);
          selected.galleryOpen = true;
          selected.compareOpen = true;
          paintComparison();
          $("#single-comparison").scrollIntoView({
            behavior: "smooth",
            block: "start",
          });
        }),
      );
    };
    paintComparison();
  } else {
    $("#image-comparison").innerHTML =
      '<p class="muted">此任务未上传参考图，暂无原图对照。</p>';
  }
}

function startPolling(jobId) {
  clearInterval(state.pollTimer);
  state.pollTimer = setInterval(async () => {
    try {
      const job = await api(`/api/jobs/${encodeURIComponent(jobId)}`);
      const index = state.data.jobs.findIndex((item) => item.id === job.id);
      if (index >= 0) state.data.jobs[index] = job;
      if (state.currentJobId === job.id) renderJobDetail(job);
      renderJobs();
      if (["completed", "failed"].includes(job.status)) {
        clearInterval(state.pollTimer);
        state.data = await api("/api/bootstrap");
        renderAll();
        if (state.currentJobId === job.id) renderJobDetail(job);
        showToast(
          job.status === "completed"
            ? "图片生成完成，积分已结算。"
            : "任务已结束，按成功交付张数结算，其余冻结积分已释放。",
        );
      }
    } catch (error) {
      clearInterval(state.pollTimer);
      showToast(error.message);
    }
  }, 1200);
}

function renderCredits() {
  $("#credit-balance").textContent = formatNumber(state.data.account.balance);
  if (!state.data.ledger.length) {
    $("#ledger-list").innerHTML =
      '<div class="empty-state"><span>◎</span><h3>暂无积分流水</h3><p>充值和生成结算记录会显示在这里。</p></div>';
    return;
  }
  $("#ledger-list").innerHTML = state.data.ledger
    .map(
      (entry) => `
    <div class="ledger-row"><span class="ledger-icon ${entry.type}">${entry.type === "credit" ? "+" : "−"}</span><div><strong>${escapeHtml(entry.title)}</strong><small>${formatDate(entry.createdAt)}</small></div><span class="ledger-amount ${entry.type}">${entry.amount > 0 ? "+" : ""}${formatNumber(entry.amount)}</span></div>
  `,
    )
    .join("");
}

function renderAdmin() {
  if (state.data.account.role !== "admin" || !state.data.admin) return;
  const admin = state.data.admin;
  renderOperations(admin.operations);
  const source = admin.metrics || {};
  const metrics = [
    ["注册用户", source.users || 0],
    ["累计项目", source.projects || 0],
    ["生成中", source.generating || 0],
    ["今日积分消耗", source.consumed_today || 0],
  ];
  $("#admin-metrics").innerHTML = metrics
    .map(
      ([label, value]) =>
        `<div class="admin-card"><span>${label}</span><strong>${value}</strong></div>`,
    )
    .join("");
  $("#provider-table").innerHTML = state.data.models
    .filter((model) => model.id !== "auto")
    .map((model) => {
      const status = modelStatus(model);
      const usedImages = admin.modelUsage?.[model.id] || 0;
      return `<div class="provider-row"><strong>${escapeHtml(model.name)}</strong><span>${escapeHtml(model.provider)}</span><span>${escapeHtml(model.speed)}</span><span>已分配 ${formatNumber(usedImages)} 张</span><span class="provider-status ${status.className}">${status.label}</span></div>`;
    })
    .join("");
  $("#admin-user-table").innerHTML = admin.users
    .map(
      (user) => `
    <div class="admin-user-row">
      <strong>${escapeHtml(user.name)}</strong>
      <span>${escapeHtml(user.phone)}</span>
      <span class="role-badge ${user.role}">${user.role === "admin" ? "管理员" : "普通用户"}</span>
      <span>${formatNumber(user.balance)} 积分</span>
      <span>${formatDate(user.createdAt)}</span>
    </div>`,
    )
    .join("");
}

function renderAll() {
  $("#top-balance").textContent = formatNumber(state.data.account.balance);
  const account = state.data.account;
  $("#account-menu-button").textContent =
    account.name.trim().slice(0, 1).toUpperCase() || "用";
  $("#account-menu-name").textContent = account.name;
  $("#account-menu-phone").textContent = account.phone;
  $("#account-menu-role").textContent =
    account.role === "admin" ? "管理员账号" : "普通用户";
  $("#admin-nav-section").hidden = account.role !== "admin";
  renderPendingSubmission();
  renderStats();
  renderRecentProjects();
  renderPacks();
  renderSizePresets();
  renderJobs();
  renderCredits();
  if (account.role === "admin") {
    renderAdmin();
  }
  $("#analysis-config-note").textContent = state.data.materialAnalysis
    ?.configured
    ? "图片理解模型已配置；分析会消耗服务商余额，确认方案后才创建生图任务。"
    : "尚未配置图片理解模型。当前可填写资料并直接生成，需人工核对；分析入口配置后可用。";
  $("#analyze-materials").disabled = !state.data.materialAnalysis?.configured;
  updateQuote();
  updateQuickQuote();
}

async function loadWorkspace(session) {
  state.auth = session.user;
  state.existingSession = session;
  state.csrfToken = session.csrfToken;
  state.data = await api("/api/bootstrap");
  renderAll();
  if (!state.workspaceControlsBound) {
    state.workspaceControlsBound = true;
    bindProjectControls();
    bindJobList();
    $("#recharge-button").addEventListener("click", () =>
      showToast("微信和支付宝支付将在支付接口阶段接入。"),
    );
  }
  const requestedView = readRoute().view;
  const allowedView =
    requestedView === "admin" && state.data.account.role !== "admin"
      ? "dashboard"
      : requestedView;
  if (allowedView === "tasks") state.currentJobId = readRoute().jobId;
  switchView($("#view-" + allowedView) ? allowedView : "dashboard", false);
  if (allowedView === "tasks" && readRoute().jobId)
    await openJob(readRoute().jobId, false);
  $("#loading-screen").hidden = true;
  $("#landing-shell").hidden = true;
  $("#auth-shell").hidden = true;
  $("#app-shell").hidden = false;
}

async function init() {
  bindImagePreview();
  bindNavigation();
  bindLandingControls();
  bindAuthControls();
  try {
    const session = await api("/api/auth/me", { skipAuthHandling: true });
    if (session.authenticated) state.existingSession = session;
    const requestedView = readRoute().view;
    if (
      session.authenticated &&
      ["dashboard", "create", "tasks", "credits", "admin"].includes(
        requestedView,
      )
    )
      await loadWorkspace(session);
    else showLanding();
  } catch (error) {
    $("#loading-screen").innerHTML =
      `<p>工作台启动失败：${escapeHtml(error.message)}</p>`;
  }
}

init();
function productFacts() {
  return {
    dimensions: $("#product-dimensions").value,
    material: $("#product-material").value,
    packageContents: $("#product-package").value,
    certifications: $("#product-certifications").value,
    factsSource: $("#facts-source").value || "用户填写并确认",
  };
}
function materialSignature() {
  return JSON.stringify({
    facts: productFacts(),
    notes: $("#analysis-notes").value,
    product: $("#product-name").value,
    selling: $("#selling-points").value,
    category: $("#category").value,
    audience: $("#audience").value,
    pack: state.selectedPack,
    imageCount: state.imageCount,
    files: [...$("#reference-files").files].map((f) => [
      f.name,
      f.size,
      f.lastModified,
    ]),
    reuse: state.reuseReferences.map((r) => r.id),
  });
}
function pendingKey() {
  return "listinglab-submission-" + state.data.account.id;
}
async function createOnce(route, payload) {
  const prior = sessionStorage.getItem(pendingKey());
  const pending = prior
    ? JSON.parse(prior)
    : {
        route,
        payload: {
          ...payload,
          requestKey: crypto.randomUUID().replaceAll("-", ""),
        },
      };
  sessionStorage.setItem(pendingKey(), JSON.stringify(pending));
  renderPendingSubmission();
  try {
    const created = await api(pending.route, {
      method: "POST",
      body: JSON.stringify(pending.payload),
    });
    sessionStorage.removeItem(pendingKey());
    renderPendingSubmission();
    return created;
  } catch (error) {
    if (error.status && error.status < 500 && error.status !== 401) {
      sessionStorage.removeItem(pendingKey());
      renderPendingSubmission();
    } else
      showToast(
        "提交结果不明确，已保留提交编号；再次提交将查询同一请求，不会重新冻结积分。",
      );
    throw error;
  }
}
async function retryPendingTask() {
  if (!sessionStorage.getItem(pendingKey())) return false;
  const created = await createOnce();
  await finishCreatedTask(created, "已找回此前提交的任务");
  return true;
}
function renderReuseMaterials() {
  const box = $("#reuse-materials");
  box.hidden = !state.reuseReferences.length;
  box.innerHTML =
    '<h3>复用的历史素材</h3><div class="original-gallery-grid">' +
    state.reuseReferences
      .map(
        (item, i) =>
          `<figure><img data-image-preview tabindex="0" role="button" src="${item.url}" alt="历史参考图 ${i + 1}"><button type="button" data-remove-reuse="${i}">移除这张</button></figure>`,
      )
      .join("") +
    "</div>";
  box.querySelectorAll("[data-remove-reuse]").forEach((button) =>
    button.addEventListener("click", () => {
      state.reuseReferences.splice(Number(button.dataset.removeReuse), 1);
      state.analysis = null;
      $("#analysis-result").textContent = "素材已改变，请重新分析或直接生成";
      renderReuseMaterials();
    }),
  );
}
function renderMaterialSuggestions(result) {
  const output = $("#analysis-result");
  const fields = {productName:["#product-name","商品名称"],category:["#category","产品品类"],sellingPoints:["#selling-points","可见外观卖点"],dimensions:["#product-dimensions","尺寸"],packageContents:["#product-package","包装清单"]};
  const candidates = [...(result.suggestions || [])];
  if (!candidates.some(item=>item.field === "productName") && result.productName && result.productName !== "待确认商品") candidates.push({field:"productName",value:result.productName,sources:[]});
  const seen = new Set();
  const suggestions = candidates.filter(item => {
    if (!fields[item.field] || !item.value || seen.has(item.field) || $(fields[item.field][0]).value.trim()) return false;
    seen.add(item.field); return true;
  });
  if (!suggestions.length) return;
  const box = document.createElement("section");
  box.className = "material-suggestions";
  box.innerHTML = `<h4>是否将识别建议添加到商品资料？</h4><p>勾选需要的内容后添加，也可以暂不添加。已有填写内容不会被覆盖。</p>${suggestions.map((item,i)=>`<label class="material-suggestion"><input type="checkbox" data-suggestion-index="${i}"><span><strong>${escapeHtml(fields[item.field][1])}</strong>：${escapeHtml(item.value)}<small>来源：${item.sources?.length ? item.sources.map(n=>`图片 ${n+1}`).join("、") : "本次素材分析"}</small></span></label>`).join("")}<div class="hero-actions"><button type="button" class="button button-small" data-add-suggestions>添加所选资料</button><button type="button" class="button button-small button-outline" data-skip-suggestions>暂不添加</button></div><p role="status" data-suggestion-status></p>`;
  output.prepend(box);
  box.querySelector("[data-add-suggestions]").addEventListener("click", () => {
    const selected = [...box.querySelectorAll("[data-suggestion-index]:checked")];
    if (!selected.length) { box.querySelector("[data-suggestion-status]").textContent = "请先勾选需要添加的资料，或选择暂不添加。"; return; }
    let added = 0;
    for (const checkbox of selected) {
      const item = suggestions[Number(checkbox.dataset.suggestionIndex)];
      const field = $(fields[item.field][0]);
      if (!field.value.trim()) { field.value = item.value; added++; }
      checkbox.disabled = true;
    }
    if (added && !$("#facts-source").value.trim()) $("#facts-source").value = "用户选用图片分析建议，来源见分析结果";
    if (state.analysis) state.analysis.signature = materialSignature();
    const confirmed = $("#analysis-confirmed"); if (confirmed) confirmed.checked = false;
    box.querySelector("[data-suggestion-status]").textContent = `已添加 ${added} 项资料；已有内容保持不变，请核对方案后确认。`;
  });
  box.querySelector("[data-skip-suggestions]").addEventListener("click", () => {
    box.innerHTML = '<p>本次暂不添加识别建议，商品资料保持不变，可继续核对并确认生成方案。</p>';
  });
}
function renderMaterialAnalysis(result, reused = false) {
  const output = $("#analysis-result");
      $("#analysis-result").innerHTML =
        `<h4>识别资料（逐条核对）</h4><ul>${result.facts.map((f) => `<li>${escapeHtml(f.text)} <small>来源：${f.fromUser ? "用户填写" : f.sources.map((i) => "图片" + (i + 1)).join("、")}</small></li>`).join("")}</ul><h4>拟生成 ${result.slots.length} 张</h4><ol>${result.slots.map((slot) => `<li><strong>${escapeHtml(slot.title)}</strong>：${escapeHtml(slot.direction)}（素材 ${slot.sources.map((n) => n + 1).join("、")}）</li>`).join("")}</ol>${result.questions.length ? `<h4>请补充资料后重新分析</h4><ul>${result.questions.map((q) => `<li>${escapeHtml(q)}</li>`).join("")}</ul>` : '<label><input type="checkbox" id="analysis-confirmed"> 我已核对资料来源及生成方案，确认后才提交生图</label>'}`;
  if (result.warnings?.length) output.insertAdjacentHTML("beforeend", `<h4>生成提示（不阻止提交）</h4><ul>${result.warnings.map(w=>`<li>${escapeHtml(w)}</li>`).join("")}</ul>`);
  output.insertAdjacentHTML("afterbegin", `<p><strong>${reused ? "已复用历史分析结果，请重新核对并确认；本次未调用模型、不产生分析费用。" : result.ready ? "分析完成，请核对以下方案并勾选确认。" : "分析完成，仍需确认商品或售卖款式信息。"}</strong></p>`);
  renderMaterialSuggestions(result);
}
function bindPhaseControls() {
  $("#analyze-materials").addEventListener("click", async () => {
    const button = $("#analyze-materials");
    if (button.dataset.busy === "true") return;
    const output = $("#analysis-result");
    const originalLabel = button.textContent;
    let timer;
    button.dataset.busy = "true";
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    state.analysis = null;
    output.setAttribute("role", "status");
    output.setAttribute("aria-live", "polite");
    try {
      if (!state.reuseReferences.length && !$("#reference-files").files.length)
        throw new Error("请先在下方上传商品图片，或从任务中心复用历史素材；仅填写补充说明不能分析图片。");
      button.textContent = "正在准备素材…";
      output.textContent = "正在上传并准备商品图片，请稍候。";
      const signature = materialSignature();
      const ids = [
        ...state.reuseReferences.map((r) => r.id),
        ...(await uploadReferences($("#reference-files").files)),
      ];
      if (!ids.length) throw new Error("请先上传商品图或复用历史素材");
      const started = Date.now();
      const showProgress = () => {
        const seconds = Math.floor((Date.now() - started) / 1000);
        button.textContent = `正在分析图片… ${seconds} 秒`;
        output.textContent = `图片理解模型正在分析素材并规划图位，已等待 ${seconds} 秒。通常需要约 1–3 分钟，最长等待 5 分钟；此时尚未提交生图，请勿重复点击。`;
      };
      showProgress();
      timer = setInterval(showProgress, 1000);
      const result = await api("/api/material-analysis", {
        method: "POST",
        body: JSON.stringify({
          referenceUploadIds: ids,
          packId: state.selectedPack,
          imageCount: state.imageCount,
          notes: JSON.stringify({
            ...productFacts(),
            productName: $("#product-name").value,
            category: $("#category").value,
            sellingPoints: $("#selling-points").value,
            audience: $("#audience").value,
            notes: $("#analysis-notes").value,
          }),
        }),
      });
      clearInterval(timer);
      if (signature !== materialSignature())
        throw new Error("等待分析时，商品资料、补充说明或图片发生了修改。本次返回的是修改前的方案，未采用；请按当前内容重新点击分析。");
      state.analysis = { ...result, signature: materialSignature(), uploadIds: ids };
      updateQuote();
      renderMaterialAnalysis(result);

    } catch (error) {
      state.analysis = null;
      output.textContent = `分析未完成：${error.message}`;
      showToast(error.message);
    } finally {
      clearInterval(timer);
      button.textContent = originalLabel;
      delete button.dataset.busy;
      button.removeAttribute("aria-busy");
      button.disabled = !state.data?.materialAnalysis?.configured;
    }
  });
  $("#project-form").addEventListener("input", (event) => {
    if (event.target.id === "analysis-confirmed") return;
    if (!state.analysis && $("#analysis-result").textContent && $("#analyze-materials").dataset.busy !== "true") {
      $("#analysis-result").textContent = "资料已更新，请点击“分析上传素材并规划图片”，按当前内容重新分析。";
    }
    if (state.analysis && state.analysis.signature !== materialSignature()) {
      $("#analysis-result").textContent =
        "资料或素材已改变，请重新分析后确认；也可不使用分析直接生成。";
      state.analysis = null;
    }
  });
  $("#queue-settings").addEventListener("submit", async (event) => {
    event.preventDefault();
    try {
      const operations = await api("/api/admin/queue", {
        method: "POST",
        body: JSON.stringify({
          paused: $("#queue-paused").checked,
          concurrency: Number($("#queue-concurrency").value),
          perUserLimit: Number($("#queue-user-limit").value),
        }),
      });
      renderOperations(operations);
      showToast("队列设置已保存");
    } catch (e) {
      showToast(e.message);
    }
  });
  $("#refresh-operations").addEventListener("click", refreshOperations);
  $("#load-quality-samples").addEventListener("click", async () => {
    try {
      const samples = await api("/api/admin/quality-samples");
      $("#quality-samples").innerHTML = samples.length
        ? samples
            .map(
              (s) =>
                `<article class="operation-job"><strong>${escapeHtml(s.category)} · ${escapeHtml(s.product_name)}</strong><p>验收：${s.acceptance?.state === "passed" ? "通过" : "待改进"}</p><p>${escapeHtml(s.notes)}</p><button type="button" data-open-sample="${escapeHtml(s.id)}">查看样本任务</button></article>`,
            )
            .join("")
        : "尚未收录；在任务结果保存验收并填写品类后可收录。";
      $("#quality-samples")
        .querySelectorAll("[data-open-sample]")
        .forEach((b) =>
          b.addEventListener("click", async () => {
            try {
              const detail = await api(
                "/api/admin/quality-samples/" + b.dataset.openSample,
              );
              let box = b.parentElement.querySelector(".sample-detail");
              if (!box) {
                box = document.createElement("div");
                box.className = "sample-detail";
                b.parentElement.append(box);
              }
              box.innerHTML =
                renderReadableProject(detail.job) +
                renderReadableResults(detail.job) +
                infoRows([
                  [
                    "验收结论",
                    detail.job.acceptance?.state === "passed"
                      ? "通过"
                      : "待改进",
                  ],
                  ["验收说明", detail.job.acceptance?.notes],
                ]) +
                '<div class="original-gallery-grid">' +
                detail.job.results
                  .map(
                    (r) =>
                      `<figure><img data-image-preview role="button" tabindex="0" src="${r.url}" alt="${escapeHtml(r.slot)}"><figcaption>${escapeHtml(r.slot)}</figcaption></figure>`,
                  )
                  .join("") +
                "</div>";
            } catch (e) {
              showToast(e.message);
            }
          }),
        );
    } catch (e) {
      showToast(e.message);
    }
  });
}
function bindTaskActions(job) {
  $("#reuse-project").addEventListener("click", async () => {
    const button = $("#reuse-project");
    if (button.disabled) return;
    button.disabled = true;
    try {
    const data = job.projectSettings || {};
    setCreateMode("standard");
    uploadPickers.get("#reference-files").clear();
    state.analysis = null;
    $("#analysis-result").textContent = "";
    const values = {
      "#product-name": data.productName || job.productName,
      "#marketplace": data.marketplace || "美国站",
      "#category": data.category || "",
      "#audience": data.audience || "",
      "#selling-points": data.sellingPoints || "",
      "#product-dimensions": data.dimensions || "",
      "#product-material": data.material || "",
      "#product-package": data.packageContents || "",
      "#product-certifications": data.certifications || "",
      "#facts-source": data.factsSource || "",
      "#analysis-notes": (() => { const notes = job.confirmedPlan?.notes || ""; try { return JSON.parse(notes).notes ?? notes; } catch { return notes; } })(),
    };
    for (const [id, value] of Object.entries(values)) $(id).value = value;
    state.selectedPack = job.packId;
    state.imageCount = job.imageCount;
    state.targetWidth = job.dimensionPlan.targetWidth;
    state.targetHeight = job.dimensionPlan.targetHeight;
    state.sizePresetId = "custom";
    state.quality = job.generationSettings?.quality || "low";
    state.generationMode = job.generationSettings?.mode || "native";
    $("#image-count").value = String(state.imageCount);
    $("#target-width").value = state.targetWidth;
    $("#target-height").value = state.targetHeight;
    $("#generation-quality").value = state.quality;
    $("#generation-mode").value = state.generationMode;
    $("#size-preset").value = "custom";
    renderPacks();
    state.reuseReferences = job.referenceUploadIds.map((id) => ({
      id,
      url: `/api/jobs/${job.id}/references/${id}`,
    }));
    renderReuseMaterials();
    updateQuote();
    switchView("create");
    if (job.confirmedPlan?.slots?.length) {
      $("#analysis-result").textContent = "正在恢复历史分析方案…";
      const signature = materialSignature();
      try {
        const analysis = await api(`/api/jobs/${job.id}/reuse-analysis`, { method: "POST", body: "{}" });
        if (signature !== materialSignature()) throw new Error("复用期间资料已修改，请重新分析当前素材");
        state.analysis = { ...analysis, signature, uploadIds: job.referenceUploadIds };
        renderMaterialAnalysis(analysis, true);
      } catch (error) {
        state.analysis = null;
        $("#analysis-result").textContent = `历史分析未能恢复：${error.message}。资料和素材已保留，可重新分析。`;
      }
    } else {
      $("#analysis-result").textContent = "原任务未保存分析结果，已复用资料和素材，可点击上方按钮进行分析。";
    }
    showToast("已复用资料、素材及可用的分析方案，请核对后确认");
    } catch (error) { showToast(error.message); }
    finally { button.disabled = false; }
  });
  $("#cancel-task")?.addEventListener("click", async () => {
    try {
      await api(`/api/jobs/${job.id}/cancel`, { method: "POST", body: "{}" });
      await openJob(job.id);
      state.data = await api("/api/bootstrap");
      renderAll();
      showToast("已取消尚未提交的任务并释放冻结积分");
    } catch (e) {
      showToast(e.message);
    }
  });
  $("#redo-image")?.addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      if (await retryPendingTask()) return;
      const payload = { slotIndex: Number($("#redo-slot").value) };
      const estimate = await api(`/api/jobs/${job.id}/redo-quote`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      if (!(await confirmGeneration(estimate, "仅重做：" + estimate.slots[0])))
        return;
      const created = await createOnce(`/api/jobs/${job.id}/redo`, payload);
      await finishCreatedTask(created, "已创建单张重做任务，原结果全部保留");
    } catch (e) {
      showToast(e.message);
    } finally {
      button.disabled = false;
    }
  });
}
async function refreshOperations() {
  try {
    renderOperations(await api("/api/admin/tasks"));
  } catch (e) {
    showToast(e.message);
  }
}
function renderOperations(operations) {
  if (!operations) return;
  const control = operations.control;
  $("#queue-paused").checked = control.paused;
  $("#queue-concurrency").value = control.concurrency;
  $("#queue-user-limit").value = control.per_user_limit;
  $("#queue-status").textContent =
    `${control.paused ? "已暂停新任务" : "接收新任务中"} · 全站并发 ${control.concurrency} · 同账号同时处理1个任务 · 未结束上限 ${control.per_user_limit}`;
  $("#operations-jobs").innerHTML = operations.jobs
    .map(
      (job) =>
        `<details class="operation-job"><summary>${escapeHtml(job.product_name)} · ${escapeHtml(job.status_label || job.status)}</summary><p>${escapeHtml(job.id)}</p><p>${escapeHtml(job.error_message)}</p><ul>${job.tasks.map((task) => `<li>图${task.slot_index + 1} · ${escapeHtml(task.state)} · 编号 ${escapeHtml(task.supplier_id || "未取得")}<p>${escapeHtml(task.error)}</p>${task.result_url ? "<small>供应商结果地址已保存，可重试下载</small>" : ""}</li>`).join("")}</ul><form data-admin-task="${job.id}"><label>图位 <input name="slotIndex" type="number" min="1" value="1" required></label><label>供应商编号（仅缺失时补录）<input name="supplierId" autocomplete="off"></label><label>处理说明 <input name="notes" required maxlength="1000"></label><button type="submit" name="action" value="recover">查询 / 找回图片</button><button type="submit" name="action" value="close">结束异常等待并释放剩余积分</button></form></details>`,
    )
    .join("");
  $("#operations-jobs")
    .querySelectorAll("[data-admin-task]")
    .forEach((form) =>
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const buttons = [...form.querySelectorAll("button")];
        buttons.forEach((b) => (b.disabled = true));
        try {
          const action = event.submitter.value;
          await api(`/api/admin/tasks/${form.dataset.adminTask}/handle`, {
            method: "POST",
            body: JSON.stringify({
              action,
              slotIndex: Number(form.elements.slotIndex.value) - 1,
              supplierId: form.elements.supplierId.value,
              notes: form.elements.notes.value,
            }),
          });
          await refreshOperations();
          showToast("异常处理已记录；找回不会重新生图或追加网站积分");
        } catch (e) {
          showToast(e.message);
        } finally {
          buttons.forEach((b) => (b.disabled = false));
        }
      }),
    );
}

function renderPendingSubmission() {
  let box = $("#pending-submission");
  if (!box) {
    box = document.createElement("section");
    box.id = "pending-submission";
    box.className = "material-analysis";
    $(".view-container").prepend(box);
  }
  box.hidden = !sessionStorage.getItem(pendingKey());
  box.innerHTML =
    '<strong>有一笔提交尚未确认结果</strong><p>保留了原提交编号。继续核对会使用同一请求，避免重复生成和冻结积分。</p><button type="button" class="button button-small">继续核对上次提交</button>';
  box.querySelector("button").addEventListener("click", async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    try {
      await retryPendingTask();
    } catch (e) {
      showToast(e.message);
    } finally {
      button.disabled = false;
    }
  });
}

function infoRows(entries) {
  return (
    '<dl class="readable-info">' +
    entries
      .map(
        ([label, value]) =>
          `<dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value || "未填写")}</dd>`,
      )
      .join("") +
    "</dl>"
  );
}
function renderReadableProject(job) {
  const data = job.projectSettings || {};
  const rows = [
    ["产品名称", job.productName],
    ["产品品类", data.category],
    ["尺寸与单位", data.dimensions],
    ["材质", data.material],
    ["包装清单", data.packageContents],
    ["目标人群", data.audience],
    ["真实卖点", data.sellingPoints],
    ["资料来源", data.factsSource],
  ];
  return `<details class="generation-record"><summary>商品资料</summary>${infoRows(rows)}</details>`;
}
function renderReadableResults(job) {
  if (!job.results?.length) return "";
  const quality = { low: "基础", medium: "标准", high: "精细" };
  return `<details class="generation-record"><summary>图片尺寸与生成信息</summary>${job.results
    .map(
      (result) =>
        `<section class="result-info"><strong>${escapeHtml(result.slot)}</strong>${infoRows(
          [
            ["交付尺寸", `${result.width} × ${result.height} 像素`],
            [
              "源图尺寸",
              result.sourceWidth
                ? `${result.sourceWidth} × ${result.sourceHeight} 像素`
                : "旧任务未记录",
            ],
            ["质量", quality[result.quality] || "旧任务未记录"],
            [
              "耗时",
              result.elapsedMs
                ? `${Math.round(result.elapsedMs / 1000)} 秒`
                : "旧任务未记录",
            ],
          ],
        )}</section>`,
    )
    .join("")}</details>`;
}
