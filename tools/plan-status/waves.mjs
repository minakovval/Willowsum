// PRC-02 (owner, 2026-12-15, docs/decisions/log/2026-12-15-plan-status-after-merge.md): the «Статус» cell of the rows of
// wave plans from wave 8 on follows the merges. The link «row → PR» is read from the merged PR bodies (the line
// «Рядок плану: wave-N.md №R», optionally «частина k з n») and from `waves` in docs/plans/status-sources.json (PRs
// merged before the line was required: written once from the table of #1816, never grown by hand). Pure functions.
import { bodyLines } from '../pr-rules/lib/sp-line.mjs';

export const FIRST_WAVE = 8;
/** `wave-N.md` of a managed plan (N ≥ 8, no `poc-` prefix); N in group 1. Anchored: `xwave-8.md` and `wave-8.mdx` do not match. */
export const WAVE_FILE = /^wave-(\d{1,2})\.md$/;
export const isManaged = (name) => { const m = WAVE_FILE.exec(name); return m !== null && Number(m[1]) >= FIRST_WAVE; };

// «Рядок плану: [docs/plans/]wave-N.md [№]R[ (частина k з n)]»: anchored, bounded, one pass per line.
const LINE = /^[ \t]{0,8}(?:[-*][ \t]{1,4})?(?:\*\*)?Рядок плану:(?:\*\*)?[ \t]{0,4}(\S{1,60})(.*)$/u;
const ROW = /^[ \t]{0,3}№?[ \t]{0,2}(\d{1,3})(?![\p{L}\d])(.*)$/u;
const PART = /частина\s{1,3}(\d{1,2})(?:\s{1,3}з\s{1,3}(\d{1,2}))?/u;

/**
 * The plan row a PR body names. Returns { state: 'none' } (no «Рядок плану:» line), { state: 'other' } (a plan that is
 * not managed here: wave 1–7, a release card, «немає»), { state: 'malformed', line } (a managed wave file with no
 * numeric row) or { state: 'ok', file, row, part, of }. A line inside a comment or code fence does not count.
 */
export function planRowRef(body) {
  const lines = bodyLines(body).filter((l) => /^[ \t]{0,8}(?:[-*][ \t]{1,4})?(?:\*\*)?Рядок плану:/u.test(l));
  if (!lines.length) return { state: 'none' };
  if (lines.length > 1) return { state: 'malformed', line: 'more than one «Рядок плану:» line' };
  const m = LINE.exec(lines[0].slice(0, 400)); // the tail after the row is free text: only its start is read
  if (!m) return { state: 'malformed', line: lines[0].trim().slice(0, 80) };
  const file = m[1].replace(/^docs\/plans\//, '');
  if (!isManaged(file)) return { state: 'other' };
  const r = ROW.exec(m[2]);
  if (!r) return { state: 'malformed', line: lines[0].trim().slice(0, 80) };
  const p = PART.exec(r[2]);
  return { state: 'ok', file, row: r[1], part: p ? Number(p[1]) : null, of: p?.[2] ? Number(p[2]) : null };
}

/**
 * Links from PR bodies: Map `file#row` → [{ pr, closes }], only for PRs that are on main (`merged`: Map of numbers).
 * `closes`: no part, or the last part. `notes`: merged PRs whose «Рядок плану» line names a managed plan but is unreadable.
 */
export function collectLinks(prs, merged) {
  const links = new Map();
  const notes = [];
  for (const p of prs) {
    if (!merged.has(p.number)) continue;
    const ref = planRowRef(p.body);
    if (ref.state === 'malformed') notes.push(`#${p.number}: unreadable «Рядок плану» line (${ref.line})`);
    if (ref.state !== 'ok') continue;
    const key = `${ref.file}#${ref.row}`;
    if (!links.has(key)) links.set(key, []);
    links.get(key).push({ pr: p.number, closes: ref.part === null || (ref.of !== null && ref.part >= ref.of) });
  }
  return { links, notes };
}

const nums = (s) => [...s.matchAll(/#(\d+)/g)].map((m) => Number(m[1]));
/** The PR numbers the managed part of a status cell lists (the hand tail after «; лишилось» does not count). */
export const listedPrs = (cell) => nums(cell.replace(TAIL, ""));
// The hand tail «; лишилось #a, #b (text)» of a partial status: its PR numbers and the rest of the text.
const TAIL = /;\s*лишилось\s+((?:#\d+(?:,\s*)?)*)(.*)$/su;
const tailOf = (cell) => { const m = TAIL.exec(cell); return m ? { nums: nums(m[1]), rest: m[2] } : { nums: [], rest: '', none: true }; };

/**
 * The status a row must show, or null (no PR names the row: the cell is hand wording such as «не почато», left alone).
 * `legacy`: { prs: [numbers in the order of the plan], done } of status-sources.json; `found`: links of the row.
 * Closed: «злито (#a, #b)». Otherwise «частково: злито #a, #b; лишилось …», the hand tail kept without the PRs that
 * merged since. The row closes when it was closed, or every PR of its «лишилось» list is on main, or (no such list)
 * a PR that is not in the plan yet closes it (no «частина», or the last one).
 */
export function rowStatus(legacy, found, merged, oldCell) {
  const had = legacy?.prs ?? [];
  const tail = tailOf(oldCell);
  const shown = listedPrs(oldCell); // what the cell lists already (written by this tool earlier) stays while on main
  const prs = [...new Set([...had, ...shown])].filter((n) => merged.has(n));
  const fresh = found.filter((f) => !had.includes(f.pr));
  for (const n of [...fresh.map((f) => f.pr), ...tail.nums.filter((n) => merged.has(n))].sort((a, b) => a - b)) if (!prs.includes(n)) prs.push(n);
  if (!prs.length) return null;
  // a cell this tool wrote as closed stays closed while its PRs are on main
  const was = (legacy?.done === true && had.every((n) => merged.has(n))) || (/^злито/u.test(oldCell) && shown.length > 0 && shown.every((n) => merged.has(n)));
  // a hand cell that says it is done («зроблено: злито #…», «PR #…») with no «лишилось» tail and all its PRs on main stays closed,
  // unless a new PR line says it is a part that is not the last one
  const hand = tail.none && /^(зроблено|PR\s)/u.test(oldCell) && shown.length > 0 && shown.every((n) => merged.has(n)) && !fresh.some((f) => !f.closes);
  const done = was || hand || (tail.nums.length ? tail.nums.every((n) => merged.has(n)) : fresh.some((f) => f.closes));
  const list = prs.map((n) => `#${n}`).join(', ');
  if (done) return `злито (${list})`;
  const left = tail.nums.filter((n) => !merged.has(n));
  const rest = tail.none ? '' : `; лишилось ${[left.map((n) => `#${n}`).join(', '), tail.rest.trim()].filter(Boolean).join(' ')}`;
  return `частково: злито ${list}${rest}`;
}

const CELL = /(?<!\\)\|/; // a pipe inside a cell is written «\|»

/** The table rows of a wave plan whose header has «Статус»: { line index, row id, status cell index, cell }. */
export function statusRows(md) {
  const out = [];
  const lines = md.split('\n');
  let col = -1;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!l.startsWith('|')) { col = -1; continue; }
    const c = l.split(CELL).slice(1, -1).map((x) => x.trim());
    if (c[0] === '#') { col = c.indexOf('Статус'); continue; }
    if (col >= 0 && /^\d{1,3}$/.test(c[0]) && c.length > col) out.push({ at: i, row: c[0], col, cell: c[col] });
  }
  return { lines, rows: out };
}

/** The plan text with every status that has merge history rewritten, and the reasons of each change. */
export function applyWaveStatuses(md, file, ctx) {
  const { lines, rows } = statusRows(md);
  const changes = [];
  const warnings = []; // statuses that claim a merge the history does not show, with nothing to write instead
  for (const r of rows) {
    const next = rowStatus(ctx.legacy?.[file]?.[r.row], ctx.links.get(`${file}#${r.row}`) ?? [], ctx.merged, r.cell);
    if (next === null && /^(злито|частково)/u.test(r.cell)) warnings.push(describe(r, 'не почато', ctx, file));
    if (next === null || next === r.cell) continue;
    const parts = lines[r.at].split(CELL);
    parts[r.col + 1] = ` ${next} `;
    lines[r.at] = parts.join('|');
    changes.push(describe(r, next, ctx, file));
  }
  return { md: lines.join('\n'), changes, warnings };
}

// Why the status differs from the history of merges: one of the three divergences, or plain wording.
function describe(r, next, ctx, file) {
  const listed = listedPrs(r.cell);
  const want = listedPrs(next);
  const notMerged = listed.filter((n) => !ctx.merged.has(n));
  const missing = want.filter((n) => !listed.includes(n));
  const doneNow = r.cell.startsWith('злито');
  const reasons = [];
  if (doneNow && !listed.length) reasons.push('marked «злито» but no PR is named');
  if (notMerged.length) reasons.push(`lists ${notMerged.map((n) => `#${n}`).join(', ')}, not on main`);
  if (missing.length) reasons.push(`merged ${missing.map((n) => `#${n}`).join(', ')} name the row but the status does not list them`);
  if (!reasons.length) reasons.push(next === 'не почато' ? 'no merged PR is named' : 'status wording differs from the generated one');
  return `${file} row ${r.row}: «${r.cell.slice(0, 70)}» → «${next.slice(0, 70)}»: ${reasons.join('; ')}`;
}
