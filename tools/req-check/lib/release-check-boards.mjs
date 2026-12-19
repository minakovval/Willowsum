// Створено: 2026-12-18
// ПРЛ-15 (docs/plans/release-dev-rules.md): quality check 27 and row 5 of «Перед стартом» — every screen of
// docs/ux/screen-map.md whose requirements are in the release has an approved board («Затверджено» or «Архів»,
// i.e. a title without «Пропозиція»; design/canvas/canvas.json, canvas-process.md п. 9). Reads the boards with the
// reader of tools/screenshots (board-map-lib), never a second parser. Pure functions plus one reader.
import fs from 'node:fs';
import path from 'node:path';
import { buildBoardMap, readBoards } from '../../screenshots/board-map-lib.mjs';

export const SCREEN_MAP_PATH = 'docs/ux/screen-map.md';
const REQ_ID_RE = /(?<![A-Za-z0-9-])[A-Z][A-Z0-9]*-\d{2}[a-z]?(?![A-Za-z0-9-])/gu;

/**
 * The screens of the inventory tables: the «Вимоги» column is found by its header (`| ID | … | Вимоги | … |`), not by
 * the cell count, so a new column does not silently drop every row. A table whose header has no «Вимоги» ends it.
 */
export function screenRows(mapText) {
  const out = [];
  let req = -1;
  (mapText ?? '').replace(/\r\n?/g, '\n').split('\n').forEach((l, i) => {
    const cells = l.split('|').map((c) => c.trim());
    if (cells[1] === 'ID') {
      req = cells.indexOf('Вимоги');
      return;
    }
    const id = /^(S-\d+[а-яa-z]?)$/u.exec(cells[1] ?? '')?.[1];
    if (id && req > 0 && cells.length > req + 1) out.push({ screen: id, line: i + 1, reqs: cells[req].match(REQ_ID_RE) ?? [] });
  });
  return out;
}

/** The requirement ids of the release: the views are named `<ID>.<key>.md`. */
export const viewIds = (views) => new Set(views.flatMap((v) => /([^/]+?)\.[^./]+\.md$/u.exec(v.rel)?.[1] ?? []));

/**
 * Explicit exclusions (ПРЛ-15): in the «Перед стартом» section of docs/plans/release-<key>.md a line of the exact form
 * `- Екран поза релізом: S-NNN — <причина з посиланням на файл вимоги>` takes a screen out of check 27 for that release
 * (a requirement split across releases lists screens its slice explicitly excludes). Returns one entry per such line;
 * `reason` is '' when it is missing, `screen` is null when the line does not match the form.
 */
export function exclusionLines(planText) {
  const out = [];
  let inSection = false;
  (planText ?? '').replace(/\r\n?/g, '\n').split('\n').forEach((l, i) => {
    if (/^## /u.test(l)) inSection = /^##\s+Перед стартом/u.test(l);
    if (!inSection || !/^\s*[-*]\s*Екран поза релізом:/u.test(l)) return;
    const m = /^\s*[-*]\s*Екран поза релізом:\s*(S-\d+[а-яa-z]?)(?:\s+—\s*(.*?))?\s*$/u.exec(l);
    out.push({ screen: m?.[1] ?? null, reason: (m?.[2] ?? '').trim(), line: i + 1 });
  });
  return out;
}

/**
 * Check 27: one error per screen of the release without an approved board. `exclusions` (from `exclusionLines`, with the
 * plan file `planRel`) skip screens; an exclusion with an empty reason, an unknown screen, a screen that is not counted
 * for the release, or a repeated screen is an error naming the plan file and line.
 * @param {{mapText: string, views: {rel: string}[], approved: Set<string>, exclusions?: ReturnType<typeof exclusionLines>, planRel?: string}} input `approved`: screens with an approved board
 * @returns {{file: string, line: number, criterion: number, message: string}[]}
 */
export function boardErrors({ mapText, views, approved, exclusions = [], planRel = '' }) {
  const ids = viewIds(views);
  const rows = screenRows(mapText);
  const counted = new Set(rows.filter((r) => r.reqs.some((q) => ids.has(q))).map((r) => r.screen));
  const known = new Set(rows.map((r) => r.screen));
  const err = (file, line, message) => ({ file, line, criterion: 27, message });
  const bad = (e, why) => err(planRel, e.line, `виняток «Екран поза релізом»: ${why}`);
  const seen = new Set();
  const excluded = new Set();
  const exclusionErrors = [];
  for (const e of exclusions) {
    if (!e.screen) exclusionErrors.push(bad(e, 'рядок не відповідає формі «- Екран поза релізом: S-NNN — причина»'));
    else if (seen.has(e.screen)) exclusionErrors.push(bad(e, `${e.screen} указано двічі`));
    else if (!e.reason) exclusionErrors.push(bad(e, `${e.screen} без причини після « — »`));
    else if (!known.has(e.screen)) exclusionErrors.push(bad(e, `${e.screen} немає в ${SCREEN_MAP_PATH}`));
    else if (!counted.has(e.screen)) exclusionErrors.push(bad(e, `${e.screen} і так не належить до релізу (застарілий виняток)`));
    else excluded.add(e.screen);
    if (e.screen) seen.add(e.screen);
  }
  const missing = rows
    .filter((r) => r.reqs.some((q) => ids.has(q)) && !approved.has(r.screen) && !excluded.has(r.screen))
    .map((r) => err(SCREEN_MAP_PATH, r.line, `рядок 5: ${r.screen} без затвердженої дошки`));
  return [...exclusionErrors, ...missing];
}

/** Screens with an approved board, by the reader of tools/screenshots (a missing screens.json is an empty one). */
export function approvedScreens(root) {
  const f = path.join(root, 'tools/screenshots/screens.json');
  const screens = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : { shots: {}, proposals: {} };
  const map = buildBoardMap({ boards: readBoards(root), screens, manifest: null });
  return new Set(map.rows.filter((r) => r.board).map((r) => r.screen));
}

/** Errors of check 27 for a release of `root`. Fails closed: no screen map, or a map without inventory rows, is an error. */
export function releaseBoardErrors(root, views, plan = null) {
  const f = path.join(root, SCREEN_MAP_PATH);
  const unchecked = (message) => [{ file: SCREEN_MAP_PATH, line: 1, criterion: 27, message: `рядок 5: ${message}, перевірку не виконано` }];
  if (!fs.existsSync(f)) return unchecked('файлу немає');
  const mapText = fs.readFileSync(f, 'utf8');
  if (!screenRows(mapText).length) return unchecked('немає жодного рядка S-NNN у таблицях з колонкою «Вимоги»');
  return boardErrors({ mapText, views, approved: approvedScreens(root), exclusions: plan ? exclusionLines(plan.text) : [], planRel: plan?.rel });
}
