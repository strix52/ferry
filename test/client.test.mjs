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
