'use strict';
(() => {
  const VERSION = '0.17.0';
  const MAX_FILE_BYTES = 1024 * 1024 * 1024; // 1 GiB
  const DELETE_CHUNK = 1000;
  const HOST_TIMEOUT_MS = 30000;
  const WATCHDOG_MS = 1500;
  const ID_KEY = 'ferry_device';
  const LEGACY_ID_KEY = 'flowlite_device';
  const AUTH_KEY = 'ferry_token';
  const READ_KEY = 'ferry_last_read_message_id_v1';
  const DRAFT_KEY = 'ferry_draft_v1';
  const LEGACY_THEME_KEY = 'ferry_theme';
  const OTHER_NAME_KEY = 'ferry_other_name_v1';
  const LAPTOP_PAIRED_KEY = 'ferry_laptop_paired_v1';
  /* newest item when the code was replaced: older ones do not prove a phone is paired */
  const REPLACED_AT_KEY = 'ferry_code_replaced_at_id_v1';
  const DARK_BG = '#0a1c15';
  const LIGHT_BG = '#d5e4da';
  const THUMBABLE = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'bmp']);
  const VIDEO_EXT = new Set(['mp4', 'mov', 'mkv', 'webm', 'avi', 'm4v']);
  const STALE = Symbol('stale');
  const MAX_STILLS = 60; // pictures made from older videos, for one visit
  const STILL_WIDTH = 960;
  const STILL_TIMEOUT_MS = 15000;

  function fileExt(name) {
    const s = String(name || '');
    const i = s.lastIndexOf('.');
    return i > 0 ? s.slice(i + 1).toLowerCase() : '';
  }

  function isThumbable(name) {
    return THUMBABLE.has(fileExt(name));
  }

  function fileKind(name) {
    const e = fileExt(name);
    if (THUMBABLE.has(e)) return 'image';
    if (VIDEO_EXT.has(e)) return 'video';
    if (e === 'pdf') return 'pdf';
    return 'file';
  }

  function normName(name, side) {
    const n = String(name || '').trim();
    if (!n) return side === 'L' ? 'laptop' : 'phone';
    if (side === 'L' && n.toLowerCase() === 'laptop') return 'laptop';
    if (side === 'P' && n.toLowerCase() === 'phone') return 'phone';
    return n;
  }

  function daysAgo(ts, now = Date.now()) {
    const a = new Date(now);
    const b = new Date(ts);
    const da = new Date(a.getFullYear(), a.getMonth(), a.getDate());
    const db = new Date(b.getFullYear(), b.getMonth(), b.getDate());
    return Math.max(0, Math.round((da - db) / 86400000));
  }

  function fmtHour(ts) {
    const d = new Date(ts);
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }

  function parseIdBig(id) {
    const s = String(id ?? '');
    if (!/^\d+$/.test(s)) return null;
    try { return BigInt(s); } catch { return null; }
  }

  function compareId(a, b) {
    const ba = parseIdBig(a.id);
    const bb = parseIdBig(b.id);
    if (ba !== null && bb !== null) return ba < bb ? -1 : ba > bb ? 1 : 0;
    const sa = String(a.id);
    const sb = String(b.id);
    return sa < sb ? -1 : sa > sb ? 1 : 0;
  }

  function parseJson(text) {
    return JSON.parse(text, (key, value, ctx) => {
      if (key === 'id' && typeof value === 'number' && ctx?.source && /^\d+$/.test(ctx.source)) {
        return ctx.source;
      }
      return value;
    });
  }

  function extractTokenFromInput(input) {
    const raw = String(input || '').trim();
    if (!raw) return '';
    if (/^https?:\/\//i.test(raw) || raw.includes('?token=') || raw.includes('#')) {
      try {
        const u = new URL(/^https?:\/\//i.test(raw) ? raw : 'http://ferry.local/' + raw.replace(/^\/+/, ''));
        const q = u.searchParams.get('token');
        if (q && q.trim()) return q.trim();
        const h = u.hash.slice(1).trim();
        if (h) {
          try { return decodeURIComponent(h); } catch { return h; }
        }
      } catch {}
    }
    const bare = raw.replace(/^#/, '').trim();
    return /\s/.test(bare) ? '' : bare;
  }

  function rgbToHex(color, fallback) {
    if (typeof color === 'string') {
      const hex = /^#([0-9a-f]{6})$/i.exec(color.trim());
      if (hex) return '#' + hex[1].toLowerCase();
      const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(color.trim());
      if (m) {
        return '#' + [m[1], m[2], m[3]]
          .map(v => Math.max(0, Math.min(255, Number(v))).toString(16).padStart(2, '0'))
          .join('');
      }
    }
    return fallback;
  }

  function create() {
    const hostInfo = window.__ferryHost && window.chrome?.webview ? window.__ferryHost : null;
    const inHost = !!hostInfo;
    const isLoopback = ['localhost', '127.0.0.1', '[::1]'].includes(String(location.hostname || '').toLowerCase());
    const dev = inHost || isLoopback ? 'L' : 'P';
    const otherDev = dev === 'L' ? 'P' : 'L';

    const lsGet = k => { try { return localStorage.getItem(k); } catch { return null; } };
    const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch {} };
    const lsRemove = k => { try { localStorage.removeItem(k); } catch {} };

    // ---- theme seed / legacy migration (before Ferry.start) ----
    if (!Ferry.mem.get('theme')) {
      const seedTheme = hostInfo?.theme || lsGet(LEGACY_THEME_KEY);
      if (seedTheme === 'system' || seedTheme === 'light' || seedTheme === 'dark') {
        Ferry.mem.set('theme', seedTheme);
      }
    }

    // ---- legacy draft migration (before Ferry.start reads fy.draft.<dev>) ----
    const legacyDraft = lsGet(DRAFT_KEY);
    if (legacyDraft != null) {
      if (legacyDraft && !Ferry.mem.get('draft.' + dev)) {
        Ferry.mem.set('draft.' + dev, legacyDraft);
      }
      lsRemove(DRAFT_KEY);
    }

    // ---- device identity ----
    let device;
    if (inHost && hostInfo.device?.id) {
      device = {
        id: String(hostInfo.device.id),
        name: String(hostInfo.device.name || 'Laptop'),
      };
    } else {
      try {
        device = JSON.parse(lsGet(ID_KEY) || lsGet(LEGACY_ID_KEY) || 'null');
      } catch {
        device = null;
      }
      if (!device || !device.id) {
        device = {
          id: Math.random().toString(36).slice(2) + Date.now().toString(36),
          name: dev === 'P' ? 'Phone' : 'Laptop',
        };
      }
      lsSet(ID_KEY, JSON.stringify(device));
    }

    // ---- token extraction from URL (?token= or #<token>) ----
    let authToken = '';
    if (dev === 'P') {
      try {
        const u = new URL(location.href);
        const fromQuery = u.searchParams.get('token');
        const rawHash = u.hash ? u.hash.slice(1) : '';
        let fromHash = '';
        if (rawHash) {
          try { fromHash = decodeURIComponent(rawHash).trim(); } catch { fromHash = rawHash.trim(); }
        }
        const fromUrl = (fromQuery && fromQuery.trim()) || fromHash;
        if (fromUrl) {
          authToken = fromUrl;
          lsSet(AUTH_KEY, authToken);
          u.searchParams.delete('token');
          if (fromHash) u.hash = '';
          history.replaceState(null, '', u.pathname + u.search + u.hash);
        } else {
          authToken = lsGet(AUTH_KEY) || '';
        }
      } catch {
        authToken = lsGet(AUTH_KEY) || '';
      }
    }

    function readAuthToken() {
      if (dev === 'L') return '';
      const stored = lsGet(AUTH_KEY);
      if (stored) authToken = stored;
      return authToken;
    }

    // ---- state ----
    const rememberedOther = lsGet(OTHER_NAME_KEY);
    const laptopPaired = dev === 'L' && lsGet(LAPTOP_PAIRED_KEY) === '1';
    const S = {
      items: [],
      link: dev === 'P' && typeof navigator !== 'undefined' && navigator.onLine === false ? 'off' : 're',
      paired: dev === 'L' ? laptopPaired : !!authToken,
      names: {
        [dev]: normName(device.name, dev),
        [otherDev]: normName(rememberedOther, otherDev),
      },
      code: dev === 'P' ? authToken : '',
      urls: dev === 'P' && location.host ? [location.host] : [],
      limit: 2048 * 1024 * 1024,
      version: hostInfo?.version || VERSION,
      keyTaken: !!hostInfo?.keyTaken,
    };
    if (hostInfo?.serverFailed) {
      S.server = 'failed';
      S.link = 're';
    }

    let app = null;
    let destroyed = false;
    let hostActive = typeof document !== 'undefined' ? !document.hidden && (document.hasFocus ? document.hasFocus() : true) : true;
    let readySent = false;
    let lastThemeSent = '';
    let lastBusySent = false;
    let textSendsInFlight = 0;

    // ---- sync & socket state ----
    let currentWs = null;
    let wsOpen = false;
    let otherPresent = false;
    let reconnectTimer = null;
    let reconnectAttempts = 0;
    let hiddenSince = 0;
    let rotatingAuth = false;
    let hasLoadedHistory = false;
    let historyLoadSeq = 0;
    let historyAppliedSeq = 0;
    let pinsLoadSeq = 0;
    let pinsAppliedSeq = 0;
    let pinsLoaded = false;
    let pinnedById = new Map();
    let syncRetryTimer = null;
    let syncRetries = 0;
    let renameTimer = null;
    let readSaveQueued = false;
    const pendingWsByLoad = new Map();
    const pendingSentIds = new Map();

    // ---- upload queue state ----
    let uploadSeq = 0;
    let uploadQueue = [];
    let activeUpload = null;

    // ---- host RPC ----
    let hostReqId = 0;
    const hostPending = new Map();

    function hostCall(op, args = {}, timeoutMs = HOST_TIMEOUT_MS) {
      if (!inHost) return Promise.reject(new Error('not in host'));
      const id = ++hostReqId;
      return new Promise((resolve, reject) => {
        let timer = null;
        if (timeoutMs > 0) {
          timer = setTimeout(() => {
            hostPending.delete(id);
            reject(new Error('host timeout'));
          }, timeoutMs);
        }
        hostPending.set(id, { resolve, reject, timer });
        try {
          window.chrome.webview.postMessage({ id, op, args });
        } catch (err) {
          if (timer) clearTimeout(timer);
          hostPending.delete(id);
          reject(err);
        }
      });
    }

    function onHostMessage(ev) {
      if (destroyed) return;
      let msg = ev?.data;
      if (typeof msg === 'string') {
        try { msg = JSON.parse(msg); } catch { return; }
      }
      if (!msg || typeof msg !== 'object') return;
      if (msg.re != null) {
        const entry = hostPending.get(msg.re);
        if (!entry) return;
        hostPending.delete(msg.re);
        if (entry.timer) clearTimeout(entry.timer);
        if (msg.ok) entry.resolve(msg.value);
        else entry.reject(new Error(typeof msg.error === 'string' && msg.error ? msg.error : 'host error'));
        return;
      }
      if (msg.ev === 'active') {
        hostActive = !!msg.on;
        if (!hostActive) app?.settle?.();
      } else if (msg.ev === 'focus') {
        app?.ta?.focus?.({ preventScroll: true });
      } else if (msg.ev === 'settings') {
        if (app && app.mode !== 'settings') app.room('settings');
      } else if (msg.ev === 'keyTaken') {
        S.keyTaken = !!msg.on;
        app?.changed?.();
      }
    }

    if (inHost) {
      window.chrome.webview.addEventListener('message', onHostMessage);
    }

    function updateBusy() {
      const busy = textSendsInFlight > 0 || uploadQueue.some(j => j.item.x && (j.item.x.s === 'move' || j.item.x.s === 'wait'));
      if (busy === lastBusySent) return;
      lastBusySent = busy;
      if (inHost) hostCall('busy', { on: busy }).catch(() => {});
    }

    function syncThemeMetaAndHost(force = false) {
      const root = document.documentElement;
      const dark = root.classList.contains('t-dark');
      const mode = Ferry.savedTheme();
      const fallback = dark ? DARK_BG : LIGHT_BG;
      let bg = fallback;
      try {
        if (typeof getComputedStyle === 'function') {
          const computed = getComputedStyle(root).backgroundColor;
          if (computed && computed !== 'rgba(0, 0, 0, 0)' && computed !== 'transparent') {
            bg = rgbToHex(computed, fallback);
          }
        }
      } catch {}
      const meta = document.querySelector?.('meta[name="theme-color"]');
      if (meta) meta.setAttribute('content', bg);
      const key = `${mode}|${dark}|${bg}`;
      if (inHost && (force || key !== lastThemeSent)) {
        lastThemeSent = key;
        hostCall('theme', { mode, dark, bg }).catch(() => {});
      }
    }

    function notifyReady() {
      if (readySent || !inHost) return;
      readySent = true;
      const send = () => { if (!destroyed) hostCall('ready', {}).catch(() => {}); };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(send);
      else queueMicrotask(send);
    }

    // ---- link & names helpers ----
    function computeLink() {
      if (dev === 'P' && typeof navigator !== 'undefined' && navigator.onLine === false) return 'off';
      if (!wsOpen) return 're';
      if (dev === 'P') return 'on';
      return otherPresent ? 'on' : 'away';
    }

    function updateLink() {
      const next = computeLink();
      if (S.link !== next) {
        S.link = next;
        app?.changed?.();
      }
    }

    function setLaptopPaired(val) {
      if (dev !== 'L') return;
      if (val) { lsSet(LAPTOP_PAIRED_KEY, '1'); lsRemove(REPLACED_AT_KEY); }
      else lsRemove(LAPTOP_PAIRED_KEY);
      if (S.paired !== val) {
        S.paired = val;
        app?.changed?.();
      }
    }

    const isAfterReplace = id => Number(id) > Number(lsGet(REPLACED_AT_KEY) || 0);
    const newestId = () => S.items.flatMap(i => i.parts || [i]).reduce((m, r) => Math.max(m, Number(r.id) || 0), 0);

    function setOtherName(name) {
      const raw = String(name || '').trim();
      if (!raw) return;
      const normalized = normName(raw, otherDev);
      lsSet(OTHER_NAME_KEY, raw);
      if (S.names[otherDev] !== normalized) {
        S.names[otherDev] = normalized;
        app?.changed?.();
      }
    }

    function parseInfo(info) {
      if (!info || typeof info !== 'object') return;
      const urls = [];
      const addHost = u => {
        if (!u) return;
        try {
          const h = new URL(u).host;
          if (h && !urls.includes(h)) urls.push(h);
        } catch {}
      };
      addHost(info.primary);
      for (const u of info.urls || []) addHost(u);
      if (!urls.length && Array.isArray(info.ips) && info.port) {
        for (const ip of info.ips) {
          const h = `${ip}:${info.port}`;
          if (!urls.includes(h)) urls.push(h);
        }
      }
      if (urls.length || dev === 'L') S.urls = urls;
      if (dev === 'L') {
        let tok = '';
        for (const u of [info.primary, ...(info.urls || [])]) {
          if (!u) continue;
          try {
            const t = new URL(u).searchParams.get('token');
            if (t) { tok = t; break; }
          } catch {}
        }
        if (tok) S.code = tok;
        else if (!urls.length) S.code = '';
      }
    }

    // ---- HTTP helpers ----
    function downloadUrl(id) {
      const base = `/api/download/${encodeURIComponent(String(id))}`;
      if (dev === 'P') {
        const tok = readAuthToken();
        if (tok) return `${base}?token=${encodeURIComponent(tok)}`;
      }
      return base;
    }

    function handleUnauthorized(failedToken) {
      if (dev !== 'P') return;
      const currentStored = lsGet(AUTH_KEY) || '';
      if (failedToken && currentStored && currentStored !== failedToken) {
        authToken = currentStored;
        return;
      }
      /* the refused code is of no more use */
      authToken = '';
      lsRemove(AUTH_KEY);
      S.code = '';
      S.paired = false;
      clearReconnectTimer();
      const prev = currentWs;
      currentWs = null;
      wsOpen = false;
      if (prev) { try { prev.close(); } catch {} }
      updateLink();
      app?.changed?.();
    }

    async function apiFetch(url, opts = {}) {
      const headers = new Headers(opts.headers || {});
      const tok = readAuthToken();
      if (dev === 'P' && tok) headers.set('X-Ferry-Token', tok);
      const pathname = new URL(url, location.href).pathname;
      const res = await fetch(url, { ...opts, headers });
      if (res.status === 401) {
        handleUnauthorized(tok);
        throw new Error('pairing required');
      }
      if (res.ok && dev === 'P' && pathname !== '/api/info' && !S.paired && tok && tok === readAuthToken()) {
        S.paired = true;
        app?.changed?.();
      }
      return res;
    }

    async function apiJson(url, opts = {}) {
      const res = await apiFetch(url, opts);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (typeof res.text === 'function') {
        const text = await res.text();
        return text ? parseJson(text) : null;
      }
      return res.json();
    }

    // ---- video stills ----
    /* The server keeps no picture of a video, so the page takes one frame from the file itself, one video at a time.
       A video this browser cannot play keeps its plain file ticket. */
    const stills = new Map(); // id -> address of the picture, '' when there is none, null while it waits
    const stillQueue = [];
    let stillBusy = false;
    let stillsMade = 0;

    function stillFor(id) {
      if (!stills.has(id)) {
        stills.set(id, null);
        stillQueue.push(id);
        setTimeout(nextStill, 0);
      }
      return stills.get(id) || undefined;
    }

    async function nextStill() {
      if (stillBusy || destroyed || document.hidden || !stillQueue.length || stillsMade >= MAX_STILLS) return;
      stillBusy = true;
      const id = stillQueue.pop(); // the newest first
      try {
        const url = await takeStill(downloadUrl(id));
        if (destroyed) { if (url) URL.revokeObjectURL(url); return; }
        stills.set(id, url);
        if (url) { stillsMade++; showStills(); }
      } catch {
        if (document.hidden) stillQueue.push(id); // asked again when the page is seen
        else stills.delete(id); // the next full list asks again
      } finally {
        stillBusy = false;
        setTimeout(nextStill, 0);
      }
    }

    /* resolves to an address, or '' when the file has no picture to give; rejects when it could not tell */
    function takeStill(url) {
      return new Promise((resolve, reject) => {
        const v = document.createElement('video');
        if (typeof v.canPlayType !== 'function') { resolve(''); return; }
        let timer = null;
        const end = (done, value) => {
          clearTimeout(timer);
          v.onloadedmetadata = v.onseeked = v.onerror = null;
          v.removeAttribute('src');
          v.load();
          done(value);
        };
        /* a browser may stop loading in a page nobody sees: that says nothing about the file */
        timer = setTimeout(() => end(reject, new Error('timeout')), STILL_TIMEOUT_MS);
        v.muted = true;
        v.playsInline = true;
        v.preload = 'auto';
        v.onerror = () => (v.error?.code === 2 ? end(reject, new Error('network')) : end(resolve, ''));
        /* The first frame is often black. Seek at once, so only the frame that is used gets loaded. */
        v.onloadedmetadata = () => { v.currentTime = Math.min(0.5, (v.duration || 0) / 2); };
        v.onseeked = () => {
          const w = Math.min(STILL_WIDTH, v.videoWidth);
          if (!w) { end(resolve, ''); return; }
          const c = document.createElement('canvas');
          c.width = w;
          c.height = Math.round(v.videoHeight * w / v.videoWidth);
          c.getContext('2d').drawImage(v, 0, 0, c.width, c.height);
          c.toBlob(b => end(resolve, b ? URL.createObjectURL(b) : ''), 'image/jpeg', 0.82);
        };
        v.src = url;
      });
    }

    /* a list that was read before a picture was ready comes without it */
    function showStills() {
      const bare = r => r.kind === 'video' && !r.src && !r.gone && stills.get(String(r.id));
      if (!app || !S.items.some(i => bare(i) || i.parts?.some(bare))) return;
      app.swap(list => list.map(r => (bare(r) ? { ...r, src: stills.get(String(r.id)) } : r)));
    }

    // ---- DTO <-> row conversion ----
    function dtoToRow(m) {
      const id = String(m.id);
      const from = m.senderId === device.id ? dev : otherDev;
      const at = Number(m.createdAt);
      const base = {
        id,
        from,
        at,
        d: daysAgo(at),
        h: fmtHour(at),
        pinned: m.pinnedAt ? 1 : 0,
      };
      if (m.kind === 'file') {
        const name = String(m.filename || 'file');
        const gone = m.deleted ? 1 : 0;
        const kind = fileKind(name);
        const row = {
          ...base,
          kind,
          name,
          size: Number(m.size || 0),
          gone,
        };
        if (!gone && kind === 'image') row.src = downloadUrl(id);
        if (!gone && kind === 'video') row.src = stillFor(id);
        return row;
      }
      const text = String(m.text ?? '');
      return {
        ...base,
        kind: Ferry.kindOf(text),
        text,
      };
    }

    // ---- seen marks ----
    function saveReadMarker() {
      if (!hasLoadedHistory || !app) return;
      let newest = null;
      for (const item of S.items) {
        if (item.x) continue;
        for (const r of Ferry.ids(item)) {
          const b = parseIdBig(r);
          if (b !== null && (newest === null || b > newest)) newest = b;
        }
      }
      if (newest === null) return;
      let minUnseen = null;
      for (const tid of app.unseen) {
        const item = app.item(tid);
        const rowIds = item ? Ferry.ids(item) : [tid];
        for (const r of rowIds) {
          const b = parseIdBig(r);
          if (b !== null && (minUnseen === null || b < minUnseen)) minUnseen = b;
        }
      }
      const marker = minUnseen !== null ? (minUnseen > 0n ? minUnseen - 1n : 0n) : newest;
      lsSet(READ_KEY, marker.toString());
    }

    function queueReadMarkerSave() {
      if (readSaveQueued || !hasLoadedHistory) return;
      readSaveQueued = true;
      queueMicrotask(() => {
        readSaveQueued = false;
        if (!destroyed) saveReadMarker();
      });
    }

    function hookUnseen(targetApp) {
      const u = targetApp.unseen;
      const origAdd = u.add.bind(u);
      const origDel = u.delete.bind(u);
      const origClr = u.clear.bind(u);
      u.add = v => { const had = u.has(v); const r = origAdd(v); if (!had) queueReadMarkerSave(); return r; };
      u.delete = v => { const r = origDel(v); if (r) queueReadMarkerSave(); return r; };
      u.clear = () => { const had = u.size > 0; origClr(); if (had) queueReadMarkerSave(); };
    }

    // ---- sent message watchdog ----
    function resolveSentMessage(id) {
      const key = String(id);
      const t = pendingSentIds.get(key);
      if (t) {
        clearTimeout(t);
        pendingSentIds.delete(key);
      }
    }

    function watchSentMessage(id) {
      const key = String(id);
      resolveSentMessage(key);
      const t = setTimeout(() => {
        pendingSentIds.delete(key);
        if (destroyed) return;
        loadHistory().catch(() => {});
      }, WATCHDOG_MS);
      pendingSentIds.set(key, t);
    }

    // ---- sync: history, pins, storage, info ----
    function historyStale() { return historyAppliedSeq < historyLoadSeq; }
    function pinsStale() { return pinsAppliedSeq < pinsLoadSeq; }

    function clearSyncRetry() {
      if (syncRetryTimer) {
        clearTimeout(syncRetryTimer);
        syncRetryTimer = null;
      }
    }

    function scheduleSyncRetry(err) {
      if (destroyed || syncRetryTimer || (err && err.message === 'pairing required')) return;
      const delay = Math.min(30000, 2000 * Math.pow(2, syncRetries++));
      syncRetryTimer = setTimeout(() => {
        syncRetryTimer = null;
        if (destroyed) return;
        if (document.visibilityState !== 'visible') return;
        if (!currentWs || currentWs.readyState !== WebSocket.OPEN) return;
        if (historyStale()) loadHistory().catch(() => {});
        if (pinsStale()) loadPins().catch(() => {});
      }, delay);
    }

    function applyPins(pins) {
      pinsAppliedSeq = pinsLoadSeq;
      pinsLoaded = true;
      pinnedById = new Map((pins || []).map(p => [String(p.id), p.pinnedAt ?? 1]));
      if (!app) return;
      app.swap(rows => rows.map(r => (r.x ? r : { ...r, pinned: pinnedById.has(String(r.id)) ? 1 : 0 })));
    }

    async function loadPins() {
      const seq = ++pinsLoadSeq;
      let pins;
      try {
        pins = await apiJson('/api/pins');
      } catch (err) {
        if (pinsStale()) scheduleSyncRetry(err);
        throw err;
      }
      if (seq <= pinsAppliedSeq) return;
      const newest = pinsLoadSeq;
      applyPins(pins);
      if (seq < newest) pinsAppliedSeq = seq;
    }

    async function refreshStorage(stats) {
      const s = stats || await apiJson('/api/storage');
      if (s && typeof s.limitBytes === 'number' && s.limitBytes > 0) {
        S.limit = s.limitBytes;
        app?.changed?.();
      }
    }

    async function loadInfo() {
      const info = await apiJson('/api/info');
      parseInfo(info);
      if (dev === 'P' && info?.auth && info.auth.paired === false) {
        handleUnauthorized(readAuthToken());
      } else {
        app?.changed?.();
      }
      return info;
    }

    async function loadHistory() {
      const seq = ++historyLoadSeq;
      const arrived = new Map();
      pendingWsByLoad.set(seq, arrived);

      let preparedRows = null;
      let merged = false;
      const origMerge = app?.merge;

      const fetchAndPrepare = async () => {
        let msgs;
        try {
          msgs = await apiJson('/api/messages');
        } catch (err) {
          scheduleSyncRetry(err);
          throw err;
        } finally {
          pendingWsByLoad.delete(seq);
        }
        if (seq < historyAppliedSeq) throw STALE;
        historyAppliedSeq = seq;
        if (!historyStale()) syncRetries = 0;

        if (!Array.isArray(msgs)) msgs = [];
        if (arrived.size) {
          const byId = new Map(msgs.map(m => [String(m.id), m]));
          for (const [id, m] of arrived) byId.set(id, m);
          msgs = [...byId.values()].sort(compareId);
        }
        if (pinsLoaded) {
          for (const m of msgs) m.pinnedAt = pinnedById.get(String(m.id)) ?? null;
        }
        for (const m of msgs) resolveSentMessage(m.id);

        // Observe other device name and laptop paired status from history
        let sawOther = false;
        for (let k = msgs.length - 1; k >= 0; k--) {
          if (msgs[k].senderId !== device.id) {
            sawOther = isAfterReplace(msgs[k].id);
            if (!otherPresent && msgs[k].senderName) setOtherName(msgs[k].senderName);
            break;
          }
        }
        if (sawOther && dev === 'L') setLaptopPaired(true);

        preparedRows = withoutUploads(msgs).map(dtoToRow);
        return preparedRows;
      };

      try {
        if (!hasLoadedHistory) {
          const rows = await fetchAndPrepare();
          if (!hasLoadedHistory) {
            hasLoadedHistory = true;

            // Compute initial unseen IDs from ferry_last_read_message_id_v1
            const storedRaw = lsGet(READ_KEY);
            const storedId = storedRaw ? parseIdBig(storedRaw) : null;
            let newestId = null;
            for (const r of rows) {
              const b = parseIdBig(r.id);
              if (b !== null && (newestId === null || b > newestId)) newestId = b;
            }

            let unseenIds = [];
            if (newestId === null) {
              if (storedId !== null && storedId > 0n) lsSet(READ_KEY, '0');
            } else if (storedId === null || storedId === 0n || storedId > newestId) {
              // First run or database reset: nothing is new.
              unseenIds = [];
              lsSet(READ_KEY, newestId.toString());
            } else {
              unseenIds = rows
                .filter(r => {
                  if (r.from === dev) return false;
                  const b = parseIdBig(r.id);
                  return b !== null && b > storedId;
                })
                .map(r => r.id);
            }

            // Preserve any in-progress local uploads alongside loaded history
            const inFlight = S.items.filter(i => i.x && i.from === dev);
            S.items = Ferry.join(rows).concat(inFlight);
            if (app) app.reset(unseenIds);
            showStills();
            saveReadMarker();
            notifyReady();
            return;
          }
          if (app) {
            app.merge(rows);
            showStills();
            queueReadMarkerSave();
          } else {
            S.items = Ferry.join(rows);
          }
          return;
        }

        if (app && typeof app.resync === 'function') {
          app.merge = function (...args) {
            merged = true;
            return origMerge.apply(this, args);
          };
          try {
            await app.resync(fetchAndPrepare);
          } finally {
            app.merge = origMerge;
          }
          // If a newer overlapping load failed, app.resync skipped merge; apply our accepted snapshot.
          if (!merged && preparedRows && seq === historyAppliedSeq) {
            app.merge(preparedRows);
          }
          showStills();
          queueReadMarkerSave();
        } else {
          const rows = await fetchAndPrepare();
          S.items = Ferry.join(rows);
        }
      } catch (err) {
        if (err === STALE) return;
        throw err;
      }
    }

    // ---- WebSocket ----
    function clearReconnectTimer() {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    }

    function reconnectDelay() {
      const base = dev === 'L' || readAuthToken() ? 1000 : 5000;
      const ceiling = Math.min(30000, base * Math.pow(2, reconnectAttempts));
      return Math.random() * ceiling; // full jitter
    }

    async function checkPairing() {
      if (dev !== 'P') return;
      try {
        const tok = readAuthToken();
        const info = await apiJson('/api/info');
        if (tok !== readAuthToken() || currentWs?.readyState === WebSocket.OPEN) return;
        if (!info?.auth) return;
        if (info.auth.paired) {
          if (!S.paired) { S.paired = true; app?.changed?.(); }
        } else {
          handleUnauthorized(tok);
        }
      } catch {}
    }

    function handleWsMessage(m) {
      if (!m || m.id == null) return;
      const id = String(m.id);
      resolveSentMessage(id);
      for (const map of pendingWsByLoad.values()) map.set(id, m);

      if (m.senderId !== device.id) {
        if (dev === 'L' && isAfterReplace(id)) setLaptopPaired(true);
        if (m.senderName) setOtherName(m.senderName);
      }

      const row = dtoToRow(m);
      if (pinsLoaded) row.pinned = pinnedById.has(id) ? 1 : 0;

      // The echo of a file whose ticket is still on screen belongs to that ticket.
      const job = uploadQueue.find(j => isCurrentFile(j, m) || j.sentRows.some(r => r.id === id));
      if (job) {
        job.wsRows.set(id, row);
        if (job.item.x.s !== 'move' && isCurrentFile(job, m)) acceptStored(job, row);
        return;
      }

      if (app) {
        app.put(row);
        queueReadMarkerSave();
      } else {
        S.items = Ferry.join([...S.items.flatMap(i => i.parts || [i]).filter(r => String(r.id) !== id), row]);
      }
    }

    function connectWS() {
      clearReconnectTimer();
      if (destroyed || S.server === 'failed' || rotatingAuth) return;
      if (dev === 'P' && !S.paired) return;
      if (document.visibilityState === 'hidden') return;
      if (currentWs && (currentWs.readyState === WebSocket.CONNECTING || currentWs.readyState === WebSocket.OPEN)) {
        return;
      }

      const tok = readAuthToken();
      const proto = location.protocol === 'https:' ? 'wss' : 'ws';
      const params = new URLSearchParams();
      if (dev === 'P' && tok) params.set('token', tok);
      params.set('senderId', device.id);
      params.set('senderName', device.name);

      const ws = new WebSocket(`${proto}://${location.host}/ws?${params.toString()}`);
      currentWs = ws;
      let opened = false;

      ws.onopen = () => {
        opened = true;
        if (ws !== currentWs || destroyed) return;
        reconnectAttempts = 0;
        wsOpen = true;
        updateLink();
        loadHistory().catch(() => {});
        loadPins().catch(() => {});
        if (dev === 'L') loadInfo().catch(() => {});
      };

      ws.onmessage = ev => {
        if (ws !== currentWs || destroyed) return;
        if (typeof ev.data !== 'string' || !ev.data) return;
        let data;
        try { data = parseJson(ev.data); } catch { return; }
        if (!data || typeof data !== 'object') return;
        if (data.type === 'message') handleWsMessage(data.message);
        else if (data.type === 'pins') applyPins(data.pins);
        else if (data.type === 'storage') refreshStorage(data.storage).catch(() => {});
        else if (data.type === 'cleanup') {
          loadHistory().catch(() => {});
          refreshStorage().catch(() => {});
        } else if (data.type === 'presence') {
          const list = Array.isArray(data.presence) ? data.presence : [];
          const others = list.filter(d => d && d.id !== device.id);
          otherPresent = others.length > 0;
          if (otherPresent) {
            if (dev === 'L') setLaptopPaired(true);
            if (others[0].name) setOtherName(others[0].name);
          }
          updateLink();
        } else if (data.type === 'auth') {
          if (!rotatingAuth && dev === 'P') handleUnauthorized(readAuthToken());
        }
      };

      ws.onclose = () => {
        if (ws !== currentWs) return;
        currentWs = null;
        wsOpen = false;
        otherPresent = false;
        updateLink();
        if (destroyed || rotatingAuth) return;
        if (!opened) checkPairing();
        if (dev === 'P' && !S.paired) return;
        reconnectAttempts++;
        if (document.visibilityState === 'visible') {
          reconnectTimer = setTimeout(connectWS, reconnectDelay());
        }
      };
    }

    function reconnectWS() {
      clearReconnectTimer();
      const prev = currentWs;
      currentWs = null;
      wsOpen = false;
      if (prev) { try { prev.close(); } catch {} }
      reconnectAttempts = 0;
      updateLink();
      if (!destroyed && document.visibilityState === 'visible') connectWS();
    }

    function ensureConnected(forceSync = false) {
      if (destroyed || S.server === 'failed' || document.visibilityState !== 'visible') return;
      if (dev === 'P' && !S.paired) return;
      const awayMs = hiddenSince ? Date.now() - hiddenSince : 0;
      hiddenSince = 0;

      const state = currentWs ? currentWs.readyState : WebSocket.CLOSED;
      if (state === WebSocket.OPEN) {
        if (forceSync || awayMs > 5000 || historyStale() || pinsStale()) {
          loadHistory().catch(() => {});
          loadPins().catch(() => {});
        }
        return;
      }
      if (state === WebSocket.CONNECTING) return;
      wsOpen = false;
      updateLink();
      clearReconnectTimer();
      connectWS();
    }

    // ---- file uploads (serial XHR queue) ----
    function revokePreviews(files) {
      for (const f of files || []) {
        if (f && typeof f.src === 'string' && f.src.startsWith('blob:')) {
          try { URL.revokeObjectURL(f.src); } catch {}
          f.src = undefined;
        }
      }
    }

    function swapNodeId(tempId, serverId) {
      if (!app) return;
      const oldKey = 'i' + tempId;
      const newKey = 'i' + serverId;
      if (app.nodes?.has(oldKey) && !app.nodes.has(newKey)) {
        const node = app.nodes.get(oldKey);
        app.nodes.delete(oldKey);
        node.key = newKey;
        node.dataset.id = serverId;
        app.nodes.set(newKey, node);
      }
      for (const setName of ['shown', 'flown', 'met', 'landed']) {
        if (app[setName]?.has(tempId)) {
          app[setName].delete(tempId);
          app[setName].add(serverId);
        }
      }
      if (app.lists?.has(tempId)) {
        app.lists.delete(tempId);
        app.lists.add(serverId);
      }
      if (app.open === tempId) app.open = serverId;
    }

    /* the name as the server stores it */
    const storedName = n => String(n).replace(/^.*[\\/]/, '').replace(/[\u0000-\u001f\\/:*?"<>|]/g, '_').trim() || 'file';

    /* Is this server message the file the job was sending? Its answer can get lost after the file is stored. */
    function isCurrentFile(job, m) {
      const f = job.files[job.nextIndex];
      return !!f && m.kind === 'file' && !m.deleted && m.senderId === device.id && Number(m.id) > job.after
        && Number(m.size || 0) === f.size && String(m.filename || '').trim() === storedName(f.name);
    }

    /* A failed job learns that its file did arrive. */
    function acceptStored(job, row) {
      job.sentRows.push(row);
      job.nextIndex++;
      job.after = Infinity;
      if (job.nextIndex >= job.files.length) return finishJob(job);
      job.item.x.done = job.nextIndex;
      job.item.x.cur = job.files[job.nextIndex].name;
      job.item.x.p = job.files.slice(0, job.nextIndex).reduce((s, f) => s + f.size, 0) / (job.totalBytes || 1);
      app?.changed?.();
      app?.progress?.();
    }

    /* Files of a ticket that is still sending or has stopped stay on that ticket, not beside it. */
    function withoutUploads(msgs) {
      const hide = new Set();
      for (const job of [...uploadQueue]) {
        const m = msgs.find(m => isCurrentFile(job, m));
        if (m && job.item.x.s !== 'move') acceptStored(job, dtoToRow(m));
        else if (m) hide.add(String(m.id));
        if (uploadQueue.includes(job)) for (const r of job.sentRows) hide.add(String(r.id));
      }
      return hide.size ? msgs.filter(m => !hide.has(String(m.id))) : msgs;
    }

    function failJob(job, why) {
      const echo = [...job.wsRows.values()].find(r => !job.sentRows.some(s => s.id === r.id));
      if (echo && uploadQueue.includes(job)) {
        job.sentRows.push(echo);
        job.nextIndex++;
        uploadNextFileInJob(job);
        return;
      }
      if (activeUpload === job) activeUpload = null;
      job.xhr = null;
      if (!uploadQueue.includes(job)) {
        updateBusy();
        processUploadQueue();
        return;
      }
      job.item.x.s = 'fail';
      job.item.x.why = why || 'Upload failed.';
      app?.changed?.();
      app?.progress?.();
      updateBusy();
      processUploadQueue();
    }

    function finishJob(job) {
      if (activeUpload === job) activeUpload = null;
      job.xhr = null;
      uploadQueue = uploadQueue.filter(j => j !== job);

      const finalRows = job.sentRows.map(r => job.wsRows.get(r.id) || r);
      const sentIdSet = new Set(finalRows.map(r => r.id));
      const extraWsRows = [...job.wsRows.values()].filter(r => !sentIdSet.has(r.id));
      const tempId = job.tempId;
      const firstId = finalRows[0]?.id;

      // Remove temporary ticket from S.items and merge final rows without a jump.
      const tempIdx = S.items.indexOf(job.item);
      if (tempIdx >= 0) S.items.splice(tempIdx, 1);

      if (firstId) {
        swapNodeId(tempId, firstId);
        for (const r of finalRows) {
          app?.met?.add(r.id);
          app?.flown?.add(r.id);
          app?.shown?.add(r.id);
          app?.landed?.add(r.id);
        }
      }

      if (app) {
        app.swap(rows => {
          const m = new Map(rows.map(r => [String(r.id), r]));
          for (const r of finalRows) m.set(String(r.id), r);
          for (const r of extraWsRows) m.set(String(r.id), r);
          return [...m.values()];
        });
        queueReadMarkerSave();
      } else {
        const existing = S.items.flatMap(i => i.parts || [i]);
        const m = new Map(existing.map(r => [String(r.id), r]));
        for (const r of finalRows) m.set(String(r.id), r);
        for (const r of extraWsRows) m.set(String(r.id), r);
        S.items = Ferry.join([...m.values()]);
      }

      showStills(); // a picture can be ready before its ticket is in the list
      revokePreviews(job.files);
      updateBusy();
      processUploadQueue();
    }

    function uploadNextFileInJob(job) {
      if (destroyed || job.cancelled) return;
      if (job.nextIndex >= job.files.length) {
        finishJob(job);
        return;
      }

      const fileEntry = job.files[job.nextIndex];
      job.after = hasLoadedHistory ? Math.max(newestId(), ...job.sentRows.map(r => Number(r.id))) : Infinity;
      const totalBytes = job.totalBytes;
      let doneBytes = 0;
      for (let k = 0; k < job.nextIndex; k++) doneBytes += job.files[k].size;

      if (job.files.length > 1) {
        job.item.x.done = job.nextIndex;
        job.item.x.cur = fileEntry.name;
      }
      job.item.x.p = totalBytes > 0 ? Math.min(0.999, doneBytes / totalBytes) : 0;
      app?.progress?.();

      const q = new URLSearchParams({
        name: fileEntry.name,
        senderId: device.id,
        senderName: device.name,
      });
      const tok = readAuthToken();
      if (dev === 'P' && tok) q.set('token', tok);

      const xhr = new XMLHttpRequest();
      job.xhr = xhr;
      xhr.open('POST', `/api/upload?${q.toString()}`);
      if (dev === 'P' && tok) xhr.setRequestHeader('X-Ferry-Token', tok);

      if (xhr.upload) {
        xhr.upload.onprogress = ev => {
          if (job.cancelled || job.xhr !== xhr) return;
          if (!ev.lengthComputable) return;
          const loaded = Math.min(fileEntry.size, ev.loaded);
          job.item.x.p = totalBytes > 0 ? Math.min(0.999, (doneBytes + loaded) / totalBytes) : 0;
          app?.progress?.();
        };
      }

      let settled = false;
      const settleFail = why => {
        if (settled) return;
        settled = true;
        if (job.cancelled) return;
        failJob(job, why);
      };

      xhr.onload = () => {
        if (settled) return;
        settled = true;
        if (job.cancelled) return;
        if (xhr.status === 401) {
          handleUnauthorized(tok);
          failJob(job, 'Pairing required.');
          return;
        }
        if (xhr.status >= 200 && xhr.status < 300) {
          let data = null;
          try { data = parseJson(xhr.responseText || '{}'); } catch {}
          if (!data || data.id == null) {
            failJob(job, 'Unexpected server response.');
            return;
          }
          const serverId = String(data.id);
          const now = Date.now();
          const row = {
            id: serverId,
            from: dev,
            at: now,
            d: 0,
            h: fmtHour(now),
            kind: fileKind(fileEntry.name),
            name: fileEntry.name,
            size: fileEntry.size,
            gone: 0,
            pinned: 0,
          };
          if (row.kind === 'image') row.src = downloadUrl(serverId);
          if (row.kind === 'video') row.src = stillFor(serverId);
          job.sentRows.push(row);
          if (!job.wsRows.has(serverId)) watchSentMessage(serverId);
          job.nextIndex++;
          if (job.files.length > 1) {
            job.item.x.done = job.nextIndex;
            job.item.x.cur = job.files[job.nextIndex]?.name || '';
          }
          uploadNextFileInJob(job);
        } else if (xhr.status === 413) {
          failJob(job, 'File is larger than 1 GB.');
        } else {
          failJob(job, `Upload failed (HTTP ${xhr.status}).`);
        }
      };

      xhr.onerror = () => settleFail(typeof navigator !== 'undefined' && navigator.onLine === false ? 'No network.' : 'Connection lost.');
      xhr.onabort = () => settleFail('Cancelled.');
      xhr.send(fileEntry.raw);
    }

    function processUploadQueue() {
      if (destroyed || activeUpload) return;
      const job = uploadQueue.find(j => j.item.x && j.item.x.s === 'wait' && !j.checking);
      if (!job) {
        updateBusy();
        return;
      }
      activeUpload = job;
      job.item.x.s = 'move';
      job.item.x.why = '';
      app?.changed?.();
      app?.progress?.();
      updateBusy();
      uploadNextFileInJob(job);
    }

    // ---- download helper ----
    function triggerDownload(url, filename) {
      const a = document.createElement('a');
      a.href = url;
      a.download = filename || '';
      a.rel = 'noopener';
      a.style.display = 'none';
      document.body.append(a);
      a.click();
      a.remove();
    }

    // ---- back (bridge contract) ----
    const back = {
      url(item, fileId) {
        if (dev !== 'L' || !item || item.gone || item.x || fileId == null) return undefined;
        return downloadUrl(fileId);
      },

      /* the address the viewer plays a video from */
      film(item, fileId) {
        if (!item || item.gone || item.x || S.link === 'off' || S.link === 're') return undefined;
        return downloadUrl(fileId ?? item.id);
      },

      async file(verb, item, fileId) {
        if (!item) throw new Error('missing item');
        const targetId = fileId != null ? String(fileId) : String(item.id);
        if (verb === 'save') {
          if (fileId == null && item.files?.length > 1) {
            const list = item.parts || item.files;
            for (const f of list) triggerDownload(downloadUrl(f.id), f.name);
            return;
          }
          const found = fileId != null ? item.files?.find((f, k) => Ferry.kid(item, k) === String(fileId)) : null;
          triggerDownload(downloadUrl(targetId), found?.name || item.name);
          return;
        }
        if (verb === 'saveas') {
          if (inHost) return hostCall('saveas', { messageId: targetId }, 0);
          const found = fileId != null ? item.files?.find((f, k) => Ferry.kid(item, k) === String(fileId)) : null;
          triggerDownload(downloadUrl(targetId), found?.name || item.name);
          return;
        }
        if (verb === 'open') {
          if (inHost) return hostCall('open', { messageId: targetId });
          if (dev === 'L') {
            const res = await apiFetch(`/api/open/${encodeURIComponent(targetId)}`, { method: 'POST' });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return;
          }
          throw new Error('unsupported');
        }
        if (verb === 'there') {
          const res = await apiFetch(`/api/open/${encodeURIComponent(targetId)}`, { method: 'POST' });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          return;
        }
        if (verb === 'folder') {
          if (inHost) return hostCall('folder', { messageId: targetId });
          if (dev === 'L') {
            const res = await apiFetch(`/api/reveal/${encodeURIComponent(targetId)}`, { method: 'POST' });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return;
          }
          throw new Error('unsupported');
        }
        if (verb === 'path') {
          if (inHost) return hostCall('path', { messageId: targetId });
          throw new Error('host only');
        }
        if (verb === 'copyimage') {
          if (inHost) return hostCall('copyimage', { messageId: targetId });
          throw new Error('host only');
        }
        throw new Error('unknown verb');
      },

      async pin(ids, on) {
        const list = (Array.isArray(ids) ? ids : [ids]).map(String);
        let latestPins = null;
        for (const id of list) {
          const data = await apiJson(`/api/messages/${encodeURIComponent(id)}/pin`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pinned: !!on }),
          });
          if (data && Array.isArray(data.pins)) latestPins = data.pins;
        }
        if (latestPins) applyPins(latestPins);
      },

      async remove(ids, opts = {}) {
        const list = (Array.isArray(ids) ? ids : [ids]).map(String).filter(id => /^\d+$/.test(id));
        if (!list.length) return;
        const deleteFiles = !opts.keepFile;
        for (let i = 0; i < list.length; i += DELETE_CHUNK) {
          const chunk = list.slice(i, i + DELETE_CHUNK);
          const body = `{"ids":[${chunk.join(',')}],"deleteFiles":${deleteFiles ? 'true' : 'false'}}`;
          const res = await apiFetch('/api/messages', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body,
          });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
        }
        if (app) {
          for (const id of list) app.drop(id);
          queueReadMarkerSave();
        } else {
          const dropSet = new Set(list);
          S.items = Ferry.join(S.items.flatMap(i => i.parts || [i]).filter(r => !dropSet.has(String(r.id))));
        }
      },

      async cleanup(ids) {
        const list = (Array.isArray(ids) ? ids : [ids]).map(String);
        if (!list.length) return;
        /* the ids are the choice the user saw; the server skips any that got a pin since */
        const res = await apiFetch('/api/cleanup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ days: 0, ids: list.map(Number) }),
        });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        await Promise.all([loadHistory(), refreshStorage().catch(() => {})]);
      },

      async sendText(text) {
        textSendsInFlight++;
        updateBusy();
        try {
          const data = await apiJson('/api/messages', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ text, senderId: device.id, senderName: device.name }),
          });
          if (!data || data.id == null) throw new Error('missing id');
          const id = String(data.id);
          const already = app ? !!app.item(id) : S.items.some(i => String(i.id) === id);
          if (!already) {
            const now = Date.now();
            const row = {
              id,
              from: dev,
              at: now,
              d: 0,
              h: fmtHour(now),
              kind: Ferry.kindOf(text),
              text,
              pinned: 0,
            };
            if (app) {
              app.put(row);
              queueReadMarkerSave();
            } else {
              S.items.push(row);
            }
            watchSentMessage(id);
          }
        } finally {
          textSendsInFlight--;
          updateBusy();
        }
      },

      async sendFiles(o) {
        const rawList = o.files ? o.files : [o];
        for (const f of rawList) {
          const sz = f.raw?.size ?? f.size ?? 0;
          if (sz > MAX_FILE_BYTES) {
            revokePreviews(rawList);
            throw new Error('File is larger than 1 GB.');
          }
        }

        const cleanFiles = rawList.map(f => {
          const name = String(f.name || f.raw?.name || 'file');
          const size = Number(f.raw?.size ?? f.size ?? 0);
          const kind = fileKind(name);
          let src = f.src;
          if (!isThumbable(name)) {
            if (typeof src === 'string' && src.startsWith('blob:')) {
              try { URL.revokeObjectURL(src); } catch {}
            }
            src = undefined;
          }
          return { name, size, kind, src, raw: f.raw };
        });

        const tempId = 'up-' + (++uploadSeq);
        const now = Date.now();
        const totalBytes = cleanFiles.reduce((s, f) => s + f.size, 0);
        let item;
        if (cleanFiles.length === 1) {
          const f = cleanFiles[0];
          item = {
            id: tempId,
            from: dev,
            at: now,
            d: 0,
            h: fmtHour(now),
            kind: f.kind,
            name: f.name,
            size: f.size,
            src: f.src,
            x: { s: 'wait', p: 0, why: '' },
          };
        } else {
          const isSet = o.kind === 'set' && cleanFiles.every(f => f.kind === 'image');
          item = {
            id: tempId,
            from: dev,
            at: now,
            d: 0,
            h: fmtHour(now),
            kind: isSet ? 'set' : 'batch',
            name: o.name,
            folder: o.folder || undefined,
            size: totalBytes,
            pics: isSet ? cleanFiles.map(f => [f.name, f.src]) : undefined,
            files: cleanFiles.map((f, idx) => ({
              id: `${tempId}/${idx}`,
              name: f.name,
              size: f.size,
              kind: f.kind,
              src: f.src,
            })),
            x: { s: 'wait', p: 0, why: '', done: 0, cur: cleanFiles[0].name },
          };
        }

        const job = {
          tempId,
          item,
          files: cleanFiles,
          totalBytes,
          sentRows: [],
          wsRows: new Map(),
          nextIndex: 0,
          after: Infinity,
          checking: false,
          xhr: null,
          cancelled: false,
        };

        S.items.push(item);
        uploadQueue.push(job);
        app?.changed?.();
        updateBusy();
        processUploadQueue();
      },

      async cancel(ids) {
        const set = new Set((Array.isArray(ids) ? ids : [ids]).map(String));
        const targets = uploadQueue.filter(j => set.has(j.tempId));
        for (const job of targets) {
          job.cancelled = true;
          const xhr = job.xhr;
          job.xhr = null;
          if (activeUpload === job) activeUpload = null;
          uploadQueue = uploadQueue.filter(j => j !== job);
          const idx = S.items.indexOf(job.item);
          if (idx >= 0) S.items.splice(idx, 1);
          revokePreviews(job.files);
          if (xhr) { try { xhr.abort(); } catch {} }
          // Files of the batch that already reached the server stay in the list.
          const kept = new Map(job.sentRows.map(r => [r.id, r]));
          for (const [id, r] of job.wsRows) kept.set(id, r);
          if (app) for (const r of kept.values()) app.put(r);
          job.wsRows.clear();
        }
        app?.changed?.();
        updateBusy();
        processUploadQueue();
      },

      async retry(ids) {
        const set = new Set((Array.isArray(ids) ? ids : [ids]).map(String));
        const targets = uploadQueue.filter(j => set.has(j.tempId) && j.item.x?.s === 'fail');
        if (!targets.length) return;
        for (const job of targets) {
          let doneBytes = 0;
          for (let k = 0; k < job.nextIndex; k++) doneBytes += job.files[k].size;
          job.checking = true;
          job.item.x.s = 'wait';
          job.item.x.why = '';
          job.item.x.p = job.totalBytes > 0 ? doneBytes / job.totalBytes : 0;
        }
        uploadQueue = [...targets, ...uploadQueue.filter(j => !targets.includes(j))];
        app?.changed?.();
        app?.progress?.();
        updateBusy();
        // The list shows whether the file arrived after all; only then send it again.
        const checked = await Promise.race([
          loadHistory().then(() => true, err => err === STALE),
          new Promise(r => setTimeout(r, 5000, false)),
        ]);
        for (const job of targets) {
          job.checking = false;
          if (!checked && uploadQueue.includes(job)) failJob(job, 'Connection lost.');
        }
        processUploadQueue();
      },

      async pair(u) {
        const candidate = extractTokenFromInput(u);
        if (!candidate) return false;
        let info;
        try {
          const res = await fetch('/api/info', {
            headers: { 'X-Ferry-Token': candidate },
          });
          if (!res.ok) return false;
          const text = typeof res.text === 'function' ? await res.text() : null;
          info = text != null ? parseJson(text) : await res.json();
        } catch {
          return false;
        }
        if (!info?.auth?.paired) return false;
        authToken = candidate;
        lsSet(AUTH_KEY, candidate);
        S.code = candidate;
        parseInfo(info);
        S.paired = true;
        app?.changed?.();
        reconnectWS();
        Promise.all([loadHistory(), loadPins(), refreshStorage()]).catch(() => {});
        return true;
      },

      async unpair() {
        authToken = '';
        lsRemove(AUTH_KEY);
        clearReconnectTimer();
        clearSyncRetry();
        const prev = currentWs;
        currentWs = null;
        wsOpen = false;
        if (prev) { try { prev.close(); } catch {} }
        S.paired = false;
        S.code = '';
        updateLink();
        app?.changed?.();
      },

      async newCode() {
        rotatingAuth = true;
        let rotated = false;
        try {
          const data = await apiJson('/api/auth/rotate', { method: 'POST' });
          if (data?.info) {
            parseInfo(data.info);
            if (dev === 'P' && data.info.primary) {
              try {
                const tok = new URL(data.info.primary).searchParams.get('token');
                if (tok) {
                  authToken = tok;
                  lsSet(AUTH_KEY, tok);
                  S.code = tok;
                }
              } catch {}
            }
          }
          if (dev === 'L') {
            lsSet(REPLACED_AT_KEY, String(newestId()));
            setLaptopPaired(false);
          }
          rotated = true;
          app?.changed?.();
        } finally {
          rotatingAuth = false;
          if (rotated) reconnectWS();
          else if (!currentWs && document.visibilityState === 'visible') connectWS();
        }
      },

      async rename(name) {
        const clean = String(name || '').trim().slice(0, 40) || (dev === 'L' ? 'Laptop' : 'Phone');
        device.name = clean;
        S.names[dev] = normName(clean, dev);
        if (inHost) {
          await hostCall('rename', { name: clean });
        } else {
          lsSet(ID_KEY, JSON.stringify(device));
        }
        clearTimeout(renameTimer);
        renameTimer = setTimeout(() => {
          renameTimer = null;
          if (!destroyed) reconnectWS();
        }, 400);
      },

      async window(doAction) {
        return hostCall('window', { do: doAction });
      },

      async restart() {
        return hostCall('restart', {});
      },

      active() {
        if (inHost) return hostActive;
        return !document.hidden && (document.hasFocus ? document.hasFocus() : true);
      },
    };

    if (inHost) {
      back.copy = text => hostCall('copy', { text: String(text ?? '') });
      back.link = url => hostCall('link', { url: String(url ?? '') });
    }

    // ---- DOM & host event wiring ----
    let themeObserver = null;
    const onVisibility = () => {
      if (!document.hidden) nextStill();
      if (document.visibilityState === 'hidden') {
        hiddenSince = Date.now();
        clearReconnectTimer();
        return;
      }
      ensureConnected();
    };
    const onOnline = () => {
      updateLink();
      if (document.visibilityState !== 'visible') return;
      reconnectAttempts = 0;
      ensureConnected(true);
    };
    const onOffline = () => updateLink();
    const onPageShow = () => ensureConnected();
    const onHashChange = () => {
      if (dev !== 'P' || !location.hash) return;
      const raw = location.hash.slice(1).trim();
      if (!raw) return;
      try {
        const u = new URL(location.href);
        u.hash = '';
        history.replaceState(null, '', u.pathname + u.search + u.hash);
      } catch {}
      back.pair(raw).catch(() => {});
    };
    const onDocClick = e => {
      if (e.target?.closest?.('[data-do="theme"]')) {
        queueMicrotask(() => syncThemeMetaAndHost());
      }
    };

    function attach(targetApp) {
      app = targetApp;
      hookUnseen(app);
      syncThemeMetaAndHost(true);

      if (typeof MutationObserver === 'function' && document.documentElement) {
        themeObserver = new MutationObserver(() => syncThemeMetaAndHost());
        themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
      }
      document.addEventListener('click', onDocClick);

      if (S.server === 'failed') {
        notifyReady();
        return;
      }

      document.addEventListener('visibilitychange', onVisibility);
      window.addEventListener('online', onOnline);
      window.addEventListener('offline', onOffline);
      window.addEventListener('pageshow', onPageShow);
      window.addEventListener('hashchange', onHashChange);

      loadInfo().catch(() => {});

      if (dev === 'L' || S.paired) {
        Promise.allSettled([loadHistory(), loadPins(), refreshStorage()]).then(() => notifyReady());
        connectWS();
      } else {
        notifyReady();
      }
    }

    function destroy() {
      destroyed = true;
      clearReconnectTimer();
      clearSyncRetry();
      clearTimeout(renameTimer);
      for (const t of pendingSentIds.values()) clearTimeout(t);
      pendingSentIds.clear();
      for (const entry of hostPending.values()) {
        if (entry.timer) clearTimeout(entry.timer);
      }
      hostPending.clear();
      if (currentWs) { try { currentWs.close(); } catch {} currentWs = null; }
      themeObserver?.disconnect();
      themeObserver = null;
      document.removeEventListener('click', onDocClick);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
      window.removeEventListener('pageshow', onPageShow);
      window.removeEventListener('hashchange', onHashChange);
      if (inHost) {
        try { window.chrome.webview.removeEventListener('message', onHostMessage); } catch {}
      }
    }

    return {
      dev,
      S,
      back,
      unseen: [],
      attach,
      destroy,
      // exposed for tests
      _internal: {
        device,
        loadHistory,
        loadPins,
        loadInfo,
        refreshStorage,
        connectWS,
        checkPairing,
        ensureConnected,
        applyPins,
        historyStale,
        pinsStale,
        dtoToRow,
        saveReadMarker,
        syncThemeMetaAndHost,
        apiFetch,
        apiJson,
        downloadUrl,
        getWs: () => currentWs,
        getUploadQueue: () => uploadQueue,
        setRotatingAuth: v => { rotatingAuth = v; },
      },
    };
  }

  window.FerryServer = {
    VERSION,
    MAX_FILE_BYTES,
    create,
    isThumbable,
    fileKind,
    parseJson,
    extractTokenFromInput,
    normName,
    daysAgo,
    fmtHour,
    rgbToHex,
  };

  if (!window.__ferryNoAutoStart) {
    window.FerryHost = create();
  }
})();
