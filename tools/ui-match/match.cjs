'use strict';
/* Compare the approved design with a Ferry page.
   node match.cjs --design <v3 folder> --page <public folder> --out <folder>
   Chrome and puppeteer-core match .scratch/fresh/a/v3/.work/lib.cjs. headless only.
   Pictures go to --out. This file does not print the pairing token. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const p = require('C:/Users/USER/AppData/Roaming/npm/node_modules/puppeteer-core');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const FREEZE = Date.UTC(2026, 0, 15, 12, 0, 0);
const TOKEN = 'K7Q2-MD49'; /* the made-up code in the design's own sample data */
const PHONE_HOST = 'ferry-phone.test'; /* the page is a phone on any address that is not loopback */
const WORD = 'train';
const VIEWS = [['laptop', 420, 720], ['laptop', 900, 700], ['laptop', 1280, 800], ['phone', 360, 740], ['phone', 412, 915]];
const THEMES = ['light', 'dark'];
const STATES = ['list', 'settings', 'media', 'search', 'actions', 'viewer', 'unpaired', 're'];
const STATE_NAME = { list: 'list', settings: 'settings', media: 'media', search: 'search', actions: 'actions', viewer: 'viewer', unpaired: 'not-paired', re: 'reconnecting' };
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8', '.ico': 'image/x-icon'
};
const THUMB = new Set(['jpg', 'jpeg', 'png', 'gif', 'webp', 'avif', 'bmp']);

function arg(name) {
  const i = process.argv.indexOf('--' + name);
  if (i < 0 || !process.argv[i + 1]) throw new Error('missing --' + name);
  return path.resolve(process.argv[i + 1]);
}
function sendJson(res, code, body) {
  const buf = Buffer.from(JSON.stringify(body));
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': buf.length, 'Cache-Control': 'no-store' });
  res.end(buf);
}
function inside(root, full) {
  const base = path.resolve(root);
  const got = path.resolve(full);
  return got === base || got.startsWith(base + path.sep);
}
function serveStatic(root, req, res) {
  let rel = decodeURIComponent((req.url || '/').split('?')[0]);
  if (rel === '/') rel = '/index.html';
  const full = path.resolve(root, '.' + rel);
  if (!inside(root, full)) return sendJson(res, 403, { error: 'forbidden' });
  fs.stat(full, (err, st) => {
    if (err || !st.isFile()) return sendJson(res, 404, { error: 'not found' });
    const type = MIME[path.extname(full).toLowerCase()] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size, 'Cache-Control': 'no-store' });
    fs.createReadStream(full).pipe(res);
  });
}
function listen(root, api) {
  const server = http.createServer((req, res) => {
    if (String(req.headers.upgrade || '').toLowerCase() === 'websocket') { req.socket.destroy(); return; }
    const done = () => {};
    Promise.resolve()
      .then(() => (api ? api(req, res) : false))
      .then(handled => { if (!handled && !res.headersSent) serveStatic(root, req, res); })
      .catch(() => { if (!res.headersSent) sendJson(res, 500, { error: 'failed' }); })
      .then(done, done);
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, url: 'http://127.0.0.1:' + server.address().port }));
  });
}

function stamp(days, hm, extraMs) {
  const [hh, mm] = hm.split(':').map(Number);
  const now = new Date(FREEZE);
  const local = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days, hh, mm, Math.floor(extraMs / 1000), extraMs % 1000);
  return local.getTime();
}
function parts(at) {
  const now = new Date(FREEZE);
  const a = new Date(at);
  const n0 = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const a0 = new Date(a.getFullYear(), a.getMonth(), a.getDate());
  const d = Math.round((n0.getTime() - a0.getTime()) / 86400000);
  const h = String(a.getHours()).padStart(2, '0') + ':' + String(a.getMinutes()).padStart(2, '0');
  return { d, h };
}
function extOf(name) { return ((String(name).match(/\.([a-z0-9]{1,8})$/i) || [])[1] || '').toLowerCase(); }

/* The design has a picture where the real app has a film. Make a short film of that picture. */
function film(picture, out, id) {
  const file = path.join(out, `film-${id}.mp4`);
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-loop', '1', '-i', picture, '-t', '2', '-r', '10',
    '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-movflags', '+faststart', file]);
  return file;
}
/* Wire rows from the design list. One UI ticket with several files becomes one row each, a second apart. */
function buildFixture(sample, designDir, out) {
  const names = sample.names || { L: 'laptop', P: 'phone' };
  const rows = [];
  const files = new Map();
  const stills = [];
  let pin = 0;
  for (const item of sample.items) {
    const from = item.from === 'P' ? 'P' : 'L';
    const senderId = from === 'L' ? 'L1' : 'P1';
    const senderName = names[from] || (from === 'L' ? 'laptop' : 'phone');
    const bits = item.files && item.files.length ? item.files : [null];
    bits.forEach((bit, k) => {
      const at = stamp(item.d || 0, item.h || '00:00', k * 1000);
      const back = parts(at);
      if (back.d !== (item.d || 0) || back.h !== (item.h || '00:00')) throw new Error('clock did not round-trip ' + item.h);
      const pinnedAt = item.pinned ? FREEZE - 100000 + (++pin) * 1000 : null;
      if (bit) {
        const id = String(bit.id || item.id);
        rows.push({ id, kind: 'file', senderId, senderName, text: null, filename: bit.name, size: bit.size || 0, deleted: !!(item.gone || bit.gone), pinnedAt, createdAt: at });
        const src = bit.src || item.src;
        if (src && THUMB.has(extOf(bit.name || src)) && !item.gone) files.set(id, path.resolve(designDir, src));
      } else if (item.text) {
        rows.push({ id: String(item.id), kind: 'text', senderId, senderName, text: item.text, filename: null, size: null, deleted: false, pinnedAt, createdAt: at });
      } else {
        const id = String(item.id);
        rows.push({ id, kind: 'file', senderId, senderName, text: null, filename: item.name, size: item.size || 0, deleted: !!item.gone, pinnedAt, createdAt: at });
        if (item.src && THUMB.has(extOf(item.name || '')) && !item.gone) files.set(id, path.resolve(designDir, item.src));
        if (item.src && item.kind === 'video' && !item.gone) {
          files.set(id, film(path.resolve(designDir, item.src), out, id));
          stills.push(item.src);
        }
      }
    });
  }
  rows.sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : BigInt(a.id) > BigInt(b.id) ? 1 : 0));
  const pins = rows.filter(r => r.pinnedAt != null).sort((a, b) => b.pinnedAt - a.pinnedAt || (BigInt(a.id) < BigInt(b.id) ? 1 : -1));
  const live = rows.filter(r => r.kind === 'file' && !r.deleted);
  const fileBytes = live.reduce((s, r) => s + (r.size || 0), 0);
  const storage = { fileBytes, fileCount: live.length, messageCount: rows.length, limitBytes: sample.limit || 2048 * 1048576, overLimit: false };
  storage.overLimit = storage.fileBytes > storage.limitBytes;
  const parsed = (sample.urls || []).map(u => /^(.+):(\d+)$/.exec(u)).filter(Boolean);
  const ips = parsed.map(m => m[1]);
  const port = parsed.length ? +parsed[0][2] : 9000;
  if (!ips.length) ips.push('10.0.0.4');
  const bare = ips.map(ip => `http://${ip}:${port}`);
  const withToken = bare.map(u => `${u}?token=${encodeURIComponent(TOKEN)}`);
  const presence = [{ id: 'L1', name: names.L || 'laptop' }, { id: 'P1', name: names.P || 'phone' }];
  const info = { port, ips, urls: withToken, primary: withToken[0], auth: { required: true, paired: true, createdAt: FREEZE, rotatedAt: null } };
  /* what the design shows as new is what came after the read mark */
  const newest = rows.length ? BigInt(rows[rows.length - 1].id) : 0n;
  const read = (sample.fresh || []).map(BigInt).reduce((a, b) => (b <= a ? b - 1n : a), newest);
  return { rows, pins, storage, presence, info, files, names, stills, read: String(read), newest: String(newest) };
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
function apiHandler(fix, designDir) {
  return async function handle(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    const pathname = url.pathname;
    const method = req.method || 'GET';
    if (pathname.startsWith('/match-still/')) {
      req.url = pathname.slice('/match-still'.length);
      serveStatic(designDir, req, res);
      return true;
    }
    if (method === 'GET' && pathname === '/api/info') { sendJson(res, 200, fix.info); return true; }
    if (method === 'GET' && pathname === '/api/messages') { sendJson(res, 200, fix.rows); return true; }
    if (method === 'GET' && pathname === '/api/pins') { sendJson(res, 200, fix.pins); return true; }
    if (method === 'GET' && pathname === '/api/storage') { sendJson(res, 200, fix.storage); return true; }
    if (method === 'GET' && pathname === '/api/presence') { sendJson(res, 200, { presence: fix.presence }); return true; }
    if (method === 'GET' && pathname.startsWith('/api/download/')) {
      const id = pathname.slice('/api/download/'.length);
      const row = fix.rows.find(r => r.id === id);
      if (!row || row.kind !== 'file' || row.deleted) { sendJson(res, 404, { error: 'gone' }); return true; }
      const file = fix.files.get(id);
      if (!file || !fs.existsSync(file)) { sendJson(res, 404, { error: 'missing' }); return true; }
      const data = fs.readFileSync(file);
      const size = data.length;
      const name = encodeURIComponent(row.filename || 'file');
      const headers = { 'Accept-Ranges': 'bytes', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' };
      const range = req.headers.range;
      if (range && !String(range).includes(',')) {
        const m = /^bytes=(\d*)-(\d*)$/.exec(String(range).trim());
        if (m && (m[1] !== '' || m[2] !== '')) {
          let start = m[1] === '' ? null : +m[1];
          let end = m[2] === '' ? null : +m[2];
          if (start === null) { start = Math.max(0, size - end); end = size - 1; }
          else if (end === null || end >= size) end = size - 1;
          if (start >= size || start > end) {
            res.writeHead(416, { 'Content-Range': `bytes */${size}`, 'Accept-Ranges': 'bytes' });
            res.end();
            return true;
          }
          const slice = data.subarray(start, end + 1);
          res.writeHead(206, { ...headers, 'Content-Type': 'application/octet-stream', 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': slice.length });
          res.end(slice);
          return true;
        }
      }
      res.writeHead(200, { ...headers, 'Content-Type': 'application/octet-stream', 'Content-Length': size });
      res.end(data);
      return true;
    }
    if (pathname.startsWith('/api/')) { await readBody(req); sendJson(res, 200, { ok: true }); return true; }
    return false;
  };
}

const HOOKS = (cfg) => {
  const freeze = cfg.freeze;
  const Real = Date;
  function D(...a) {
    if (!new.target) return new Real(freeze).toString();
    return a.length ? new Real(...a) : new Real(freeze);
  }
  D.now = () => freeze;
  D.parse = Real.parse;
  D.UTC = Real.UTC;
  D.prototype = Real.prototype;
  window.Date = D;
  const frozenNow = 1000;
  performance.now = () => frozenNow;
  const paint = () => {
    if (document.getElementById('ferry-match-still')) return;
    const s = document.createElement('style');
    s.id = 'ferry-match-still';
    s.textContent = '*,*::before,*::after{animation:none !important;transition:none !important;caret-color:transparent !important}';
    document.documentElement.appendChild(s);
    document.querySelectorAll('img').forEach(i => { i.loading = 'eager'; i.decoding = 'sync'; });
  };
  const arm = () => {
    paint();
    new MutationObserver(() => document.querySelectorAll('img').forEach(i => { i.loading = 'eager'; i.decoding = 'sync'; })).observe(document.documentElement, { childList: true, subtree: true });
  };
  if (document.documentElement) arm();
  else document.addEventListener('DOMContentLoaded', arm);
  try { localStorage.setItem('fy.theme', cfg.theme); } catch (e) {}
  if (cfg.socket) {
    try {
      localStorage.setItem('ferry_last_read_message_id_v1', cfg.read);
      if (cfg.replaced) localStorage.setItem('ferry_code_replaced_at_id_v1', cfg.replaced);
    } catch (e) {}
  }
  if (cfg.phone) {
    try {
      localStorage.setItem('ferry_token', cfg.token);
      localStorage.setItem('ferry_device', JSON.stringify({ id: 'P1', name: 'phone' }));
    } catch (e) {}
  }
  if (cfg.laptop) {
    window.__ferryHost = { v: 1, device: { id: 'L1', name: 'laptop' }, version: '1.0', keyTaken: false, serverFailed: false, theme: null };
    const listeners = [];
    const webview = {
      postMessage(msg) {
        const id = msg && msg.id;
        setTimeout(() => listeners.forEach(fn => { try { fn({ data: { re: id, ok: true } }); } catch (e) {} }), 0);
      },
      addEventListener(type, fn) { if (type === 'message') listeners.push(fn); },
      removeEventListener(type, fn) { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); }
    };
    window.chrome = window.chrome || {};
    window.chrome.webview = webview;
  }
  if (cfg.socket) {
    const sockets = [];
    window.__ferryMatchSockets = sockets;
    const presence = cfg.presence;
    function WS(url) {
      this.url = String(url);
      this.readyState = 0;
      this.bufferedAmount = 0;
      this.protocol = '';
      this.extensions = '';
      this.binaryType = 'blob';
      this.onopen = null; this.onmessage = null; this.onerror = null; this.onclose = null;
      this._l = { open: [], message: [], error: [], close: [] };
      sockets.push(this);
      setTimeout(() => {
        if (this.readyState === 3 || window.__ferryMatchDown) return;
        this.readyState = 1;
        this._fire('open', {});
        this._fire('message', { data: JSON.stringify({ type: 'presence', presence }) });
      }, 0);
    }
    WS.prototype._fire = function (type, ev) { ev.type = type; (this._l[type] || []).forEach(fn => fn(ev)); const h = this['on' + type]; if (h) h(ev); };
    WS.prototype.send = function () {};
    WS.prototype.close = function () { if (this.readyState === 3) return; this.readyState = 3; this._fire('close', { code: 1000, reason: '' }); };
    WS.prototype.addEventListener = function (t, fn) { (this._l[t] || (this._l[t] = [])).push(fn); };
    WS.prototype.removeEventListener = function (t, fn) { if (!this._l[t]) return; const i = this._l[t].indexOf(fn); if (i >= 0) this._l[t].splice(i, 1); };
    WS.CONNECTING = 0; WS.OPEN = 1; WS.CLOSING = 2; WS.CLOSED = 3;
    window.WebSocket = WS;
  }
};

async function arm(page, cfg) {
  const phone = cfg.view === 'phone';
  await page.setViewport({ width: cfg.w, height: cfg.h, deviceScaleFactor: 1, hasTouch: phone, isMobile: phone });
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  await page.emulateFocusedPage(true).catch(() => {});
  await page.evaluateOnNewDocument(HOOKS, {
    freeze: FREEZE, theme: cfg.theme, phone: phone && cfg.real, laptop: !phone && cfg.real,
    socket: cfg.real, token: TOKEN, presence: cfg.presence, read: cfg.read, replaced: cfg.replaced
  });
  const q = `?view=${cfg.view}&theme=${cfg.theme}`;
  const url = cfg.real && !cfg.designLike ? `${cfg.origin}/index.html` : `${cfg.origin}/index.html${q}`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 20000 });
  await page.waitForSelector('.app', { timeout: 15000 });
  if (cfg.stills && cfg.stills.length) await takeStills(page, cfg.stills);
  await settle(page);
}
/* Wait until the page has made its own picture of each film. The film codec changes the colours a little,
   so show the design's picture in its place before the pictures are compared. */
async function takeStills(page, stills) {
  await page.waitForFunction(n => {
    const items = window.FerryHost && window.FerryHost.S.items;
    return items && items.filter(i => i.kind === 'video' && String(i.src || '').startsWith('blob:')).length === n;
  }, { timeout: 20000 }, stills.length);
  await page.evaluate(srcs => {
    let k = 0;
    for (const i of window.FerryHost.S.items) if (i.kind === 'video') i.src = '/match-still/' + srcs[k++];
    window.FerryHost.S.version = '1.0'; /* the design's sample number */
    window.app.changed();
  }, stills);
}
async function settle(page) {
  await page.evaluate(async () => {
    const imgs = [...document.images];
    imgs.forEach(i => { i.loading = 'eager'; i.decoding = 'sync'; });
    if (document.fonts && document.fonts.ready) await document.fonts.ready;
    await Promise.all(imgs.map(img => img.decode ? img.decode().catch(() => {}) : Promise.resolve()));
    for (const a of document.getAnimations()) { try { a.finish(); } catch (e) { a.cancel(); } } /* script animations */
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
  });
}
async function clickSel(page, sel) {
  await page.waitForSelector(sel, { timeout: 8000 });
  const mode = await page.evaluate(s => {
    const e = document.querySelector(s);
    if (!e) return 'missing';
    const r = e.getBoundingClientRect();
    if (r.width < 1 || r.height < 1) { e.click(); return 'dom'; }
    e.scrollIntoView({ block: 'center', inline: 'nearest' });
    return 'mouse';
  }, sel);
  if (mode === 'dom') return;
  const h = await page.$(sel);
  const b = await h.boundingBox();
  if (!b) throw new Error('no box ' + sel);
  await page.mouse.click(b.x + b.width / 2, b.y + Math.min(b.height / 2, b.height - 2));
}
async function reach(page, state) {
  if (state === 'list') return;
  if (state === 'settings') {
    await clickSel(page, '[data-do="settings"]');
    await page.waitForSelector('.set', { timeout: 8000 });
    return;
  }
  if (state === 'media') {
    await clickSel(page, '[data-do="media"]');
    await page.waitForSelector('.media', { timeout: 8000 });
    return;
  }
  if (state === 'search') {
    await clickSel(page, '[data-do="find"]');
    const input = 'input[aria-label="Find"]';
    await page.waitForSelector(input, { timeout: 8000 });
    await clickSel(page, input);
    await page.type(input, WORD);
    await page.waitForFunction(w => { const i = document.querySelector('input[aria-label="Find"]'); return i && i.value === w; }, { timeout: 8000 }, WORD);
    return;
  }
  if (state === 'actions') {
    await clickSel(page, 'button[aria-label="More actions"]');
    await page.waitForSelector('[data-do="more"][aria-expanded="true"]', { timeout: 8000 });
    return;
  }
  if (state === 'viewer') {
    await clickSel(page, '[data-do="media"]');
    const sel = '.media button[aria-label*="IMG_4471.jpg"]';
    await page.waitForSelector(sel, { timeout: 8000 });
    await clickSel(page, sel);
    await page.waitForSelector('.view', { timeout: 8000 });
    return;
  }
  if (state === 'unpaired') {
    const demo = await page.$('button[data-a="unpair"]');
    if (demo) await page.evaluate(() => document.querySelector('button[data-a="unpair"]').click());
    else if (await page.$('.phone')) {
      await clickSel(page, '[data-do="settings"]');
      await clickSel(page, '[data-do="unpair"]');
      await clickSel(page, '[data-do="unpair"]');
    }
    await page.waitForFunction(() => /not paired|no phone paired/i.test(document.body.innerText), { timeout: 8000 });
    return;
  }
  if (state === 're') {
    const demo = await page.$('button[data-l="re"]');
    if (demo) await page.evaluate(() => document.querySelector('button[data-l="re"]').click());
    else await page.evaluate(() => { window.__ferryMatchDown = true; (window.__ferryMatchSockets || []).forEach(s => s.close()); });
    await page.waitForFunction(() => document.body.innerText.includes('Reconnecting'), { timeout: 8000 });
  }
}
/* The pin fade is chosen before the font loads. Measure it again once the font is ready.
   A half-pixel shadow does not land on the same pixels in two pages. Round it. */
async function repin(page) {
  await page.evaluate(() => {
    const apps = [window.apps && window.apps.L, window.apps && window.apps.P, window.app].filter(Boolean);
    for (const a of apps) if (typeof a.edge === 'function') a.edge();
    for (const el of document.querySelectorAll('*')) {
      const s = getComputedStyle(el).boxShadow;
      if (!s || s === 'none' || !/\d\.\d+px/.test(s)) continue;
      el.style.boxShadow = s.replace(/(\d+\.\d+)px/g, (_, n) => Math.round(Number(n)) + 'px');
    }
    for (const path of document.querySelectorAll('svg path')) {
      const d = path.getAttribute('d');
      if (!d || !/\d\.\d/.test(d)) continue;
      path.setAttribute('d', d.replace(/\d+\.\d+/g, n => String(Math.round(Number(n)))));
    }
    for (const svg of document.querySelectorAll('svg')) svg.style.shapeRendering = 'crispEdges';
  });
}
/* Chrome does not scale one JPEG the same way in two pages. Paint each picture at its box, once. */
async function bakeImages(page) {
  await page.evaluate(async () => {
    const bright = f => { const m = /brightness\(\s*([0-9.]+)\s*\)/.exec(f || ''); return m ? Number(m[1]) : 1; };
    for (const img of [...document.images]) {
      if (!img.naturalWidth || String(img.src).startsWith('data:')) continue;
      const r = img.getBoundingClientRect();
      if (r.width < 2 || r.height < 2) continue;
      const dw = Math.max(1, Math.round(r.width));
      const dh = Math.max(1, Math.round(r.height));
      const c = document.createElement('canvas');
      c.width = dw;
      c.height = dh;
      const x = c.getContext('2d', { willReadFrequently: true });
      x.imageSmoothingEnabled = false;
      const fit = getComputedStyle(img).objectFit || 'fill';
      const nw = img.naturalWidth, nh = img.naturalHeight;
      if (fit === 'cover') {
        const scale = Math.max(dw / nw, dh / nh);
        const sw = dw / scale, sh = dh / scale;
        x.drawImage(img, (nw - sw) / 2, (nh - sh) / 2, sw, sh, 0, 0, dw, dh);
      } else if (fit === 'contain') {
        const scale = Math.min(dw / nw, dh / nh);
        x.drawImage(img, (dw - nw * scale) / 2, (dh - nh * scale) / 2, nw * scale, nh * scale);
      } else x.drawImage(img, 0, 0, dw, dh);
      const b = bright(getComputedStyle(img).filter);
      if (b !== 1) {
        const d = x.getImageData(0, 0, dw, dh);
        for (let i = 0; i < d.data.length; i += 4) {
          d.data[i] = Math.round(d.data[i] * b);
          d.data[i + 1] = Math.round(d.data[i + 1] * b);
          d.data[i + 2] = Math.round(d.data[i + 2] * b);
        }
        x.putImageData(d, 0, 0);
      }
      img.style.imageRendering = 'pixelated';
      img.style.filter = 'none';
      img.src = c.toDataURL('image/png');
      if (img.decode) await img.decode().catch(() => {});
    }
  });
}
async function shoot(page) {
  await page.mouse.move(0, 0);
  await settle(page);
  await repin(page);
  await bakeImages(page);
  return page.screenshot({ type: 'png', captureBeyondViewport: false });
}
async function snapText(page) {
  return page.evaluate(() => {
    const out = [];
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    let el;
    while ((el = walk.nextNode())) {
      if (el.closest('[hidden]')) continue;
      const st = getComputedStyle(el);
      if (st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0') continue;
      let own = '';
      for (const n of el.childNodes) if (n.nodeType === 3) own += n.textContent;
      own = own.replace(/\s+/g, ' ').trim();
      if (!own) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) continue;
      out.push({
        text: own.slice(0, 80), x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height),
        font: st.fontFamily, size: st.fontSize, weight: st.fontWeight, color: st.color, bg: st.backgroundColor
      });
    }
    return out;
  });
}
function textDiffs(a, b) {
  const used = new Set();
  const diffs = [];
  const fields = ['x', 'y', 'w', 'h', 'font', 'size', 'weight', 'color', 'bg'];
  for (const left of a) {
    let best = -1, bestD = 1e12;
    for (let i = 0; i < b.length; i++) {
      if (used.has(i) || b[i].text !== left.text) continue;
      const d = Math.abs(b[i].x - left.x) + Math.abs(b[i].y - left.y);
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best < 0) { diffs.push({ type: 'text', text: left.text, missing: 'real' }); continue; }
    used.add(best);
    const right = b[best];
    for (const f of fields) if (left[f] !== right[f]) diffs.push({ type: 'text', text: left.text, field: f, design: left[f], real: right[f] });
  }
  for (let i = 0; i < b.length; i++) if (!used.has(i)) diffs.push({ type: 'text', text: b[i].text, missing: 'design' });
  return diffs;
}
async function pixels(page, dir) {
  const html = `<!doctype html><canvas id="c"></canvas><script>
    const load = src => new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('png')); i.src = src; });
    (async () => {
      const ia = await load('design.png');
      const ib = await load('real.png');
      const w = ia.width, h = ia.height;
      const c = document.getElementById('c');
      c.width = w; c.height = Math.max(h, ib.height);
      const x = c.getContext('2d', { willReadFrequently: true });
      x.fillStyle = '#fff';
      x.fillRect(0, 0, c.width, c.height);
      if (ib.width !== w || ib.height !== h) {
        document.body.dataset.result = JSON.stringify({ width: w, height: h, count: w * h, percent: 100, first: [{ x: 0, y: 0, note: 'size' }] });
        return;
      }
      x.drawImage(ia, 0, 0);
      const A = x.getImageData(0, 0, w, h);
      x.drawImage(ib, 0, 0);
      const B = x.getImageData(0, 0, w, h);
      const D = x.createImageData(w, h);
      let count = 0;
      const first = [];
      for (let i = 0, p = 0; i < A.data.length; i += 4, p++) {
        if (A.data[i] !== B.data[i] || A.data[i + 1] !== B.data[i + 1] || A.data[i + 2] !== B.data[i + 2] || A.data[i + 3] !== B.data[i + 3]) {
          count++;
          D.data[i] = 255; D.data[i + 1] = 0; D.data[i + 2] = 0; D.data[i + 3] = 255;
          if (first.length < 10) first.push({ x: p % w, y: (p / w) | 0, design: [A.data[i], A.data[i + 1], A.data[i + 2], A.data[i + 3]], real: [B.data[i], B.data[i + 1], B.data[i + 2], B.data[i + 3]] });
        } else {
          D.data[i] = 255; D.data[i + 1] = 255; D.data[i + 2] = 255; D.data[i + 3] = 255;
        }
      }
      x.putImageData(D, 0, 0);
      document.body.dataset.png = c.toDataURL('image/png');
      document.body.dataset.result = JSON.stringify({ width: w, height: h, count, percent: (count / (w * h)) * 100, first });
    })().catch(e => { document.body.dataset.result = JSON.stringify({ width: 0, height: 0, count: 1, percent: 100, first: [{ x: 0, y: 0, note: String(e.message || e) }] }); });
  </script>`;
  const file = path.join(dir, 'cmp.html');
  fs.writeFileSync(file, html);
  await page.goto('file:///' + file.replace(/\\/g, '/'), { waitUntil: 'load', timeout: 20000 });
  await page.waitForFunction(() => document.body.dataset.result, { timeout: 20000 });
  const result = await page.evaluate(() => ({ ...JSON.parse(document.body.dataset.result), png: document.body.dataset.png || '' }));
  fs.unlinkSync(file);
  return result;
}

/* --only <text> runs the cases whose name has that text */
function cases() {
  const at = process.argv.indexOf('--only');
  const only = at < 0 ? '' : process.argv[at + 1] || '';
  return allCases().filter(c => c.id.includes(only));
}
function allCases() {
  const list = [];
  for (const [view, w, h] of VIEWS) for (const theme of THEMES) for (const state of STATES) {
    list.push({ view, w, h, theme, state, id: `${view}-${w}x${h}-${theme}-${STATE_NAME[state]}` });
  }
  return list;
}
async function oneCase(browser, item, origins, designLike) {
  const dir = path.join(origins.out, item.id);
  fs.mkdirSync(dir, { recursive: true });
  const left = await browser.createBrowserContext();
  const right = await browser.createBrowserContext();
  try {
    const design = await left.newPage();
    const real = await right.newPage();
    const base = { view: item.view, w: item.w, h: item.h, theme: item.theme, presence: origins.presence };
    await arm(design, { ...base, origin: origins.design, real: false, designLike: true });
    /* a laptop has no phone when its code was replaced and no phone has come back since */
    const alone = item.view === 'laptop' && item.state === 'unpaired';
    await arm(real, {
      ...base, origin: item.view === 'phone' ? origins.phone : origins.page, real: true, designLike,
      presence: alone ? origins.presence.filter(d => d.id === 'L1') : origins.presence,
      read: origins.read, replaced: alone ? origins.newest : null, stills: designLike ? [] : origins.stills
    });
    await reach(design, item.state);
    await reach(real, item.state);
    await design.bringToFront();
    const aShot = await shoot(design);
    const aText = await snapText(design);
    await real.bringToFront();
    const bShot = await shoot(real);
    const bText = await snapText(real);
    fs.writeFileSync(path.join(dir, 'design.png'), aShot);
    fs.writeFileSync(path.join(dir, 'real.png'), bShot);
    const pix = await pixels(real, dir);
    fs.writeFileSync(path.join(dir, 'diff.png'), Buffer.from(pix.png.split(',')[1], 'base64'));
    const words = textDiffs(aText, bText);
    const differences = [...words.map(d => ({ ...d })), ...pix.first.map(d => ({ type: 'pixel', ...d }))].slice(0, 10);
    return { case: item.id, percent: pix.percent, pixels: pix.count, width: pix.width, height: pix.height, textDiffs: words.length, differences, error: null };
  } finally {
    await left.close().catch(() => {});
    await right.close().catch(() => {});
  }
}
function writeReports(out, rows) {
  const over = rows.filter(r => r.error || r.percent > 0.1);
  const json = { cases: rows, over: over.map(r => r.case) };
  fs.writeFileSync(path.join(out, 'report.json'), JSON.stringify(json, null, 2));
  const lines = ['# Ferry UI match', '', `Cases: ${rows.length}. Over 0.1 percent: ${over.length}.`, ''];
  lines.push('| Case | Different pixels | Text differences |');
  lines.push('| --- | --- | --- |');
  for (const r of rows) {
    const pct = r.error ? 'error' : `${r.percent.toFixed(4)}%`;
    lines.push(`| ${r.case} | ${pct} | ${r.error ? r.error : r.textDiffs} |`);
  }
  lines.push('', '## First differences', '');
  for (const r of rows) {
    if (!r.differences || !r.differences.length) continue;
    lines.push(`### ${r.case}`, '');
    for (const d of r.differences) {
      if (d.type === 'text') lines.push(`- text "${d.text}" ${d.missing ? 'only on ' + (d.missing === 'real' ? 'design' : 'real') : d.field + ' ' + JSON.stringify(d.design) + ' vs ' + JSON.stringify(d.real)}`);
      else lines.push(`- pixel ${d.x},${d.y} ${d.note || JSON.stringify(d.design) + ' vs ' + JSON.stringify(d.real)}`);
    }
    lines.push('');
  }
  fs.writeFileSync(path.join(out, 'report.md'), lines.join('\n'));
  return over.length;
}

async function readSample(browser, origin) {
  const ctx = await browser.createBrowserContext();
  try {
    const page = await ctx.newPage();
    await arm(page, { view: 'laptop', w: 900, h: 700, theme: 'light', origin, real: false, designLike: true, presence: [] });
    return await page.evaluate(() => {
      const app = (window.apps && (window.apps.L || window.apps.P)) || window.app;
      if (!app || !app.S) throw new Error('no app');
      const S = app.S;
      return JSON.parse(JSON.stringify({ items: S.items, names: S.names, code: S.code, urls: S.urls, limit: S.limit, version: S.version, fresh: [...app.fresh] }));
    });
  } finally {
    await ctx.close().catch(() => {});
  }
}
function launch() {
  return p.launch({
    executablePath: CHROME, headless: true,
    args: [
      '--allow-file-access-from-files',
      `--host-resolver-rules=MAP ${PHONE_HOST} 127.0.0.1`,
      '--force-color-profile=srgb',
      '--disable-skia-runtime-opts',
      '--font-render-hinting=none',
      '--disable-font-subpixel-positioning',
      '--disable-lcd-text'
    ]
  });
}
async function pool(browsers, items, worker) {
  let next = 0;
  const out = new Array(items.length);
  async function run(browser) {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      const item = items[index];
      try { out[index] = await worker(browser, item); }
      catch (e) {
        const msg = String(e.message || e).split('\n')[0];
        out[index] = { case: item.id, percent: 100, pixels: 0, width: item.w, height: item.h, textDiffs: 0, differences: [{ type: 'text', text: msg, missing: 'real' }], error: msg };
      }
      const row = out[index];
      console.log(row.error ? `${row.case} ERROR ${row.error}` : `${row.case} ${row.percent.toFixed(4)}% text ${row.textDiffs}`);
    }
  }
  await Promise.all(browsers.map(run));
  return out;
}

async function main() {
  const designDir = arg('design');
  const pageDir = arg('page');
  const out = arg('out');
  fs.mkdirSync(out, { recursive: true });
  const designLike = fs.existsSync(path.join(pageDir, 'demo.js'));
  const designSrv = await listen(designDir, null);
  let pageSrv;
  let browsers = [];
  try {
    browsers = [await launch()];
    const sample = await readSample(browsers[0], designSrv.url);
    if (!sample.items || !sample.items.length) throw new Error('empty sample');
    const fix = buildFixture(sample, designDir, out);
    pageSrv = await listen(pageDir, apiHandler(fix, designDir));
    while (browsers.length < 4) browsers.push(await launch());
    const origins = {
      design: designSrv.url, page: pageSrv.url, phone: `http://${PHONE_HOST}:${pageSrv.port}`,
      out, presence: fix.presence, read: fix.read, newest: fix.newest, stills: fix.stills
    };
    const rows = await pool(browsers, cases(), (browser, item) => oneCase(browser, item, origins, designLike));
    rows.sort((a, b) => cases().findIndex(c => c.id === a.case) - cases().findIndex(c => c.id === b.case));
    const over = writeReports(out, rows);
    const bad = rows.filter(r => r.error).length;
    console.log(`${rows.length} cases, ${over} over 0.1 percent, ${bad} errors. report: ${path.join(out, 'report.md')}`);
    process.exitCode = over ? 1 : 0;
  } finally {
    await Promise.all(browsers.map(b => b.close().catch(() => {})));
    designSrv.server.close();
    if (pageSrv) pageSrv.server.close();
  }
}

if (require.main === module) {
  main().catch(e => { console.error(String(e && e.stack || e).split('\n')[0]); process.exitCode = 1; });
}
module.exports = { FREEZE, TOKEN, stamp, parts, buildFixture, listen, apiHandler, launch, arm, readSample, CHROME };
