#!/usr/bin/env node
import { createServer } from "node:http";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "@playwright/test";
import { answerFor } from "./fixtures.mjs";
import { CONTEXT, FIXED_TIME, FREEZE_CSS, LIBRARY_SHEET, fileOf, libraryOf, librarySheetHtml, manifestOf, sha256, sheetHtml, targets } from "./lib.mjs";

/**
 * S1: shoots the pages of the app and the `/gallery/` page at 1280 px on fictional data and writes the sheet.
 *
 *   node tools/screenshots/capture.mjs [--dist apps/web/dist] [--out <folder>] [--only <id,id>]
 *
 * Needs the static build (`pnpm --filter @willowsum/web exec vite build --mode ci`). It serves `dist` itself on a free
 * port of 127.0.0.1, answers `/v1/**` from fixtures.mjs and aborts every other request: no network, no real server.
 * Output: `pages/*.png`, `components/*.png` (one per gallery section: the sheet «бібліотека» of S1л),
 * `manifest.json` (ids, files, sizes, hashes) and `sheet.html`. Nothing is committed; the folder is a CI artifact.
 * `WS_E2E_CHROMIUM_PATH` points at an installed Chromium; without it Playwright's own one is used.
 */
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at >= 0 ? args[at + 1] : fallback;
};
const dist = path.resolve(opt("dist", path.join(root, "apps/web/dist")));
const out = path.resolve(opt("out", path.join(root, "screenshots-out")));
const only = opt("only", "")
  .split(",")
  .filter(Boolean);

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
  ".ico": "image/x-icon",
};

/** Serves `dist` (hash routing: any unknown file is `index.html`); the path cannot leave `dist`. */
function serve() {
  const server = createServer((req, res) => {
    const pathname = decodeURIComponent(new URL(req.url, "http://x").pathname);
    let file = path.join(dist, path.normalize(pathname));
    if (!file.startsWith(dist + path.sep) && file !== dist) file = path.join(dist, "index.html");
    try {
      if (!statSync(file).isFile()) throw new Error("dir");
    } catch {
      file = path.join(dist, "index.html");
    }
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] ?? "application/octet-stream" });
    res.end(readFileSync(file));
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server)));
}

async function shoot(locator, kind, id, extra = {}) {
  // `locator` is a Page (whole page) or an element.
  const file = fileOf(kind, id);
  const bytes = await locator.screenshot({ animations: "disabled", caret: "hide", ...extra });
  writeFileSync(path.join(out, file), bytes);
  const width = bytes.readUInt32BE(16);
  const height = bytes.readUInt32BE(20);
  return { file, bytes, width, height };
}

const server = await serve();
const origin = `http://127.0.0.1:${server.address().port}`;
rmSync(out, { recursive: true, force: true });
mkdirSync(path.join(out, "pages"), { recursive: true });
mkdirSync(path.join(out, "components"), { recursive: true });

const chromiumPath = process.env["WS_E2E_CHROMIUM_PATH"];
const browser = await chromium.launch({
  ...(chromiumPath ? { executablePath: chromiumPath } : {}),
  args: ["--font-render-hinting=none", "--disable-lcd-text"],
});
const entries = [];
const galleryIds = [];
try {
  const context = await browser.newContext({ ...CONTEXT, baseURL: origin });
  // Tracing stays off (the brief); nothing but the app's own origin and the fixtures is reachable.
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) return route.abort();
    if (url.pathname.startsWith("/v1/")) {
      const a = answerFor(route.request().method(), url.pathname);
      return route.fulfill({
        status: a.status,
        contentType: "application/json",
        body: a.body === undefined ? "" : JSON.stringify(a.body),
      });
    }
    return route.continue();
  });
  const selected = targets().filter((t) => only.length === 0 || only.includes(t.id));
  for (const t of selected) {
    // A page of its own for every shot: no state of the earlier page (storage is per context, cleared below).
    const page = await context.newPage();
    await page.clock.setFixedTime(new Date(FIXED_TIME));
    await page.goto(t.url, { waitUntil: "load" });
    await page.addStyleTag({ content: FREEZE_CSS });
    await page.evaluate(() => document.fonts.ready);
    await page.waitForLoadState("networkidle");
    if (t.click) {
      // A state of the page: a click opens it (the detail panel beside the list); no panel → loud failure.
      await page.locator(t.click).first().click();
      await page.locator(".tx-split[data-panel]").waitFor();
      await page.waitForLoadState("networkidle");
    }
    await page.evaluate(() => window.scrollTo(0, 0));
    const r = await shoot(page, "page", t.id, { fullPage: t.kind !== "gallery" });
    entries.push({ kind: t.kind, id: t.id, path: t.path, file: r.file, width: r.width, height: r.height, sha256: sha256(r.bytes) });
    if (t.kind === "gallery") {
      const sections = page.locator("section.gallery-section");
      const count = await sections.count();
      for (let i = 0; i < count; i++) galleryIds.push((await sections.nth(i).getAttribute("aria-labelledby")) ?? `section-${i}`);
      for (let i = 0; i < count; i++) {
        const section = sections.nth(i);
        const id = (await section.getAttribute("aria-labelledby")) ?? `section-${i}`;
        // S1л: the label of the sheet «бібліотека» is the section's own `data-component`; none → loud failure.
        const components = ((await section.getAttribute("data-component")) ?? "").split(/\s+/).filter(Boolean);
        if (components.length === 0) throw new Error(`gallery section «${id}» has no data-component`);
        // Every gallery entry must be on the sheet: a hidden section is an error, not a skipped image.
        if (!(await section.isVisible())) throw new Error(`gallery section «${id}» is not visible: it cannot be shot`);
        const title = (await section.locator("h2").first().innerText()).trim();
        await section.scrollIntoViewIfNeeded();
        const c = await shoot(section, "component", id);
        entries.push({ kind: "component", id, path: `${t.path}#${id}`, file: c.file, width: c.width, height: c.height, sha256: sha256(c.bytes), components, title });
      }
    }
    await page.close();
  }
  const manifest = manifestOf(entries, { browser: `chromium ${browser.version()}` });
  // S1л: a new top-level key (additive); T1 and B1 read it. Only when the gallery was shot.
  if (entries.some((e) => e.kind === "component")) manifest.library = libraryOf(manifest.shots, galleryIds);
  writeFileSync(path.join(out, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  writeFileSync(path.join(out, "sheet.html"), sheetHtml(manifest));
  if (manifest.library) writeFileSync(path.join(out, LIBRARY_SHEET), librarySheetHtml(manifest));
  console.log(`${entries.length} shots → ${out}`);
} finally {
  await browser.close();
  server.close();
}
