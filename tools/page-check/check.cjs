'use strict';

const assert = require('node:assert/strict');
const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const puppeteer = require('C:/Users/USER/AppData/Roaming/npm/node_modules/puppeteer-core');

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const REPO_ROOT = path.resolve(__dirname, '../..');
const PUBLIC_DIR = path.join(REPO_ROOT, 'public');
const HOST_PROJECT = path.join(REPO_ROOT, 'src/Ferry/Ferry.ServerHost');
const HOST_DLL = path.join(HOST_PROJECT, 'bin/Release/net10.0/Ferry.ServerHost.dll');

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

// 1x1 valid PNG (synthetic test fixture)
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

async function waitForServer(baseUrl, getErr) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/info`);
      if (res.ok) return;
    } catch {}
    if (getErr()) throw new Error(`sandbox server error: ${getErr()}`);
    await wait(60);
  }
  throw new Error(`sandbox server did not answer at ${baseUrl}`);
}

async function startServer(port, dataDir) {
  let errText = '';
  const child = spawn(
    'dotnet',
    [HOST_DLL, '--port', String(port), '--data-dir', dataDir, '--public-dir', PUBLIC_DIR],
    {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        PORT: String(port),
        FERRY_DATA_DIR: dataDir,
        FERRY_LOOPBACK_ONLY: '1',
      },
      stdio: ['ignore', 'ignore', 'pipe'],
    },
  );
  child.stderr.on('data', (c) => { errText += c.toString(); });
  await waitForServer(`http://127.0.0.1:${port}`, () => errText);
  return child;
}

async function stopServer(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((r) => child.once('exit', r));
  child.kill();
  await Promise.race([exited, wait(5000)]);
}

async function waitUntil(page, fn, timeoutMs = 8000, ...args) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await page.evaluate(fn, ...args);
    if (val) return val;
    await wait(60);
  }
  throw new Error(`timed out waiting for condition: ${fn.toString().slice(0, 120)}`);
}

async function main() {
  if (!fs.existsSync(HOST_DLL)) {
    await promisify(execFile)('dotnet', ['build', HOST_PROJECT, '-c', 'Release'], { cwd: REPO_ROOT });
  }

  const port = 19100 + Math.floor(Math.random() * 800);
  const dataDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ferry-page-check-'));
  const fixtureDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'ferry-fixtures-'));
  const pngPath = path.join(fixtureDir, 'sample.png');
  const svgPath = path.join(fixtureDir, 'icon.svg');
  const txtPath = path.join(fixtureDir, 'notes.txt');
  await fsp.writeFile(pngPath, PNG_1X1);
  await fsp.writeFile(svgPath, '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16"/></svg>');
  await fsp.writeFile(txtPath, 'synthetic file content from phone');

  let server = null;
  let browser = null;
  const errors = [];
  const log = [];
  const check = (name, ok, detail = '') => {
    if (!ok) errors.push(`FAIL ${name}${detail ? ': ' + detail : ''}`);
    else log.push(`PASS ${name}`);
  };

  try {
    server = await startServer(port, dataDir);
    browser = await puppeteer.launch({
      executablePath: CHROME,
      headless: true,
    });

    const lapCtx = await browser.createBrowserContext();
    const lap = await lapCtx.newPage();
    await lap.setViewport({ width: 390, height: 720, deviceScaleFactor: 1 });
    await lap.emulateFocusedPage(true).catch(() => {});

    // Wire fake Windows host on laptop before scripts run
    await lap.evaluateOnNewDocument(() => {
      const listeners = new Set();
      window.__hostOps = [];
      window.__ferryHost = {
        v: 1,
        device: { id: 'laptop-e2e', name: 'Laptop' },
        version: '0.18.0',
        keyTaken: false,
        serverFailed: false,
        theme: 'dark',
      };
      window.chrome = {
        webview: {
          addEventListener(type, fn) { if (type === 'message') listeners.add(fn); },
          removeEventListener(type, fn) { if (type === 'message') listeners.delete(fn); },
          postMessage(msg) {
            window.__hostOps.push({ op: msg.op, args: msg.args });
            queueMicrotask(() => {
              for (const fn of [...listeners]) fn({ data: { re: msg.id, ok: true } });
            });
          },
        },
      };
    });

    const watchErrors = (page, label) => {
      page.on('pageerror', (e) => errors.push(`${label} pageerror: ${e.message}`));
      page.on('console', (m) => {
        if (m.type() === 'error') {
          const t = m.text();
          if (/favicon-32\.png|manifest\.webmanifest|apple-touch-icon|404|ERR_CONNECTION_REFUSED|WebSocket/i.test(t)) return;
          errors.push(`${label} console.error: ${t}`);
        }
      });
    };
    watchErrors(lap, 'laptop');

    await lap.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded' });
    await waitUntil(lap, () => window.app && window.app.S && window.app.S.code && window.app.S.urls.length >= 0 && window.__hostOps.some((o) => o.op === 'ready'));
    check('laptop host ready & theme sent', await lap.evaluate(() => window.__hostOps.some((o) => o.op === 'theme') && window.__hostOps.some((o) => o.op === 'ready')));

    // Check pairing ticket layout at 390px and 420px with real 32-char token
    for (const width of [390, 420]) {
      await lap.setViewport({ width, height: 720, deviceScaleFactor: 1 });
      await wait(120);
      const layout = await lap.evaluate(() => {
        const pt = document.querySelector('.pairt');
        if (!pt) return { present: false };
        const pr = pt.getBoundingClientRect();
        const urlSpan = pt.querySelector('.url span');
        const endTime = pt.querySelector('.end time');
        return {
          present: true,
          overflow: pr.right > window.innerWidth + 1,
          shortUrl: urlSpan ? urlSpan.textContent.length <= 12 : true,
          shortEnd: endTime ? endTime.textContent.length <= 10 : true,
          fullCodeLen: window.app.S.code.length,
          hasQr: !!pt.querySelector('.qr svg'),
        };
      });
      check(`pairing ticket layout at ${width}px`, !layout.present || (!layout.overflow && layout.shortUrl && layout.shortEnd && layout.fullCodeLen >= 24 && layout.hasQr), JSON.stringify(layout));
    }

    // Resize laptop to wide view
    await lap.setViewport({ width: 960, height: 720, deviceScaleFactor: 1 });
    await wait(120);

    // Get token from laptop state without ever logging it
    const token = await lap.evaluate(() => window.app.S.code);
    check('laptop received token from /api/info', typeof token === 'string' && token.length >= 24);

    // Open phone page on phone.localhost (loopback IP, non-loopback Host -> exercises real phone mode + real token auth)
    const phoneCtx = await browser.createBrowserContext();
    const phone = await phoneCtx.newPage();
    await phone.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, hasTouch: true, isMobile: true });
    await phone.emulateFocusedPage(true).catch(() => {});
    watchErrors(phone, 'phone');

    // First visit without token -> unpaired
    await phone.goto(`http://phone.localhost:${port}/`, { waitUntil: 'domcontentloaded' });
    await waitUntil(phone, () => document.body.textContent.includes('This phone is not paired.'));
    check('unpaired phone shows join view', await phone.evaluate(() => window.app.dev === 'P' && !window.app.S.paired));

    // Fresh visit with #<token> link -> pairs and strips token from URL
    await phone.goto('about:blank');
    await phone.goto(`http://phone.localhost:${port}/#${encodeURIComponent(token)}`, { waitUntil: 'domcontentloaded' });
    await waitUntil(phone, () => window.app && window.app.S.paired && window.app.S.link === 'on');
    const phoneHref = await phone.evaluate(() => location.href);
    check('phone paired via #token and stripped URL', !phoneHref.includes('#') && !phoneHref.includes(token));

    await waitUntil(lap, () => window.app.S.paired && window.app.S.link === 'on');
    check('laptop sees phone connected', true);

    // 1. Exchange text: laptop -> phone
    await lap.focus('textarea');
    await lap.keyboard.type('Hello from laptop');
    await lap.click('[data-do="send"]');
    await waitUntil(phone, () => window.app.S.items.some((i) => i.text === 'Hello from laptop'));
    const lapCount1 = await lap.evaluate(() => window.app.S.items.filter((i) => i.text === 'Hello from laptop').length);
    check('laptop text arrives on phone without duplicate', lapCount1 === 1);

    // 2. Exchange text: phone -> laptop
    await phone.focus('textarea');
    await phone.keyboard.type('Reply from phone');
    await phone.click('[data-do="send"]');
    await waitUntil(lap, () => window.app.S.items.some((i) => i.text === 'Reply from phone'));
    const phoneCount1 = await phone.evaluate(() => window.app.S.items.filter((i) => i.text === 'Reply from phone').length);
    check('phone text arrives on laptop without duplicate', phoneCount1 === 1);

    // 3. Exchange files: laptop uploads PNG and SVG
    const lapInput = await lap.$('input.f1');
    await lapInput.uploadFile(pngPath, svgPath);
    await waitUntil(phone, () =>
      window.app.S.items.some((i) => i.name === 'sample.png' && !i.x) &&
      window.app.S.items.some((i) => i.name === 'icon.svg' && !i.x),
    );
    await wait(250);
    const thumbCheck = await phone.evaluate(() => {
      const pngItem = window.app.S.items.find((i) => i.name === 'sample.png');
      const svgItem = window.app.S.items.find((i) => i.name === 'icon.svg');
      const pngRow = document.querySelector(`.row[data-id="${CSS.escape(pngItem.id)}"] img`);
      const svgRow = document.querySelector(`.row[data-id="${CSS.escape(svgItem.id)}"] img`);
      return {
        pngHasImg: !!pngRow && pngRow.complete && pngRow.naturalWidth === 1,
        svgHasNoImg: !svgRow && !svgItem.src,
      };
    });
    check('PNG thumbnail renders and SVG is not a thumbnail', thumbCheck.pngHasImg && thumbCheck.svgHasNoImg, JSON.stringify(thumbCheck));

    // 4. Phone uploads text file -> arrives on laptop
    const phoneInput = await phone.$('input.f1');
    await phoneInput.uploadFile(txtPath);
    await waitUntil(lap, () => window.app.S.items.some((i) => i.name === 'notes.txt' && !i.x));
    check('phone file upload arrives on laptop', true);

    // 5. Pin on laptop -> reflected on phone, then unpin on phone -> reflected on laptop
    const replyId = await lap.evaluate(() => window.app.S.items.find((i) => i.text === 'Reply from phone').id);
    await lap.evaluate((id) => window.app.pin(id), replyId);
    await waitUntil(phone, (id) => !!window.app.item(id)?.pinned, 8000, replyId);
    check('pin syncs from laptop to phone', true);

    await phone.evaluate((id) => window.app.pin(id), replyId);
    await waitUntil(lap, (id) => !window.app.item(id)?.pinned, 8000, replyId);
    check('unpin syncs from phone to laptop', true);

    // 6. Delete on laptop -> removed from phone
    await lap.evaluate((id) => window.app.remove([id], true), replyId);
    await waitUntil(phone, (id) => !window.app.item(id), 8000, replyId);
    check('delete syncs from laptop to phone', true);

    // 7. Reconnect: stop server, verify both drop to 're' (phone stays paired!), restart server, verify reconnect + new message
    await stopServer(server);
    server = null;
    await waitUntil(lap, () => window.app.S.link === 're');
    await waitUntil(phone, () => window.app.S.link === 're');
    const phoneStillPaired = await phone.evaluate(() => window.app.S.paired === true);
    check('both detect disconnect and phone stays paired', phoneStillPaired);

    server = await startServer(port, dataDir);
    await waitUntil(lap, () => window.app.S.link === 'on', 15000);
    await waitUntil(phone, () => window.app.S.link === 'on', 15000);
    check('both reconnect automatically after server restart', true);

    await phone.focus('textarea');
    await phone.keyboard.type('After reconnect');
    await phone.click('[data-do="send"]');
    await waitUntil(lap, () => window.app.S.items.some((i) => i.text === 'After reconnect'));
    check('messages flow after reconnect', true);

    await lapCtx.close();
    await phoneCtx.close();
  } finally {
    if (browser) await Promise.race([browser.close(), wait(3000)]).catch(() => {});
    await stopServer(server);
    await fsp.rm(dataDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
    await fsp.rm(fixtureDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {});
  }

  for (const line of log) console.log(line);
  for (const line of errors) console.error(line);
  console.log(`\n${log.length} pass, ${errors.length} fail.`);
  process.exit(errors.length ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
