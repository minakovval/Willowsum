import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildBoardMap, loadInputs, readBoards, renderMarkdown, screensOfTitle } from "../board-map-lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const tool = path.resolve(here, "../board-map.mjs");

const SCREENS = {
  shots: { "S-121": "budget", "S-136": "goals", "S-050": "accounts" },
  proposals: { "Е-1": ["S-121"] },
};

/** A temporary repository with the given canvases `{ "design/canvas": {file: title}, ... }` and a manifest. */
function repo(canvases, shotIds) {
  const root = mkdtempSync(path.join(tmpdir(), "ws-boardmap-"));
  for (const [dir, boards] of Object.entries(canvases)) {
    mkdirSync(path.join(root, dir), { recursive: true });
    const b = Object.fromEntries(Object.entries(boards).map(([f, title]) => [f, { title, x: 0, y: 0, w: 1280, h: 800 }]));
    writeFileSync(path.join(root, dir, "canvas.json"), JSON.stringify({ v: 3, boards: b }));
  }
  mkdirSync(path.join(root, "tools/screenshots"), { recursive: true });
  writeFileSync(path.join(root, "tools/screenshots/screens.json"), JSON.stringify(SCREENS));
  const shots = path.join(root, "shots");
  mkdirSync(path.join(shots, "pages"), { recursive: true });
  for (const id of shotIds) writeFileSync(path.join(shots, "pages", `${id}.png`), "png");
  const manifest = { version: 1, shots: shotIds.map((id) => ({ kind: "page", id, file: `pages/${id}.png` })) };
  writeFileSync(path.join(shots, "manifest.json"), JSON.stringify(manifest));
  return { root, manifestPath: path.join(shots, "manifest.json") };
}
const map = (r) => buildBoardMap(loadInputs({ root: r.root, manifestPath: r.manifestPath }));
const row = (m, s) => m.rows.find((x) => x.screen === s);

test("ds B2 part 4: the snapshot of a screen is the default version's (v2) when the manifest has it, else the plain one", () => {
  const boards = { "design/canvas": { "A.dc.html": "S-121 Бюджет", "B.dc.html": "S-136 Цілі" } };
  const m = map(repo(boards, ["budget", "budget.v2", "goals"]));
  assert.equal(row(m, "S-121").snapshot, "pages/budget.v2.png");
  assert.equal(row(m, "S-136").snapshot, "pages/goals.png");
});

test("T1: a title names its screens", () => {
  assert.deepEqual(screensOfTitle("S-121 Бюджет · порожній"), ["S-121"]);
  assert.deepEqual(screensOfTitle("S-046 + S-047 Транзакції · деталь"), ["S-046", "S-047"]);
  assert.deepEqual(screensOfTitle("Нова транзакція · крок 2"), []);
});

test("T1: a newer approved proposal replaces the older board and the older proposal", () => {
  const r = repo(
    {
      "design/canvas": { "Budget.dc.html": "S-121 Бюджет" },
      "design/canvas-proposals/2026-12-07": { "ScreenBudget.dc.html": "Е-1 Бюджет · № 3" },
      "design/canvas-proposals/2026-12-20": { "ScreenBudget.dc.html": "Е-1 Бюджет · друга партія" },
    },
    ["budget"],
  );
  const m = map(r);
  const b = row(m, "S-121");
  assert.equal(b.board.batch, "2026-12-20");
  assert.equal(b.board.title, "Е-1 Бюджет · друга партія");
  assert.deepEqual(b.replaced.map((x) => x.batch), ["2026-12-07", null]);
  assert.equal(b.snapshot, "pages/budget.png");
  rmSync(r.root, { recursive: true });
});

test("T1: the batch folder order, not the file order, decides; inside a file the later board wins", () => {
  const r = repo(
    {
      "design/canvas-proposals/2026-12-20": { "A.dc.html": "Е-1 Нове" },
      "design/canvas-proposals/2026-12-07": { "A.dc.html": "Е-1 Старе" },
      "design/canvas": { "A.dc.html": "S-136 Цілі", "B.dc.html": "S-136 Цілі · архів" },
    },
    ["goals", "budget"],
  );
  const m = map(r);
  assert.equal(row(m, "S-121").board.title, "Е-1 Нове");
  assert.equal(row(m, "S-136").board.title, "S-136 Цілі · архів");
  rmSync(r.root, { recursive: true });
});

test("T1: a proposal that is not approved never replaces a board", () => {
  const r = repo(
    { "design/canvas": { "A.dc.html": "S-121 Бюджет", "B.dc.html": "S-121 Бюджет · Пропозиція" } },
    ["budget"],
  );
  const m = map(r);
  assert.equal(row(m, "S-121").board.title, "S-121 Бюджет");
  assert.equal(m.counts.skippedProposals, 1);
  rmSync(r.root, { recursive: true });
});

test("T1: a screen without a board is in the missing list", () => {
  const r = repo({ "design/canvas": { "A.dc.html": "S-121 Бюджет" } }, ["budget", "goals"]);
  const m = map(r);
  assert.equal(row(m, "S-136").board, null);
  assert.deepEqual(m.missing.noBoard, ["S-050", "S-136"]);
  assert.match(renderMarkdown(m), /### Екран без дошки \(2\)\n\n- S-050\n- S-136/);
  rmSync(r.root, { recursive: true });
});

test("T1: a screen without a snapshot is in the missing list (no shot id, not in manifest, file absent)", () => {
  const r = repo({ "design/canvas": { "A.dc.html": "S-121 Бюджет", "B.dc.html": "S-136 Цілі", "C.dc.html": "S-300 Імпорт · питання" } }, ["budget"]);
  rmSync(path.join(r.root, "shots/pages/budget.png"));
  const m = map(r);
  assert.equal(row(m, "S-121").snapshot, null, "the manifest names it, the file is gone");
  assert.equal(row(m, "S-136").snapshot, null, "not in the manifest");
  assert.equal(row(m, "S-300").snapshot, null, "no shot id");
  assert.deepEqual(m.missing.noSnapshot.map((x) => x.screen), ["S-050", "S-121", "S-136", "S-300"]);
  assert.equal(row(m, "S-136").board.title, "S-136 Цілі", "the board stays in the table");
  rmSync(r.root, { recursive: true });
});

test("T1: a board for an unknown screen is listed apart and joins no row", () => {
  const r = repo(
    {
      "design/canvas": { "A.dc.html": "S-121 Бюджет", "B.dc.html": "Нова транзакція · крок 2" },
      "design/canvas-proposals/2026-12-07": { "RuleX.dc.html": "П-1 Кнопки", "Z.dc.html": "Е-9 Невідомий екран" },
    },
    ["budget"],
  );
  const m = map(r);
  assert.deepEqual(m.missing.unknownBoards.map((x) => x.title), ["Нова транзакція · крок 2", "Е-9 Невідомий екран"]);
  assert.equal(m.counts.skippedRuleBoards, 1);
  assert.equal(m.rows.some((x) => x.screen.startsWith("Е-")), false);
  rmSync(r.root, { recursive: true });
});

test("T1: the CLI writes markdown and JSON, prints the table and leaves the manifest as it was", () => {
  const r = repo({ "design/canvas": { "A.dc.html": "S-121 Бюджет" } }, ["budget"]);
  const before = readFileSync(r.manifestPath, "utf8");
  const out = path.join(r.root, "out");
  const stdout = execFileSync("node", [tool, "--root", r.root, "--manifest", r.manifestPath, "--out", out], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  assert.match(stdout, /\| S-121 \| S-121 Бюджет/);
  assert.equal(readFileSync(path.join(out, "board-map.md"), "utf8"), stdout);
  assert.equal(JSON.parse(readFileSync(path.join(out, "board-map.json"), "utf8")).counts.screens, 3);
  assert.equal(readFileSync(r.manifestPath, "utf8"), before);
  rmSync(r.root, { recursive: true });
});

test("T1: without a manifest every screen has no snapshot; the real repository reads", () => {
  const root = path.resolve(here, "../../..");
  const boards = readBoards(root);
  assert.ok(boards.some((b) => b.source === "proposal" && b.batch === "2026-12-07"));
  const m = buildBoardMap(loadInputs({ root, manifestPath: path.join(tmpdir(), "no-such-manifest.json") }));
  assert.equal(m.counts.withBoardAndSnapshot, 0);
  assert.equal(row(m, "S-121").board.batch, "2026-12-07", "the proposal Е-1 replaces the canvas board of «Бюджет»");
  assert.ok(row(m, "S-121").replaced.length > 0);
});

test("T1 review fix: Е-6 names S-187 and S-200, and S-186 and S-200 have shot ids", () => {
  const screens = JSON.parse(readFileSync(path.resolve(here, "../screens.json"), "utf8"));
  assert.deepEqual(screens.proposals["Е-6"], ["S-187", "S-200"]);
  assert.equal(screens.shots["S-186"], "settings");
  assert.equal(screens.shots["S-200"], "settings-household");
});
