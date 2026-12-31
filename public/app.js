const state = {
  data: null,
  selectedPack: "listing6",
  imageCount: 7,
  sizePresetId: "amazon-square",
  targetWidth: 2000,
  targetHeight: 2000,
  quality: "low",
  generationMode: "native",
  testModel: '',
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
const uploadMemo = new Map();
let draftReady = false, draftTimer, draftVersion = 0, draftBusy = 0;
let pendingAnalysisRequestId = null;
let draftAccount = null;
let pendingDraftChoice = null;
let draftOriginId = null;
document.addEventListener('click',event=>{const link=event.target.closest('.admin-shortcuts a');if(!link)return;event.preventDefault();document.querySelector(link.getAttribute('href'))?.scrollIntoView({behavior:'smooth',block:'start'});});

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
    ["grsai", "openai"].includes(state.data?.generationProvider) &&
    state.data.generationConfigured
  )
    return { label: state.data.generationProvider === 'openai' ? 'OpenAI 已接入' : 'GrsAI 已接入', className: "online" };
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
  if(viewName==='drafts')renderDraftBoard().catch(error=>{$('#drafts-board').textContent='草稿加载失败：'+error.message;});
  if(viewName==='create'&&pendingDraftChoice){const choice=pendingDraftChoice;pendingDraftChoice=null;chooseProjectDraft(choice);}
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
      ["grsai", "openai"].includes(state.data.generationProvider) ? "已完成任务" : "演示结果",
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
  $("#generation-quality").value = state.quality;
  $("#generation-mode").value = state.generationMode;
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
  state.createMode = "standard";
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
  const key = file => `${state.data.account.id}:${file.name}:${file.size}:${file.lastModified}`;
  const missing = files.filter(file=>!uploadMemo.has(key(file)));
  if(missing.length) {
    const form = new FormData(); missing.forEach(file=>form.append('images',file,file.name));
    const uploaded = api('/api/uploads',{method:'POST',body:form});
    missing.forEach((file,index)=>uploadMemo.set(key(file),uploaded.then(result=>result.uploads[index].id).catch(error=>{uploadMemo.delete(key(file));throw error;})));
  }
  return Promise.all(files.map(file=>uploadMemo.get(key(file))));
}

async function finishCreatedTask(created, message) {
  if(!created.job.parentJobId){
  clearTimeout(draftTimer);draftTimer=null; draftVersion++; draftReady=false;
  pendingDraftChoice=null;
  await api('/api/project-draft',{method:'PUT',body:JSON.stringify({completed:true,submitted:true,referenceIds:[]})}).catch(()=>{});
  localStorage.removeItem('listinglab-draft-'+state.data.account.id);
  resetProjectDraft();
  }
  state.currentJobId = created.job.id;
  state.data = await api("/api/bootstrap");
  renderAll();
  switchView("tasks");
  await openJob(created.job.id);
  startPolling(created.job.id);
  showToast(message);
  draftReady=true;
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
    queueDraftSave();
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
    restore(files) {
      items.forEach(item=>URL.revokeObjectURL(item.url));
      items=files.map(file=>({file,url:URL.createObjectURL(file)}));
      render();
    },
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
  // Quick creation retired; standard creation is the only entry.
}

function slotBlueprintInput(){return state.blueprintPack===state.selectedPack&&state.slotBlueprints?.length===Number(state.imageCount)?state.slotBlueprints:undefined;}
function renderSlotBlueprints(quotation){
 const plans=quotation.generationSettings?.slotBlueprints;
 const host=$('#slot-blueprints');if(!host)return;
 if(!plans){host.textContent='当前提示词版本沿用原图位规划。';return;}
 if(host.dataset.key===state.selectedPack+':'+plans.length&&slotBlueprintInput())return;
 state.slotBlueprints=plans;state.blueprintPack=state.selectedPack;host.dataset.key=state.selectedPack+':'+plans.length;
 host.innerHTML=plans.map((p,i)=>`<details class="analysis-slot"><summary>${i+1}. <span data-blueprint-name="${i}">${escapeHtml(p.title)}</span></summary><div class="form-grid two-cols"><label class="field"><span>图片用途 / 下载图名</span><input data-blueprint="${i}" data-key="title" maxlength="60" value="${escapeHtml(p.title)}"></label><label class="field"><span>展示内容</span><textarea data-blueprint="${i}" data-key="content" rows="2" maxlength="800">${escapeHtml(p.content)}</textarea></label><label class="field"><span>排版方向</span><textarea data-blueprint="${i}" data-key="layout" rows="2" maxlength="800">${escapeHtml(p.layout)}</textarea></label></div></details>`).join('');
 host.oninput=event=>{const el=event.target;if(!el.dataset.blueprint)return;const i=Number(el.dataset.blueprint);state.slotBlueprints[i][el.dataset.key]=el.value;if(el.dataset.key==='title')host.querySelector('[data-blueprint-name="'+i+'"]').textContent=el.value;queueDraftSave();};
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
        slotBlueprints:slotBlueprintInput(),
        imageCount: state.imageCount,
        sizePresetId: state.sizePresetId,
        targetWidth: state.targetWidth,
        targetHeight: state.targetHeight,
        quality: state.quality,
        testModel: state.data?.modelComparison?.enabled ? state.testModel : null,
        generationMode: state.generationMode,
      }),
    });
    if (version !== quoteVersion) return;
    state.quote = quotation;
    renderSlotBlueprints(quotation);
    const pack = getPack();
    $("#quote-pack").textContent = pack.name;
    $("#quote-count").textContent = `${state.quote.imageCount} 张`;
    const plan = state.quote.dimensionPlan;
    $("#quote-size").textContent =
      `${plan.targetWidth}×${plan.targetHeight} px`;
    $("#quote-generation").textContent =
      `生成质量：${qualityName(state.quote.generationSettings.quality)} · ${state.quote.generationSettings.mode === "economy" ? "节省模式" : "按交付尺寸生成"}。${state.quote.generationSettings.waitEstimate}。${state.quote.pricingNote}`;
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
      testModel: state.data?.modelComparison?.enabled ? state.testModel : null,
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

function qualityName(value) {
  return ({low:"基础", medium:"标准", high:"精细"})[value] || "";
}

function submittedFields(data = {}) {
  const labels = {
    productName:"产品名称", marketplace:"目标站点", category:"产品品类", audience:"目标人群",
    sellingPoints:"核心卖点", dimensions:"产品尺寸", material:"材质", packageContents:"包装清单",
    certifications:"性能与认证", factsSource:"资料来源"
  };
  return Object.entries(labels)
    .filter(([key]) => data[key]?.trim() && !(key === "factsSource" && data[key] === "用户填写并确认"))
    .map(([key,label]) => `<p class="submitted-field"><strong>${label}：</strong>${escapeHtml(data[key])}</p>`).join("");
}

function confirmGeneration(quotation, title, fields, revision) {
  return new Promise((resolve) => {
    const dialog = document.createElement("dialog");
    dialog.className = "generation-confirmation";
    const settings = quotation.generationSettings;
    dialog.innerHTML = `<h2>确认生成任务</h2>${fields ? submittedFields(fields) : `<p>${escapeHtml(title)}</p>`}<dl><dt>张数</dt><dd>${quotation.imageCount} 张，最多 ${settings.imageConcurrency||1} 张同时生成</dd><dt>交付尺寸</dt><dd>${quotation.dimensionPlan.finalSize} px</dd><dt>生成尺寸与质量</dt><dd>${settings.width} × ${settings.height} 像素 · ${{ low: "基础", medium: "标准", high: "精细" }[settings.quality] || settings.quality}</dd><dt>图片规划</dt><dd>${quotation.slots.map((slot,i)=>escapeHtml(`${i+1}. ${slot}`)).join("<br>")}</dd><dt>收费明细</dt><dd>${escapeHtml(quotation.pricingNote)}</dd><dt>本次预留积分</dt><dd>${formatNumber(quotation.total)} 积分</dd><dt>预计等待</dt><dd>${escapeHtml(settings.waitEstimate)}</dd></dl><p class="muted">提交后先从可用积分中预留本次费用，完成后按成功张数扣除，未交付部分自动释放。预留不是额外收费。</p><p class="muted">${title.startsWith("仅重做") ? "本次重做单独计费；原任务已成功交付的费用不退回，原图片继续保留。" : "实际生图也会产生服务商费用，网站积分与服务商余额分别记账。"}</p><div class="confirmation-actions"><button type="button" data-cancel-generation>返回修改</button><button type="button" data-confirm-generation>确认并开始生成</button></div>`;
    if (revision) {
      dialog.querySelector("h2").textContent = "重新生成单张图片";
      dialog.querySelector("dl").insertAdjacentHTML("beforebegin", `
        <label class="field revision-field">
          <span>修改要求 <small>选填 · 仅影响这张图</small></span>
          <textarea rows="3" maxlength="1500" placeholder="例如：把背景改成浅灰色，放大产品细节，保留原来的角度和文字。"></textarea>
          <small>填写后会参考当前图片修改，留空则按原方案重新生成。旧图保留在历史版本中。</small>
        </label>`);
    }
    let accepted = false;
    dialog
      .querySelector("[data-cancel-generation]")
      .addEventListener("click", () => dialog.close());
    dialog
      .querySelector("[data-confirm-generation]")
      .addEventListener("click", () => {
        if (revision) revision.editPrompt = dialog.querySelector(".revision-field textarea").value.trim();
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
    const options = {
      packId: "listing6",
      imageCount: 7,
      targetWidth: Number($("#quick-size").value),
      targetHeight: Number($("#quick-size").value),
      quality: $("#quick-quality").value,
      testModel: state.data?.modelComparison?.enabled ? state.testModel : null,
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
      ["grsai", "openai"].includes(created.job.generationProvider)
        ? "真实生图任务已排队，将按并发配置生成七张图片并消耗后台供应商余额。"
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
  if (!$("#selling-points").value.trim()) {
    $("#selling-points").setCustomValidity("请详细填写核心卖点");
    $("#selling-points").reportValidity();
    $("#selling-points").addEventListener("input", () => $("#selling-points").setCustomValidity(""), { once: true });
    return;
  }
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
      slotBlueprints:slotBlueprintInput(),
      imageCount: Number($("#image-count").value),
      sizePresetId: $("#size-preset").value,
      targetWidth: Number($("#target-width").value),
      targetHeight: Number($("#target-height").value),
      quality: $("#generation-quality").value,
        testModel: state.data?.modelComparison?.enabled ? state.testModel : null,
      generationMode: $("#generation-mode").value,
    };
    const planned =
      state.analysis && state.analysis.signature === materialSignature() && $("#analysis-mode")?.checked === true;
    if (planned) {
      if (!state.analysis.ready) throw new Error("这套方案有待确认的信息；可以切换为按填写资料直接生成，或补充后重新分析。");
      payload.slotBlueprints=undefined;
      payload.analysisEdits = state.analysis.slots.map((slot,i)=>({title:$('[data-plan-title="'+i+'"]').value,direction:$('[data-plan-direction="'+i+'"]').value}));
      payload.analysisId = state.analysis.id;
      payload.confirmedPlan = true;
      payload.imageCount = state.analysis.slots.length;
    }
    const quotation = await api("/api/quote", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    if (planned)
      quotation.slots = payload.analysisEdits.map((item) => item.title);
    if (!(await confirmGeneration(quotation, payload.productName, payload))) return;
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
      ["grsai", "openai"].includes(created.job.generationProvider)
        ? "真实生图任务已排队，将消耗后台供应商余额。"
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

let taskMenuId=null;
let resultThumbSize=200;
function renderJobs() {
  const list = $("#job-list");
  $("#nav-task-count").textContent = state.data.jobs.filter(
    (job) => !["completed", "failed"].includes(job.status),
  ).length;
  if (!state.data.jobs.length) {
    list.innerHTML = `<div class="empty-state"><span>＋</span><h3>还没有生成任务</h3><p>从“新建项目”开始创建第一套图片。</p></div>`;
    return;
  }
  list.innerHTML = [...state.data.jobs].sort((a,b)=>new Date(b.lastSubmittedAt||b.createdAt)-new Date(a.lastSubmittedAt||a.createdAt)||b.id.localeCompare(a.id))
    .map(
      (job) => `
    <div class="job-row ${state.currentJobId === job.id ? "is-active" : ""}"><button class="job-open" data-job-id="${job.id}" type="button">
      <header><strong>${escapeHtml(job.productName)}</strong></header>
      <p class="job-meta"><span>${job.quote.imageCount} 张 · ${job.isRetry?"补图 ":""}${formatDate(job.lastSubmittedAt||job.createdAt)}</span><span class="status-badge ${job.status}">${statusCopy[job.status] || job.statusLabel}</span></p>
    </button><button class="job-menu-toggle" type="button" data-task-menu="${job.id}" aria-label="任务操作：${escapeHtml(job.productName)}" aria-expanded="${taskMenuId===job.id}">⋯</button>${taskMenuId===job.id?`<div class="job-menu"><button type="button" data-delete-job="${job.id}" ${!job.settled&&job.status!=="queued"?'disabled title="正在运行，不能删除"':''}>删除任务</button></div>`:""}</div>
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
    openJob(job.id,false);

  } else {
    clearInterval(state.pollTimer);
    $("#job-detail").innerHTML =
      '<div class="empty-state"><span>＋</span><h3>暂无生成任务</h3><p>创建项目后，这里会自动显示最新任务。</p></div>';
  }
}

async function deleteTaskRecord(id){
  const job=state.data.jobs.find(item=>item.id===id);
  if(!job||(!job.settled&&job.status!=="queued"))return;
  const dialog=document.createElement('dialog');dialog.className='generation-confirmation';
  dialog.innerHTML=`<h2>确认删除任务？</h2><p>${escapeHtml(job.productName)}</p><p>记录将移入回收站，可恢复。排队任务会取消并释放预留积分；已消费积分不变。</p><div class="confirmation-actions"><button type="button" data-cancel-delete>取消</button><button type="button" data-confirm-delete>确认删除</button></div>`;
  document.body.append(dialog);dialog.showModal();
  dialog.querySelector('[data-cancel-delete]').onclick=()=>dialog.remove();
  dialog.querySelector('[data-confirm-delete]').onclick=async(event)=>{
    event.currentTarget.disabled=true;
    try{await api(`/api/jobs/${id}/visibility`,{method:'POST',body:'{}'});dialog.remove();taskMenuId=null;
      if(state.currentJobId===id){state.currentJobId=null;history.replaceState(null,'','#tasks');}
      state.data=await api('/api/bootstrap');renderAll();renderTasks();showToast('任务已移入回收站');
    }catch(error){event.currentTarget.disabled=false;showToast(error.message);}
  };
}
function bindJobList() {
  $('#deleted-jobs').addEventListener('click',async()=>{
    try{
      const data=await api('/api/deleted-jobs');
      const dialog=document.createElement('dialog');dialog.className='generation-confirmation';
      dialog.innerHTML=`<h2>任务回收站</h2><p class="muted">恢复后重新显示任务与图片，积分不变。</p>${data.jobs.map(job=>`<p>${escapeHtml(job.product_name)} <button type="button" data-restore-job="${escapeHtml(job.id)}">恢复</button></p>`).join('')||'<p>暂无已删除记录</p>'}<button type="button" data-close-trash>关闭</button>`;
      document.body.append(dialog);dialog.showModal();
      dialog.querySelector('[data-close-trash]').onclick=()=>dialog.remove();
      dialog.addEventListener('click',async event=>{
        const button=event.target.closest('[data-restore-job]');if(!button)return;
        button.disabled=true;
        try{await api(`/api/jobs/${button.dataset.restoreJob}/visibility`,{method:'POST',body:JSON.stringify({restore:true})});dialog.remove();state.data=await api('/api/bootstrap');renderAll();renderTasks();showToast('任务已恢复');}catch(error){button.disabled=false;showToast(error.message);}
      });
    }catch(error){showToast(error.message);}
  });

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
  $("#job-list").addEventListener("click", async (event) => {
    const menu=event.target.closest("[data-task-menu]");
    if(menu){taskMenuId=taskMenuId===menu.dataset.taskMenu?null:menu.dataset.taskMenu;renderJobs();return;}
    const remove=event.target.closest("[data-delete-job]");
    if(remove){await deleteTaskRecord(remove.dataset.deleteJob);return;}
    taskMenuId=null;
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
    startPolling(job.id);
  } catch (error) {
    showToast(error.message);
  }
}

const comparisonSelection = new Map();
function readableGenerationError(error){
  const text=String(error||'');
  if(/generate failed/i.test(text))return '生图服务商返回生成失败，未提供具体原因。';
  if(/timeout|timed out|超时/i.test(text))return '等待生图服务响应超时。';
  if(/429|rate.limit/i.test(text))return '生图服务请求过多或额度受限。';
  if(/content|moderation|safety/i.test(text))return '生图服务未通过内容检查。';
  return text||'未收到可交付图片，具体原因待核查。';
}
function renderGenerationAttempts(job){
  const attempts=job.generationAttempts||[];
  if(!attempts.length && !job.settled)return '';
  const records=attempts.length?attempts:[{requested:job.imageCount,delivered:job.results.length,reserved:job.reservedCredits||job.quote.total,charged:job.chargedCredits||0,released:Math.max(0,(job.reservedCredits||job.quote.total)-(job.chargedCredits||0)),error:job.errorMessage}];
  return `<details class="task-attempts"><summary>生成记录与积分 · ${records.length} 次</summary>${records.map((a,i)=>`<div class="panel"><strong>第 ${i+1} 次${i?'补图':'生成'}</strong><p>${a.completedAt?escapeHtml(new Date(a.completedAt).toLocaleString()):''} · ${escapeHtml(a.model||'旧记录未记录模型')} · 请求 ${a.requested} 张，成功 ${a.delivered} 张</p><p>预留 ${a.reserved} 积分 · 实际扣除 ${a.charged} 积分 · 已退回可用积分 ${a.released} 积分（解除冻结）</p>${a.error?`<p>失败原因：${escapeHtml(readableGenerationError(a.error))}</p>`:''}</div>`).join('')}</details>`;
}
function renderJobDetail(job) {
  const pack = getPack(job.packId);
  const dimensions = job.dimensionPlan || job.quote?.dimensionPlan;
  const dimensionLabel = dimensions
    ? `${dimensions.targetWidth}×${dimensions.targetHeight} px · ${["grsai", "openai"].includes(job.generationProvider) ? (job.generationSettings ? job.generationSettings.size : "旧版1024画布适配") : dimensions.modeLabel}`
    : "系统默认";
  const downloadSize = dimensions
    ? `-${dimensions.targetWidth}x${dimensions.targetHeight}`
    : "";
  const results = job.results?.length
    ? `
    <div class="panel-heading"><div><p class="eyebrow">DELIVERABLES</p><h3>生成结果 · ${job.results.length}/${job.imageCount}</h3></div>${["grsai", "openai"].includes(job.generationProvider) && ["completed", "failed"].includes(job.status) ? `<a class="button button-small" href="/api/jobs/${encodeURIComponent(job.id)}/archive" download>整套 ZIP 下载</a>` : ""}</div>
    <div class="result-display-tools"><label>图片大小 <span>小</span><input id="result-thumbnail-size" type="range" min="140" max="340" step="20" value="${resultThumbSize}" aria-label="调整结果图片大小"><span>大</span></label><span>拖动调整，点击图片放大查看</span></div>
    <div class="results-grid" style="--result-thumb-size:${resultThumbSize}px">${job.results
      .map(
        (result, index) => `
      <article class="result-card">
        <img class="generated-preview-image" data-image-preview tabindex="0" role="button" aria-label="放大预览：${escapeHtml(result.slot)}" src="${result.url}" alt="${escapeHtml(result.slot)}" />
        <a href="${result.url}" download="${escapeHtml(job.productName)}-${String((result.slotIndex??index)+1).padStart(2,'0')}-${escapeHtml(result.slot)}.${["grsai", "openai"].includes(job.generationProvider) ? "png" : "svg"}" title="下载图片">↓</a>
        <footer><strong>${escapeHtml(result.slot)}</strong></footer>
        ${job.imageVersions?`<div class="image-version-actions"><button type="button" data-regenerate-slot="${result.slotIndex}" ${!job.settled?'disabled':''}>重新生成</button><button type="button" data-version-slot="${result.slotIndex}">历史版本 · ${job.imageVersions[result.slotIndex]?.length||1}</button></div><p class="version-current">${result.sourceJobId===result.selectedSourceJobId?'当前交付图':'新版本 · 尚未设为交付图'}</p>${result.sourceJobId!==result.selectedSourceJobId?`<button type="button" data-delivery-slot="${result.slotIndex}" data-source-job="${result.sourceJobId}">设为交付图</button>`:''}`:''}
      </article>`,
      )
      .join("")}</div>`
    : `
    <div class="empty-state" style="min-height:320px"><span>✦</span><h3>${escapeHtml(job.statusLabel || statusCopy[job.status])}</h3><p>${["grsai", "openai"].includes(job.generationProvider) ? "图片按并发配置生成，每张可能需要数分钟，完成后自动显示。" : "演示任务约 8 秒完成。"}</p></div>`;

  $("#job-detail").innerHTML = `
    <div class="panel-heading task-detail-heading"><div><h3>${escapeHtml(job.productName)}</h3><p class="muted">${escapeHtml(pack?.name||job.packId)} · ${job.imageCount} 张</p></div><span class="task-state-label">${job.settled?(job.results.length===job.imageCount?'已完成':job.results.length?'部分完成':'生成失败'):escapeHtml(job.statusLabel||statusCopy[job.status])}</span></div>
    <div class="task-overview">
      <div><span>已交付</span><strong>${job.results.length}<small> / ${job.imageCount} 张</small></strong></div>
      <div><span>${job.settled?'累计扣除':'本轮预留'}</span><strong>${formatNumber(job.settled?(job.chargedCredits??0):(job.reservedCredits??job.quote.total))}<small> 积分</small></strong></div>
      <div><span>${job.settled?'本次退回':'当前进度'}</span><strong>${job.settled?formatNumber(job.generationAttempts?.at(-1)?.released??Math.max(0,(job.reservedCredits||job.quote.total)-(job.chargedCredits||0))):job.progress}<small>${job.settled?' 积分':' %'}</small></strong></div>
    </div>
    ${!job.settled?`<div class="progress-bar"><i style="width:${job.progress}%"></i></div>`:''}
    ${job.settled&&job.errorMessage?`<div class="task-feedback"><strong>未完成原因</strong><p>${escapeHtml(readableGenerationError(job.errorMessage))}</p><small>未交付部分已解除冻结，积分退回可用余额。</small></div>`:''}
    <details class="task-parameters"><summary>生成参数</summary>
      ${submittedFields(job.projectSettings)}
      <p>生成张数：${job.imageCount} 张</p>
      <p>交付尺寸：${escapeHtml(dimensionLabel)}</p>
      <p>生成质量：${qualityName(job.projectSettings?.quality || job.generationSettings?.quality) || "未记录"}</p>
      <p>画布策略：${({native:"按交付尺寸选择生成画布",economy:"节省模式"})[job.projectSettings?.generationMode || job.generationSettings?.mode] || "未记录"}</p>
    </details>
    ${job.results?.some((result) => result.sizeMatched === false) ? `<p class="generation-size-warning">服务商返回像素与请求画布不同，系统已适配交付尺寸。请展开生成记录核对实际像素，并检查构图和清晰度。</p>` : ""}
    ${job.latestRedoError?`<div class="task-feedback"><strong>本次重新生成失败，旧图保留</strong><p>${escapeHtml(readableGenerationError(job.latestRedoError))}</p><small>本轮未交付的积分已解除冻结，明细见生成记录。</small></div>`:""}
    ${renderGenerationAttempts(job)}
    <div class="task-actions task-primary-actions">${job.settled&&job.results.length<job.imageCount&&["grsai","openai"].includes(job.generationProvider)?`${state.data.modelComparison?.enabled?`<label class="retry-model-label">补图模型 <select id="retry-image-model"><option value="gpt-image-2-vip" ${job.generationSettings?.model==='gpt-image-2-vip'?'selected':''}>GPT Image 2 VIP</option><option value="gpt-image-2.6-flare" ${job.generationSettings?.model==='gpt-image-2.6-flare'?'selected':''}>GPT Image 2.6 Flare</option><option value="gpt-image-2.6-sunburst" ${job.generationSettings?.model==='gpt-image-2.6-sunburst'?'selected':''}>GPT Image 2.6 Sunburst</option></select></label>`:''}<button type="button" id="retry-failed-images" class="button">继续补图 · ${job.imageCount-job.results.length} 张</button>`:''}<button type="button" id="reuse-project" class="button button-small">复用资料与素材</button>${!job.settled?'<button type="button" id="cancel-task" class="button button-small">取消排队任务</button>':''}</div>
    ${renderReadableProject(job)}
    <section id="image-comparison"></section>

    ${results}
    ${renderReadableResults(job)}
    `;
  bindTaskActions(job);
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
        `<details id="original-gallery" class="original-gallery" ${selected.galleryOpen ? "open" : ""}><summary>查看原始图片（${references.length} 张）<small>缩略图预览 · 点击查看原图</small></summary><div class="original-gallery-grid">${references.map((id, i) => `<figure><a href="/api/jobs/${encodeURIComponent(job.id)}/references/${encodeURIComponent(id)}" target="_blank" rel="noopener"><img src="/api/jobs/${encodeURIComponent(job.id)}/references/${encodeURIComponent(id)}" alt="参考图 ${i + 1}" loading="lazy"></a><figcaption>参考图 ${i + 1}<button type="button" data-original-compare="${i}">并排对照</button></figcaption></figure>`).join("")}</div><details id="single-comparison" class="single-comparison" ${selected.compareOpen ? "open" : ""}><summary>查看单张并排对照</summary><div class="panel-heading"><div><p class="eyebrow">ORIGINAL / GENERATED</p><h3>原图与效果对照</h3></div><span class="muted">点击图片查看原尺寸</span></div><div class="image-comparison-grid"><div class="comparison-pane"><div class="comparison-toolbar"><strong>上传原图</strong><select id="compare-reference" aria-label="选择参考原图">${references.map((id, i) => `<option value="${i}" ${i === selected.reference ? "selected" : ""}>参考图 ${i + 1}</option>`).join("")}</select></div><a class="comparison-image" href="${originalUrl}" target="_blank" rel="noopener"><img src="${originalUrl}" alt="上传原图 ${selected.reference + 1}"></a></div><div class="comparison-pane"><div class="comparison-toolbar"><strong>生成效果</strong>${result ? `<select id="compare-generated" aria-label="选择生成图片">${job.results.map((item, i) => `<option value="${i}" ${i === selected.result ? "selected" : ""}>${i + 1}. ${escapeHtml(item.slot)}</option>`).join("")}</select>` : ""}</div>${result ? `<a class="comparison-image" href="${result.url}" target="_blank" rel="noopener"><img src="${result.url}" alt="生成效果：${escapeHtml(result.slot)}"></a>` : '<div class="comparison-placeholder">生成完成后在这里对照查看</div>'}</div></div><p class="comparison-note">重点核对轮廓、孔位、部件数量、颜色和文字。图片完整显示，未裁切；并排展示不代表实际尺寸相同。</p></details></details>`;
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
  let busy=false;
  state.pollTimer=setInterval(async()=>{
    if(busy || readRoute().view !== "tasks")return;
    busy=true;
    try {
      const selected=state.currentJobId;
      const [data,detail]=await Promise.all([api("/api/bootstrap"),api(`/api/jobs/${encodeURIComponent(selected)}`)]);
      const detailIndex=data.jobs.findIndex(item=>item.id===selected);
      if(detailIndex>=0)data.jobs[detailIndex]=detail;
      if(readRoute().view !== "tasks")return;
      const previous=state.data.jobs.find(item=>item.id===selected);
      state.data=data;
      renderJobs();
      const job=data.jobs.find(item=>item.id===selected);
      if(job && state.currentJobId===selected && JSON.stringify(job)!==JSON.stringify(previous))renderJobDetail(job);
    } catch(error) { console.warn("任务状态更新失败",error.message); }
    finally {busy=false;}
  },2500);
}

async function loadRechargePacks() {
  const box=$('#recharge-packs');
  if(box.dataset.user===state.data.account.id)return;
  box.dataset.user=state.data.account.id;
  try {
    const data=await api('/api/recharge/packs');
    box.innerHTML=data.packs.map(pack=>`<article class="recharge-pack"><span>充值套餐</span><strong>¥${pack.yuan}<small>元</small></strong><p>${formatNumber(pack.credits)} <span>积分</span></p><small>约可生成 ${Math.floor(pack.credits/30)} 张基础图，或 ${Math.floor(pack.credits/80)} 张高清图${pack.credits>Math.round(pack.yuan*100)?` · 含赠送 ${Math.round(pack.credits-pack.yuan*100)} 积分`:""}</small><button type="button" class="button" data-pack="${pack.id}" ${data.enabled?'':'disabled'}>${data.enabled?'模拟充值 · 立即到账':'当前环境未开放充值'}</button></article>`).join('');
    box.querySelectorAll('[data-pack]').forEach(button=>button.addEventListener('click',async()=>{
      if(button.disabled)return;
      button.disabled=true;
      button.dataset.requestKey ||= crypto.randomUUID();
      $('#recharge-status').textContent='正在处理模拟充值…';
      try {
        const result=await api('/api/recharge/simulate',{method:'POST',body:JSON.stringify({packId:button.dataset.pack,requestKey:button.dataset.requestKey})});
        state.data=await api('/api/bootstrap');
        delete button.dataset.requestKey;
        renderAll();
        $('#recharge-status').textContent=`模拟充值成功：¥${result.order.yuan} → ${formatNumber(result.order.credits)}积分，未真实付款。`;
      } catch(error) { $('#recharge-status').textContent=error.message; }
      finally {button.disabled=false;}
    }));
  } catch(error) { delete box.dataset.user; box.textContent='充值套餐暂时无法加载：'+error.message; }
}
function renderCredits() {
  loadRechargePacks();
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
  $('#model-comparison-panel').hidden=!state.data.modelComparison?.enabled;
  if(!state.data.modelComparison?.enabled)state.testModel='';
  $('#test-image-model').value=state.testModel;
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
    ? `素材分析每次 ${state.data.materialAnalysis.credits} 积分，失败退回；复用历史方案免费。分析后可在对应输入框下选择追加资料。`
    : "尚未配置图片理解模型。当前可填写资料并直接生成，需人工核对；分析入口配置后可用。";
  $("#analyze-materials").disabled = !state.data.materialAnalysis?.configured;
  updateQuote();
  updateQuickQuote();
}

async function loadWorkspace(session) {
  draftReady=false;
  state.auth = session.user;
  state.existingSession = session;
  state.csrfToken = session.csrfToken;
  state.data = await api("/api/bootstrap");
  renderAll();
  if (!state.workspaceControlsBound) {
    state.workspaceControlsBound = true;
    bindProjectControls();
    bindJobList();
    $("#recharge-button").addEventListener("click", () => $('#recharge-panel').scrollIntoView({behavior:'smooth',block:'center'}));
  }
  await restoreProjectDraft().catch(error=>{draftReady=true;$('#draft-status').textContent='草稿恢复失败：'+error.message+'，请稍后重试；已付费分析仍保存在服务端';});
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
      ["dashboard", "create", "tasks", "credits", "admin", "drafts"].includes(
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

function draftFields() {
  return Object.fromEntries($$('#project-form input[id],#project-form select[id],#project-form textarea[id],#quick-project-form input[id],#quick-project-form select[id]').filter(el=>el.type!=='file'&&el.id!=='analysis-mode').map(el=>[el.id,el.type==='checkbox'?el.checked:el.value]));
}
function draftPayload() {
  const valid=state.analysis?.signature===materialSignature();
  return {draftOriginId,fields:draftFields(),settings:Object.fromEntries(['selectedPack','imageCount','sizePresetId','targetWidth','targetHeight','quality','generationMode','createMode','testModel','slotBlueprints','blueprintPack'].map(key=>[key,state[key]])),analysis:valid?state.analysis:null,analysisMode:$('#analysis-mode')?.checked?'plan':'standard',edits:valid?state.analysis.slots.map((slot,i)=>({title:$(`[data-plan-title="${i}"]`)?.value||slot.title,direction:$(`[data-plan-direction="${i}"]`)?.value||slot.direction})):[],referenceIds:state.reuseReferences.map(r=>r.id),pendingAnalysisRequestId,clientSavedAt:new Date().toISOString()};
}
function draftHasContent(p) {
  return p&&!p.completed&&(p.analysis||p.pendingAnalysisRequestId||p.referenceIds?.length||p.quickFiles?.length||Object.entries(p.fields||{}).some(([key,value])=>['product-name','category','audience','selling-points','product-dimensions','product-material','product-package','product-certifications','analysis-notes','quick-product-name'].includes(key)&&String(value||'').trim()));
}
function queueDraftSave() {
  if(!draftReady||!state.data)return;
  draftOriginId ||= crypto.randomUUID();
  const payload=draftPayload();
  try {localStorage.setItem('listinglab-draft-'+state.data.account.id,JSON.stringify(payload));} catch {}
  clearTimeout(draftTimer); const version=++draftVersion;
  $('#draft-status').textContent='正在保存草稿与素材…';
  draftTimer=setTimeout(()=>{draftTimer=null;persistProjectDraft(version).catch(error=>{$('#draft-status').textContent='草稿尚未保存：'+error.message+'，请暂勿刷新';});},250);
}
async function persistProjectDraft(version=++draftVersion) {
  if(!draftReady)return;
  if(!draftHasContent(draftPayload())&&!$('#reference-files').files.length&&!$('#quick-reference-files').files.length){
    draftBusy++;
    try{await api('/api/project-draft',{method:'PUT',body:JSON.stringify({completed:true,referenceIds:[],clientSavedAt:new Date().toISOString()})});localStorage.removeItem('listinglab-draft-'+state.data.account.id);$('#draft-status').textContent='尚未填写资料，空白表单不保存为草稿';}finally{draftBusy--;}
    return;
  }
  draftBusy++;
  try {
    const standard=await uploadReferences($('#reference-files').files);
    const quick=await uploadReferences($('#quick-reference-files').files);
    if(version!==draftVersion)return;
    const payload=draftPayload();
    payload.referenceIds=[...new Set([...payload.referenceIds,...standard])];
    payload.quickFiles=quick.map((id,i)=>({id,name:$('#quick-reference-files').files[i].name,lastModified:$('#quick-reference-files').files[i].lastModified}));
    await api('/api/project-draft',{method:'PUT',body:JSON.stringify(payload)});
    if(version!==draftVersion)return;
    localStorage.setItem('listinglab-draft-'+state.data.account.id,JSON.stringify(payload));
    $('#draft-status').textContent='草稿已保存 · 刷新后恢复资料、素材和分析，无需重复付费';
  } finally {draftBusy--;}
}
function resetProjectDraft() {
  draftOriginId=null;
  draftReady=false;clearTimeout(draftTimer);draftTimer=null;++draftVersion;
  $('#project-form').reset();$('#quick-project-form').reset();
  uploadPickers.get('#reference-files').clear();uploadPickers.get('#quick-reference-files').clear();
  state.analysis=null;state.reuseReferences=[];pendingAnalysisRequestId=null;
  $('#slot-blueprints').dataset.key='';state.slotBlueprints=undefined;state.blueprintPack=null;
  Object.assign(state,{selectedPack:'listing6',imageCount:7,sizePresetId:'amazon-square',targetWidth:2000,targetHeight:2000,quality:'low',generationMode:'native',testModel:''});
  $('#test-image-model').value='';
  $('#analysis-result').textContent='';renderReuseMaterials();renderPacks();renderSizePresets();$('#image-count').value='7';setCreateMode('standard');updateQuote();updateQuickQuote();
}
async function newProjectDraft(saveCurrent=true) {
  if(draftBusy){showToast('素材正在保存，请保存完成后再新建');return;}
  if(saveCurrent&&draftReady){clearTimeout(draftTimer);draftTimer=null;await persistProjectDraft(++draftVersion);}
  await api('/api/project-draft/archive',{method:'POST',body:'{}'});
  resetProjectDraft();localStorage.removeItem('listinglab-draft-'+state.data.account.id);
  $('#draft-status').textContent='已新建空白项目，上次未生成的内容保留在历史草稿中';draftReady=true;
}
function chooseProjectDraft(result) {
  const dialog=document.createElement('dialog');dialog.className='generation-confirmation';
  dialog.innerHTML='<h2>上次还有未生成的内容</h2><p>要继续上次填写的资料和图片方案吗？恢复草稿不会再次扣分析积分。</p><p class="muted">选择新建，上次内容会保留在“历史草稿”中。</p><div class="confirmation-actions"><button type="button" data-new>新建空白项目</button><button type="button" data-restore>恢复上次草稿</button></div>';
  document.body.append(dialog);dialog.showModal();
  const restore=async()=>{dialog.remove();await restoreProjectDraft(result);};
  dialog.querySelector('[data-restore]').onclick=()=>restore().catch(error=>showToast(error.message));
  dialog.querySelector('[data-new]').onclick=async()=>{try{await newProjectDraft(false);dialog.remove();}catch(error){showToast(error.message);}};
  dialog.addEventListener('cancel',event=>{event.preventDefault();restore().catch(error=>showToast(error.message));});
}
async function showDraftHistory() {
  if(draftReady){clearTimeout(draftTimer);draftTimer=null;await persistProjectDraft(++draftVersion);}
  switchView('drafts');
}
async function renderDraftBoard() {
  $('#drafts-board').textContent='正在加载草稿…';
  if(draftReady&&!draftBusy){clearTimeout(draftTimer);draftTimer=null;await persistProjectDraft(++draftVersion);}
  const [history,current]=await Promise.all([api('/api/project-draft/archives'),api('/api/project-draft')]);
  const meaningful=draftHasContent;
  const allItems=[...(meaningful(current.draft)?[{id:'current',payload:current.draft,created_at:current.updatedAt||current.draft.clientSavedAt}]:[]),...history.drafts.filter(item=>meaningful(item.payload))];
  const seenDrafts=new Set();
  const items=allItems.filter(item=>{const p=item.payload;const key=p.analysis?.id?'analysis:'+p.analysis.id:p.draftOriginId?'draft:'+p.draftOriginId:JSON.stringify({fields:p.fields||{},refs:p.referenceIds||[],quick:p.quickFiles||[],settings:p.settings||{}});if(seenDrafts.has(key))return false;seenDrafts.add(key);return true;});
  $('#drafts-board').innerHTML=items.length?items.map((item,i)=>{const p=item.payload;const ids=[...(p.referenceIds||[]),...(p.quickFiles||[]).map(file=>file.id)];return `<article class="draft-card">${ids[0]?`<img src="/api/uploads/${encodeURIComponent(ids[0])}/content" alt="草稿商品素材" loading="lazy">`:'<div class="draft-card-placeholder">▤</div>'}<div class="draft-card-body"><span class="draft-card-tag">${item.id==='current'?'当前草稿':'未提交生图'}</span><h3>${escapeHtml(p.fields?.['product-name']||p.fields?.['quick-product-name']||p.analysis?.productName||'未命名项目')}</h3><p>${ids.length} 张素材 · ${p.analysis?'已保存分析方案':'尚未分析'}</p><p class="muted">${item.created_at?escapeHtml(new Date(item.created_at).toLocaleString()):'最近保存'}</p><button type="button" data-resume-draft="${i}">继续编辑 →</button></div></article>`;}).join(''):'<div class="drafts-empty"><h3>还没有未完成的草稿</h3><p>新建项目后，填写资料和上传素材会自动保存到这里。</p></div>';
  $('#drafts-board').querySelectorAll('[data-resume-draft]').forEach(button=>button.onclick=async()=>{try{
    const item=items[Number(button.dataset.resumeDraft)];
    if(draftBusy)throw Error('草稿正在保存，请稍后再恢复');
    if(item.id!=='current'){
      if(draftReady){clearTimeout(draftTimer);draftTimer=null;await persistProjectDraft(++draftVersion);}
      await api('/api/project-draft/archive',{method:'POST',body:'{}'});
    }
    const saved={...item.payload,draftOriginId:item.payload.draftOriginId||(item.id==='current'?null:item.id),clientSavedAt:new Date().toISOString()};
    if(item.id!=='current')await api('/api/project-draft',{method:'PUT',body:JSON.stringify(saved)});
    localStorage.removeItem('listinglab-draft-'+state.data.account.id);pendingDraftChoice=null;resetProjectDraft();await restoreProjectDraft({draft:saved,pending:item.id==='current'&&current.pending});switchView('create');
  }catch(error){showToast(error.message);}});
}
async function restoreProjectDraft(acceptedResult) {
  draftReady=false;
  if(draftAccount&&draftAccount!==state.data.account.id){$('#project-form').reset();$('#quick-project-form').reset();uploadPickers.get('#reference-files').clear();uploadPickers.get('#quick-reference-files').clear();state.analysis=null;state.reuseReferences=[];$('#analysis-result').textContent='';renderReuseMaterials();}
  draftAccount=state.data.account.id;
  let result;
  try {result=acceptedResult||await api('/api/project-draft');} catch {$('#draft-status').textContent='草稿恢复暂时失败，请稍后刷新；已付费分析仍在服务端保存';draftReady=true;return;}
  let local;
  try {local=JSON.parse(localStorage.getItem('listinglab-draft-'+state.data.account.id)||'null');}catch{}
  let saved=result.draft;
  if(local&&!saved?.completed&&(!saved||!saved.clientSavedAt||local.clientSavedAt>saved.clientSavedAt))saved={...local,referenceIds:result.draft?.referenceIds||local.referenceIds,analysis:result.draft?(result.recovered?result.draft.analysis:result.draft.analysis?local.analysis:null):local.analysis};
  if(draftHasContent(saved)&&!acceptedResult&&!result.pending){const choice={...result,draft:saved};if(readRoute().view==='create')chooseProjectDraft(choice);else pendingDraftChoice=choice;return;}
  if(saved&&!saved.completed) {
    draftOriginId=saved.draftOriginId||null;
    pendingAnalysisRequestId=result.pending?saved.pendingAnalysisRequestId:null;
    let notes={};try{notes=JSON.parse(saved.analysis?.notes||'{}');}catch{}
    const recoveredFields={productName:'product-name',category:'category',sellingPoints:'selling-points',audience:'audience',dimensions:'product-dimensions',material:'product-material',packageContents:'product-package',certifications:'product-certifications',factsSource:'facts-source',notes:'analysis-notes'};
    for(const [key,id] of Object.entries(recoveredFields))if(typeof notes[key]==='string'&&!saved.fields?.[id])$('#'+id).value=notes[key];
    if(!$('#product-name').value&&saved.analysis?.productName)$('#product-name').value=saved.analysis.productName;
    for(const [id,value] of Object.entries(saved.fields||{})){const el=document.getElementById(id);if(el&&el.closest('#project-form,#quick-project-form')&&el.type!=='file'){if(el.type==='checkbox')el.checked=Boolean(value);else el.value=value;}}
    for(const key of ['selectedPack','imageCount','sizePresetId','targetWidth','targetHeight','quality','generationMode','createMode','testModel','slotBlueprints','blueprintPack'])if(saved.settings?.[key]!==undefined)state[key]=saved.settings[key];
    if(!state.data.modelComparison?.enabled)state.testModel='';
    $('#test-image-model').value=state.testModel||'';
    $('#slot-blueprints').dataset.key='';
    if(!saved.settings&&saved.analysis){state.selectedPack=saved.analysis.packId||'listing6';state.imageCount=saved.analysis.slots.length;}
    state.reuseReferences=(saved.referenceIds||[]).map(id=>({id,url:`/api/uploads/${encodeURIComponent(id)}/content`}));
    renderReuseMaterials();renderPacks();renderSizePresets();$('#image-count').value=String(state.imageCount);setCreateMode(state.createMode);
    if(saved.analysis){state.analysis={...saved.analysis,uploadIds:saved.referenceIds,signature:materialSignature()};renderMaterialAnalysis(state.analysis,true);$('#analysis-mode').checked=saved.analysisMode==='plan';for(const [i,edit] of (saved.edits||[]).entries()){const title=$(`[data-plan-title="${i}"]`),direction=$(`[data-plan-direction="${i}"]`);if(title)title.value=edit.title;if(direction)direction.value=edit.direction;}}
    if(saved.quickFiles?.length) {
      const files=await Promise.all(saved.quickFiles.map(async item=>{const response=await fetch(`/api/uploads/${encodeURIComponent(item.id)}/content`);if(!response.ok)throw Error('历史素材读取失败');const blob=await response.blob();const file=new File([blob],item.name,{type:blob.type,lastModified:item.lastModified});uploadMemo.set(`${state.data.account.id}:${file.name}:${file.size}:${file.lastModified}`,Promise.resolve(item.id));return file;}));
      uploadPickers.get('#quick-reference-files').restore(files);
    }
    $('#draft-status').textContent=result.recovered?'已免费找回上次付费分析和素材，请核对资料；无需再次分析':'已恢复草稿、素材与方案修改，无需再次分析';
    updateQuote();updateQuickQuote();
  }
  draftReady=true;
  $('#analyze-materials').disabled=Boolean(result.pending)||!state.data.materialAnalysis?.configured;
  if(result.pending){$('#draft-status').textContent='上次分析仍在处理中，结果返回后会自动找回，请勿重复付费分析';setTimeout(async()=>restoreProjectDraft(await api('/api/project-draft')).catch(()=>{}),5000);}
}

$('#draft-new').addEventListener('click',()=>newProjectDraft().catch(error=>showToast(error.message)));
$('#draft-history').addEventListener('click',()=>showDraftHistory().catch(error=>showToast(error.message)));
$('#drafts-new').addEventListener('click',async()=>{try{await newProjectDraft(draftReady);pendingDraftChoice=null;switchView('create');}catch(error){showToast(error.message);}});
$('#test-image-model').addEventListener('change',event=>{state.testModel=event.target.value;updateQuote();updateQuickQuote();queueDraftSave();});
document.addEventListener('input',event=>{if(event.target.closest?.('#project-form,#quick-project-form'))queueDraftSave();});
document.addEventListener('change',event=>{if(event.target.closest?.('#project-form,#quick-project-form'))queueDraftSave();});
document.addEventListener('click',event=>{if(event.target.closest?.('#draft-new,#draft-history'))return;if(event.target.closest?.('#project-form,#quick-project-form,[data-create-mode]'))setTimeout(queueDraftSave,0);});
window.addEventListener('beforeunload',event=>{if(draftBusy||draftTimer){event.preventDefault();event.returnValue='';}});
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
  if(route==='/api/projects')payload={...payload,draftOriginId:draftOriginId||=crypto.randomUUID()};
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
function clearMaterialSuggestions() {
  document.querySelectorAll('.field-analysis-suggestion').forEach(box => box.remove());
}
function renderMaterialSuggestions(result) {
  clearMaterialSuggestions();
  const fields = {productName:['#product-name','商品名称'],category:['#category','产品品类'],sellingPoints:['#selling-points','可见外观卖点'],dimensions:['#product-dimensions','尺寸'],packageContents:['#product-package','包装清单']};
  const candidates = [...(result.suggestions || [])];
  if (!candidates.some(item=>item.field === 'productName') && result.productName && result.productName !== '待确认商品') candidates.push({field:'productName',value:result.productName,sources:[]});
  const seen = new Set();
  for (const item of candidates) {
    if (!fields[item.field] || !item.value || seen.has(item.field)) continue;
    seen.add(item.field);
    const field = $(fields[item.field][0]);
    if (field.value.trim() === item.value.trim()) continue;
    const box = document.createElement('div');
    box.className = 'field-analysis-suggestion';
    box.innerHTML = '<div class="suggestion-heading"><strong>识别建议</strong><small>'+escapeHtml(item.sources?.length ? item.sources.map(n=>'图片 '+(n+1)).join('、') : '素材分析')+'</small></div><p>'+escapeHtml(item.value)+'</p><div class="suggestion-actions"><button type="button" data-append aria-label="追加到'+fields[item.field][1]+'">＋ 追加到资料</button><button type="button" data-dismiss>不添加</button></div>';
    field.after(box);
    box.querySelector('[data-append]').addEventListener('click', () => {
      const current = field.value.trim();
      if (!current.includes(item.value.trim())) field.value = current ? current+(field.tagName === 'TEXTAREA' ? '\n' : '；')+item.value : item.value;
      if (!$('#facts-source').value.trim()) $('#facts-source').value = '用户选用图片分析建议，来源见分析结果';
      if (state.analysis) state.analysis.signature = materialSignature();
      box.classList.add('is-added');
      box.innerHTML = '<span role="status">✓ 已追加，原有内容已保留</span>';
    });
    box.querySelector('[data-dismiss]').addEventListener('click', () => box.remove());
  }
}
function renderMaterialAnalysis(result, reused = false) {
  const output = $("#analysis-result");
  output.innerHTML = `
    <div class="analysis-compact-result"><label class="analysis-choice"><input id="analysis-mode" type="checkbox"><span>使用这份分析方案</span></label><span class="analysis-compact-meta">${escapeHtml(result.productName || "商品图片方案")} · ${result.slots.length} 张 · ${reused ? "恢复免费" : result.billing ? "已扣 " + result.billing.credits + " 积分" : "方案已就绪"}</span></div><p class="analysis-choice-note">不勾选也能生成；分析费用独立计收。</p>
    ${result.questions.length ? `<section class="analysis-questions"><strong>请先确认这些信息</strong><ul>${result.questions.map(q=>`<li>${escapeHtml(q)}</li>`).join("")}</ul><p>展开上方“补充说明”填写后，重新分析即可。</p></section>` : ""}
    <details class="analysis-details"><summary>查看图片方案 · ${result.slots.length} 张</summary><div class="analysis-slot-grid">${result.slots.map((slot,i)=>`<details class="analysis-slot"><summary><span class="analysis-slot-number">${String(i+1).padStart(2,"0")}</span><strong>${escapeHtml(slot.title)}</strong><span class="analysis-slot-expand">查看要求</span></summary><label class="field"><span>图片标题</span><input data-plan-title="${i}" maxlength="60" value="${escapeHtml(slot.title)}"></label><label class="field"><span>画面要求（可以修改）</span><textarea data-plan-direction="${i}" rows="4" maxlength="800">${escapeHtml(slot.direction)}</textarea></label><small>参考素材 ${slot.sources.map(n=>n+1).join("、")}</small></details>`).join("")}</div></details>
    <details class="analysis-details"><summary>识别资料与来源 · ${result.facts.length} 项</summary><ul>${result.facts.map(f=>`<li>${escapeHtml(f.text)} <small>来源：${f.fromUser ? "用户填写" : f.sources.map(i=>`图片 ${i+1}`).join("、")}</small></li>`).join("")}</ul></details>
    ${result.warnings?.length ? `<details class="analysis-details"><summary>生成提示 · ${result.warnings.length} 项，不阻止生成</summary><ul>${result.warnings.map(w=>`<li>${escapeHtml(w)}</li>`).join("")}</ul></details>` : ""}
`;
  renderMaterialSuggestions(result);
}

function focusProductUpload() {
  const zone = $("#product-upload-zone");
  zone.scrollIntoView({behavior:"smooth",block:"center"});
  zone.focus({preventScroll:true});
  zone.classList.add("needs-upload");
  showToast("请先在高亮区域上传商品图片，再点击分析");
  $("#upload-note").textContent = "请点击这里选择商品图片，上传后即可分析";
}
function bindPhaseControls() {
  $("#upload-reuse-anchor").replaceWith($("#reuse-materials"));
  $("#reference-files").addEventListener("change",()=>$("#product-upload-zone").classList.remove("needs-upload"));
  $("#analyze-materials").addEventListener("click", async () => {
    const button = $("#analyze-materials");
    if (button.dataset.busy === "true") return;
    if(pendingAnalysisRequestId){showToast('正在找回上次分析结果，请勿重复付费分析');return;}
    const output = $("#analysis-result");
    if (!state.reuseReferences.length && !$('#reference-files').files.length) { focusProductUpload(); return; }
    const confirmedCredits = state.data.materialAnalysis.credits;
    if (!window.confirm('素材分析将消耗 '+confirmedCredits+' 积分，失败退回。是否开始？')) return;
    clearMaterialSuggestions();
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
        throw new Error("请先在上方上传商品图片，或从任务中心复用历史素材；仅填写补充说明不能分析图片。");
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
      pendingAnalysisRequestId=crypto.randomUUID();
      clearTimeout(draftTimer);draftTimer=null;
      await persistProjectDraft(++draftVersion);
      const result = await api("/api/material-analysis", {
        method: "POST",
        body: JSON.stringify({
          requestId: pendingAnalysisRequestId,
          confirmedCredits,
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
      pendingAnalysisRequestId=null;
      await persistProjectDraft(++draftVersion);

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
      try { state.data = await api("/api/bootstrap"); renderCredits(); $("#top-balance").textContent = formatNumber(state.data.account.balance); } catch {}
      if(pendingAnalysisRequestId)await restoreProjectDraft().catch(()=>{});
    }
  });
  $("#project-form").addEventListener("input", (event) => {
    if (event.target.id === "analysis-mode" || event.target.matches("[data-plan-title],[data-plan-direction]")) return;
    if (!state.analysis && $("#analysis-result").textContent && $("#analyze-materials").dataset.busy !== "true") {
      $("#analysis-result").textContent = "资料已更新，请点击“分析上传素材并规划图片”，按当前内容重新分析。";
    }
    if (state.analysis && state.analysis.signature !== materialSignature()) {
      $("#analysis-result").textContent =
        "资料或素材已改变，请重新分析后确认；也可不使用分析直接生成。";
      state.analysis = null;
      clearMaterialSuggestions();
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
  $("#result-thumbnail-size")?.addEventListener("input",event=>{resultThumbSize=Number(event.target.value);$("#job-detail .results-grid").style.setProperty("--result-thumb-size",resultThumbSize+"px");});
  const selectDelivery=async(slot,source)=>{await api(`/api/jobs/${job.id}/delivery-version`,{method:'POST',body:JSON.stringify({slotIndex:slot,sourceJobId:source})});await openJob(job.id,false);showToast('已设为交付图，整套下载将采用此版本');};
  $$('[data-delivery-slot]').forEach(button=>button.onclick=()=>selectDelivery(Number(button.dataset.deliverySlot),button.dataset.sourceJob).catch(e=>showToast(e.message)));
  $$('[data-version-slot]').forEach(button=>button.onclick=()=>{
    const slot=Number(button.dataset.versionSlot), versions=job.imageVersions[slot]||[];
    const dialog=document.createElement('dialog');dialog.className='generation-confirmation version-dialog';
    dialog.innerHTML=`<h2>图片历史版本</h2><p>选择交付版本后，整套 ZIP 使用该图。旧版本可继续查看和下载。</p><div class="version-grid">${versions.map((v,i)=>`<article><a href="${v.url}" target="_blank" rel="noopener"><img src="${v.url}" alt="版本 ${i+1}"></a><p>版本 ${i+1} · ${escapeHtml(v.modelId||'')}</p><a href="${v.url}" download>下载</a> <button type="button" data-version-source="${v.sourceJobId}">${job.deliveryVersions[slot]===v.sourceJobId||(!job.deliveryVersions[slot]&&i===0)?'当前交付图':'设为交付图'}</button></article>`).join('')}</div><button type="button" data-close-versions>关闭</button>`;
    document.body.append(dialog);dialog.showModal();dialog.querySelector('[data-close-versions]').onclick=()=>dialog.remove();
    dialog.querySelectorAll('[data-version-source]').forEach(b=>b.onclick=async()=>{try{await selectDelivery(slot,b.dataset.versionSource);dialog.remove();}catch(e){showToast(e.message);}});
  });
  $$('[data-regenerate-slot]').forEach(button=>button.onclick=async()=>{
    button.disabled=true;
    try{if(await retryPendingTask())return;const payload={slotIndex:Number(button.dataset.regenerateSlot)};
      const estimate=await api(`/api/jobs/${job.id}/redo-quote`,{method:'POST',body:JSON.stringify(payload)});
      payload.baseVersion = job.results.find(r => r.slotIndex === payload.slotIndex)?.sourceJobId;
      if(!await confirmGeneration(estimate,estimate.slots[0],null,payload))return;
      await createOnce(`/api/jobs/${job.id}/redo`,payload);state.data=await api('/api/bootstrap');await openJob(job.id,false);showToast('正在原任务生成新版本，旧图保留');
    }catch(e){showToast(e.message);}finally{button.disabled=false;}
  });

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
    $("#slot-blueprints").dataset.key="";state.slotBlueprints=job.generationSettings?.slotBlueprints;state.blueprintPack=job.packId;
    state.selectedPack = job.packId;
    state.imageCount = job.imageCount;
    state.targetWidth = job.dimensionPlan.targetWidth;
    state.targetHeight = job.dimensionPlan.targetHeight;
    state.sizePresetId = "custom";
    state.quality = job.generationSettings?.quality || "low";
    state.generationMode = job.generationSettings?.mode || "native";
    state.testModel=state.data.modelComparison?.enabled?(data.testModel||''):'';
    $('#test-image-model').value=state.testModel;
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
  $("#retry-failed-images")?.addEventListener("click",async(event)=>{
    const button=event.currentTarget;button.disabled=true;
    try {
      if(await retryPendingTask())return;
      const payload={retryFailed:true,testModel:$("#retry-image-model")?.value||null};
      const estimate=await api(`/api/jobs/${job.id}/redo-quote`,{method:"POST",body:JSON.stringify(payload)});
      if(!await confirmGeneration(estimate,"继续生成未交付图片"))return;
      const created=await createOnce(`/api/jobs/${job.id}/redo`,payload);
      state.data=await api("/api/bootstrap");
      await openJob(created.job.id);
      showToast("已在原任务继续补图，已有图片保留");
    } catch(error){showToast(error.message);}finally{button.disabled=false;}
  });

}
async function refreshOperations() {
  try {
    renderOperations(await api("/api/admin/tasks"));
    const readiness = await api('/api/admin/readiness');
    $('#deployment-readiness').innerHTML = `<p><strong>${readiness.usage.warning ? '接近或达到每日调用上限' : '今日生图调用'}</strong>：${readiness.usage.submittedImages} / ${readiness.usage.limit ?? '未设置'} 张（上海时区；含状态不明的提交）</p><ul>${readiness.checks.map(c=>`<li>${c.ok ? '✓' : '待配置'} · ${escapeHtml(c.label)}</li>`).join('')}</ul><details><summary>负责人外部待办</summary><ul>${readiness.externalChecks.map(c=>`<li>${escapeHtml(c)}</li>`).join('')}</ul></details>`;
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
    `${control.paused ? "已暂停新任务" : "接收新任务中"} · 全站任务并发 ${control.concurrency} · 每任务图片并发 ${control.imageConcurrency||1} · 同账号同时处理1个任务 · 未结束上限 ${control.per_user_limit}`;
  const visibleJobs=operations.jobs.filter(job=>$('#admin-job-filter')?.value==='all'||job.status!=='completed');
  $('#admin-job-filter').onchange=()=>renderOperations(operations);
  $("#operations-jobs").innerHTML = visibleJobs
    .map(
      (job) =>
        `<details class="operation-job"><summary>${escapeHtml(job.product_name)} · ${escapeHtml(job.status_label || job.status)}</summary><p>${escapeHtml(job.id)}</p><p>${escapeHtml(job.error_message)}</p><ul>${job.tasks.map((task) => `<li>图${task.slot_index + 1} · ${escapeHtml(task.state)} · 编号 ${escapeHtml(task.supplier_id || "未取得")}<p>${escapeHtml(task.error)}</p>${task.result_url ? "<small>供应商结果地址已保存，可重试下载</small>" : ""}</li>`).join("")}</ul><form data-admin-task="${job.id}"><label>图位 <input name="slotIndex" type="number" min="1" value="1" required></label><label>供应商编号（仅缺失时补录）<input name="supplierId" autocomplete="off"></label><label>处理说明 <input name="notes" required maxlength="1000"></label><button type="submit" name="action" value="recover">取回已有图片</button><button type="submit" name="action" value="close">结束等待，释放未交付积分</button></form></details>`,
    )
    .join("")||'<p class="muted">目前没有待处理或异常任务。可切换“全部任务”查看已完成记录。</p>';
  $("#operations-jobs")
    .querySelectorAll("[data-admin-task]")
    .forEach((form) =>
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const buttons = [...form.querySelectorAll("button")];
        buttons.forEach((b) => (b.disabled = true));
        try {
          const action = event.submitter.value;
          const outcome=await api(`/api/admin/tasks/${form.dataset.adminTask}/handle`, {
            method: "POST",
            body: JSON.stringify({
              action,
              slotIndex: Number(form.elements.slotIndex.value) - 1,
              supplierId: form.elements.supplierId.value,
              notes: form.elements.notes.value,
            }),
          });
          await refreshOperations();
          const results=outcome.job?.results||[];
          const selected=Number(form.elements.slotIndex.value)-1;
          const found=results.some((r,i)=>(r.slotIndex??i)===selected);
          const message=action==='close'?'已结束异常等待：按已交付图片结算，剩余预留积分释放。':found?'图片已保存到网站，点击下面的链接下载到电脑。':'本次尚未找回图片：'+(outcome.job?.statusLabel||outcome.message||'供应商仍在处理或暂未返回可用结果，请稍后查询');
          $('#admin-action-result').innerHTML=`<strong>${escapeHtml(message)}</strong><p>${escapeHtml(outcome.job?.productName||'')} · 不会重新生图，找回不补扣网站积分。</p>${results.map((r,i)=>`<a class="button button-small" href="/api/admin/tasks/${encodeURIComponent(form.dataset.adminTask)}/images/${(r.slotIndex??i)+1}" download>下载图 ${(r.slotIndex??i)+1}</a>`).join('')}`;
          $('#admin-action-result').hidden=false;
          $('#admin-action-result').scrollIntoView({behavior:'smooth',block:'center'});
          showToast(message);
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
function timingRows(entries) {
  return '<dl class="timing-info">'+entries.map(([label,value])=>`<div><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(String(value??''))}</dd></div>`).join('')+'</dl>';
}
function renderReadableResults(job) {
  if (!job.results?.length) return "";
  const quality = { low: "基础", medium: "标准", high: "精细" };
  const duration=ms=>ms==null?'未记录':`${Math.floor(Math.max(0,ms)/60000)} 分 ${Math.round(Math.max(0,ms)%60000/1000)} 秒`;
  const stamp=value=>value?new Date(value).toLocaleString('zh-CN',{timeZone:'Asia/Shanghai',hour12:false}):'旧任务未记录';
  const firstSubmit=job.supplierTasks?.map(t=>t.submitted_at).filter(Boolean).sort()[0];
  const latestSaved=job.results.map(r=>r.savedAt).filter(Boolean).sort().at(-1);
  const end=job.completedAt||latestSaved;
  return `<details class="generation-record timing-record"><summary>图片尺寸与生成时间明细</summary>${timingRows([
    ['任务创建时间',stamp(job.createdAt)],['开始处理时间',stamp(job.startedAt)],
    ['任务结束时间',stamp(job.completedAt)],
    [job.completedAt?'总耗时（含排队）':'总耗时（旧记录推算）',end?duration(new Date(end)-new Date(job.createdAt)):'未记录'],
    ['整单排队时间',job.startedAt?duration(new Date(job.startedAt)-new Date(job.createdAt)):'旧任务未记录，无法准确拆分'],
    ['首次提交生图',stamp(firstSubmit)]
  ])}<p class="muted">北京时间 · 处理耗时含生成、查询和下载保存；旧记录推算仅供参考，累计耗时不可相加。</p><div class="timing-results">${job.results
    .map(
      (result) =>
        `<section class="result-info"><strong>${escapeHtml(result.slot)}</strong>${timingRows(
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
              '提交生图时间',stamp(result.submittedAt),
            ],
            ['保存完成时间',stamp(result.savedAt)],
            ['单张处理耗时',result.timingVersion===2&&result.submittedAt?duration(result.elapsedMs):result.processingMs!=null?duration(result.processingMs)+'（推算）':'旧记录无法准确拆分'],
            ['提交前等待',result.submittedAt?duration(new Date(result.submittedAt)-new Date(job.createdAt)):'未记录'],
            ...(result.legacyTiming?[['旧累计（勿相加）',duration(result.elapsedMs)]]:[]),
          ],
        )}</section>`,
    )
    .join("")}</div></details>`;
}
