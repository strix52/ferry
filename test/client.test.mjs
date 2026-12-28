import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

const publicDir = path.resolve(process.cwd(), "public");
const appSource = await readFile(path.join(publicDir, "app.js"), "utf8");
const indexHtml = await readFile(path.join(publicDir, "index.html"), "utf8");

function loadHelpers() {
  const start = appSource.indexOf("function escapeHtml(");
  const end = appSource.indexOf("function atBottom(");
  assert.ok(start >= 0 && end > start, "could not locate helper section in public/app.js");
  const snippet = appSource.slice(start, end);
  const ctx = {
    location: { href: "http://192.168.1.10:8787/" },
    authToken: "",
    authRequired: false,
    storageWarningText: "",
    URL,
    Headers,
  };
  vm.runInNewContext(snippet, ctx);
  return ctx;
}

const helpers = loadHelpers();

test("linkify strips trailing punctuation and keeps balanced parentheses", () => {
  assert.equal(
    helpers.linkify("See https://example.com."),
    'See <a href="https://example.com" target="_blank" rel="noopener">https://example.com</a>.'
  );
  assert.equal(
    helpers.linkify("Try https://example.com/a, then https://example.com/b!"),
    'Try <a href="https://example.com/a" target="_blank" rel="noopener">https://example.com/a</a>, then <a href="https://example.com/b" target="_blank" rel="noopener">https://example.com/b</a>!'
  );
  assert.equal(
    helpers.linkify("(see https://example.com/page)"),
    '(see <a href="https://example.com/page" target="_blank" rel="noopener">https://example.com/page</a>)'
  );
  assert.equal(
    helpers.linkify("Wiki: https://en.wikipedia.org/wiki/Ferry_(boat)."),
    'Wiki: <a href="https://en.wikipedia.org/wiki/Ferry_(boat)" target="_blank" rel="noopener">https://en.wikipedia.org/wiki/Ferry_(boat)</a>.'
  );
  assert.equal(
    helpers.linkify("(Wiki: https://en.wikipedia.org/wiki/Ferry_(boat))"),
    '(Wiki: <a href="https://en.wikipedia.org/wiki/Ferry_(boat)" target="_blank" rel="noopener">https://en.wikipedia.org/wiki/Ferry_(boat)</a>)'
  );
  assert.equal(
    helpers.linkify("IPv6 [http://[::1]:8787]"),
    'IPv6 [<a href="http://[::1]:8787" target="_blank" rel="noopener">http://[::1]:8787</a>]'
  );
});

test("linkify keeps HTML escaping safe near entities and quotes", () => {
  assert.equal(
    helpers.linkify('"https://example.com/a?x=1&y=2"'),
    '&quot;<a href="https://example.com/a?x=1&amp;y=2" target="_blank" rel="noopener">https://example.com/a?x=1&amp;y=2</a>&quot;'
  );
  assert.equal(
    helpers.linkify("https://example.com/a&amp;"),
    '<a href="https://example.com/a&amp;amp" target="_blank" rel="noopener">https://example.com/a&amp;amp</a>;'
  );
  assert.equal(
    helpers.linkify('https://example.com/" onclick="alert(1)'),
    '<a href="https://example.com/" target="_blank" rel="noopener">https://example.com/</a>&quot; onclick=&quot;alert(1)'
  );
  assert.equal(
    helpers.linkify("https://example.com/<script>alert(1)</script>"),
    '<a href="https://example.com/" target="_blank" rel="noopener">https://example.com/</a>&lt;script&gt;alert(1)&lt;/script&gt;'
  );
  assert.equal(
    helpers.linkify("'https://example.com/path'"),
    '&#39;<a href="https://example.com/path" target="_blank" rel="noopener">https://example.com/path</a>&#39;'
  );
});

test("svg is excluded from thumbnails but keeps the image icon", () => {
  assert.equal(helpers.isThumbable("diagram.svg"), false);
  assert.equal(helpers.isThumbable("diagram.SVG"), false);
  assert.equal(helpers.fileIconId("diagram.svg"), "i-image");
  assert.equal(helpers.isThumbable("photo.png"), true);
  assert.equal(helpers.fileIconId("photo.png"), "i-image");
  assert.equal(helpers.isThumbable("photo.heic"), false);
  assert.equal(helpers.fileIconId("photo.heic"), "i-image");
});

test("index.html markup invariants for phone fixes", () => {
  const themeColorMatches = indexHtml.match(/<meta\s+name="theme-color"[^>]*>/g) || [];
  assert.equal(themeColorMatches.length, 1, "should have exactly one theme-color meta tag");
  assert.equal(themeColorMatches[0].includes("media="), false, "theme-color meta tag should not use media");

  assert.match(indexHtml, /<button[^>]*id="unreadCount"[^>]*>/, "unreadCount should be a button");
  assert.match(indexHtml, /<span class="about-ver">v0\.17\.0<\/span>/, "settings version should be v0.17.0");

  const mainEnd = indexHtml.indexOf("</main>");
  const queuePos = indexHtml.indexOf('id="uploadQueue"');
  const composerPos = indexHtml.indexOf('id="composer"');
  assert.ok(mainEnd > 0 && queuePos > mainEnd && queuePos < composerPos, "uploadQueue should sit between </main> and #composer");
});

// Runs the sync and send code from app.js with responses the test releases by hand.
function loadSync() {
  const cut = (from, to) => {
    const a = appSource.indexOf(from), b = appSource.indexOf(to);
    assert.ok(a >= 0 && b > a, `could not locate ${from} in public/app.js`);
    return appSource.slice(a, b);
  };
  const requests = [];
  const timers = [];
  const listeners = {};
  const request = (url) => new Promise((resolve, reject) => requests.push({ url, resolve, reject }));
  const noop = () => {};
  const ctx = {
    requests, timers, listeners,
    apiJson: request, apiFetch: request,
    document: { visibilityState: "visible" }, WebSocket: { OPEN: 1 },
    currentWs: { readyState: 1 },
    setTimeout: (fn) => timers.push(fn), clearTimeout: noop,
    localStorage: { setItem: noop, removeItem: noop },
    READ_KEY: "r", authToken: "", dateKey: () => "today", device: { id: "d", name: "n" },
    cachedMessages: [], pinnedItems: [], pinsLoaded: false, hasLoadedHistory: false,
    historyLoadSeq: 0, historyAppliedSeq: 0, historyRenderKey: "", pinsLoadSeq: 0, pinsAppliedSeq: 0,
    syncRetryTimer: null, syncRetries: 0, pendingWsByLoad: new Map(),
    lastReadId: 1, filterTerm: "", renders: 0,
    sendInFlight: false, sentPrefix: null, rotatingAuth: false,
    input: { value: "", selectionStart: 0, addEventListener: (type, fn) => { listeners[type] ??= fn; } },
    thread: { querySelectorAll: () => [] },
    renderPins: noop, resolveSentMessage: noop, visibleMessages: () => [],
    atBottom: () => true, scrollToNewOrBottom: noop, markReadAtBottom: noop,
    captureScrollAnchor: noop, restoreScrollAnchor: noop,
    clearComposerError: noop, showComposerError: noop, updateSendState: noop,
    saveDraftNow: noop, saveDraftSoon: noop, autoGrow: noop, watchSentMessage: noop,
  };
  ctx.latestMessageId = () => ctx.cachedMessages.at(-1)?.id ?? 0;
  ctx.renderThread = () => { ctx.renders++; };
  vm.runInNewContext(
    cut("function applyPins(", "async function setPinned(") +
    cut("function historyStale(", "async function uploadFiles(") +
    cut('input.addEventListener("beforeinput"', 'input.addEventListener("keydown"'), ctx);
  return ctx;
}
const ids = (list) => Array.from(list, (m) => m.id);
const row = (id) => ({ id, pinnedAt: null });

test("an older history response is kept when the newer request fails, then retried", async () => {
  const app = loadSync();
  const a = app.loadHistory();
  const b = app.loadHistory();
  app.requests[1].reject(new Error("network"));
  await assert.rejects(b);
  app.requests[0].resolve([row(1)]);
  await a;
  assert.deepEqual(ids(app.cachedMessages), [1]);
  assert.equal(app.timers.length, 1);
  app.timers[0]();
  assert.equal(app.requests.length, 3);
  app.requests[2].resolve([row(1), row(2)]);
  await new Promise(setImmediate);
  assert.deepEqual(ids(app.cachedMessages), [1, 2]);
  assert.equal(app.historyStale(), false);
});

test("an older history response never replaces a newer one", async () => {
  const app = loadSync();
  const a = app.loadHistory();
  const b = app.loadHistory();
  app.requests[1].resolve([row(1), row(2)]);
  await b;
  app.requests[0].resolve([row(1)]);
  await a;
  assert.deepEqual(ids(app.cachedMessages), [1, 2]);
});

test("unchanged history is not redrawn unless the token changed", async () => {
  const app = loadSync();
  for (const token of ["", "", "new"]) {
    app.authToken = token;
    const load = app.loadHistory();
    app.requests.at(-1).resolve([row(1)]);
    await load;
  }
  assert.equal(app.renders, 2);
});

test("a late pins response does not undo a socket update, and history keeps current pins", async () => {
  const app = loadSync();
  const load = app.loadPins();
  app.applyPins([{ id: 2, pinnedAt: 5 }]);
  app.requests[0].resolve([{ id: 1, pinnedAt: 4 }]);
  await load;
  assert.deepEqual(ids(app.pinnedItems), [2]);
  const history = app.loadHistory();
  app.requests[1].resolve([{ id: 1, pinnedAt: 4 }, row(2)]);
  await history;
  assert.deepEqual(Array.from(app.cachedMessages, (m) => m.pinnedAt), [null, 5]);
});

test("a failed newer pins request stays stale after an older one succeeds", async () => {
  const app = loadSync();
  const a = app.loadPins();
  const b = app.loadPins();
  app.requests[0].resolve([{ id: 1, pinnedAt: 4 }]);
  await a;
  app.requests[1].reject(new Error("network"));
  await assert.rejects(b);
  assert.equal(app.pinsStale(), true);
  assert.equal(app.timers.length, 1);
});

async function sendWhileEditing(edit) {
  const app = loadSync();
  app.input.value = "Hello";
  const sending = app.sendText();
  edit((selectionStart, value) => {
    app.input.selectionStart = selectionStart;
    app.listeners.beforeinput();
    app.input.value = value;
    app.listeners.input();
  });
  app.requests[0].resolve({ ok: true, json: async () => ({ id: 1 }) });
  await sending;
  return app.input.value;
}

test("sending clears only the sent text and keeps a replacement whole", async () => {
  assert.equal(await sendWhileEditing(() => {}), "");
  assert.equal(await sendWhileEditing((type) => type(5, "Hello again")), " again");
  assert.equal(await sendWhileEditing((type) => type(0, "Hello again")), "Hello again");
  assert.equal(await sendWhileEditing((type) => { type(5, ""); type(0, "Hello again"); }), "Hello again");
});

// Runs the socket code from app.js against fake sockets.
function loadSocket({ hostname = "192.168.1.10", paired = false } = {}) {
  const start = appSource.indexOf("async function checkPairing(");
  const end = appSource.indexOf("// ---- input UX ----");
  assert.ok(start >= 0 && end > start, "could not locate socket section in public/app.js");
  const sockets = [];
  class FakeSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    constructor(url) { this.url = url; this.readyState = 0; sockets.push(this); }
  }
  const noop = () => {};
  const ctx = {
    sockets, loads: 0, notices: 0,
    WebSocket: FakeSocket, URLSearchParams, URL, Headers,
    location: { protocol: "http:", host: `${hostname}:8787`, hostname, href: `http://${hostname}:8787/` },
    document: { visibilityState: "visible" }, localStorage: { getItem: () => ctx.stored },
    stored: "", AUTH_KEY: "a", authToken: "old", device: { id: "d", name: "n" },
    currentWs: null, reconnectTimer: null, reconnectAttempts: 0, rotatingAuth: false,
    reconnectDelay: () => 0,
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ auth: { paired } }) }),
    showAuthRequired: () => { ctx.notices++; }, clearAuthRequired: noop,
    loadHistory: async () => { ctx.loads++; }, loadPins: async () => {},
    clearReconnectTimer: noop, setConn: noop, setTimeout: noop,
  };
  const localhost = appSource.match(/^const isLocalhost = .*$/m)[0];
  const auth = appSource.slice(appSource.indexOf("function icon("), appSource.indexOf("function renderReminder("));
  vm.runInNewContext(localhost + "\n" + auth, ctx);
  vm.runInNewContext(appSource.slice(start, end), ctx);
  return ctx;
}

test("the first socket to open always catches up on history", () => {
  const app = loadSocket();
  app.document.visibilityState = "hidden";
  app.connectWS();
  assert.equal(app.sockets.length, 0);
  app.document.visibilityState = "visible";
  app.connectWS();
  app.sockets[0].onopen();
  assert.equal(app.loads, 1);
});

test("a refused socket asks for pairing, an unreachable or dropped one does not", async () => {
  const run = async (options, opens) => {
    const app = loadSocket(options);
    if (options.offline) app.apiJson = async () => { throw new Error("network"); };
    app.connectWS();
    if (opens) app.sockets[0].onopen();
    app.sockets[0].onclose();
    await new Promise(setImmediate);
    return app.notices;
  };
  assert.equal(await run({}, false), 1);
  assert.equal(await run({ offline: true }, false), 0);
  assert.equal(await run({ paired: true }, false), 0);
  assert.equal(await run({}, true), 0);
});

test("reconnecting uses a token saved by another tab", () => {
  const app = loadSocket();
  app.stored = "new";
  app.connectWS();
  assert.match(app.sockets[0].url, /token=new/);
});

test("pairing checks discard replies for a changed token or an open socket", async () => {
  for (const reconnect of [false, true]) {
    const app = loadSocket();
    let finish;
    app.apiJson = () => new Promise((resolve) => { finish = resolve; });
    const pairing = app.checkPairing();

    if (reconnect) {
      app.connectWS();
      const socket = app.sockets[0];
      socket.readyState = app.WebSocket.OPEN;
      socket.onopen();
    } else {
      app.stored = "new";
    }
    finish({ auth: { paired: false } });
    await pairing;
    assert.equal(app.notices, 0, reconnect ? "socket opened" : "token changed");
  }
});

test("HTTP requests use a token saved by another tab", async () => {
  const app = loadSocket();
  app.stored = "new";
  app.fetch = async (url, { headers }) => {
    assert.equal(headers.get("X-Ferry-Token"), "new");
    return { ok: true, status: 200 };
  };
  await app.apiFetch("/api/messages");
});

test("queued uploads use a token saved by another tab", () => {
  const app = loadSocket();
  const file = { name: "notes.txt" };
  const entry = { status: "waiting", file };
  Object.assign(app, {
    stored: "new", uploadQueue: [entry], uploadRunning: false,
    renderUploadQueue: () => {},
    XMLHttpRequest: class {
      upload = {};
      headers = new Headers();
      open(method, url) { this.url = new URL(url, app.location.href); }
      setRequestHeader(name, value) { this.headers.set(name, value); }
      send(body) { this.body = body; }
    },
  });
  const start = appSource.indexOf("function processUploadQueue(");
  const end = appSource.indexOf("function removeQueuedUpload(");
  vm.runInNewContext(appSource.slice(start, end), app);
  app.processUploadQueue();
  assert.equal(entry.xhr.url.searchParams.get("token"), "new");
  assert.equal(entry.xhr.headers.get("X-Ferry-Token"), "new");
  assert.equal(entry.xhr.body, file);
});

test("no socket opens with the old token during a rotation", () => {
  const app = loadSocket();
  app.rotatingAuth = true;
  app.connectWS();
  assert.equal(app.sockets.length, 0);
});

test("a rotation asks a phone to pair again but not the laptop's own page", () => {
  for (const [hostname, notices] of [["192.168.1.10", 1], ["localhost", 0], ["127.0.0.1", 0], ["[::1]", 0]]) {
    const app = loadSocket({ hostname });
    app.connectWS();
    app.sockets[0].onmessage({ data: '{"type":"auth","action":"rotated"}' });
    assert.equal(app.notices, notices, hostname);
  }
});

// Runs the attach menu code from app.js against small stand-ins for the elements it uses.
function loadAttachMenu() {
  const start = appSource.indexOf("// ---- attach menu ----");
  const end = appSource.indexOf('photoInput?.addEventListener("change"');
  assert.ok(start >= 0 && end > start, "could not locate attach menu section in public/app.js");
  const opened = [];
  const element = (name) => {
    const classes = new Set();
    const listeners = {};
    const attributes = {};
    const el = {
      name, listeners, attributes,
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), contains: (c) => classes.has(c) },
      setAttribute: (key, value) => { attributes[key] = value; },
      addEventListener: (type, fn) => { listeners[type] = fn; },
      contains: (other) => other === el,
      closest: () => null,
      focus: () => { ctx.document.activeElement = el; },
      click: () => listeners.click?.(),
    };
    return el;
  };
  const elements = {};
  const picker = (name) => ({ click: () => opened.push(name) });
  const documentListeners = {};
  const ctx = {
    opened,
    $: (id) => (elements[id] ??= element(id)),
    fileInput: picker("file"), photoInput: picker("photo"), folderInput: picker("folder"),
    document: {
      body: element("body"), activeElement: null,
      addEventListener: (type, fn, capture) => { documentListeners[type] = { fn, capture }; },
    },
  };
  ctx.$("#attachMenu").classList.add("hidden");
  vm.runInNewContext(appSource.slice(start, end), ctx);
  const items = ["#fileBtn", "#photoBtn", "#folderBtn"].map(ctx.$);
  ctx.$("#attachMenu").contains = (other) => items.includes(other);
  return Object.assign(ctx, {
    plus: ctx.$("#attachBtn"), items, element, documentListeners,
    focused: () => ctx.document.activeElement?.name,
    press: (key) => {
      let prevented = false;
      ctx.$("#attachMenu").listeners.keydown({ key, preventDefault: () => { prevented = true; } });
      return prevented;
    },
  });
}

test("the + button toggles the attach menu and reports its state", () => {
  const app = loadAttachMenu();
  app.plus.click();
  assert.equal(app.attachMenuOpen(), true);
  assert.equal(app.plus.attributes["aria-expanded"], "true");
  assert.equal(app.focused(), "#fileBtn");
  app.plus.click();
  assert.equal(app.attachMenuOpen(), false);
  assert.equal(app.plus.attributes["aria-expanded"], "false");
  assert.equal(app.focused(), "#attachBtn");
  assert.deepEqual(app.opened, []);
});

test("each attach choice opens its picker within the tap and closes the menu", () => {
  for (const [index, name] of ["file", "photo", "folder"].entries()) {
    const app = loadAttachMenu();
    app.plus.click();
    app.items[index].click();
    assert.deepEqual(app.opened, [name]);
    assert.equal(app.attachMenuOpen(), false);
    assert.equal(app.focused(), "#attachBtn");
  }
});

test("an outside tap closes the attach menu without taking focus from another control", () => {
  const app = loadAttachMenu();
  const { fn, capture } = app.documentListeners.click;
  assert.equal(capture, true);
  app.plus.click();
  fn({ target: { closest: () => app.plus } });
  assert.equal(app.attachMenuOpen(), true, "a tap inside keeps it open");
  app.document.activeElement = app.document.body;
  fn({ target: { closest: () => null } });
  assert.equal(app.attachMenuOpen(), false);
  assert.equal(app.focused(), "#attachBtn");

  app.plus.click();
  app.element("composer").focus();
  fn({ target: { closest: () => null } });
  assert.equal(app.attachMenuOpen(), false);
  assert.equal(app.focused(), "composer");
});

test("arrow keys wrap through the attach menu and Tab leaves it", () => {
  const app = loadAttachMenu();
  app.plus.click();
  const visited = ["ArrowDown", "ArrowDown", "ArrowDown", "ArrowUp", "Home", "End"].map((key) => {
    assert.equal(app.press(key), true);
    return app.focused();
  });
  assert.deepEqual(visited, ["#photoBtn", "#folderBtn", "#fileBtn", "#folderBtn", "#fileBtn", "#folderBtn"]);
  assert.equal(app.press("Tab"), false, "Tab keeps its normal behaviour");
  assert.equal(app.attachMenuOpen(), false);
  assert.equal(app.focused(), "#attachBtn");
});

test("attach menu markup names the button, the menu and its three items", () => {
  const button = indexHtml.match(/<button[^>]*id="attachBtn"[^>]*>/)[0];
  for (const attribute of ['aria-label="Attach"', 'aria-haspopup="menu"', 'aria-expanded="false"', 'aria-controls="attachMenu"']) {
    assert.ok(button.includes(attribute), attribute);
  }
  assert.match(indexHtml, /<div[^>]*id="attachMenu"[^>]*role="menu"/);
  const labels = [...indexHtml.matchAll(/role="menuitem"[\s\S]*?<span>([^<]+)<\/span>/g)].map((m) => m[1]);
  assert.deepEqual(labels, ["File", "Photo", "Folder"]);
});
