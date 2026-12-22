import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { DEFAULT_DESIGN, designId } from "./lib.mjs";

/**
 * T1 (docs/plans/release-ui-base.md): the table «screen -> last approved board -> snapshot». Pure functions plus the
 * readers of the repository files; no network, no token, no browser.
 *
 * Sources: `design/canvas/canvas.json` (the boards of the canvas; a board is approved unless its title says
 * «Пропозиція»), `design/canvas-proposals/<batch>/canvas.json` (copies of approved proposal batches; the batch
 * folder name is its date), `tools/screenshots/screens.json` (screen -> shot id; proposal prefix -> screens) and the
 * S1 `manifest.json`. Nothing is written back to any of them.
 */

const SCREEN_ID = /^(S-\d+[а-яa-z]?)(?=[\s,+·]|$)/u;
/** Titles of a proposal's rule boards (П-1…П-6) and overview: no screen, not a gap. */
const RULE_BOARD = /^(П-\d|Огляд)/u;
const NOT_APPROVED = /Пропозиція/u;

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Every S-xxx named at the start of a title («S-046 + S-047 Транзакції …» names both). */
export function screensOfTitle(title) {
  const ids = [];
  let rest = String(title).trim();
  for (;;) {
    const m = SCREEN_ID.exec(rest);
    if (!m) break;
    ids.push(m[1]);
    rest = rest.slice(m[1].length).replace(/^\s*\+\s*/u, "").trim();
  }
  return ids;
}

/**
 * Boards of the repository as `{ file, title, source, batch, order, state }`, oldest source first: the canvas, then the
 * proposal batches by date. `order` is the position inside its file (the file's key order).
 */
export function readBoards(root) {
  const boards = [];
  const add = (dir, source, batch) => {
    const file = path.join(root, dir, "canvas.json");
    if (!existsSync(file)) return;
    Object.entries(readJson(file).boards ?? {}).forEach(([name, b], order) => {
      const title = String(b.title ?? "");
      boards.push({
        file: `${dir}/${name}`,
        title,
        source,
        batch,
        order,
        state: NOT_APPROVED.test(title) ? "proposal" : "approved",
      });
    });
  };
  add("design/canvas", "canvas", "");
  const pdir = path.join(root, "design/canvas-proposals");
  const batches = existsSync(pdir) ? readdirSync(pdir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort(byText) : [];
  for (const b of batches) add(`design/canvas-proposals/${b}`, "proposal", b);
  return boards;
}

/** Sort key: canvas < proposal batches by date < position in the file. A larger key is newer. */
const rank = (b) => [b.source === "canvas" ? 0 : 1, b.batch, b.order];
function newer(a, b) {
  const [x, y] = [rank(a), rank(b)];
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

/**
 * @param {{boards: object[], screens: {shots: Record<string,string>, proposals: Record<string,string[]>}, manifest: object|null, fileExists?: (rel: string) => boolean}} input
 * Screens: every screen named by an approved board or by screens.json. A later approved board of the same screen
 * replaces the earlier one («replaced» keeps the earlier files, newest first).
 */
export function buildBoardMap({ boards, screens, manifest, fileExists = () => true }) {
  const shots = new Map((manifest?.shots ?? []).map((s) => [s.id, s]));
  const known = new Set(Object.keys(screens.shots ?? {}));
  for (const ids of Object.values(screens.proposals ?? {})) ids.forEach((i) => known.add(i));
  const perScreen = new Map();
  const unknownBoards = [];
  const skipped = { proposals: 0, ruleBoards: 0 };

  const link = (screen, board) => {
    if (!perScreen.has(screen)) perScreen.set(screen, []);
    perScreen.get(screen).push(board);
  };

  for (const b of boards) {
    if (b.state !== "approved") {
      skipped.proposals += 1;
      continue;
    }
    if (b.source === "canvas") {
      const ids = screensOfTitle(b.title);
      if (ids.length === 0) unknownBoards.push({ board: b.file, title: b.title, reason: "no screen id in the title" });
      ids.forEach((id) => link(id, b));
      continue;
    }
    if (RULE_BOARD.test(b.title)) {
      skipped.ruleBoards += 1;
      continue;
    }
    const prefix = /^\S+/u.exec(b.title)?.[0] ?? "";
    const ids = screens.proposals?.[prefix];
    if (!ids) unknownBoards.push({ board: b.file, title: b.title, reason: "proposal board is not mapped to a screen" });
    else ids.forEach((id) => link(id, b));
  }

  for (const id of known) if (!perScreen.has(id)) perScreen.set(id, []);

  const rows = [...perScreen.entries()]
    .sort(([a], [b]) => byText(a.replace(/\d+/u, (n) => n.padStart(4, "0")), b.replace(/\d+/u, (n) => n.padStart(4, "0"))))
    .map(([screen, list]) => {
      const sorted = [...list].sort((a, b) => (newer(a, b) ? -1 : newer(b, a) ? 1 : 0));
      const latest = sorted[0] ?? null;
      const shotId = screens.shots?.[screen] ?? null;
      // The snapshot shows the default version of the design; an older manifest has only the plain id.
      const shot = shotId ? (shots.get(designId(shotId, DEFAULT_DESIGN)) ?? shots.get(shotId)) : null;
      const snapshot = shot && fileExists(shot.file) ? shot.file : null;
      return {
        screen,
        shotId,
        board: latest && { file: latest.file, title: latest.title, batch: latest.batch || null },
        replaced: sorted.slice(1).map((b) => ({ file: b.file, title: b.title, batch: b.batch || null })),
        snapshot,
      };
    });

  const missing = {
    noBoard: rows.filter((r) => !r.board).map((r) => r.screen),
    noSnapshot: rows.filter((r) => !r.snapshot).map((r) => ({ screen: r.screen, reason: !r.shotId ? "no shot id in screens.json" : "shot is not in manifest.json or its file is absent" })),
    unknownBoards,
  };
  return {
    version: 1,
    counts: {
      screens: rows.length,
      withBoardAndSnapshot: rows.filter((r) => r.board && r.snapshot).length,
      noBoard: missing.noBoard.length,
      noSnapshot: missing.noSnapshot.length,
      unknownBoards: unknownBoards.length,
      skippedProposals: skipped.proposals,
      skippedRuleBoards: skipped.ruleBoards,
    },
    rows,
    missing,
  };
}

const cell = (s) => String(s).replace(/\|/g, "\\|");

export function renderMarkdown(map) {
  const c = map.counts;
  const out = [
    "# Екран → остання затверджена дошка → знімок",
    "",
    `Екранів: ${c.screens}; з дошкою і знімком: ${c.withBoardAndSnapshot}; без дошки: ${c.noBoard}; без знімка: ${c.noSnapshot}; дошок невідомого екрана: ${c.unknownBoards}.`,
    "",
    "| Екран | Остання затверджена дошка | Замінила | Знімок |",
    "| --- | --- | --- | --- |",
    ...map.rows.map((r) =>
      `| ${r.screen} | ${r.board ? `${cell(r.board.title)} (\`${r.board.file}\`)` : "—"} | ${r.replaced.length ? r.replaced.length : "—"} | ${r.snapshot ? `\`${r.snapshot}\`` : "—"} |`,
    ),
    "",
    "## Бракує",
    "",
    `### Екран без дошки (${map.missing.noBoard.length})`,
    "",
    ...(map.missing.noBoard.length ? map.missing.noBoard.map((s) => `- ${s}`) : ["—"]),
    "",
    `### Екран без знімка (${map.missing.noSnapshot.length})`,
    "",
    ...(map.missing.noSnapshot.length ? map.missing.noSnapshot.map((m) => `- ${m.screen}: ${m.reason}`) : ["—"]),
    "",
    `### Дошка невідомого екрана (${map.missing.unknownBoards.length})`,
    "",
    ...(map.missing.unknownBoards.length ? map.missing.unknownBoards.map((m) => `- ${cell(m.title)} (\`${m.board}\`): ${m.reason}`) : ["—"]),
    "",
  ];
  return out.join("\n");
}

/** Reads screens.json and manifest.json (`null` when absent) and the boards of `root`; the manifest is only read. */
export function loadInputs({ root, manifestPath, screensPath }) {
  const screens = readJson(screensPath ?? path.join(root, "tools/screenshots/screens.json"));
  const haveManifest = manifestPath && existsSync(manifestPath);
  const manifest = haveManifest ? readJson(manifestPath) : null;
  const fileExists = haveManifest ? (rel) => existsSync(path.join(path.dirname(manifestPath), rel)) : () => false;
  return { boards: readBoards(root), screens, manifest, fileExists };
}
