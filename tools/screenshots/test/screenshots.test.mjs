import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { answerFor } from "../fixtures.mjs";
import { COMPONENT_ID, CONTEXT, FIXED_TIME, PAGES, VIEWPORT, fileOf, libraryOf, librarySheetHtml, manifestOf, sheetHtml, slug, targets } from "../lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");
const read = (rel) => readFileSync(path.join(root, rel), "utf8");

/** Builds the app (a second or two) and shoots the listed ids into a new folder; the folder is removed by the caller. */
let built = false;
function capture(only, design = "v2") {
  if (!built) {
    execFileSync("pnpm", ["--filter", "@willowsum/web", "exec", "vite", "build", "--mode", "ci"], { cwd: root, stdio: "pipe", timeout: 180_000 });
    built = true;
  }
  const out = mkdtempSync(path.join(tmpdir(), "ws-shots-"));
  execFileSync("node", [path.join(root, "tools/screenshots/capture.mjs"), "--out", out, "--only", only, "--design", design], {
    cwd: path.join(root, "apps/web"),
    stdio: "pipe",
    // Per design version: a slow runner needs up to 70 s for the gallery in one version, so two did not fit in 120 s.
    timeout: 120_000 * design.split(",").length,
  });
  return out;
}

test("S1 item 1: the shot list holds the app pages and the /gallery/ page, and every page address opens a route", async () => {
  const { resolveRoute } = await import(path.join(root, "apps/web/src/routing/routes.ts"));
  const all = targets();
  assert.ok(all.some((t) => t.kind === "gallery" && t.path === "/gallery/tokens"));
  assert.equal(new Set(all.map((t) => t.id)).size, all.length, "ids are unique");
  for (const p of PAGES) {
    const kind = resolveRoute(p.path).kind;
    if (p.id === "not-found") assert.equal(kind, "notFound");
    else assert.notEqual(kind, "notFound", `${p.id} (${p.path}) is not a route of the app`);
  }
});

test("S1 item 2: one width of 1280 px, light theme, a fixed time zone, locale and clock", () => {
  assert.equal(VIEWPORT.width, 1280);
  assert.equal(CONTEXT.viewport.width, 1280);
  assert.equal(CONTEXT.colorScheme, "light");
  assert.equal(CONTEXT.timezoneId, "Europe/Kyiv");
  assert.equal(CONTEXT.locale, "uk-UA");
  assert.equal(CONTEXT.reducedMotion, "reduce");
  assert.match(FIXED_TIME, /^2026-12-10T09:00:00\.000Z$/);
});

test("S1 item 2: the data is fictional and constant — fixed answers, 404 for the rest, no clock and no random in the tool", () => {
  const session = answerFor("GET", "/v1/session");
  assert.equal(session.status, 200);
  assert.match(session.body.email, /@example\.test$/);
  assert.deepEqual(answerFor("GET", "/v1/session"), session, "the same answer every time");
  assert.equal(answerFor("DELETE", "/nothing").status, 404);
  for (const f of ["capture.mjs", "fixtures.mjs", "lib.mjs"]) {
    assert.doesNotMatch(read(`tools/screenshots/${f}`), /Date\.now|new Date\(\)|Math\.random|randomUUID/, f);
  }
});

test("S1 item 2: no network — every request outside the app's own origin is aborted, the API is answered from fixtures", () => {
  const src = read("tools/screenshots/capture.mjs");
  assert.match(src, /url\.origin !== origin\) return route\.abort\(\)/);
  assert.match(src, /127\.0\.0\.1/);
  assert.doesNotMatch(src, /https?:\/\/(?!127\.0\.0\.1|x")/);
});

test("S1 item 3: the sheet is one static file that lists every shot by relative path, with no script and no network", () => {
  const manifest = manifestOf(
    [
      { kind: "component", id: "g-b", path: "/gallery/tokens#g-b", file: fileOf("component", "g-b"), width: 1, height: 2, sha256: "x" },
      { kind: "page", id: "budget", path: "/planning/budget", file: fileOf("page", "budget"), width: 1280, height: 800, sha256: "y" },
    ],
    { browser: "chromium 0" },
  );
  assert.deepEqual(manifest.shots.map((s) => s.file), ["components/g-b.png", "pages/budget.png"], "sorted");
  const html = sheetHtml(manifest);
  for (const s of manifest.shots) assert.ok(html.includes(`src="${s.file}"`), s.file);
  assert.doesNotMatch(html, /<script|https?:\/\//);
  assert.equal(slug("G List/Row"), "g-list-row");
});

test("S1 item 3: the same page shot twice gives the same bytes and the same manifest (fonts, clock, animations fixed)", () => {
  const a = capture("budget,gallery");
  const b = capture("budget,gallery");
  try {
    assert.equal(readFileSync(path.join(a, "manifest.json"), "utf8"), readFileSync(path.join(b, "manifest.json"), "utf8"));
    const manifest = JSON.parse(readFileSync(path.join(a, "manifest.json"), "utf8"));
    assert.ok(manifest.shots.every((s) => s.width <= 1280 && /^[0-9a-f]{64}$/.test(s.sha256)));
    assert.equal(manifest.shots.find((s) => s.id === "budget.v2").width, 1280);
    assert.ok(manifest.shots.find((s) => s.id === "gallery.v2"), "the /gallery/ page is shot");
  } finally {
    rmSync(a, { recursive: true, force: true });
    rmSync(b, { recursive: true, force: true });
  }
});

test("S1 `click` step: a target with `click` is shot after the click opens the detail panel; targets without it carry no step", () => {
  const all = targets();
  const panel = all.find((t) => t.id === "transaction-detail-panel");
  assert.ok(panel, "the panel page is a shot target");
  assert.equal(typeof panel.click, "string");
  assert.equal(panel.path, all.find((t) => t.id === "transactions").path, "the same list page, opened by the click");
  assert.ok(all.filter((t) => t.id !== "transaction-detail-panel").every((t) => !("click" in t)), "only the panel page clicks");
  const out = capture("transactions,transaction-detail-panel");
  try {
    const manifest = JSON.parse(readFileSync(path.join(out, "manifest.json"), "utf8"));
    const sha = (id) => manifest.shots.find((s) => s.id === id)?.sha256;
    assert.ok(sha("transactions.v2") && sha("transaction-detail-panel.v2"), "both pages are shot");
    assert.notEqual(sha("transactions.v2"), sha("transaction-detail-panel.v2"), "the click changed the page (the panel is open)");
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("S1л: the library sheet of a real run has every gallery entry, labelled, and the manifest registers it", () => {
  const out = capture("gallery");
  try {
    const files = readdirSync(path.join(out, "components"));
    assert.ok(files.includes("g-list-row.v2.png") && files.includes("g-button.v2.png"), files.join());
    const manifest = JSON.parse(readFileSync(path.join(out, "manifest.json"), "utf8"));
    const expected = gallerySections();
    assert.equal(manifest.shots.filter((s) => s.kind === "component").length, files.length);
    assert.equal(manifest.library.entries.length, expected.length, "one image per gallery section");
    const html = readFileSync(path.join(out, manifest.library.sheet), "utf8");
    for (const s of expected) {
      const entry = manifest.library.entries.find((e) => e.id === s.id);
      assert.ok(entry, `${s.id} is not in the manifest`);
      assert.equal(entry.components.join(" "), s.component);
      assert.ok(html.includes(`data-entry="${s.id}"`), `${s.id} is not in the sheet`);
      assert.ok(files.includes(path.basename(entry.file)), entry.file);
    }
    assert.equal(manifest.library.entries.every((e) => e.width <= 1280), true);
    assert.match(readFileSync(path.join(out, "sheet.html"), "utf8"), /components\/g-list-row\.v2\.png/);
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

/** The sections of the gallery page as the source declares them: `<Section id="g-…" component="…">`. */
function gallerySections() {
  const src = read("apps/web/src/pages/GalleryTokensPage.tsx");
  const tags = [...src.matchAll(/<Section\b([^>]*)>/g)].map((m) => m[1]);
  return tags.map((attrs) => ({ id: /\bid="([^"]+)"/.exec(attrs)?.[1], component: /\bcomponent="([^"]*)"/.exec(attrs)?.[1] }));
}
const shot = (id, components, extra = {}) => ({ kind: "component", id, path: `/gallery/tokens#${id}`, file: fileOf("component", id), width: 1280, height: 300, sha256: "x", components, title: `Title ${id}`, ...extra });

test("S1л: every /gallery/ section names its component (CMP-/DS-/CHT- id) and the entry ids are unique", () => {
  const sections = gallerySections();
  assert.ok(sections.length >= 40, `found ${sections.length} sections`);
  for (const s of sections) {
    assert.ok(s.id, "a section without id");
    assert.ok(s.component, `section ${s.id} has no component`);
    for (const c of s.component.split(" ")) assert.match(c, COMPONENT_ID, `${s.id}: ${c}`);
  }
  const ids = sections.map((s) => s.id);
  assert.equal(new Set(ids).size, ids.length, "section ids are unique");
});

test("S1л: the library registry groups the entries by component and the sheet lists every entry with its id and title", () => {
  const manifest = manifestOf([shot("g-b", ["CMP-10"]), shot("g-a", ["CMP-2", "CMP-3"]), shot("g-c", ["DS-06"]), shot("g-d", ["CMP-10"])], { browser: "chromium 0" });
  manifest.library = libraryOf(manifest.shots);
  assert.deepEqual(manifest.library.components, ["CMP-2", "CMP-10", "DS-06"], "numeric order, then DS");
  assert.equal(manifest.library.sheet, "library.html");
  assert.equal(new Set(manifest.library.entries.map((e) => e.id)).size, 4);
  const html = librarySheetHtml(manifest);
  for (const e of manifest.library.entries) {
    assert.ok(html.includes(`src="${e.file}"`), e.file);
    assert.ok(html.includes(`data-entry="${e.id}"`), e.id);
    assert.ok(html.includes(e.title), e.title);
  }
  assert.ok(html.includes("<code>CMP-2 CMP-3</code>"));
  assert.doesNotMatch(html, /<script|https?:\/\//);
  assert.deepEqual(Object.keys(manifest).slice(0, 6), ["version", "viewport", "fixedTime", "locale", "timezone", "browser"], "library is an added key");
});

test("S1л: a missing component fails loudly — no id, a malformed id, a duplicate entry, a section without an image", () => {
  assert.throws(() => libraryOf([shot("g-x", undefined)]), /g-x.*no data-component/);
  assert.throws(() => libraryOf([shot("g-x", [])]), /g-x.*no data-component/);
  assert.throws(() => libraryOf([shot("g-x", ["button"])]), /not a CMP-/);
  assert.throws(() => libraryOf([shot("g-x", ["CMP-1"]), shot("g-x", ["CMP-2"])]), /not unique/);
  assert.throws(() => libraryOf([shot("g-x", ["CMP-1"])], ["g-x", "g-y"]), /g-y.*missing from the sheet/);
  assert.doesNotThrow(() => libraryOf([shot("g-x", ["CMP-1"])], ["g-x"]));
});

test("S1л: capture.mjs refuses a gallery section without data-component or one it cannot shoot", () => {
  const src = read("tools/screenshots/capture.mjs");
  assert.match(src, /no data-component/);
  assert.match(src, /is not visible: it cannot be shot/);
});

test("S1 CI: the workflow only shows — pull_request, read-only token, continue-on-error, no secrets — and nothing is committed", () => {
  const wf = read(".github/workflows/screenshots.yml").replace(/^\s*#.*$/gm, "").replace(/ #.*$/gm, "");
  assert.match(wf, /^on:\n  pull_request:/m);
  assert.doesNotMatch(wf, /pull_request_target|workflow_run|secrets\./);
  assert.match(wf, /^permissions:\n  contents: read$/m);
  assert.match(wf, /continue-on-error: true/);
  assert.match(wf, /upload-artifact/);
  assert.match(read(".gitignore"), /^\/?screenshots-out\/?$/m);
});

test("ds B2 part 3: --design v1,v2 shoots every target in both versions; v1 keeps its ids and bytes, the library is the default version's (v2)", async () => {
  const both = capture("budget,gallery", "v1,v2");
  const v1 = capture("budget,gallery", "v1");
  try {
    const m = JSON.parse(readFileSync(path.join(both, "manifest.json"), "utf8"));
    const only1 = JSON.parse(readFileSync(path.join(v1, "manifest.json"), "utf8"));
    assert.deepEqual(m.designs, ["v1", "v2"]);
    const v2 = m.shots.filter((s) => s.design === "v2");
    assert.equal(v2.length, m.shots.length / 2, "every shot once per version");
    for (const s of v2) {
      assert.match(s.id, /\.v2$/);
      assert.match(s.file, /\.v2\.png$/);
      assert.ok(readdirSync(path.join(both, path.dirname(s.file))).includes(path.basename(s.file)), s.file);
    }
    // v1 is shot as before: same ids, same files, same bytes as a run of v1 alone.
    const sha = new Map(m.shots.map((s) => [s.id, s.sha256]));
    for (const s of only1.shots) assert.equal(sha.get(s.id), s.sha256, `${s.id} of v1 changed when v2 was shot too`);
    assert.ok(m.library.entries.length > 0 && m.library.entries.every((e) => !e.id.endsWith(".v2") && e.file.endsWith(".v2.png")), "the library sheet is the default version's: section ids, v2 pictures");
    const html = readFileSync(path.join(both, "sheet.html"), "utf8");
    assert.match(html, /Сторінки · v2/);
    assert.match(html, /pages\/budget\.v2\.png/);
    // Until row A2 brings v2 values, v2 draws as v1: an app page is the same picture in both versions.
    const { designDifferences } = await import(path.join(root, "packages/ui/src/tokens/design.ts"));
    if (Object.values(designDifferences()).every((names) => names.length === 0)) {
      assert.equal(sha.get("budget.v2"), sha.get("budget"), "v2 has no values of its own yet, so the page must not differ");
    }
  } finally {
    rmSync(both, { recursive: true, force: true });
    rmSync(v1, { recursive: true, force: true });
  }
});

test("ds B2 part 3: capture.mjs opens each version with ?design= and refuses a page whose root is in another version", () => {
  const src = read("tools/screenshots/capture.mjs");
  assert.match(src, /page\.goto\(designUrl\(t\.url, t\.design\)/);
  assert.match(src, /getAttribute\("data-design"\)/);
  assert.match(src, /the page opened in design/);
  const wf = read(".github/workflows/screenshots.yml");
  assert.match(wf, /capture\.mjs --design v1,v2 /, "CI shoots both versions");
});

/** Shoots a one-file stand-in of the app: `script` runs on every page after the root gets its design version. */
function captureStub(script, only) {
  const dist = mkdtempSync(path.join(tmpdir(), "ws-stub-"));
  writeFileSync(
    path.join(dist, "index.html"),
    `<!doctype html><html><head><link rel="icon" href="data:,"></head><body><p>stub</p><script>document.documentElement.setAttribute("data-design", new URLSearchParams(location.search).get("design"));${script}</script></body></html>`,
  );
  const out = path.join(dist, "out");
  const run = spawnSync("node", [path.join(root, "tools/screenshots/capture.mjs"), "--dist", dist, "--out", out, "--only", only, "--design", "v1"], { encoding: "utf8", timeout: 120_000 });
  const manifest = existsSync(path.join(out, "manifest.json"));
  rmSync(dist, { recursive: true, force: true });
  return { ...run, manifest };
}

test("S1: a page that throws fails the run, and every such page is named with its error", () => {
  const run = captureStub(
    `if (location.hash === "#/planning/budget") throw new TypeError("uncaught-boom");
     if (location.hash === "#/planning/goals") Promise.reject(new Error("rejected-boom"));
     if (location.hash === "#/planning/debts") console.error(new TypeError("boundary-boom"));`,
    "budget,goals,debts,recurring",
  );
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /budget: uncaught-boom/);
  assert.match(run.stderr, /goals: rejected-boom/);
  assert.match(run.stderr, /debts: boundary-boom/, "an Error that a boundary only logs");
  assert.doesNotMatch(run.stderr, /recurring: /);
  assert.equal(run.manifest, false, "no sheet of blank pages");
});

test("S1: a page that does not throw passes; a plain console error and an unmocked read are only listed", () => {
  const run = captureStub(`console.error("plain complaint"); fetch("/v1/nothing-of-its-own");`, "recurring");
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.manifest, true);
  assert.match(run.stderr, /plain complaint \(recurring\)/);
  assert.match(run.stderr, /GET \/v1\/nothing-of-its-own \(recurring\)/);
});
