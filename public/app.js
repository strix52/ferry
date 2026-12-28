// ============================================================
// Ferry client
// ============================================================

// ---- device identity (persisted per browser) ----
const ID_KEY = "ferry_device";
let device = JSON.parse(localStorage.getItem(ID_KEY) || localStorage.getItem("flowlite_device") || "null");
if (!device) {
  const isMobile = /Android|iPhone|iPad|Mobile/i.test(navigator.userAgent);
  device = {
    id: Math.random().toString(36).slice(2) + Date.now().toString(36),
    name: isMobile ? "Phone" : "Laptop",
  };
}
function saveDevice() { localStorage.setItem(ID_KEY, JSON.stringify(device)); }
saveDevice();
const isLocalhost = ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
const AUTH_KEY = "ferry_token";
const startupUrl = new URL(location.href);
let authToken = startupUrl.searchParams.get("token") || localStorage.getItem(AUTH_KEY) || "";
if (startupUrl.searchParams.get("token")) {
  localStorage.setItem(AUTH_KEY, authToken);
  startupUrl.searchParams.delete("token");
  history.replaceState(null, "", startupUrl.pathname + startupUrl.search + startupUrl.hash);
}

const $ = (s) => document.querySelector(s);
const thread = $("#thread");
const input = $("#input");
const sendBtn = $("#sendBtn");
const fileInput = $("#fileInput");
const folderInput = $("#folderInput");
const photoInput = $("#photoInput");
const scrollArea = $("#scrollableArea");

let cachedMessages = [];   // for cleanup impact preview
let lastStorage = null;
let lastInfo = null;
let pinnedItems = [];
let pinsExpanded = false;
const DRAFT_KEY = "ferry_draft_v1";
const READ_KEY = "ferry_last_read_message_id_v1";
let lastReadId = Number(localStorage.getItem(READ_KEY) || 0);
let draftTimer = null;
let uploadQueue = [];
let uploadRunning = false;
let activeUploadEntry = null;
let currentWs = null;
let reconnectTimer = null;
let reconnectAttempts = 0;
let hiddenSince = 0;
let filterTerm = "";
let filterDebounceTimer = null;
let savedScrollTop = 0;
let isFiltering = false;
let hasLoadedHistory = false;
let pinsLoaded = false;
// A sync is stale while its newest request has not been applied.
let historyLoadSeq = 0;
let historyAppliedSeq = 0;
let historyRenderKey = "";
let pinsLoadSeq = 0;
let pinsAppliedSeq = 0;
let syncRetryTimer = null;
let syncRetries = 0;
const pendingWsByLoad = new Map();
let authRequired = false;
let storageWarningText = "";
let rotatingAuth = false;
let sendInFlight = false;
let sentPrefix = null;   // the sent text, while the composer still starts with it untouched
const pendingSentIds = new Map();

// ---- helpers ----
function fmtBytes(n) {
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.floor(Math.log(n) / Math.log(1024));
  return `${(n / Math.pow(1024, i)).toFixed(i ? 1 : 0)} ${u[i]}`;
}
function fmtTime(ts) { return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); }
function dateKey(ts) { const d = new Date(ts); return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`; }
function dayLabel(ts) {
  const d = new Date(ts), now = Date.now();
  if (dateKey(ts) === dateKey(now)) return "Today";
  if (dateKey(ts) === dateKey(now - 86400000)) return "Yesterday";
  return d.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
}
function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function trimUrlTrailing(url) {
  let end = url.length;
  while (end > 0) {
    const ch = url[end - 1];
    if (".,;:!?'".includes(ch)) {
      end--;
      continue;
    }
    if (ch === ")" || ch === "]") {
      const open = ch === ")" ? "(" : "[";
      let opens = 0, closes = 0;
      for (let i = 0; i < end; i++) {
        if (url[i] === open) opens++;
        else if (url[i] === ch) closes++;
      }
      if (closes > opens) {
        end--;
        continue;
      }
    }
    break;
  }
  return url.slice(0, end);
}
function linkify(s) {
  const re = /https?:\/\/[^\s<>"]+/g;
  let out = "";
  let last = 0;
  for (const m of s.matchAll(re)) {
    const start = m.index;
    const raw = m[0];
    const url = trimUrlTrailing(raw);
    out += escapeHtml(s.slice(last, start));
    if (/^https?:\/\/.+/.test(url)) {
      const safe = escapeHtml(url);
      out += `<a href="${safe}" target="_blank" rel="noopener">${safe}</a>`;
      last = start + url.length;
    } else {
      out += escapeHtml(raw);
      last = start + raw.length;
    }
  }
  out += escapeHtml(s.slice(last));
  return out;
}
function icon(id, cls = "ico") { return `<svg class="${cls}"><use href="#${id}"/></svg>`; }
function readAuthToken() {
  // Another tab may have scanned a newer QR.
  authToken = localStorage.getItem(AUTH_KEY) || authToken;
  return authToken;
}

function authQuery() { return authToken ? `token=${encodeURIComponent(authToken)}` : ""; }
function withAuth(url) {
  if (!authToken) return url;
  const u = new URL(url, location.href);
  u.searchParams.set("token", authToken);
  return u.pathname + u.search + u.hash;
}
async function apiFetch(url, opts = {}) {
  const headers = new Headers(opts.headers || {});
  const token = readAuthToken();
  if (token) headers.set("X-Ferry-Token", token);
  const pathname = new URL(url, location.href).pathname;
  const res = await fetch(url, { ...opts, headers });
  if (res.status === 401) {
    showAuthRequired();
    throw new Error("pairing required");
  }
  if (res.ok && pathname !== "/api/info") {
    clearAuthRequired();
  }
  return res;
}
async function apiJson(url, opts = {}) {
  return (await apiFetch(url, opts)).json();
}
function renderReminder() {
  const rem = $("#reminder");
  if (authRequired) {
    rem.innerHTML = `${icon("i-warn", "ico ico-sm")}<span>On your laptop: Connect → scan QR.</span>`;
    rem.classList.remove("hidden");
  } else if (storageWarningText) {
    rem.innerHTML = `${icon("i-warn", "ico ico-sm")}<span>${escapeHtml(storageWarningText)}</span>`;
    rem.classList.remove("hidden");
  } else {
    rem.classList.add("hidden");
    rem.innerHTML = "";
  }
}
function showAuthRequired() {
  authRequired = true;
  renderReminder();
}
function clearAuthRequired() {
  if (!authRequired) return;
  authRequired = false;
  renderReminder();
}

const THUMBABLE = ["jpg", "jpeg", "png", "gif", "webp", "avif", "bmp"];
function ext(name) { return (name.split(".").pop() || "").toLowerCase(); }
function isThumbable(name) { return THUMBABLE.includes(ext(name)); }
function fileIconId(name) {
  const e = ext(name);
  if (THUMBABLE.includes(e) || ["svg", "heic", "heif"].includes(e)) return "i-image";
  if (["mp4", "mov", "mkv", "webm", "avi", "m4v"].includes(e)) return "i-video";
  if (["mp3", "wav", "flac", "ogg", "m4a", "aac"].includes(e)) return "i-audio";
  if (["zip", "rar", "7z", "tar", "gz", "bz2"].includes(e)) return "i-archive";
  return "i-file";
}
function atBottom() { return scrollArea.scrollHeight - scrollArea.scrollTop - scrollArea.clientHeight < 90; }
function scrollDown() { scrollArea.scrollTop = scrollArea.scrollHeight; }
function scrollToNewOrBottom(smooth = false) {
  const sep = thread.querySelector(".new-sep");
  if (sep) {
    sep.scrollIntoView({ block: "start", behavior: smooth ? "smooth" : "auto" });
    return;
  }
  if (smooth) scrollArea.scrollTo({ top: scrollArea.scrollHeight, behavior: "smooth" });
  else scrollDown();
}
function captureScrollAnchor() {
  const top = scrollArea.scrollTop;
  for (const row of thread.querySelectorAll(".msg")) {
    if (row.offsetTop + row.offsetHeight > top) {
      return { id: row.dataset.id, offset: row.offsetTop - top, scrollTop: top };
    }
  }
  return { id: null, offset: 0, scrollTop: top };
}
function restoreScrollAnchor(anchor) {
  if (anchor && anchor.id) {
    const row = thread.querySelector(`.msg[data-id="${anchor.id}"]`);
    if (row) {
      scrollArea.scrollTop = Math.max(0, row.offsetTop - anchor.offset);
      return;
    }
  }
  scrollArea.scrollTop = anchor ? anchor.scrollTop : 0;
}
function latestMessageId() { return cachedMessages.length ? cachedMessages[cachedMessages.length - 1].id : 0; }
function unreadMessages() { return cachedMessages.filter((m) => m.id > lastReadId); }
function renderUnread() {
  const count = unreadMessages().length;
  const badge = $("#unreadCount");
  badge.classList.toggle("hidden", count === 0);
  badge.textContent = count ? `${count} new` : "";
}
function saveDraftNow() {
  clearTimeout(draftTimer);
  draftTimer = null;
  if (input.value) localStorage.setItem(DRAFT_KEY, input.value);
  else localStorage.removeItem(DRAFT_KEY);
}
function saveDraftSoon() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(saveDraftNow, 300);
}
function showComposerError(msg) {
  const el = $("#composerError");
  if (!el) return;
  el.textContent = msg;
  el.classList.remove("hidden");
}
function clearComposerError() {
  const el = $("#composerError");
  if (!el) return;
  el.textContent = "";
  el.classList.add("hidden");
}
function resolveSentMessage(id) {
  const numId = Number(id);
  const timer = pendingSentIds.get(numId);
  if (timer) {
    clearTimeout(timer);
    pendingSentIds.delete(numId);
  }
}
function watchSentMessage(id) {
  const numId = Number(id);
  if (!Number.isFinite(numId)) return;
  if (cachedMessages.some((m) => m.id === numId)) return;
  resolveSentMessage(numId);
  const timer = setTimeout(() => {
    pendingSentIds.delete(numId);
    if (!cachedMessages.some((m) => m.id === numId)) {
      loadHistory().catch(() => {});
    }
  }, 1500);
  pendingSentIds.set(numId, timer);
}
function markReadAtBottom() {
  if (filterTerm || document.visibilityState !== "visible") return;
  if (!atBottom()) return;
  const latest = latestMessageId();
  if (latest <= lastReadId) return;
  lastReadId = latest;
  localStorage.setItem(READ_KEY, String(lastReadId));
  thread.querySelector(".new-sep")?.remove();
  renderUnread();
}
function pinActionHtml(m) {
  const label = m.pinnedAt ? "Unpin" : "Pin";
  return `<button class="act btn-pin" data-id="${m.id}" data-pinned="${m.pinnedAt ? "true" : "false"}">${label}</button>`;
}
function copyActionHtml(m) { return `<button class="act btn-copy" data-id="${m.id}">${icon("i-copy", "ico ico-sm")} <span>Copy</span></button>`; }
function pinPreview(m) { return m.kind === "file" ? (m.deleted ? `${m.filename} · removed` : m.filename) : (m.text || "(empty message)"); }
function renderPins() {
  const strip = $("#pinnedStrip");
  strip.classList.toggle("hidden", !pinnedItems.length);
  if (!pinnedItems.length) { strip.innerHTML = ""; return; }
  const items = pinsExpanded
    ? `<div class="pinned-items">${pinnedItems.map((m) => {
        const preview = escapeHtml(pinPreview(m));
        const kindLabel = m.kind === "file" ? "File" : "Note";
        const jumpLabel = `Jump to pinned ${kindLabel.toLowerCase()}: ${preview}`;
        const unpinLabel = `Unpin ${preview}`;
        return `<div class="pinned-item ${m.deleted ? "gone" : ""}">` +
          `<button class="pinned-jump" type="button" data-id="${m.id}" aria-label="${jumpLabel}">` +
            `<span class="pinned-kind">${kindLabel}</span>` +
            `<span class="pinned-preview">${preview}</span>` +
          `</button>` +
          `<button class="act btn-pin" type="button" data-id="${m.id}" data-pinned="true" aria-label="${unpinLabel}">Unpin</button>` +
        `</div>`;
      }).join("")}</div>`
    : "";
  strip.innerHTML = `<button class="pinned-toggle" type="button" aria-expanded="${pinsExpanded}">${icon("i-link", "ico ico-sm")} Pinned · ${pinnedItems.length}</button>${items}`;
}
function applyPins(pins) {
  // Any list applied now is newer than a pins request still in flight.
  pinsAppliedSeq = pinsLoadSeq;
  pinsLoaded = true;
  pinnedItems = pins || [];
  const pinnedById = new Map(pinnedItems.map((m) => [m.id, m.pinnedAt]));
  for (const m of cachedMessages) {
    m.pinnedAt = pinnedById.get(m.id) || null;
  }
  renderPins();
  thread.querySelectorAll(".btn-pin").forEach((btn) => {
    const isPinned = pinnedById.has(Number(btn.dataset.id));
    btn.dataset.pinned = isPinned ? "true" : "false";
    btn.textContent = isPinned ? "Unpin" : "Pin";
  });
}
async function setPinned(id, pinned) {
  const result = await apiJson(`/api/messages/${id}/pin`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pinned }) });
  applyPins(result.pins);
}
function dragFilename(m) {
  if (m.kind === "file") return m.filename;
  return `Ferry message ${new Date(m.createdAt).toISOString().slice(0, 16).replace(/[T:]/g, "-")}.txt`;
}
function startExportDrag(e, m) {
  if (!e.dataTransfer) return;
  const url = new URL(withAuth(m.kind === "file" ? `/api/download/${m.id}` : `/api/export-message/${m.id}`), location.href).href;
  const filename = dragFilename(m).replace(/[\r\n:]/g, "-");
  e.dataTransfer.effectAllowed = "copy";
  // Chromium on Windows recognises DownloadURL as a real file drag to Explorer/Desktop.
  e.dataTransfer.setData("DownloadURL", `application/octet-stream:${filename}:${url}`);
  e.dataTransfer.setData("text/uri-list", url);
  e.dataTransfer.setData("text/plain", m.kind === "text" ? (m.text || "") : m.filename);
}

// ---- file/message rendering ----
function actionsHtml(m) {
  if (isLocalhost) {
    return `
      <button class="act btn-open" data-id="${m.id}">${icon("i-open", "ico ico-sm")} <span>Open</span></button>
      <button class="act btn-reveal" data-id="${m.id}" title="Show in folder">${icon("i-folder", "ico ico-sm")} Folder</button>
      ${pinActionHtml(m)}
      <a class="act icon-only dl" href="${withAuth(`/api/download/${m.id}`)}" download title="Download">${icon("i-download", "ico ico-sm")}</a>`;
  }
  return `
    <a class="act primary dl" href="${withAuth(`/api/download/${m.id}`)}" download>${icon("i-download", "ico ico-sm")} Download</a>
    ${pinActionHtml(m)}
    <button class="act btn-open" data-id="${m.id}" title="Open on laptop">${icon("i-open", "ico ico-sm")} <span>Open on laptop</span></button>`;
}
function buildNode(m, prev) {
  const mine = m.senderId === device.id;
  const grouped = prev && prev.senderId === m.senderId &&
    Math.abs(m.createdAt - prev.createdAt) < 4 * 60000 && !prev.deleted;

  const row = document.createElement("div");
  row.className = "msg" + (mine ? " mine" : "") + (grouped ? " grouped" : "");
  row.dataset.id = m.id;
  row.dataset.sender = m.senderId;
  row.dataset.ts = m.createdAt;
  if (!m.deleted) {
    row.draggable = true;
    row.classList.add("draggable");
    row.title = "Drag to save on this computer";
    row.addEventListener("dragstart", (e) => startExportDrag(e, m));
  }

  const meta = `<div class="passage-meta"><span>${fmtTime(m.createdAt)}</span><span class="who">${mine ? "You" : escapeHtml(m.senderName)}</span></div>`;
  const body = m.kind === "file" ? (m.deleted ? goneCard(m) : fileCard(m)) : `<div class="text-card"><div class="bubble">${linkify(m.text || "")}</div><div class="message-actions">${copyActionHtml(m)}${pinActionHtml(m)}</div></div>`;

  row.innerHTML = `${meta}<div class="passage-spine" aria-hidden="true"><span></span></div><div class="bubble-col">${body}</div>`;
  return row;
}
function goneCard(m) {
  return `<div class="card gone"><div class="card-row">
    <div class="file-ic">${icon("i-file")}</div>
    <div class="file-info"><div class="file-name">${escapeHtml(m.filename)}</div><div class="tag-removed">removed</div></div>
  </div></div>`;
}
function fileCard(m) {
  if (isThumbable(m.filename)) {
    return `<div class="card has-thumb">
      <div class="thumb-wrap" data-img="${withAuth(`/api/download/${m.id}`)}" data-name="${escapeHtml(m.filename)}">
        <img loading="lazy" src="${withAuth(`/api/download/${m.id}`)}" alt="${escapeHtml(m.filename)}" />
        <div class="thumb-badge">${icon("i-image", "ico ico-sm")}<span>${escapeHtml(m.filename)} · ${fmtBytes(m.size)}</span></div>
      </div>
      <div class="card-actions">${actionsHtml(m)}</div>
    </div>`;
  }
  return `<div class="card">
    <div class="card-row">
      <div class="file-ic">${icon(fileIconId(m.filename))}</div>
      <div class="file-info"><div class="file-name">${escapeHtml(m.filename)}</div><div class="file-size">${fmtBytes(m.size)}</div></div>
    </div>
    <div class="card-actions">${actionsHtml(m)}</div>
  </div>`;
}

// ---- day separators ----
function daySep(ts) {
  const el = document.createElement("div");
  el.className = "day-sep";
  el.dataset.daykey = dateKey(ts);
  el.textContent = dayLabel(ts);
  return el;
}
function newSep() {
  const el = document.createElement("div");
  el.className = "new-sep";
  el.textContent = "New since last visit";
  return el;
}
function lastMsgInfo() {
  const rows = thread.querySelectorAll(".msg");
  const last = rows[rows.length - 1];
  return last ? { senderId: last.dataset.sender, createdAt: Number(last.dataset.ts), deleted: false } : null;
}
function lastDayKey() {
  const seps = thread.querySelectorAll(".day-sep");
  return seps.length ? seps[seps.length - 1].dataset.daykey : null;
}
function visibleMessages() {
  if (!filterTerm) return cachedMessages;
  const t = filterTerm.toLowerCase();
  return cachedMessages.filter((m) =>
    (m.text || "").toLowerCase().includes(t) ||
    (m.filename || "").toLowerCase().includes(t));
}
function addMessage(m, fromSocket = false) {
  if (fromSocket) {
    for (const map of pendingWsByLoad.values()) {
      map.set(m.id, m);
    }
  }
  resolveSentMessage(m.id);
  const i = cachedMessages.findIndex((x) => x.id === m.id);
  if (i >= 0) cachedMessages[i] = m; else cachedMessages.push(m);

  if (filterTerm) {
    const t = filterTerm.toLowerCase();
    const matches = (m.text || "").toLowerCase().includes(t) || (m.filename || "").toLowerCase().includes(t);
    if (!matches) {
      renderUnread();
      return;
    }
  }

  const emptyEl = thread.querySelector(".empty");
  if (emptyEl) emptyEl.remove();

  const visible = document.visibilityState === "visible";
  const existing = thread.querySelector(`.msg[data-id="${m.id}"]`);
  if (existing) { existing.replaceWith(buildNode(m, null)); }
  else {
    const stick = visible && atBottom();
    if (lastDayKey() !== dateKey(m.createdAt)) thread.appendChild(daySep(m.createdAt));
    if (!filterTerm && !stick && m.id > lastReadId && !thread.querySelector(".new-sep")) {
      thread.appendChild(newSep());
    }
    thread.appendChild(buildNode(m, lastMsgInfo()));
    if (stick) scrollDown();
  }
  if (!filterTerm) {
    if (visible && atBottom()) markReadAtBottom();
    else renderUnread();
  } else {
    renderUnread();
  }
}
function renderEmpty(text = "Nothing here yet", subtext = "Send a message or file.") {
  thread.innerHTML = `<div class="empty">
    <div class="ring">${icon("i-logo")}</div>
    <h2>${escapeHtml(text)}</h2>
    ${subtext ? `<p>${escapeHtml(subtext)}</p>` : ""}
  </div>`;
}
function renderThread(list) {
  thread.innerHTML = "";
  if (!list.length) {
    if (filterTerm) renderEmpty("No matches.", "");
    else renderEmpty();
    return;
  }
  let prev = null, curDay = null, insertedNew = false;
  for (const m of list) {
    const dk = dateKey(m.createdAt);
    if (dk !== curDay) { thread.appendChild(daySep(m.createdAt)); curDay = dk; prev = null; }
    if (!filterTerm && !insertedNew && m.id > lastReadId) { thread.appendChild(newSep()); insertedNew = true; }
    thread.appendChild(buildNode(m, prev));
    prev = m;
  }
  renderUnread();
}
function historyStale() { return historyAppliedSeq < historyLoadSeq; }
function pinsStale() { return pinsAppliedSeq < pinsLoadSeq; }
function scheduleSyncRetry(err) {
  if (syncRetryTimer || (err && err.message === "pairing required")) return;
  const delay = Math.min(30000, 2000 * Math.pow(2, syncRetries++));
  syncRetryTimer = setTimeout(() => {
    syncRetryTimer = null;
    // Without a visible page and an open socket, the next connect syncs instead.
    if (document.visibilityState !== "visible") return;
    if (!currentWs || currentWs.readyState !== WebSocket.OPEN) return;
    if (historyStale()) loadHistory().catch(() => {});
    if (pinsStale()) loadPins().catch(() => {});
  }, delay);
}
async function loadHistory() {
  const seq = ++historyLoadSeq;
  const arrived = new Map();
  pendingWsByLoad.set(seq, arrived);
  let msgs;
  try {
    msgs = await apiJson("/api/messages");
  } catch (err) {
    scheduleSyncRetry(err);
    throw err;
  } finally {
    pendingWsByLoad.delete(seq);
  }
  if (seq < historyAppliedSeq) return;
  historyAppliedSeq = seq;
  if (!historyStale()) syncRetries = 0;
  if (arrived.size) {
    const byId = new Map(msgs.map((m) => [m.id, m]));
    for (const [id, m] of arrived) {
      if (!byId.has(id)) byId.set(id, m);
    }
    msgs = [...byId.values()].sort((a, b) => a.id - b.id);
  }
  if (pinsLoaded) {
    const pinnedById = new Map(pinnedItems.map((m) => [m.id, m.pinnedAt]));
    for (const m of msgs) m.pinnedAt = pinnedById.get(m.id) || null;
  }
  // Links carry the token and day labels depend on today, so either forces a redraw.
  const renderKey = `${authToken}|${dateKey(Date.now())}`;
  if (hasLoadedHistory && renderKey === historyRenderKey &&
      JSON.stringify(msgs) === JSON.stringify(cachedMessages)) {
    markReadAtBottom();
    return;
  }
  historyRenderKey = renderKey;
  const firstLoad = !hasLoadedHistory;
  const wasAtBottom = firstLoad || atBottom();
  const anchor = firstLoad || wasAtBottom ? null : captureScrollAnchor();
  cachedMessages = msgs;
  for (const m of cachedMessages) resolveSentMessage(m.id);
  const latest = latestMessageId();
  if (lastReadId > latest) { lastReadId = 0; localStorage.setItem(READ_KEY, "0"); }
  if (!lastReadId && latest) { lastReadId = latest; localStorage.setItem(READ_KEY, String(latest)); }
  renderThread(visibleMessages());
  hasLoadedHistory = true;
  if (!filterTerm) {
    if (firstLoad || wasAtBottom) {
      scrollToNewOrBottom(false);
      markReadAtBottom();
    } else {
      restoreScrollAnchor(anchor);
    }
  } else {
    restoreScrollAnchor(anchor);
  }
}
async function loadPins() {
  const seq = ++pinsLoadSeq;
  let pins;
  try {
    pins = await apiJson("/api/pins");
  } catch (err) {
    if (pinsStale()) scheduleSyncRetry(err);
    throw err;
  }
  if (seq <= pinsAppliedSeq) return;
  const newest = pinsLoadSeq;
  applyPins(pins);
  // An older response does not settle a newer request.
  if (seq < newest) pinsAppliedSeq = seq;
}

// ---- sending ----
async function sendText() {
  if (sendInFlight) return;
  const rawSent = input.value;
  const text = rawSent.trim();
  if (!text) return;

  sendInFlight = true;
  sentPrefix = rawSent;
  clearComposerError();
  updateSendState();
  try {
    const res = await apiFetch("/api/messages", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, senderId: device.id, senderName: device.name }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    let data = null;
    try { data = await res.json(); } catch {}
    // Remove only what was sent. If the sent part was edited, the whole text is a new draft.
    if (sentPrefix !== null) input.value = input.value.slice(sentPrefix.length);
    saveDraftNow();
    autoGrow();
    if (data && data.id != null) watchSentMessage(data.id);
  } catch (err) {
    showComposerError(err && err.message === "pairing required"
      ? "Pairing required. Scan QR on laptop."
      : "Could not send message. Try again.");
  } finally {
    sendInFlight = false;
    sentPrefix = null;
    updateSendState();
  }
}
async function uploadFiles(files) {
  if (!files.length) return;
  if (files.length > 50) {
    if (!window.confirm(`Send ${files.length} files?`)) return;
  }
  enqueueFiles(files);
}
function revokeUploadPreview(entry) {
  if (entry && entry.previewUrl) {
    URL.revokeObjectURL(entry.previewUrl);
    entry.previewUrl = "";
  }
}
function syncUploadPreviews() {
  const keep = new Set();
  const active = uploadQueue.find((entry) => entry.status === "uploading");
  if (active) keep.add(active);
  let waitingCount = 0;
  for (const entry of uploadQueue) {
    if (entry.status === "waiting" && waitingCount < 2) {
      keep.add(entry);
      waitingCount++;
    }
  }
  for (const entry of uploadQueue) {
    if (keep.has(entry)) {
      if (!entry.previewUrl && isThumbable(entry.file.name)) {
        entry.previewUrl = URL.createObjectURL(entry.file);
      }
    } else {
      revokeUploadPreview(entry);
    }
  }
}
function updateUploadProgress(entry) {
  const row = $("#uploadQueue").querySelector(`.upload-row[data-id="${entry.id}"]`);
  if (!row) return;
  const bar = row.querySelector(".upload-progress span");
  if (bar) bar.style.setProperty("--progress", String(entry.progress / 100));
  const pct = row.querySelector(".upload-percent");
  if (pct) pct.textContent = `${entry.progress}%`;
}
function renderUploadQueue() {
  syncUploadPreviews();
  const box = $("#uploadQueue");
  box.classList.toggle("hidden", uploadQueue.length === 0);
  box.innerHTML = uploadQueue.map((entry) => {
    const progress = entry.status === "uploading" ? `<div class="upload-progress"><span style="--progress:${entry.progress / 100}"></span></div><span class="upload-percent">${entry.progress}%</span>` : "";
    const action = entry.status === "failed" ? `<button class="act queue-retry" data-id="${entry.id}">Retry</button>` : `<button class="act queue-remove" data-id="${entry.id}">${entry.status === "uploading" ? "Cancel" : "Remove"}</button>`;
    const status = entry.status === "failed" ? `<span class="upload-error">${escapeHtml(entry.error || "Upload failed")}</span>` : `<span class="upload-status">${entry.status === "waiting" ? "Waiting" : "Sending"}</span>`;
    const visual = entry.previewUrl
      ? `<img class="transfer-preview" src="${entry.previewUrl}" alt="" />`
      : `<span class="transfer-glyph">${icon(fileIconId(entry.file.name))}</span>`;
    return `<div class="upload-row ${entry.status === "uploading" ? "active" : ""}" data-id="${entry.id}">
      ${visual}
      <div class="transfer-copy"><strong class="upload-name">${escapeHtml(entry.file.name)}</strong>${status}${progress}</div>
      ${action}
    </div>`;
  }).join("");
}
function enqueueFiles(files) {
  for (const file of files) uploadQueue.push({
    id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    file,
    previewUrl: "",
    status: "waiting", progress: 0, error: "", xhr: null,
  });
  if (uploadRunning) renderUploadQueue();
  else processUploadQueue();
}
function processUploadQueue() {
  if (uploadRunning) return;
  const entry = uploadQueue.find((item) => item.status === "waiting");
  if (!entry) return;
  uploadRunning = true;
  activeUploadEntry = entry;
  entry.status = "uploading";
  renderUploadQueue();
  const q = new URLSearchParams({ name: entry.file.name, senderId: device.id, senderName: device.name });
  const token = readAuthToken();
  if (token) q.set("token", token);
  const xhr = entry.xhr = new XMLHttpRequest();
  xhr.open("POST", `/api/upload?${q}`);
  if (token) xhr.setRequestHeader("X-Ferry-Token", token);
  xhr.upload.onprogress = (event) => {
    if (!event.lengthComputable) return;
    entry.progress = Math.round((event.loaded / event.total) * 100);
    updateUploadProgress(entry);
  };
  let settled = false;
  const finish = (failed = "") => {
    if (settled) return;
    settled = true;
    if (activeUploadEntry === entry) {
      uploadRunning = false;
      activeUploadEntry = null;
    }
    entry.xhr = null;
    if (!uploadQueue.includes(entry)) {
      revokeUploadPreview(entry);
      processUploadQueue();
      return;
    }
    if (failed) {
      entry.status = "failed";
      entry.error = failed;
      revokeUploadPreview(entry);
    } else {
      revokeUploadPreview(entry);
      uploadQueue = uploadQueue.filter((item) => item !== entry);
    }
    renderUploadQueue();
    processUploadQueue();
  };
  xhr.onload = () => {
    if (xhr.status === 401) {
      showAuthRequired();
      finish("Pairing required");
      return;
    }
    if (xhr.status >= 200 && xhr.status < 300) {
      clearAuthRequired();
      try {
        const data = JSON.parse(xhr.responseText || "{}");
        if (data && data.id != null) watchSentMessage(data.id);
      } catch {}
      finish("");
    } else {
      finish(`Upload failed (${xhr.status})`);
    }
  };
  xhr.onerror = () => finish("Network error");
  xhr.onabort = () => finish("Cancelled");
  xhr.send(entry.file);
}
function removeQueuedUpload(id) {
  const entry = uploadQueue.find((item) => item.id === id);
  if (!entry) return;
  const wasUploading = entry.status === "uploading";
  const xhr = entry.xhr;
  uploadQueue = uploadQueue.filter((item) => item !== entry);
  revokeUploadPreview(entry);
  if (wasUploading) {
    if (activeUploadEntry === entry) {
      uploadRunning = false;
      activeUploadEntry = null;
    }
    entry.xhr = null;
    if (xhr) xhr.abort();
  }
  renderUploadQueue();
  processUploadQueue();
}
function retryQueuedUpload(id) {
  const entry = uploadQueue.find((item) => item.id === id);
  if (!entry || entry.status !== "failed") return;
  entry.status = "waiting"; entry.progress = 0; entry.error = "";
  uploadQueue = [entry, ...uploadQueue.filter((item) => item !== entry)];
  renderUploadQueue();
  processUploadQueue();
}

// ---- storage / settings ----
async function refreshStorage(stats) {
  const s = stats || (await apiJson("/api/storage"));
  lastStorage = s;
  $("#storageUsed").textContent = fmtBytes(s.fileBytes);
  $("#storageLimit").textContent = `of ${fmtBytes(s.limitBytes)}`;
  $("#storageStats").innerHTML = `
    <div class="row"><span>Files</span><span class="v">${s.fileCount}</span></div>
    <div class="row"><span>Messages</span><span class="v">${s.messageCount}</span></div>`;
  const pct = Math.min(100, Math.round((s.fileBytes / s.limitBytes) * 100));
  const fill = $("#meterFill");
  fill.style.setProperty("--progress", String(pct / 100));
  fill.classList.toggle("warn", s.overLimit);

  storageWarningText = s.overLimit
    ? `${fmtBytes(s.fileBytes)} of ${fmtBytes(s.limitBytes)} used. Clean up in Settings.`
    : "";
  renderReminder();
}

// cleanup smart control
let cleanupDays = null;
let cleanupArmed = false;
let cleanupArmTimer = null;
function computeImpact(days) {
  const cutoff = Date.now() - days * 86400000;
  let n = 0, bytes = 0;
  for (const m of cachedMessages) {
    if (m.kind === "file" && !m.deleted && m.createdAt < cutoff) { n++; bytes += m.size || 0; }
  }
  return { n, bytes };
}
function disarmCleanup() {
  cleanupArmed = false;
  clearTimeout(cleanupArmTimer);
  $("#cleanupRun").classList.remove("armed");
}
function updateImpact() {
  disarmCleanup();
  const run = $("#cleanupRun");
  const impact = $("#cleanupImpact");
  const label = $("#cleanupRunLabel");
  if (!cleanupDays || cleanupDays < 1) {
    impact.textContent = "Choose an age.";
    run.disabled = true; label.textContent = "Delete files";
    return;
  }
  const { n, bytes } = computeImpact(cleanupDays);
  if (n === 0) {
    impact.innerHTML = `Nothing older than <b>${cleanupDays} days</b>.`;
    run.disabled = true; label.textContent = "Delete files";
  } else {
    impact.innerHTML = `<b>${n} file${n > 1 ? "s" : ""}</b> · <b>${fmtBytes(bytes)}</b>`;
    run.disabled = false; label.textContent = `Delete ${n} file${n > 1 ? "s" : ""}`;
  }
}
function wireCleanup() {
  $("#cleanupSeg").querySelectorAll("button").forEach((b) =>
    b.addEventListener("click", () => {
      $("#cleanupSeg").querySelectorAll("button").forEach((x) => x.classList.remove("on"));
      b.classList.add("on");
      const custom = $("#cleanupCustom");
      if (b.dataset.days === "custom") {
        custom.classList.remove("hidden"); custom.focus();
        cleanupDays = Number(custom.value) || null;
      } else {
        custom.classList.add("hidden");
        cleanupDays = Number(b.dataset.days);
      }
      updateImpact();
    })
  );
  $("#cleanupCustom").addEventListener("input", (e) => { cleanupDays = Number(e.target.value) || null; updateImpact(); });

  $("#cleanupRun").addEventListener("click", async () => {
    const run = $("#cleanupRun");
    if (run.disabled || !cleanupDays) return;
    if (!cleanupArmed) {
      cleanupArmed = true;
      run.classList.add("armed");
      $("#cleanupRunLabel").textContent = "Confirm delete";
      cleanupArmTimer = setTimeout(() => { cleanupArmed = false; run.classList.remove("armed"); updateImpact(); }, 3000);
      return;
    }
    disarmCleanup();
    const r = await (await apiFetch("/api/cleanup", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ days: cleanupDays }),
    })).json();
    $("#cleanupImpact").innerHTML = `${icon("i-check", "ico ico-sm")} Deleted ${r.removed} · ${fmtBytes(r.freedBytes)} freed`;
    run.disabled = true;
    await loadHistory();
    refreshStorage();
  });
}

// drawer open/close
function openSettings() {
  $("#deviceNameInput").value = device.name;
  refreshStorage();
  refreshAuthStatus();
  // reset cleanup
  cleanupDays = null;
  $("#cleanupSeg").querySelectorAll("button").forEach((x) => x.classList.remove("on"));
  $("#cleanupCustom").classList.add("hidden"); $("#cleanupCustom").value = "";
  updateImpact();
  $("#settingsDrawer").classList.remove("hidden");
  $("#settingsBackdrop").classList.remove("hidden");
  setTimeout(() => $("#settingsDrawer").classList.add("open"), 20);
}
function closeSettings() {
  $("#settingsDrawer").classList.remove("open");
  $("#settingsBackdrop").classList.add("hidden");
  setTimeout(() => $("#settingsDrawer").classList.add("hidden"), 220);
}

// ---- connect (QR) modal ----
let connectFullUrl = "";
function renderQR(url) {
  const box = $("#qrBox");
  try {
    if (typeof window.qrcode !== "function") throw new Error("qr lib missing");
    const qr = window.qrcode(0, "M");
    qr.addData(url); qr.make();
    box.classList.remove("error");
    box.innerHTML = qr.createSvgTag({ cellSize: 6, margin: 0, scalable: true });
  } catch {
    box.classList.add("error");
    box.textContent = "Could not draw the code. Use the link below.";
  }
}
function copyText(text, btn) {
  const done = () => { if (btn) { btn.classList.add("done"); setTimeout(() => btn.classList.remove("done"), 1400); } };
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done).catch(() => fallbackCopy(text, done));
  else fallbackCopy(text, done);
}
function execCopyFallback(text) {
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.readOnly = true;
  ta.style.position = "fixed";
  ta.style.opacity = "0";
  document.body.appendChild(ta);
  ta.select();
  let copied = false;
  try { copied = document.execCommand("copy") === true; } catch {}
  ta.remove();
  return copied;
}
function fallbackCopy(text, done) {
  if (execCopyFallback(text) && done) done();
}
function copyMessage(text, button) {
  const label = button.querySelector("span");
  const show = (value) => {
    label.textContent = value;
    setTimeout(() => { label.textContent = "Copy"; }, 1400);
  };
  const fallback = () => show(execCopyFallback(text) ? "Copied" : "Copy failed");
  if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(() => show("Copied")).catch(fallback);
  else fallback();
}
async function openConnect() {
  $("#connectModal").classList.remove("hidden");
  let primary, alt = [];
  try {
    const info = await apiJson("/api/info");
    lastInfo = info;
    primary = info.primary;
    alt = (info.urls || []).filter((u) => u !== primary);
  } catch {}
  if (!primary) primary = `${location.protocol}//${location.host}`;
  connectFullUrl = primary;
  $("#connectUrl").textContent = new URL(primary, location.href).host;
  renderQR(primary);
  $("#connectAlt").innerHTML = alt.length
    ? `<b>Also:</b> ${alt.map((u) => `<code>${new URL(u, location.href).host}</code>`).join(" · ")}` : "";
}

async function refreshAuthStatus() {
  const status = $("#authStatus");
  try {
    const info = await apiJson("/api/info");
    lastInfo = info;
    const paired = info && info.auth ? !!info.auth.paired : !!(authToken || isLocalhost);
    if (paired) clearAuthRequired();
    status.textContent = paired ? "Paired" : "Not paired";
    status.classList.toggle("ok", paired);
  } catch {
    status.textContent = "Scan the laptop QR.";
    status.classList.remove("ok");
  }
}

async function copyPairLink(btn) {
  let link = lastInfo && lastInfo.primary;
  if (!link) {
    const info = await apiJson("/api/info");
    lastInfo = info;
    link = info.primary;
  }
  if (link) copyText(link, btn);
}

let rotateArmed = false;
let rotateTimer = null;
function disarmRotate() {
  rotateArmed = false;
  clearTimeout(rotateTimer);
  $("#rotateToken").textContent = "Rotate token";
}

async function rotateSharedToken() {
  const btn = $("#rotateToken");
  if (!rotateArmed) {
    rotateArmed = true;
    btn.textContent = "Confirm rotate";
    rotateTimer = setTimeout(disarmRotate, 3500);
    return;
  }
  disarmRotate();
  rotatingAuth = true;
  let rotated = false;
  try {
    const data = await apiJson("/api/auth/rotate", { method: "POST" });
    if (data && data.info && data.info.primary) {
      const newUrl = new URL(data.info.primary);
      authToken = newUrl.searchParams.get("token") || authToken;
      if (authToken) localStorage.setItem(AUTH_KEY, authToken);
      lastInfo = data.info;
    }
    rotated = true;
    clearAuthRequired();
    $("#authImpact").textContent = "Rotated. Scan the new QR.";
    refreshAuthStatus();
    rotatingAuth = false;
    reconnectWS();
  } finally {
    rotatingAuth = false;
    if (!rotated && !currentWs && document.visibilityState === "visible") {
      connectWS();
    }
  }
}

// ---- theme (light / dark / system) ----
const THEME_KEY = "ferry_theme";
let themePref = localStorage.getItem(THEME_KEY) || "system";
const themeMql = window.matchMedia("(prefers-color-scheme: light)");
function resolvedTheme() { return themePref === "system" ? (themeMql.matches ? "light" : "dark") : themePref; }
function applyTheme() {
  const t = resolvedTheme();
  document.documentElement.dataset.theme = t;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", t === "light" ? "#F4F3EF" : "#111614");
  document.querySelectorAll("#themeSeg button").forEach((b) => b.classList.toggle("on", b.dataset.theme === themePref));
}
themeMql.addEventListener("change", () => { if (themePref === "system") applyTheme(); });
document.querySelectorAll("#themeSeg button").forEach((b) =>
  b.addEventListener("click", () => {
    themePref = b.dataset.theme;
    localStorage.setItem(THEME_KEY, themePref);
    applyTheme();
  })
);

// ---- websocket ----
function setConn(on) {
  $("#connDot").classList.toggle("on", on);
  $("#deviceLabel").textContent = on
    ? (isLocalhost ? "Ready" : "Connected")
    : "Reconnecting...";
}
function renderPresence(list) {
  const others = (list || []).filter((d) => d.id !== device.id);
  const dot = $("#presenceDot");
  dot.textContent = others.length === 1 ? `● ${others[0].name}` :
    others.length > 1 ? `● ${others.length} attached` : "";
}

function reconnectDelay() {
  const base = authToken ? 1000 : 5000;
  const cap = 30000;
  const ceiling = Math.min(cap, base * Math.pow(2, reconnectAttempts));
  return Math.random() * ceiling;   // full jitter
}

function clearReconnectTimer() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function ensureConnected(forceSync = false) {
  if (document.visibilityState !== "visible") return;
  const awayMs = hiddenSince ? Date.now() - hiddenSince : 0;
  hiddenSince = 0;

  const state = currentWs ? currentWs.readyState : WebSocket.CLOSED;
  if (state === WebSocket.OPEN) {
    if (forceSync || awayMs > 5000 || historyStale() || pinsStale()) {
      loadHistory().catch(() => {});
      loadPins().catch(() => {});
    } else {
      markReadAtBottom();
    }
    return;
  }
  if (state === WebSocket.CONNECTING) return;

  setConn(false);
  clearReconnectTimer();
  connectWS();
}

function reconnectWS() {
  clearReconnectTimer();
  const prev = currentWs;
  currentWs = null;
  if (prev) {
    try { prev.close(); } catch {}
  }
  reconnectAttempts = 0;
  setConn(false);
  if (document.visibilityState === "visible") {
    connectWS();
  }
}

async function checkPairing() {
  try {
    const token = readAuthToken();
    const info = await apiJson("/api/info");
    if (token !== readAuthToken() || currentWs?.readyState === WebSocket.OPEN) return;
    if (!info.auth) return;
    if (info.auth.paired) clearAuthRequired();
    else showAuthRequired();
  } catch {}
}

function connectWS() {
  clearReconnectTimer();
  // During rotation the old token is about to die; rotateSharedToken reconnects.
  if (rotatingAuth || document.visibilityState === "hidden") return;
  if (currentWs && (currentWs.readyState === WebSocket.CONNECTING || currentWs.readyState === WebSocket.OPEN)) {
    return;
  }

  readAuthToken();
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const qs = authQuery();
  const params = new URLSearchParams(qs);
  params.set("senderId", device.id);
  params.set("senderName", device.name);
  const ws = new WebSocket(`${proto}://${location.host}/ws?${params}`);
  currentWs = ws;
  let opened = false;
  ws.onopen = () => {
    opened = true;
    if (ws !== currentWs) return;
    reconnectAttempts = 0;
    setConn(true);
    // Broadcasts sent before this socket opened are lost, including between
    // the first page load's request and this moment. Always catch up.
    loadHistory().catch(() => {});
    loadPins().catch(() => {});
  };
  ws.onmessage = (ev) => {
    if (ws !== currentWs) return;
    if (typeof ev.data !== "string" || !ev.data) return;
    let data;
    try { data = JSON.parse(ev.data); } catch { return; }
    if (data.type === "message") addMessage(data.message, true);
    else if (data.type === "pins") applyPins(data.pins);
    else if (data.type === "storage") refreshStorage(data.storage);
    else if (data.type === "cleanup") loadHistory().catch(() => {});
    else if (data.type === "presence") renderPresence(data.presence || []);
    else if (data.type === "auth") {
      // The laptop's own page needs no token, so a rotation does not affect it.
      if (!rotatingAuth && !isLocalhost) showAuthRequired();
    }
  };
  ws.onclose = () => {
    if (ws !== currentWs) return;
    currentWs = null;
    setConn(false);
    if (rotatingAuth) return;
    // A refused token looks the same as an unreachable laptop, so ask which it is.
    if (!opened) checkPairing();
    reconnectAttempts++;
    if (document.visibilityState === "visible") {
      reconnectTimer = setTimeout(connectWS, reconnectDelay());
    }
  };
}

// ---- input UX ----
function updateSendState() {
  const canSend = !sendInFlight && !!input.value.trim();
  sendBtn.disabled = !canSend;
  sendBtn.setAttribute("aria-disabled", String(!canSend));
}
function autoGrow() {
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 120) + "px";
  updateSendState();
}
input.addEventListener("beforeinput", () => {
  if (sentPrefix !== null && input.selectionStart < sentPrefix.length) sentPrefix = null;
});
input.addEventListener("input", () => {
  if (sentPrefix !== null && !input.value.startsWith(sentPrefix)) sentPrefix = null;
  clearComposerError();
  autoGrow();
  saveDraftSoon();
});
input.addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
  // Phone keyboards can emit Enter when confirming a paste. Keep the pasted text editable;
  // the visible Send button remains the deliberate send action on touch devices.
  if (window.matchMedia("(pointer: coarse)").matches) return;
  e.preventDefault();
  sendText();
});
sendBtn.addEventListener("click", sendText);

// ---- attach menu ----
const attachBtn = $("#attachBtn");
const attachMenu = $("#attachMenu");
const attachItems = [["#fileBtn", fileInput], ["#photoBtn", photoInput], ["#folderBtn", folderInput]]
  .map(([id, picker]) => ({ button: $(id), picker }));

function attachMenuOpen() { return !attachMenu.classList.contains("hidden"); }
function openAttachMenu() {
  attachMenu.classList.remove("hidden");
  attachBtn.setAttribute("aria-expanded", "true");
  attachItems[0].button.focus();
}
function closeAttachMenu() {
  if (!attachMenuOpen()) return;
  // Hiding a focused item drops focus, so hand it to the + button first.
  // Focus the user already moved to another control stays there.
  const focused = document.activeElement;
  if (!focused || focused === document.body || attachMenu.contains(focused)) attachBtn.focus();
  attachMenu.classList.add("hidden");
  attachBtn.setAttribute("aria-expanded", "false");
}

attachBtn.addEventListener("click", () => {
  if (attachMenuOpen()) closeAttachMenu();
  else openAttachMenu();
});
for (const { button, picker } of attachItems) {
  button.addEventListener("click", () => {
    closeAttachMenu();
    // Browsers only open a picker straight from the tap, so nothing may be awaited here.
    picker.click();
  });
}
attachMenu.addEventListener("keydown", (e) => {
  // Tab continues from the + button, which takes focus as the menu closes.
  if (e.key === "Tab") { closeAttachMenu(); return; }
  const at = attachItems.findIndex(({ button }) => button === document.activeElement);
  const last = attachItems.length - 1;
  const next = { ArrowDown: at === last ? 0 : at + 1, ArrowUp: at <= 0 ? last : at - 1, Home: 0, End: last }[e.key];
  if (next === undefined) return;
  e.preventDefault();
  attachItems[next].button.focus();
});
// Capture, so controls that stop propagation still count as an outside tap.
document.addEventListener("click", (e) => {
  if (!e.target.closest("#attachMenu, #attachBtn")) closeAttachMenu();
}, true);

photoInput?.addEventListener("change", () => {
  if (photoInput.files.length) uploadFiles([...photoInput.files]);
  photoInput.value = "";
});
folderInput?.addEventListener("change", () => {
  // A directory pick sweeps up dotfiles nobody chose one by one. Picking or
  // dropping one directly is deliberate, so only the folder path skips them.
  const picked = [...folderInput.files].filter((f) => !f.name.startsWith("."));
  if (picked.length) uploadFiles(picked);
  folderInput.value = "";
});
fileInput.addEventListener("change", () => {
  if (fileInput.files.length) uploadFiles([...fileInput.files]);
  fileInput.value = "";
});
scrollArea.addEventListener("scroll", markReadAtBottom);
$("#unreadCount").addEventListener("click", () => {
  scrollToNewOrBottom(true);
  if (atBottom()) markReadAtBottom();
});
$("#uploadQueue").addEventListener("click", (e) => {
  const retry = e.target.closest(".queue-retry");
  const remove = e.target.closest(".queue-remove");
  if (retry) retryQueuedUpload(retry.dataset.id);
  else if (remove) removeQueuedUpload(remove.dataset.id);
});

// device rename (from settings)
function commitDeviceName() {
  const v = $("#deviceNameInput").value.trim().slice(0, 40);
  if (v && v !== device.name) {
    device.name = v;
    saveDevice();
    reconnectWS();
  }
}
$("#deviceNameInput").addEventListener("change", commitDeviceName);
$("#deviceNameInput").addEventListener("keydown", (e) => { if (e.key === "Enter") { commitDeviceName(); e.target.blur(); } });

async function openOnLaptop(button) {
  if (button.disabled) return;
  const label = button.querySelector("span");
  const defaultLabel = isLocalhost ? "Open" : "Open on laptop";
  const show = (text, cls) => {
    clearTimeout(button._feedbackTimer);
    button.classList.remove("done", "err");
    if (cls) button.classList.add(cls);
    if (label) label.textContent = text;
    button._feedbackTimer = setTimeout(() => {
      button.classList.remove("done", "err");
      if (label) label.textContent = defaultLabel;
    }, 2000);
  };
  button.disabled = true;
  if (label) label.textContent = "Opening...";
  try {
    const res = await apiFetch(`/api/open/${button.dataset.id}`, { method: "POST" });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    show(isLocalhost ? "Opened" : "Opened on laptop", "done");
  } catch (err) {
    show(err && err.message === "pairing required" ? "Pair required" : "Open failed", "err");
  } finally {
    button.disabled = false;
  }
}

// thread click delegation (OS actions + lightbox)
thread.addEventListener("click", (e) => {
  const open = e.target.closest(".btn-open");
  const reveal = e.target.closest(".btn-reveal");
  const thumb = e.target.closest(".thumb-wrap");
  const pin = e.target.closest(".btn-pin");
  const copy = e.target.closest(".btn-copy");
  if (open) { e.preventDefault(); openOnLaptop(open); }
  else if (reveal) { e.preventDefault(); apiFetch(`/api/reveal/${reveal.dataset.id}`, { method: "POST" }).catch(() => {}); }
  else if (copy) { e.preventDefault(); const message = cachedMessages.find((m) => m.id === Number(copy.dataset.id)); if (message) copyMessage(message.text || "", copy); }
  else if (pin) { e.preventDefault(); setPinned(pin.dataset.id, pin.dataset.pinned !== "true").catch(() => {}); }
  else if (thumb) { openLightbox(thumb.dataset.img, thumb.dataset.name); }
});
$("#pinnedStrip").addEventListener("click", (e) => {
  const toggle = e.target.closest(".pinned-toggle");
  const pin = e.target.closest(".btn-pin");
  const jump = e.target.closest(".pinned-jump");
  if (toggle) { pinsExpanded = !pinsExpanded; renderPins(); }
  else if (pin) {
    e.stopPropagation();
    setPinned(pin.dataset.id, false).catch(() => {});
  }
  else if (jump && jump.dataset.id) {
    const target = document.querySelector(`.msg[data-id="${jump.dataset.id}"]`);
    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }
});
function openLightbox(src, alt) {
  const lb = document.createElement("div");
  lb.id = "lightbox";
  const closeBtn = document.createElement("button");
  closeBtn.className = "lb-close";
  closeBtn.setAttribute("aria-label", "Close");
  closeBtn.innerHTML = icon("i-close");
  const img = document.createElement("img");
  img.src = src;
  img.alt = alt || "";
  lb.append(closeBtn, img);
  const esc = (e) => { if (e.key === "Escape") close(); };
  const close = () => {
    document.removeEventListener("keydown", esc);
    lb.remove();
  };
  lb.addEventListener("click", (e) => { if (e.target === lb || e.target.closest(".lb-close")) close(); });
  document.addEventListener("keydown", esc);
  document.body.appendChild(lb);
}

// drop files from the desktop into Ferry
const dropHint = $("#dropHint");
const isFileDrag = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
window.addEventListener("dragover", (e) => {
  if (!isFileDrag(e)) return;
  e.preventDefault();
  dropHint.classList.remove("hidden");
});
window.addEventListener("dragleave", (e) => { if (e.relatedTarget === null) dropHint.classList.add("hidden"); });
window.addEventListener("drop", (e) => {
  if (!isFileDrag(e)) return;
  e.preventDefault();
  dropHint.classList.add("hidden");
  if (e.dataTransfer.files.length) uploadFiles([...e.dataTransfer.files]);
});

// paste a screenshot or a copied file straight into the thread
function pastedFileName(file, index) {
  // Clipboard images all arrive named "image.png". Stamp them so a thread of
  // screenshots stays tellable apart after download.
  if (file.name && file.name !== "image.png") return file.name;
  const d = new Date();
  const p = (n, w = 2) => String(n).padStart(w, "0");
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  const suffix = index > 0 ? `-${index + 1}` : "";
  const dot = (file.name || "").lastIndexOf(".");
  const extension = dot > 0 ? file.name.slice(dot) : "." + (file.type.split("/")[1] || "png");
  return `pasted-${stamp}${suffix}${extension}`;
}
window.addEventListener("paste", (e) => {
  const data = e.clipboardData;
  if (!data) return;
  const files = [...(data.files || [])];
  // Apps like Excel put both text and a bitmap on the clipboard. Text wins —
  // intercepting it would break ordinary pasting into the composer.
  if (!files.length || data.getData("text/plain").trim()) return;
  e.preventDefault();
  uploadFiles(files.map((file, i) => new File([file], pastedFileName(file, i), {
    type: file.type,
    lastModified: file.lastModified,
  })));
});

// connect modal controls
$("#connectBtn").addEventListener("click", openConnect);
$("#closeConnect").addEventListener("click", () => $("#connectModal").classList.add("hidden"));
$("#connectModal").addEventListener("click", (e) => { if (e.target.id === "connectModal") e.currentTarget.classList.add("hidden"); });
$("#copyUrl").addEventListener("click", (e) => copyText(connectFullUrl, e.currentTarget));
$("#copyPairLink").addEventListener("click", (e) => copyPairLink(e.currentTarget).catch(() => showAuthRequired()));
$("#rotateToken").addEventListener("click", () => rotateSharedToken().catch(() => showAuthRequired()));

// filter controls
function openFilter() {
  const bar = $("#filterBar");
  const input = $("#filterInput");
  if (!bar || !input) return;
  if (bar.classList.contains("hidden")) {
    savedScrollTop = scrollArea.scrollTop;
    bar.classList.remove("hidden");
  }
  input.focus();
}

function closeFilter() {
  const bar = $("#filterBar");
  const input = $("#filterInput");
  if (!bar || !input) return;
  bar.classList.add("hidden");
  if (filterTerm || input.value) {
    input.value = "";
    filterTerm = "";
    isFiltering = false;
    renderThread(visibleMessages());
    scrollArea.scrollTop = savedScrollTop;
  }
}

function onFilterInput() {
  clearTimeout(filterDebounceTimer);
  filterDebounceTimer = setTimeout(() => {
    const input = $("#filterInput");
    const term = input ? input.value.trim() : "";
    if (!isFiltering && term) {
      savedScrollTop = scrollArea.scrollTop;
      isFiltering = true;
    }
    filterTerm = term;
    renderThread(visibleMessages());
    if (!filterTerm && isFiltering) {
      isFiltering = false;
      scrollArea.scrollTop = savedScrollTop;
    }
  }, 120);
}

$("#filterBtn")?.addEventListener("click", openFilter);
$("#closeFilter")?.addEventListener("click", closeFilter);
$("#filterInput")?.addEventListener("input", onFilterInput);
$("#filterInput")?.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    e.preventDefault();
    closeFilter();
  }
});

// settings controls
$("#settingsBtn").addEventListener("click", openSettings);
$("#closeSettings").addEventListener("click", closeSettings);
$("#settingsBackdrop").addEventListener("click", closeSettings);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    if (attachMenuOpen()) { closeAttachMenu(); return; }
    $("#connectModal").classList.add("hidden");
    if ($("#settingsDrawer").classList.contains("open")) closeSettings();
    if (!$("#filterBar").classList.contains("hidden")) closeFilter();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
    e.preventDefault();
    closeAttachMenu();
    openFilter();
  }
});
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") {
    hiddenSince = Date.now();
    clearReconnectTimer();
    saveDraftNow();
    return;
  }
  ensureConnected();
});
window.addEventListener("online", () => {
  if (document.visibilityState !== "visible") return;
  reconnectAttempts = 0;
  ensureConnected(true);
});
window.addEventListener("pagehide", saveDraftNow);
window.addEventListener("pageshow", () => ensureConnected());
wireCleanup();

// ---- boot ----
applyTheme();
$("#connectBtn").classList.toggle("hidden", !isLocalhost);
setConn(false);
const savedDraft = localStorage.getItem(DRAFT_KEY);
if (!input.value && savedDraft) { input.value = savedDraft; autoGrow(); }
updateSendState();
Promise.all([loadHistory(), loadPins()]).catch(() => {});
refreshStorage().catch(() => {});
connectWS();
