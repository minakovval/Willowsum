// Створено: 2026-12-03
// The release plan, docs/plans/releases.md (owner 2026-12-03): the order of the release keys (poc, accounts, …) is
// the row order of its release table, whose header has «№» and «Ключ». The row «До розбору» (key «—») is not a
// release. req-check (`releaseIndex`, `--releases`) and tools/wave-notes read the order only from here.
// These are plan releases, not the requirement slices of config.mjs (`SLICE_RELEASES`: PoC, PoC v2, MVP…): the
// «Реліз:» field of the requirement files keeps the slice meaning until the migration after the PoC (releases.md).
import fs from 'node:fs';
import path from 'node:path';

/** Where the plan lives, relative to the repository root. */
export const RELEASE_PLAN_PATH = 'docs/plans/releases.md';

/** A release key: latin lower case, digits, single hyphens (`poc`, `capital-1`, `web-mobile`). */
export const RELEASE_KEY_RE = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;

/** The key of the row «До розбору»: not a release. */
const NO_RELEASE = '—';

/** Cells of a Markdown table row; `\|` inside a cell is text. */
function cells(line) {
  const inner = line.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '');
  return inner.split(/(?<!\\)\|/).map((c) => c.trim());
}

const isRow = (line) => line.trimStart().startsWith('|');
const isSeparator = (line) => isRow(line) && cells(line).every((c) => /^:?-{3,}:?$/.test(c));

/**
 * The release keys of a plan in row order. Throws with the line number on a malformed table: no table or two, no
 * separator row, a row with another cell count, a key that is not latin, a repeated key, a «№» that is not the row
 * number (the «—» row: «—»), no release at all.
 */
export function parseReleasePlan(md) {
  const lines = md.split('\n');
  const headers = [];
  lines.forEach((line, i) => {
    if (!isRow(line) || isSeparator(line)) return;
    const head = cells(line);
    if (head[0] === '№' && head.includes('Ключ') && (i === 0 || !isRow(lines[i - 1]))) headers.push(i);
  });
  if (headers.length === 0) throw new Error('no release table (a header with «№» and «Ключ»)');
  if (headers.length > 1) throw new Error(`two release tables (lines ${headers.map((i) => i + 1).join(', ')})`);
  const h = headers[0];
  const head = cells(lines[h]);
  const keyCol = head.indexOf('Ключ');
  if (!isSeparator(lines[h + 1] ?? '')) throw new Error(`line ${h + 2}: the release table header is not followed by a separator row`);
  const keys = [];
  for (let i = h + 2; i < lines.length && isRow(lines[i]); i++) {
    const at = `line ${i + 1}`;
    const row = cells(lines[i]);
    if (row.length !== head.length) throw new Error(`${at}: ${row.length} cells, the header has ${head.length}`);
    const key = row[keyCol];
    if (key === NO_RELEASE) continue;
    if (!RELEASE_KEY_RE.test(key)) throw new Error(`${at}: key «${key}» is not a latin key (poc, capital-1, web-mobile)`);
    if (keys.includes(key)) throw new Error(`${at}: key «${key}» appears twice`);
    const expected = String(keys.length + 1);
    if (row[0] !== expected) throw new Error(`${at}: «№» is «${row[0]}», expected ${expected} (the number is the row order)`);
    keys.push(key);
  }
  if (keys.length === 0) throw new Error('the release table has no release key');
  return keys;
}

/** The release keys of the plan under `root`; errors name the file. */
export function readReleasePlan(root) {
  const p = path.resolve(root, RELEASE_PLAN_PATH);
  if (!fs.existsSync(p)) throw new Error(`${RELEASE_PLAN_PATH}: not found`);
  try {
    return parseReleasePlan(fs.readFileSync(p, 'utf8'));
  } catch (e) {
    throw new Error(`${RELEASE_PLAN_PATH}: ${e.message}`);
  }
}

/** The position of a release key in the plan order (`keys` from parseReleasePlan); a key not in the plan is an error. */
export function releaseIndex(key, keys) {
  const i = keys.indexOf(key);
  if (i < 0) throw new Error(`release key «${key}» is not in ${RELEASE_PLAN_PATH}`);
  return i;
}
