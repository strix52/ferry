import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

const repoDir = process.cwd();
const publicDir = path.join(repoDir, "public");
const pkg = JSON.parse(await readFile(path.join(repoDir, "package.json"), "utf8"));
const uiSource = await readFile(path.join(publicDir, "ui.js"), "utf8");
const bridgeSource = await readFile(path.join(publicDir, "bridge.js"), "utf8");
const serverSource = await readFile(path.join(publicDir, "server.js"), "utf8");
const indexHtml = await readFile(path.join(publicDir, "index.html"), "utf8");

function makeClassList(el) {
  const set = new Set();
  const sync = () => { el._className = [...set].join(" "); };
  return {
    add(...cs) { cs.forEach((c) => c && set.add(c)); sync(); },
    remove(...cs) { cs.forEach((c) => set.delete(c)); sync(); },
    toggle(c, on) { const v = on === undefined ? !set.has(c) : !!on; v ? set.add(c) : set.delete(c); sync(); return v; },
    contains(c) { return set.has(c); },
    _set(str) { set.clear(); String(str || "").split(/\s+/).filter(Boolean).forEach((c) => set.add(c)); el._className = [...set].join(" "); },
  };
}

function makeFakeApp(S, dev) {
  const app = {
    dev,
    S,
    unseen: new Set(),
    fresh: new Set(),
    shown: new Set(),
    flown: new Set(),
    met: new Set(),
    landed: new Set(),
    lists: new Set(),
    nodes: new Map(),
    mode: "list",
    open: null,
    pick: { cut: "30", days: 60 },
    resets: 0,
    changes: 0,
    progressCalls: 0,
    settles: 0,
    rooms: [],
    ta: { focused: false, focus() { this.focused = true; } },
    log: null,
    item(id) {
      const s = String(id);
      for (const it of S.items) {
        if (String(it.id) === s) return it;
        if (it.parts?.some((p) => String(p.id) === s)) return it;
      }
      return undefined;
    },
    changed() { this.changes++; },
    progress() { this.progressCalls++; },
    settle() { this.settles++; },
    room(m) { this.mode = m; this.rooms.push(m); },
    reset(unseen = []) {
      this.resets++;
      this.unseen.clear();
      this.landed.clear();
      for (const i of S.items) {
        if (!i.x) {
          this.shown.add(i.id);
          this.flown.add(i.id);
          for (const r of i.parts || [i]) this.landed.add(String(r.id));
        }
      }
      for (const id of unseen) {
        const it = this.item(id);
        if (it) this.unseen.add(it.id);
      }
    },
    with(list, e) {
      const id = String(e.drop ?? e.id);
      if (e.drop != null) return list.filter((r) => String(r.id) !== id);
      const k = list.findIndex((r) => String(r.id) === id);
      if (k < 0) list.push(e);
      else list[k] = { ...list[k], x: undefined, ...e };
      return list;
    },
    swap(f) {
      const flat = S.items.flatMap((i) => i.parts || [i]);
      const next = f(flat);
      S.items = this._join(next);
      for (const it of S.items) {
        if (it.from !== dev && !it.x) {
          const isNew = (it.parts || [it]).some((r) => !this.landed.has(String(r.id)));
          for (const r of it.parts || [it]) this.landed.add(String(r.id));
          if (isNew) this.unseen.add(String(it.id));
        } else if (!it.x) {
          for (const r of it.parts || [it]) this.landed.add(String(r.id));
        }
      }
      this.changed();
    },
    put(row) { this.log?.push(row); this.swap((l) => this.with(l, row)); },
    drop(id) { this.log?.push({ drop: id }); this.swap((l) => this.with(l, { drop: id })); },
    merge(rows, late = []) {
      this.swap((l) => {
        const m = new Map();
        for (const r of rows) m.set(String(r.id), r);
        return late.reduce(
          (acc, e) => this.with(acc, e),
          [...m.values(), ...l.filter((r) => r.x && r.from === dev && !m.has(String(r.id)))],
        );
      });
    },
    async resync(get) {
      const log = (this.log = []);
      let rows;
      let late;
      try { rows = await get(); }
      finally {
        late = this.log !== log;
        if (!late) this.log = null;
      }
      if (!late) this.merge(rows, log);
    },
  };
  return app;
}

function loadEnv({
  url = "http://192.168.1.10:8787/",
  storage = {},
  ferryHost = null,
  withWebview = false,
  onLine = true,
  darkMedia = true,
  manualTimers = false,
  fetchImpl = null,
} = {}) {
  const store = new Map(Object.entries(storage));
  const locUrl = new URL(url);
  const location = {
    href: locUrl.href,
    protocol: locUrl.protocol,
    host: locUrl.host,
    hostname: locUrl.hostname,
    pathname: locUrl.pathname,
    search: locUrl.search,
    hash: locUrl.hash,
    origin: locUrl.origin,
  };
  const replacedUrls = [];
  const history = {
    replaceState(_s, _t, next) {
      replacedUrls.push(next);
      const u = new URL(next, location.origin);
      location.href = u.href;
      location.pathname = u.pathname;
      location.search = u.search;
      location.hash = u.hash;
    },
    pushState() {},
    back() {},
  };

  const docListeners = new Map();
  const winListeners = new Map();
  const addL = (m) => (type, fn) => { if (!m.has(type)) m.set(type, new Set()); m.get(type).add(fn); };
  const remL = (m) => (type, fn) => { m.get(type)?.delete(fn); };
  const emitL = (m) => (type, ev = {}) => { for (const fn of [...(m.get(type) || [])]) fn(ev); };

  const metaTheme = {
    attrs: { name: "theme-color", content: "#0a1c15" },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return this.attrs[k]; },
  };

  const observers = [];
  const docEl = { _className: darkMedia ? "t-dark" : "t-light" };
  docEl.classList = makeClassList(docEl);
  docEl.classList._set(docEl._className);
  Object.defineProperty(docEl, "className", {
    get() { return this._className; },
    set(v) {
      this.classList._set(v);
      for (const ob of observers) ob.cb([]);
    },
  });

  const downloads = [];
  const document = {
    hidden: false,
    visibilityState: "visible",
    baseURI: locUrl.href,
    documentElement: docEl,
    body: { append() {}, prepend() {} },
    hasFocus: () => true,
    querySelector: (s) => (s === 'meta[name="theme-color"]' ? metaTheme : null),
    querySelectorAll: () => [],
    addEventListener: addL(docListeners),
    removeEventListener: remL(docListeners),
    createElement(tag) {
      const el = {
        tagName: tag.toUpperCase(),
        style: {},
        attrs: {},
        setAttribute(k, v) { this.attrs[k] = String(v); },
        getAttribute(k) { return this.attrs[k]; },
        append() {},
        remove() {},
        click() {
          if (tag === "a") downloads.push({ href: el.href, download: el.download });
        },
      };
      return el;
    },
  };

  const sockets = [];
  class FakeWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(wsUrl) {
      this.url = wsUrl;
      this.readyState = FakeWebSocket.CONNECTING;
      this.closed = false;
      sockets.push(this);
    }
    open() {
      this.readyState = FakeWebSocket.OPEN;
      this.onopen?.();
    }
    receive(payload) {
      this.onmessage?.({ data: typeof payload === "string" ? payload : JSON.stringify(payload) });
    }
    close() {
      if (this.closed) return;
      this.closed = true;
      this.readyState = FakeWebSocket.CLOSED;
      this.onclose?.();
    }
  }

  const xhrs = [];
  class FakeXHR {
    constructor() {
      this.upload = {};
      this.headers = new Map();
      this.status = 0;
      this.responseText = "";
      this.aborted = false;
      xhrs.push(this);
    }
    open(method, reqUrl) {
      this.method = method;
      this.url = reqUrl;
    }
    setRequestHeader(k, v) {
      this.headers.set(k.toLowerCase(), v);
    }
    send(body) {
      this.body = body;
    }
    abort() {
      this.aborted = true;
      this.onabort?.();
    }
    progress(loaded, total) {
      this.upload.onprogress?.({ lengthComputable: true, loaded, total });
    }
    succeed(status, body) {
      this.status = status;
      this.responseText = typeof body === "string" ? body : JSON.stringify(body);
      this.onload?.();
    }
    failNetwork() {
      this.onerror?.();
    }
  }

  const hostPosted = [];
  const hostListeners = new Set();
  const webview = withWebview
    ? {
        postMessage(msg) { hostPosted.push(msg); },
        addEventListener(type, fn) { if (type === "message") hostListeners.add(fn); },
        removeEventListener(type, fn) { if (type === "message") hostListeners.delete(fn); },
      }
    : null;

  const timers = [];
  let timerId = 0;
  const scheduledSetTimeout = manualTimers
    ? (fn, ms = 0) => {
        const id = ++timerId;
        timers.push({ id, fn, ms, active: true });
        return id;
      }
    : (fn, ms = 0) => {
        const t = setTimeout(fn, ms);
        t.unref?.();
        return t;
      };
  const scheduledClearTimeout = manualTimers
    ? (id) => {
        const t = timers.find((x) => x.id === id);
        if (t) t.active = false;
      }
    : clearTimeout;

  const fetchCalls = [];
  const defaultFetch = async (reqUrl, opts = {}) => {
    fetchCalls.push({ url: reqUrl, opts });
    return {
      ok: true,
      status: 200,
      text: async () => "{}",
      json: async () => ({}),
    };
  };

  const navigator = { userAgent: "TestAgent", onLine };
  const ctx = {
    console,
    Math,
    Date,
    BigInt,
    Number,
    String,
    Array,
    Object,
    Map,
    Set,
    Symbol,
    Promise,
    Error,
    RegExp,
    JSON,
    URL,
    URLSearchParams,
    Headers,
    Blob,
    encodeURIComponent,
    decodeURIComponent,
    queueMicrotask,
    requestAnimationFrame: (fn) => { queueMicrotask(fn); return 1; },
    setTimeout: scheduledSetTimeout,
    clearTimeout: scheduledClearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => { store.set(k, String(v)); },
      removeItem: (k) => { store.delete(k); },
    },
    location,
    history,
    navigator,
    document,
    WebSocket: FakeWebSocket,
    XMLHttpRequest: FakeXHR,
    fetch: fetchImpl || defaultFetch,
    matchMedia: () => ({ matches: darkMedia, addEventListener() {}, removeEventListener() {} }),
    getComputedStyle: (el) => ({
      backgroundColor: el.classList.contains("t-dark") ? "rgb(10, 28, 21)" : "rgb(213, 228, 218)",
    }),
    MutationObserver: class {
      constructor(cb) { this.cb = cb; }
      observe() { observers.push(this); }
      disconnect() {
        const i = observers.indexOf(this);
        if (i >= 0) observers.splice(i, 1);
      }
    },
    ResizeObserver: class { observe() {} disconnect() {} },
    HTMLInputElement: Object.assign(function HTMLInputElement() {}, { prototype: { webkitdirectory: true } }),
    CSS: { escape: (s) => String(s), supports: () => true },
    addEventListener: addL(winListeners),
    removeEventListener: remL(winListeners),
    __ferryNoAutoStart: true,
    __ferryHost: ferryHost,
    chrome: webview ? { webview } : undefined,
  };
  ctx.window = ctx;
  ctx.globalThis = ctx;
  ctx.self = ctx;

  vm.createContext(ctx);
  vm.runInContext(uiSource, ctx, { filename: "public/ui.js" });
  vm.runInContext(bridgeSource, ctx, { filename: "public/bridge.js" });
  vm.runInContext(serverSource, ctx, { filename: "public/server.js" });
  vm.runInContext("window.Ferry = Ferry;", ctx);

  return {
    ctx,
    store,
    location,
    replacedUrls,
    sockets,
    xhrs,
    fetchCalls,
    downloads,
    hostPosted,
    timers,
    metaTheme,
    docEl,
    emitDoc: emitL(docListeners),
    emitWin: emitL(winListeners),
    emitHost(msg) {
      for (const fn of [...hostListeners]) fn({ data: msg });
    },
    createHost() {
      const host = ctx.FerryServer.create();
      const app = makeFakeApp(host.S, host.dev);
      app._join = ctx.Ferry.join;
      return { host, app };
    },
  };
}

const msgDto = (id, overrides = {}) => ({
  id,
  kind: "text",
  senderId: "phone-1",
  senderName: "Phone",
  text: `msg ${id}`,
  filename: null,
  size: null,
  deleted: false,
  pinnedAt: null,
  createdAt: 1757000000000 + Number(BigInt(id) % 100000n),
  ...overrides,
});

// ---- version and index.html invariants ----

test("server.js version matches package.json", () => {
  const env = loadEnv();
  assert.equal(env.ctx.FerryServer.VERSION, pkg.version);
});

test("index.html links icons, manifest, theme-color, and scripts in order with no token", () => {
  const themeColors = indexHtml.match(/<meta\s+name="theme-color"[^>]*>/g) || [];
  assert.equal(themeColors.length, 1);
  assert.equal(themeColors[0].includes("media="), false);
  assert.match(indexHtml, /<link\s+rel="icon"\s+href="favicon\.svg"\s+type="image\/svg\+xml">/);
  assert.match(indexHtml, /<link\s+rel="icon"\s+href="favicon-32\.png"\s+type="image\/png"\s+sizes="32x32">/);
  assert.match(indexHtml, /<link\s+rel="apple-touch-icon"\s+href="apple-touch-icon\.png">/);
  assert.match(indexHtml, /<link\s+rel="manifest"\s+href="manifest\.webmanifest">/);
  assert.doesNotMatch(indexHtml, /img\/mark\.svg/);
  assert.doesNotMatch(indexHtml, /token=/i);

  const pos = ["vendor/qrcode.js", "ui.js", "bridge.js", "server.js", "Ferry.start"].map((s) => indexHtml.indexOf(s));
  for (let i = 0; i < pos.length; i++) assert.ok(pos[i] > 0, `missing ${i}`);
  for (let i = 1; i < pos.length; i++) assert.ok(pos[i] > pos[i - 1], `script order wrong at ${i}`);
});

// ---- safe text escaping and links (loaded directly from real public/ui.js) ----

test("ui.js escapes HTML safely and linkifies only http/https addresses", () => {
  const env = loadEnv();
  const fakeApp = Object.assign(Object.create(env.ctx.Ferry.App.prototype), {
    dev: "L",
    broken: new Set(),
    full: new Set(),
    lists: new Set(),
    free: null,
  });
  const renderText = (text) => fakeApp.content({ id: "1", kind: "text", text }, "");

  assert.match(
    renderText("See https://example.com."),
    /<a href="https:\/\/example\.com"[^>]*>https:\/\/example\.com<\/a>\./,
  );
  assert.match(
    renderText('(see https://example.com/page)'),
    /\(see <a href="https:\/\/example\.com\/page"[^>]*>https:\/\/example\.com\/page<\/a>\)/,
  );
  const quoted = renderText('"https://example.com/a?x=1&y=2"');
  assert.match(quoted, /&#34;<a href="https:\/\/example\.com\/a\?x=1&#38;y=2"/);
  const xss = renderText('https://example.com/" onclick="alert(1)<script>bad()</script>');
  assert.doesNotMatch(xss, /<script>/);
  assert.doesNotMatch(xss, /onclick="alert/);
  const jsUrl = renderText("javascript:alert(1)");
  assert.doesNotMatch(jsUrl, /<a\b/);
  assert.equal(env.ctx.Ferry.web("javascript:alert(1)"), false);
  assert.equal(env.ctx.Ferry.web("https://example.com/ok"), true);
});

// ---- SVG not a thumbnail ----

test("SVG and HEIC are excluded from thumbnails while raster images get download src", () => {
  const env = loadEnv({ url: "http://127.0.0.1:8787/" });
  const { host } = env.createHost();
  const { dtoToRow } = host._internal;

  const svg = dtoToRow(msgDto(1, { kind: "file", text: null, filename: "diagram.svg", size: 500 }));
  assert.equal(svg.kind, "file");
  assert.equal(svg.src, undefined);

  const svgUpper = dtoToRow(msgDto(2, { kind: "file", text: null, filename: "ICON.SVG", size: 500 }));
  assert.equal(svgUpper.kind, "file");
  assert.equal(svgUpper.src, undefined);

  const heic = dtoToRow(msgDto(3, { kind: "file", text: null, filename: "photo.heic", size: 5000 }));
  assert.equal(heic.kind, "file");
  assert.equal(heic.src, undefined);

  const png = dtoToRow(msgDto(4, { kind: "file", text: null, filename: "photo.png", size: 4000 }));
  assert.equal(png.kind, "image");
  assert.equal(png.src, "/api/download/4");

  const deletedPng = dtoToRow(msgDto(5, { kind: "file", text: null, filename: "old.png", size: 4000, deleted: true }));
  assert.equal(deletedPng.gone, 1);
  assert.equal(deletedPng.src, undefined);

  host.destroy();
});

// ---- token extraction, URL cleanup, pair(), and names ----

test("token is read from ?token= and #<token> and stripped from the address bar", () => {
  const tok = "AbCdEfGhIjKlMnOpQrStUvWxYz012345";
  for (const url of [
    `http://192.168.1.4:8787/?token=${tok}&keep=1`,
    `http://192.168.1.4:8787/#${tok}`,
  ]) {
    const env = loadEnv({ url });
    const { host } = env.createHost();
    assert.equal(host.dev, "P");
    assert.equal(env.store.get("ferry_token"), tok);
    assert.equal(host.S.paired, true);
    assert.equal(host.S.code, tok);
    assert.equal(env.replacedUrls.length, 1);
    assert.equal(env.location.href.includes(tok), false);
    host.destroy();
  }
});

test("already-paired phone stays paired without token in URL and normalizes default names", () => {
  const env = loadEnv({
    url: "http://192.168.1.4:8787/",
    storage: {
      ferry_token: "existing-token-value-1234567890",
      ferry_device: JSON.stringify({ id: "p-1", name: "Phone" }),
      ferry_draft_v1: "migrated draft text",
    },
  });
  const { host } = env.createHost();
  assert.equal(host.dev, "P");
  assert.equal(host.S.paired, true);
  assert.equal(host.S.names.P, "phone");
  assert.equal(host.S.names.L, "laptop");
  assert.equal(env.store.get("fy.draft.P"), "migrated draft text");
  assert.equal(env.store.has("ferry_draft_v1"), false);
  host.destroy();
});

test("pair() accepts ?token= link, #token link, and bare code, and rejects bad tokens", async () => {
  const valid = "ValidToken1234567890123456789012";
  const env = loadEnv({
    url: "http://192.168.1.4:8787/",
    fetchImpl: async (reqUrl, opts) => {
      const h = new Headers(opts?.headers || {});
      if (String(reqUrl).startsWith("/api/info")) {
        const ok = h.get("X-Ferry-Token") === valid;
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            port: 8787,
            ips: ["192.168.1.4"],
            urls: ok ? [`http://192.168.1.4:8787?token=${valid}`] : ["http://192.168.1.4:8787"],
            primary: ok ? `http://192.168.1.4:8787?token=${valid}` : null,
            auth: { required: true, paired: ok },
          }),
        };
      }
      return { ok: true, status: 200, text: async () => "[]" };
    },
  });
  const { host, app } = env.createHost();
  host.attach(app);

  assert.equal(await host.back.pair("wrong-code"), false);
  assert.equal(host.S.paired, false);

  for (const input of [
    `http://192.168.1.4:8787/?token=${valid}`,
    `http://192.168.1.4:8787/#${valid}`,
    valid,
  ]) {
    await host.back.unpair();
    assert.equal(host.S.paired, false);
    assert.equal(await host.back.pair(input), true);
    assert.equal(host.S.paired, true);
    assert.equal(env.store.get("ferry_token"), valid);
  }
  host.destroy();
});

// ---- sync order, events during load, stale answers ----

test("older history response is kept when newer request fails, then retried; stale older answer ignored", async () => {
  const pending = [];
  const env = loadEnv({
    url: "http://127.0.0.1:8787/",
    manualTimers: true,
    fetchImpl: (reqUrl) => new Promise((resolve, reject) => pending.push({ url: reqUrl, resolve, reject })),
  });
  const { host, app } = env.createHost();
  const { loadHistory, historyStale, connectWS } = host._internal;

  // Open a live WS so retry timer fires
  connectWS();
  env.sockets[0].open();
  // Drain the ws.onopen calls (messages, pins, info)
  const [openMsg, openPins, openInfo] = pending.splice(0, 3);
  openMsg.resolve({ ok: true, status: 200, text: async () => JSON.stringify([msgDto(1)]) });
  openPins.resolve({ ok: true, status: 200, text: async () => "[]" });
  openInfo.resolve({ ok: true, status: 200, text: async () => JSON.stringify({ port: 8787, ips: [], urls: [], primary: null, auth: { required: true, paired: true } }) });
  host.attach(app);
  // Drain attach's initial requests
  for (const req of pending.splice(0)) {
    const body = req.url === "/api/messages" ? JSON.stringify([msgDto(1)]) : req.url === "/api/pins" ? "[]" : "{}";
    req.resolve({ ok: true, status: 200, text: async () => body });
  }
  await new Promise(setImmediate);

  // Two overlapping history loads: newer fails, older succeeds -> older is kept and retry is scheduled
  const a = loadHistory();
  const b = loadHistory();
  assert.equal(pending.length, 2);
  pending[1].reject(new Error("network"));
  await assert.rejects(b);
  pending[0].resolve({ ok: true, status: 200, text: async () => JSON.stringify([msgDto(1), msgDto(2)]) });
  await a;
  assert.deepEqual(Array.from(host.S.items, (i) => i.id), ["1", "2"]);
  assert.equal(historyStale(), true);

  // Fire retry timer -> fetches fresh list
  const retryTimer = env.timers.find((t) => t.active);
  assert.ok(retryTimer, "retry timer should be scheduled");
  retryTimer.fn();
  assert.equal(pending.length, 3);
  pending[2].resolve({ ok: true, status: 200, text: async () => JSON.stringify([msgDto(1), msgDto(2), msgDto(3)]) });
  await new Promise(setImmediate);
  assert.deepEqual(Array.from(host.S.items, (i) => i.id), ["1", "2", "3"]);
  assert.equal(historyStale(), false);

  // Stale older response never overwrites newer response
  pending.length = 0;
  const c = loadHistory();
  const d = loadHistory();
  pending[1].resolve({ ok: true, status: 200, text: async () => JSON.stringify([msgDto(1), msgDto(2), msgDto(3), msgDto(4)]) });
  await d;
  pending[0].resolve({ ok: true, status: 200, text: async () => JSON.stringify([msgDto(1)]) });
  await c;
  assert.deepEqual(Array.from(host.S.items, (i) => i.id), ["1", "2", "3", "4"]);

  host.destroy();
});

test("WS message events arriving during a history load are kept on top of the snapshot", async () => {
  const pending = [];
  const env = loadEnv({
    url: "http://127.0.0.1:8787/",
    fetchImpl: (reqUrl) => new Promise((resolve, reject) => pending.push({ url: reqUrl, resolve, reject })),
  });
  const { host, app } = env.createHost();
  host.attach(app);

  // Complete initial load with message 1
  for (const req of pending.splice(0)) {
    const body = req.url === "/api/messages" ? JSON.stringify([msgDto(1)]) : req.url === "/api/pins" ? "[]" : "{}";
    req.resolve({ ok: true, status: 200, text: async () => body });
  }
  await new Promise(setImmediate);

  // Open WS -> triggers resync loadHistory()
  env.sockets[0].open();
  const reloadReq = pending.find((r) => r.url === "/api/messages");
  assert.ok(reloadReq);

  // While reloadReq is still in flight, WS delivers message 2
  env.sockets[0].receive({ type: "message", message: msgDto(2, { text: "live during load" }) });
  assert.deepEqual(Array.from(host.S.items, (i) => i.id), ["1", "2"]);

  // Now the older snapshot (containing only message 1) resolves -> message 2 must survive!
  reloadReq.resolve({ ok: true, status: 200, text: async () => JSON.stringify([msgDto(1)]) });
  for (const r of pending) {
    if (r !== reloadReq) r.resolve({ ok: true, status: 200, text: async () => (r.url === "/api/pins" ? "[]" : "{}") });
  }
  await new Promise(setImmediate);
  assert.deepEqual(Array.from(host.S.items, (i) => i.id), ["1", "2"]);
  host.destroy();
});

test("late pins response does not undo a newer WS pins event", async () => {
  const pending = [];
  const env = loadEnv({
    url: "http://127.0.0.1:8787/",
    fetchImpl: (reqUrl) => new Promise((resolve, reject) => pending.push({ url: reqUrl, resolve, reject })),
  });
  const { host, app } = env.createHost();
  host.attach(app);
  for (const req of pending.splice(0)) {
    const body = req.url === "/api/messages" ? JSON.stringify([msgDto(1), msgDto(2)]) : req.url === "/api/pins" ? "[]" : "{}";
    req.resolve({ ok: true, status: 200, text: async () => body });
  }
  await new Promise(setImmediate);

  const load = host._internal.loadPins();
  host._internal.applyPins([msgDto(2, { pinnedAt: 500 })]);
  pending[0].resolve({ ok: true, status: 200, text: async () => JSON.stringify([msgDto(1, { pinnedAt: 400 })]) });
  await load;

  assert.equal(host.S.items.find((i) => i.id === "1").pinned, 0);
  assert.equal(host.S.items.find((i) => i.id === "2").pinned, 1);
  host.destroy();
});

// ---- no duplicate after send & failed send keeps text ----

test("sendText never duplicates when WS echoes the message, and failed send keeps textarea text", async () => {
  let shouldFail = false;
  const env = loadEnv({
    url: "http://127.0.0.1:8787/",
    fetchImpl: async (reqUrl, opts) => {
      if (reqUrl === "/api/messages" && opts?.method === "POST") {
        if (shouldFail) return { ok: false, status: 500, text: async () => '{"error":"boom"}' };
        return { ok: true, status: 200, text: async () => '{"ok":true,"id":77}' };
      }
      if (reqUrl === "/api/messages") return { ok: true, status: 200, text: async () => "[]" };
      if (reqUrl === "/api/pins") return { ok: true, status: 200, text: async () => "[]" };
      return { ok: true, status: 200, text: async () => "{}" };
    },
  });
  const { host, app } = env.createHost();
  host.S.paired = true;
  host.attach(app);
  await new Promise(setImmediate);
  env.sockets[0].open();
  await new Promise(setImmediate);

  // Send succeeds and WS echoes same id 77 -> appears exactly once
  await host.back.sendText("hello world");
  env.sockets[0].receive({
    type: "message",
    message: msgDto(77, { senderId: host._internal.device.id, senderName: "Laptop", text: "hello world" }),
  });
  assert.deepEqual(Array.from(host.S.items, (i) => i.id), ["77"]);

  // Real ui.js App.prototype.send keeps text when sendText rejects
  shouldFail = true;
  const noteEl = { textContent: "", hidden: true };
  const realIo = env.ctx.Ferry.bridge("L", host.back);
  const uiApp = Object.assign(Object.create(env.ctx.Ferry.App.prototype), {
    dev: "L",
    S: host.S,
    io: realIo,
    ta: { value: "keep this draft", focus() {} },
    root: { querySelector: () => noteEl },
    sending: false,
    typed() {},
    toList() {},
    render() {},
    say(t) { noteEl.textContent = t; noteEl.hidden = false; },
  });
  await uiApp.send();
  assert.equal(uiApp.ta.value, "keep this draft");
  assert.match(noteEl.textContent, /still here/);

  host.destroy();
});

// ---- auth rotation & refused token vs unreachable laptop ----

test("auth rotation unpairs phone but not laptop, and newCode() does not unpair initiator", async () => {
  const newTok = "RotatedToken12345678901234567890";
  // Phone receives rotated broadcast -> unpaired
  const phoneEnv = loadEnv({
    url: "http://192.168.1.4:8787/",
    storage: { ferry_token: "OldToken123456789012345678901234" },
  });
  const { host: phone, app: phoneApp } = phoneEnv.createHost();
  phone.attach(phoneApp);
  phoneEnv.sockets[0].open();
  phoneEnv.sockets[0].receive({ type: "auth", action: "rotated" });
  assert.equal(phone.S.paired, false);
  phone.destroy();

  // Laptop receives rotated broadcast -> stays paired unless newCode() explicitly rotated
  const lapEnv = loadEnv({
    url: "http://127.0.0.1:8787/",
    storage: { ferry_laptop_paired_v1: "1" },
    fetchImpl: async (reqUrl) => {
      if (reqUrl === "/api/auth/rotate") {
        return {
          ok: true,
          status: 200,
          text: async () => JSON.stringify({
            ok: true,
            info: {
              port: 8787,
              ips: ["192.168.1.4"],
              urls: [`http://192.168.1.4:8787?token=${newTok}`],
              primary: `http://192.168.1.4:8787?token=${newTok}`,
              auth: { required: true, paired: true },
            },
          }),
        };
      }
      if (reqUrl === "/api/messages" || reqUrl === "/api/pins") return { ok: true, status: 200, text: async () => "[]" };
      return { ok: true, status: 200, text: async () => "{}" };
    },
  });
  const { host: lap, app: lapApp } = lapEnv.createHost();
  lap.attach(lapApp);
  lapEnv.sockets[0].open();
  lapEnv.sockets[0].receive({ type: "auth", action: "rotated" });
  assert.equal(lap.S.paired, true);

  // Laptop calls newCode() -> updates S.code, sets paired=false until a phone connects again
  await lap.back.newCode();
  assert.equal(lap.S.code, newTok);
  assert.equal(lap.S.paired, false);
  assert.equal(lapEnv.store.has("ferry_laptop_paired_v1"), false);
  lap.destroy();
});

test("old phone items do not undo a replaced code; a new one does", async () => {
  const rows = [{ id: 7, kind: "text", text: "old", senderId: "phone-1", senderName: "Phone", createdAt: 1 }];
  const env = loadEnv({
    url: "http://127.0.0.1:8787/",
    fetchImpl: async (reqUrl) => ({
      ok: true, status: 200,
      text: async () => reqUrl === "/api/messages" ? JSON.stringify(rows) : reqUrl === "/api/pins" ? "[]" : "{}",
    }),
  });
  const { host, app } = env.createHost();
  host.attach(app);
  await host._internal.loadHistory();
  assert.equal(host.S.paired, true);
  await host.back.newCode();
  await host._internal.loadHistory();
  assert.equal(host.S.paired, false);
  rows.push({ ...rows[0], id: 8, text: "new", createdAt: 2 });
  await host._internal.loadHistory();
  assert.equal(host.S.paired, true);
  host.destroy();
});

test("phone tells a refused token apart from an unreachable laptop on socket close", async () => {
  // Refused token -> /api/info says paired: false -> unpairs
  const refusedEnv = loadEnv({
    url: "http://192.168.1.4:8787/",
    storage: { ferry_token: "bad-token-1234567890123456789012" },
    manualTimers: true,
    fetchImpl: async (reqUrl) => {
      if (reqUrl === "/api/info") {
        return { ok: true, status: 200, text: async () => JSON.stringify({ auth: { required: true, paired: false }, ips: [], urls: [], primary: null }) };
      }
      return { ok: false, status: 401, text: async () => '{"error":"pairing required"}' };
    },
  });
  const { host: h1 } = refusedEnv.createHost();
  h1._internal.connectWS();
  refusedEnv.sockets[0].close();
  await new Promise(setImmediate);
  assert.equal(h1.S.paired, false);
  h1.destroy();

  // Unreachable laptop -> /api/info throws -> stays paired, link is 're'
  const offlineEnv = loadEnv({
    url: "http://192.168.1.4:8787/",
    storage: { ferry_token: "good-token-123456789012345678901" },
    manualTimers: true,
    fetchImpl: async () => { throw new Error("ECONNREFUSED"); },
  });
  const { host: h2 } = offlineEnv.createHost();
  h2._internal.connectWS();
  offlineEnv.sockets[0].close();
  await new Promise(setImmediate);
  assert.equal(h2.S.paired, true);
  assert.equal(h2.S.link, "re");
  h2.destroy();
});

// ---- read marker migration, reset, and unseen persistence ----

test("read marker migrates from ferry_last_read_message_id_v1, handles first run and DB reset, and saves on unseen changes", async () => {
  const makeServer = (storedRead, msgs) => {
    const env = loadEnv({
      url: "http://127.0.0.1:8787/",
      storage: storedRead !== null ? { ferry_last_read_message_id_v1: storedRead } : {},
      fetchImpl: async (reqUrl) => {
        if (reqUrl === "/api/messages") return { ok: true, status: 200, text: async () => JSON.stringify(msgs) };
        if (reqUrl === "/api/pins") return { ok: true, status: 200, text: async () => "[]" };
        return { ok: true, status: 200, text: async () => "{}" };
      },
    });
    const { host, app } = env.createHost();
    host.attach(app);
    return { env, host, app };
  };

  // First run: nothing is new, marker set to newest ID
  {
    const { env, host, app } = makeServer(null, [msgDto(10), msgDto(11)]);
    await new Promise(setImmediate);
    assert.deepEqual([...app.unseen], []);
    assert.equal(env.store.get("ferry_last_read_message_id_v1"), "11");
    host.destroy();
  }

  // Returning user: items > storedRead from other device are unseen; clearing updates marker
  {
    const { env, host, app } = makeServer("10", [msgDto(10), msgDto(11), msgDto(12)]);
    await new Promise(setImmediate);
    assert.deepEqual([...app.unseen], ["11", "12"]);
    assert.equal(env.store.get("ferry_last_read_message_id_v1"), "10");

    app.unseen.delete("11");
    await new Promise(setImmediate);
    assert.equal(env.store.get("ferry_last_read_message_id_v1"), "11");

    app.unseen.delete("12");
    await new Promise(setImmediate);
    assert.equal(env.store.get("ferry_last_read_message_id_v1"), "12");
    host.destroy();
  }

  // DB reset: stored marker above newest ID -> treated as first run
  {
    const { env, host, app } = makeServer("500", [msgDto(1), msgDto(2)]);
    await new Promise(setImmediate);
    assert.deepEqual([...app.unseen], []);
    assert.equal(env.store.get("ferry_last_read_message_id_v1"), "2");
    host.destroy();
  }
});

// ---- IDs above 2^53 as strings ----

test("IDs above 2^53 stay exact strings across JSON parse, history, WS, and delete", async () => {
  const id1 = "9007199254740993";
  const id2 = "9007199254740995";
  const deleteBodies = [];
  const env = loadEnv({
    url: "http://127.0.0.1:8787/",
    fetchImpl: async (reqUrl, opts) => {
      if (reqUrl === "/api/messages" && opts?.method === "DELETE") {
        deleteBodies.push(opts.body);
        return { ok: true, status: 200, text: async () => '{"ok":true,"deleted":1}' };
      }
      if (reqUrl === "/api/messages") {
        // Raw JSON with unquoted >2^53 integers, as SQLite/Kestrel int64 emits
        return {
          ok: true,
          status: 200,
          text: async () => `[{"id":${id1},"kind":"text","senderId":"phone-1","senderName":"Phone","text":"big","filename":null,"size":null,"deleted":false,"pinnedAt":null,"createdAt":1757000000000}]`,
        };
      }
      if (reqUrl === "/api/pins") return { ok: true, status: 200, text: async () => "[]" };
      return { ok: true, status: 200, text: async () => "{}" };
    },
  });
  const { host, app } = env.createHost();
  host.attach(app);
  await new Promise(setImmediate);

  assert.equal(host.S.items[0].id, id1);
  assert.equal(typeof host.S.items[0].id, "string");

  env.sockets[0].open();
  env.sockets[0].receive(`{"type":"message","message":{"id":${id2},"kind":"text","senderId":"phone-1","senderName":"Phone","text":"bigger","filename":null,"size":null,"deleted":false,"pinnedAt":null,"createdAt":1757000001000}}`);
  assert.equal(host.S.items.some((i) => i.id === id2), true);

  await host.back.remove([id1, id2], { keepFile: true });
  assert.equal(deleteBodies[0], `{"ids":[${id1},${id2}],"deleteFiles":false}`);
  assert.equal(host.S.items.length, 0);
  host.destroy();
});

// ---- remove() chunking >1000 IDs ----

test("remove() chunks more than 1000 IDs into separate DELETE requests", async () => {
  const calls = [];
  const env = loadEnv({
    url: "http://127.0.0.1:8787/",
    fetchImpl: async (reqUrl, opts) => {
      if (reqUrl === "/api/messages" && opts?.method === "DELETE") {
        calls.push(JSON.parse(opts.body));
        return { ok: true, status: 200, text: async () => '{"ok":true}' };
      }
      return { ok: true, status: 200, text: async () => "[]" };
    },
  });
  const { host, app } = env.createHost();
  host.attach(app);
  const manyIds = Array.from({ length: 2050 }, (_, i) => String(i + 1));
  await host.back.remove(manyIds, { keepFile: false });
  assert.deepEqual(calls.map((c) => c.ids.length), [1000, 1000, 50]);
  assert.equal(calls.every((c) => c.deleteFiles === true), true);
  host.destroy();
});

// ---- upload queue: serial order, byte progress, cancel, retry, 1 GiB limit, ID swap ----

test("upload queue uploads serially with progress, supports cancel and retry, swaps ID without jump, and refuses >1 GiB", async () => {
  const env = loadEnv({ url: "http://127.0.0.1:8787/" });
  const { host, app } = env.createHost();
  host.attach(app);
  await new Promise(setImmediate);

  // Refuse > 1 GiB
  await assert.rejects(
    host.back.sendFiles({ name: "huge.bin", size: 1024 * 1024 * 1024 + 1, kind: "file", raw: { size: 1024 * 1024 * 1024 + 1 } }),
    /1 GB/,
  );

  // Enqueue two files: only the first starts immediately
  await host.back.sendFiles({ name: "first.txt", size: 1000, kind: "file", raw: new Blob(["a".repeat(1000)]) });
  await host.back.sendFiles({ name: "second.txt", size: 2000, kind: "file", raw: new Blob(["b".repeat(2000)]) });
  assert.equal(env.xhrs.length, 1);
  assert.match(env.xhrs[0].url, /name=first\.txt/);

  // Real byte progress updates x.p
  const firstTempId = host.S.items[0].id;
  const secondTempId = host.S.items[1].id;
  env.xhrs[0].progress(500, 1000);
  assert.equal(host.S.items[0].x.p, 0.5);

  // Network error sets failed state with why, and starts the second queued file
  env.xhrs[0].failNetwork();
  assert.equal(host.S.items[0].x.s, "fail");
  assert.ok(host.S.items[0].x.why.length > 0);
  assert.equal(env.xhrs.length, 2);
  assert.match(env.xhrs[1].url, /name=second\.txt/);

  // Cancel the active second upload -> aborts XHR and removes ticket
  await host.back.cancel(secondTempId);
  assert.equal(env.xhrs[1].aborted, true);
  assert.equal(host.S.items.some((i) => i.id === secondTempId), false);

  // Retry the failed first upload -> succeeds and swaps tempId -> serverId preserving DOM node
  const fakeNode = { key: "i" + firstTempId, dataset: { id: firstTempId } };
  app.nodes.set("i" + firstTempId, fakeNode);
  await host.back.retry(firstTempId);
  assert.equal(env.xhrs.length, 3);
  env.xhrs[2].succeed(200, { ok: true, id: 505 });

  assert.equal(host.S.items.length, 1);
  assert.equal(host.S.items[0].id, "505");
  assert.equal(host.S.items[0].x, undefined);
  assert.equal(app.nodes.get("i505"), fakeNode);
  assert.equal(fakeNode.dataset.id, "505");
  host.destroy();
});

// ---- host ops and events with fake chrome.webview ----

test("host ops round-trip over chrome.webview, handle events, timeout, and sync theme/busy/ready", async () => {
  const env = loadEnv({
    url: "http://127.0.0.1:8787/",
    withWebview: true,
    ferryHost: {
      v: 1,
      device: { id: "win-1", name: "Laptop" },
      version: "0.18.0",
      keyTaken: false,
      serverFailed: false,
      theme: "dark",
    },
    fetchImpl: async (reqUrl) => {
      if (reqUrl === "/api/messages" || reqUrl === "/api/pins") return { ok: true, status: 200, text: async () => "[]" };
      return { ok: true, status: 200, text: async () => "{}" };
    },
  });
  const { host, app } = env.createHost();
  assert.equal(host.dev, "L");
  assert.equal(host.S.version, "0.18.0");
  host.attach(app);
  await new Promise(setImmediate);

  // Theme and ready ops sent at startup
  const themeMsg = env.hostPosted.find((m) => m.op === "theme");
  assert.ok(themeMsg);
  assert.equal(themeMsg.args.dark, true);
  assert.equal(themeMsg.args.bg, "#0a1c15");
  const readyMsg = env.hostPosted.find((m) => m.op === "ready");
  assert.ok(readyMsg);

  // Op round-trips: open, folder, saveas (cancelled), path, copyimage, copy, link, window, rename
  const answerLast = (ok, value, error) => {
    const req = env.hostPosted.at(-1);
    env.emitHost(ok ? { re: req.id, ok: true, value } : { re: req.id, ok: false, error });
    return req;
  };

  const pOpen = host.back.file("open", { id: "42", name: "a.pdf" });
  const rOpen = answerLast(true);
  assert.equal(rOpen.op, "open");
  assert.deepEqual({ ...rOpen.args }, { messageId: "42" });
  await pOpen;

  const pSave = host.back.file("saveas", { id: "42", name: "a.pdf" });
  const rSave = answerLast(true, "cancelled");
  assert.equal(rSave.op, "saveas");
  assert.equal(await pSave, "cancelled");

  const pCopy = host.back.copy("secret");
  const rCopy = answerLast(true);
  assert.equal(rCopy.op, "copy");
  assert.deepEqual({ ...rCopy.args }, { text: "secret" });
  await pCopy;

  const pLink = host.back.link("ftp://bad");
  answerLast(false, undefined, "bad scheme");
  await assert.rejects(pLink, /bad scheme/);

  const pWin = host.back.window("hide");
  const rWin = answerLast(true);
  assert.equal(rWin.op, "window");
  assert.deepEqual({ ...rWin.args }, { do: "hide" });
  await pWin;

  const pRename = host.back.rename("Work Laptop");
  const rRename = answerLast(true);
  assert.equal(rRename.op, "rename");
  assert.deepEqual({ ...rRename.args }, { name: "Work Laptop" });
  await pRename;

  // Host events: active, focus, settings, keyTaken
  env.emitHost({ ev: "active", on: false });
  assert.equal(host.back.active(), false);
  assert.equal(app.settles, 1);
  env.emitHost({ ev: "active", on: true });
  assert.equal(host.back.active(), true);

  env.emitHost({ ev: "focus" });
  assert.equal(app.ta.focused, true);

  env.emitHost({ ev: "settings" });
  assert.equal(app.mode, "settings");

  env.emitHost({ ev: "keyTaken", on: true });
  assert.equal(host.S.keyTaken, true);

  // Theme class change triggers theme op and meta theme-color update
  env.docEl.className = "t-light";
  const lightTheme = env.hostPosted.filter((m) => m.op === "theme").at(-1);
  assert.equal(lightTheme.args.dark, false);
  assert.equal(lightTheme.args.bg, "#d5e4da");
  assert.equal(env.metaTheme.attrs.content, "#d5e4da");

  host.destroy();
});

test("loopback in an ordinary browser rejects host-only actions and uses HTTP open/reveal and download", async () => {
  const calls = [];
  const env = loadEnv({
    url: "http://127.0.0.1:8787/",
    fetchImpl: async (reqUrl, opts) => {
      calls.push({ url: reqUrl, method: opts?.method || "GET" });
      return { ok: true, status: 200, text: async () => "{}" };
    },
  });
  const { host } = env.createHost();
  assert.equal(host.dev, "L");
  await assert.rejects(host.back.window("hide"));
  await assert.rejects(host.back.file("path", { id: "9" }));
  await assert.rejects(host.back.file("copyimage", { id: "9" }));

  await host.back.file("open", { id: "9", name: "a.pdf" });
  await host.back.file("folder", { id: "9", name: "a.pdf" });
  await host.back.file("saveas", { id: "9", name: "a.pdf" });
  assert.deepEqual(calls, [
    { url: "/api/open/9", method: "POST" },
    { url: "/api/reveal/9", method: "POST" },
  ]);
  assert.equal(env.downloads.length, 1);
  assert.equal(env.downloads[0].href, "/api/download/9");
  host.destroy();
});

test("host ops time out after 30 s except saveas dialog", async () => {
  const env = loadEnv({
    url: "http://127.0.0.1:8787/",
    withWebview: true,
    manualTimers: true,
    ferryHost: { v: 1, device: { id: "win-1", name: "Laptop" }, version: "0.18.0", keyTaken: false, serverFailed: false, theme: null },
  });
  const { host } = env.createHost();

  const pOpen = host.back.file("open", { id: "1" });
  const openTimer = env.timers.find((t) => t.active && t.ms === 30000);
  assert.ok(openTimer, "non-dialog op should schedule 30 s timeout");
  openTimer.fn();
  await assert.rejects(pOpen, /timeout/);

  const beforeTimers = env.timers.filter((t) => t.active && t.ms === 30000).length;
  const pSave = host.back.file("saveas", { id: "1" });
  const afterTimers = env.timers.filter((t) => t.active && t.ms === 30000).length;
  assert.equal(afterTimers, beforeTimers, "saveas dialog must not schedule a 30 s timeout");
  const req = env.hostPosted.at(-1);
  env.emitHost({ re: req.id, ok: true, value: "saved" });
  assert.equal(await pSave, "saved");
  host.destroy();
});

test("link state follows off/re/away/on rules on phone and laptop", () => {
  // Phone offline -> 'off'; online + socket closed -> 're'; socket open -> 'on'
  const pEnv = loadEnv({
    url: "http://192.168.1.4:8787/",
    storage: { ferry_token: "ValidToken1234567890123456789012" },
    onLine: false,
  });
  const { host: phone, app: phoneApp } = pEnv.createHost();
  assert.equal(phone.S.link, "off");
  pEnv.ctx.navigator.onLine = true;
  phone.attach(phoneApp);
  pEnv.emitWin("online");
  assert.equal(phone.S.link, "re");
  pEnv.sockets[0].open();
  assert.equal(phone.S.link, "on");
  phone.destroy();

  // Laptop socket closed -> 're'; open without phone -> 'away'; phone joins presence -> 'on'
  const lEnv = loadEnv({ url: "http://127.0.0.1:8787/" });
  const { host: lap, app: lapApp } = lEnv.createHost();
  lap.attach(lapApp);
  assert.equal(lap.S.link, "re");
  lEnv.sockets[0].open();
  assert.equal(lap.S.link, "away");
  lEnv.sockets[0].receive({ type: "presence", presence: [{ id: "phone-1", name: "Phone" }] });
  assert.equal(lap.S.link, "on");
  assert.equal(lap.S.paired, true);
  assert.equal(lap.S.names.P, "phone");
  lap.destroy();
});

test("pairTicket keeps full token in url/QR while shortening displayed code for long tokens", () => {
  const env = loadEnv({ url: "http://127.0.0.1:8787/" });
  const longToken = "AbCdEfGhIjKlMnOpQrStUvWxYz012345";
  const fakeApp = Object.assign(Object.create(env.ctx.Ferry.App.prototype), {
    dev: "L",
    S: { urls: ["192.168.1.4:8787"], code: longToken },
    pick: {},
    copied: false,
  });
  assert.equal(fakeApp.url, `http://192.168.1.4:8787/#${longToken}`);
  const html = fakeApp.pairTicket();
  assert.match(html, /#AbCd…2345/);
  assert.match(html, /<time>AbCd…2345<\/time>/);
  assert.equal(html.includes(longToken), false);
});

test("cleanup posts the ids the user saw and reloads history", async () => {
  const calls = [];
  const env = loadEnv({
    url: "http://127.0.0.1:8787/",
    fetchImpl: async (reqUrl, opts) => {
      calls.push({ url: reqUrl, method: opts?.method || "GET", body: opts?.body });
      if (reqUrl === "/api/messages" || reqUrl === "/api/pins") return { ok: true, status: 200, text: async () => "[]" };
      return { ok: true, status: 200, text: async () => '{"ok":true,"removed":1,"freedBytes":100}' };
    },
  });
  const { host, app } = env.createHost();
  host.attach(app);
  await new Promise(setImmediate);
  calls.length = 0;

  await host.back.cleanup(["1"]);
  assert.equal(calls[0].url, "/api/cleanup");
  assert.equal(calls[0].method, "POST");
  assert.deepEqual(JSON.parse(calls[0].body), { days: 0, ids: [1] });
  assert.ok(calls.some((c) => c.url === "/api/messages" && c.method === "GET"));
  host.destroy();
});

// ---- uploads whose answer got lost ----

function uploadEnv() {
  const rows = [];
  let online = true;
  const env = loadEnv({
    url: "http://127.0.0.1:8787/",
    fetchImpl: async (reqUrl) => {
      if (!online) throw new Error("offline");
      return { ok: true, status: 200, text: async () => reqUrl === "/api/messages" ? JSON.stringify(rows) : reqUrl === "/api/pins" ? "[]" : "{}" };
    },
  });
  const { host, app } = env.createHost();
  const file = (name, size) => ({ name, size, kind: "file", raw: new Blob(["a".repeat(size)]) });
  const dto = (id, name, size) => ({ id, kind: "file", filename: name, size, senderId: host._internal.device.id, senderName: "Laptop", createdAt: id });
  return { env, host, app, rows, file, dto, setOnline: (v) => { online = v; } };
}

test("retry does not send a file again when it arrived but its answer was lost", async () => {
  const { env, host, app, rows, file, dto, setOnline } = uploadEnv();
  host.attach(app);
  await host._internal.loadHistory();
  await host.back.sendFiles(file("a:b.txt", 10));
  env.xhrs[0].failNetwork();
  const temp = host.S.items[0].id;

  // No list, no retry: sending blind could store the file twice.
  setOnline(false);
  await host.back.retry(temp);
  assert.equal(host.S.items[0].x.s, "fail");
  assert.equal(env.xhrs.length, 1);

  setOnline(true);
  rows.push(dto(5, "a_b.txt", 10));
  await host.back.retry(temp);
  assert.equal(env.xhrs.length, 1);
  assert.equal(host.S.items.length, 1);
  assert.equal(host.S.items[0].id, "5");
  assert.equal(host.S.items[0].x, undefined);
  host.destroy();
});

test("an older file with the same name and size does not count as the upload", async () => {
  const { env, host, app, rows, file, dto } = uploadEnv();
  rows.push(dto(4, "same.txt", 10));
  host.attach(app);
  await host._internal.loadHistory();
  await host.back.sendFiles(file("same.txt", 10));
  env.xhrs[0].failNetwork();
  await host.back.retry(host.S.items.find((i) => i.x).id);
  assert.equal(env.xhrs.length, 2);
  host.destroy();
});

test("a batch that stopped halfway shows its sent files once after a reload, and cancel keeps them", async () => {
  const { env, host, app, rows, file, dto } = uploadEnv();
  host.attach(app);
  await host._internal.loadHistory();
  await host.back.sendFiles({ kind: "batch", name: "2 files", files: [file("one.txt", 10), file("two.txt", 20)] });
  env.xhrs[0].succeed(200, { ok: true, id: 5 });
  env.xhrs[1].failNetwork();
  rows.push(dto(5, "one.txt", 10));
  await host._internal.loadHistory();
  assert.equal(host.S.items.length, 1);
  assert.equal(host.S.items[0].x.s, "fail");
  assert.equal(host.S.items[0].x.done, 1);
  await host.back.cancel(host.S.items[0].id);
  assert.deepEqual([...host.S.items].map((i) => i.id), ["5"]);
  host.destroy();
});

test("a refused code is forgotten by the phone", async () => {
  const env = loadEnv({
    storage: { ferry_token: "old-token-12345678901234567890123" },
    fetchImpl: async () => ({ ok: false, status: 401, text: async () => "{}" }),
  });
  const { host, app } = env.createHost();
  host.attach(app);
  await host._internal.loadHistory().catch(() => {});
  assert.equal(host.S.paired, false);
  assert.equal(env.store.has("ferry_token"), false);
  assert.equal(host.S.code, "");
  host.destroy();
});

test("pins count files, and a cancelled save does not say it saved", async () => {
  const env = loadEnv();
  const App = env.ctx.Ferry.App;
  const app = (items) => {
    const a = Object.create(App.prototype);
    a.said = []; a.sent = [];
    Object.assign(a, {
      S: { items }, dev: "L", flash: {}, unseen: new Set(), fresh: new Set(), punched: new Set(),
      item: (id) => items.find((i) => i.id === id), why: () => "", render() {}, live() {},
      say: (t) => a.said.push(t), mark(id, v, s) { a.flash[id] = { v, s }; },
      io: { pin: async (list) => { a.sent.push(list.length); }, act: async () => "cancelled" },
    });
    return a;
  };
  const files = (id, n, pinned) => ({ id, from: "P", kind: "set", pinned, parts: Array.from({ length: n }, (_, k) => ({ id: id + k, pinned })) });
  let a = app([files("a", 4, 1), files("b", 2, 0)]);
  await a.pin("b");
  assert.deepEqual(a.sent, []);
  assert.match(a.said[0], /Unpin one first/);
  a = app([files("c", 6, 0)]);
  await a.pin("c");
  assert.match(a.said[0], /has 6 files/);
  a = app([files("a", 3, 1), files("b", 2, 0)]);
  await a.pin("b");
  assert.deepEqual(a.sent, [2]);

  a = app([{ id: "f", from: "P", kind: "file", name: "x.pdf" }]);
  await a.run("saveas", "f");
  assert.equal(a.flash.f, undefined);
  assert.equal(a.punched.size, 0);
});

/* a browser that makes a picture of any video, except the ones named in bad */
function withVideo(env, bad = {}) {
  const make = env.ctx.document.createElement;
  const asked = [];
  env.ctx.document.createElement = (tag) => {
    const el = make(tag);
    if (tag === "video") {
      Object.assign(el, {
        canPlayType: () => "maybe", load() {}, removeAttribute() {}, duration: 6, videoWidth: 1920, videoHeight: 1080,
      });
      Object.defineProperty(el, "src", { set(u) {
        const id = /download\/(\d+)/.exec(u)[1];
        asked.push(id);
        queueMicrotask(() => {
          if (!bad[id]) return el.onloadedmetadata();
          el.error = { code: bad[id] };
          el.onerror();
        });
      } });
      Object.defineProperty(el, "currentTime", { set() { queueMicrotask(() => el.onseeked()); } });
    }
    if (tag === "canvas") {
      el.getContext = () => ({ drawImage() {} });
      el.toBlob = (cb) => cb(new Blob(["x"], { type: "image/jpeg" }));
    }
    return el;
  };
  return asked;
}
const rest = (ms = 40) => new Promise((r) => setTimeout(r, ms));

test("videos get a picture, newest first, and one that cannot play stays a plain ticket", async () => {
  const { env, host, app, rows, dto } = uploadEnv();
  const bad = { 2: 4, 3: 2 };
  const asked = withVideo(env, bad);
  rows.push(dto(1, "a.mp4", 10), dto(2, "bad.mp4", 10), dto(3, "cut.mp4", 10));
  host.attach(app);
  await host._internal.loadHistory();
  await rest();
  const src = (id) => host.S.items.flatMap((i) => i.parts || [i]).find((i) => i.id === id).src;
  assert.deepEqual(asked, ["3", "2", "1"]);
  assert.match(src("1"), /^blob:/);
  assert.equal(src("2"), undefined);
  assert.equal(src("3"), undefined);

  // The network came back: only the video that was cut off is asked for again.
  delete bad[3];
  await host._internal.loadHistory();
  await rest();
  assert.deepEqual(asked, ["3", "2", "1", "3"]);
  assert.match(src("3"), /^blob:/);
  assert.match(src("1"), /^blob:/);
  host.destroy();
});

test("a sent video gets its picture when the picture is ready before the batch ends", async () => {
  const { env, host, app, file } = uploadEnv();
  withVideo(env);
  host.attach(app);
  await host._internal.loadHistory();
  await host.back.sendFiles({ kind: "batch", name: "2 files", files: [file("one.mp4", 10), file("two.txt", 20)] });
  env.xhrs[0].succeed(200, { ok: true, id: 5 });
  await rest();
  env.xhrs[1].succeed(200, { ok: true, id: 6 });
  await rest();
  const film = host.S.items.flatMap((i) => i.parts || [i]).find((i) => i.id === "5");
  assert.equal(film.x, undefined);
  assert.match(film.src, /^blob:/);
  host.destroy();
});

test("a hidden page takes no pictures of videos until it is seen", async () => {
  const { env, host, app, rows, dto } = uploadEnv();
  const asked = withVideo(env);
  rows.push(dto(1, "a.mp4", 10));
  host.attach(app);
  env.ctx.document.hidden = true;
  await host._internal.loadHistory();
  await rest();
  assert.deepEqual(asked, []);
  env.ctx.document.hidden = false;
  env.emitDoc("visibilitychange");
  await rest();
  assert.deepEqual(asked, ["1"]);
  assert.match(host.S.items[0].src, /^blob:/);
  host.destroy();
});

test("a video that cannot play says so above the open viewer", async () => {
  const env = loadEnv({ manualTimers: true });
  const note = { hidden: true, innerHTML: "", parentElement: { style: {} } };
  const q = { img: { replaceWith() {} }, ".play": { remove() {} }, ".film": { remove() {} } };
  const over = { querySelector: (s) => (s === ".pic" ? { querySelector: (k) => q[k] || null } : null) };
  env.ctx.document.createElement = (tag) => {
    const el = {
      tagName: String(tag).toUpperCase(), style: {}, attrs: {}, isConnected: false,
      setAttribute(k, v) { this.attrs[k] = String(v); },
      focus() {},
    };
    if (tag === "video") {
      Object.defineProperty(el, "src", {
        set() { this.isConnected = true; queueMicrotask(() => this.onerror && this.onerror()); },
      });
    }
    return el;
  };
  const item = { id: "9", kind: "video", name: "clip.mp4", from: "L", src: "blob:x" };
  const ui = Object.assign(Object.create(env.ctx.Ferry.App.prototype), {
    dev: "P",
    S: { items: [item] },
    shown: new Set(["9"]),
    root: { querySelector: (s) => (s === ".note" ? note : null) },
    over,
    vi: { id: "9", file: "9" },
    io: { film: () => "/api/download/9" },
    live() {},
    vdraw() {},
  });
  ui.film();
  await new Promise((r) => queueMicrotask(r));
  assert.equal(note.hidden, false);
  assert.match(note.innerHTML, /Could not play this video here\. Save it to watch it\./);
  assert.equal(note.parentElement.style.zIndex, "40");

  note.hidden = true;
  note.innerHTML = "";
  note.parentElement.style.zIndex = "";
  ui.io.film = () => undefined;
  ui.film();
  assert.match(note.innerHTML, /Could not play this video here\. Save it to watch it\./);
  assert.equal(note.parentElement.style.zIndex, "40");

  ui.vi = null;
  ui.say("Saved");
  assert.equal(note.parentElement.style.zIndex, "");
});

test("hover actions stay hidden when they would cover the main action", () => {
  const env = loadEnv();
  const cls = () => {
    const set = new Set();
    return {
      add(c) { set.add(c); },
      remove(c) { set.delete(c); },
      toggle(c, on) { const v = on === undefined ? !set.has(c) : !!on; v ? set.add(c) : set.delete(c); return v; },
      contains(c) { return set.has(c); },
    };
  };
  const box = (left, right, top = 0) => ({ left, right, top, bottom: top + 44, width: right - left, height: 44 });
  const rowFor = (gapRight, quickWidth, own) => {
    const main = { getBoundingClientRect: () => box(10, 80) };
    const more = { getBoundingClientRect: () => box(gapRight, gapRight + 44) };
    const quick = { firstElementChild: {}, getBoundingClientRect: () => box(gapRight - quickWidth, gapRight) };
    return {
      classList: cls(),
      own,
      querySelector(s) {
        if (s === ".quick>span") return quick;
        if (s === ".acts>.sq[data-do=more]") return more;
        return null;
      },
      querySelectorAll(s) { return s === ".acts>.act" ? [main] : []; },
    };
  };
  const laptop = Object.assign(Object.create(env.ctx.Ferry.App.prototype), { dev: "L" });
  const tight = rowFor(90, 160);
  laptop.fitQuick(tight);
  assert.equal(tight.classList.contains("room"), false);
  const wide = rowFor(400, 160);
  laptop.fitQuick(wide);
  assert.equal(wide.classList.contains("room"), true);
  const sent = rowFor(400, 160);
  sent.classList.add("own");
  laptop.fitQuick(sent);
  assert.equal(sent.classList.contains("room"), false);
  const phone = Object.assign(Object.create(env.ctx.Ferry.App.prototype), { dev: "P", nodes: new Map([["a", wide]]) });
  wide.classList.add("room");
  phone.fitRooms();
  assert.equal(wide.classList.contains("room"), true);
});
