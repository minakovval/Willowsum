// The checklist «Перед стартом» of a release card (plan-release §4a; owner, 2026-12-18): the section
// `## Перед стартом` with one table `| № | Пункт | Стан | Доказ |`, rows 1–6 in order; «Стан» is `так`, `ні` or
// `не стосується — <чому>`. A release has passed when every row is `так` or `не стосується`.
// Pure (no fs): `--release-ready` (index.mjs) reads the files; tools/pr-rules imports parseStartTable and releasePassed.
import { itemsOf } from './items.mjs';

export const START_HEADING = 'Перед стартом';
const HEADING_RE = new RegExp(`^##\\s+${START_HEADING}\\s*$`, 'u');
const HEADER = ['№', 'Пункт', 'Стан', 'Доказ'];
const NA_RE = /^не стосується\s*[—–-]\s*(\S.*)$/u;
/** An AC or EC ends with «(FR n[, …])», optionally followed by a full stop (STANDARD.md criterion 8). */
export const FR_REF_RE = /\(FR \d+[^()]*\)\.?$/u;

const cells = (line) =>
  line
    .trim()
    .replace(/^\||\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim());

/** Does the card have the section at all? (`--release-ready all` checks only the cards that do.) */
export const hasStartSection = (text) => text.split('\n').some((l) => HEADING_RE.test(l.trim()));

/**
 * Rows of the table in `## Перед стартом`, as {n, item, state, reason, evidence, line} (line is 1-based); `errors`
 * name the line. state: 'так' | 'ні' | 'не стосується' (with `reason`).
 */
export function parseStartTable(cardText) {
  const lines = (cardText ?? '').replace(/\r\n?/g, '\n').split('\n');
  const errors = [];
  const starts = lines.flatMap((l, i) => (HEADING_RE.test(l.trim()) ? [i] : []));
  if (!starts.length) return { rows: [], errors: [`no section «## ${START_HEADING}» (plan-release §4a)`] };
  if (starts.length > 1) return { rows: [], errors: [`line ${starts[1] + 1}: a second section «## ${START_HEADING}»`] };
  const table = [];
  for (let i = starts[0] + 1; i < lines.length && !/^#{1,2}\s/.test(lines[i]); i++) {
    if (/^\s*\|/.test(lines[i])) table.push(i);
    else if (table.length && lines[i].trim()) break;
  }
  if (table.length < 2) return { rows: [], errors: [`line ${starts[0] + 1}: «## ${START_HEADING}» has no table | ${HEADER.join(' | ')} |`] };
  if (cells(lines[table[0]]).join('|') !== HEADER.join('|')) errors.push(`line ${table[0] + 1}: the header is not | ${HEADER.join(' | ')} |`);
  if (!/^\s*\|(\s*:?-{3,}:?\s*\|)+\s*$/.test(lines[table[1]])) errors.push(`line ${table[1] + 1}: the header is not followed by a separator row`);
  const rows = [];
  for (const i of table.slice(2)) {
    const c = cells(lines[i]);
    const at = `line ${i + 1}`;
    if (c.length !== 4) {
      errors.push(`${at}: ${c.length} cells, expected 4`);
      continue;
    }
    const [num, item, stateText, evidence] = c;
    if (num !== String(rows.length + 1)) errors.push(`${at}: «№» is «${num}», expected ${rows.length + 1} (rows 1–6 in order)`);
    const na = NA_RE.exec(stateText);
    let state = null;
    if (stateText === 'так' || stateText === 'ні') state = stateText;
    else if (na) state = 'не стосується';
    else errors.push(`${at}: «Стан» is «${stateText}», expected «так», «ні» or «не стосується — <причина>»`);
    rows.push({ n: Number(num), item, state, reason: na ? na[1] : null, evidence, line: i + 1 });
  }
  if (rows.length !== 6) errors.push(`line ${table[0] + 1}: ${rows.length} rows, expected 6`);
  return { rows, errors };
}

/** Every row `так` or `не стосується` (and there are six). */
export const releasePassed = (rows) => rows.length === 6 && rows.every((r) => r.state === 'так' || r.state === 'не стосується');

/** The AC and EC lines of the views that do not end with «(FR n)», as `rel:line`; `total` counts every AC and EC. */
export function frRefGaps(views) {
  let total = 0;
  const gaps = [];
  for (const v of views) {
    const lines = v.text.replace(/\r\n?/g, '\n').split('\n');
    for (const it of itemsOf(lines)) {
      if (it.kind === 'FR') continue;
      total++;
      const last = lines.slice(it.index, it.end).filter((l) => l.trim()).at(-1).trim();
      if (!FR_REF_RE.test(last)) gaps.push(`${v.rel}:${it.index + 1}`);
    }
  }
  return { total, gaps };
}

/** Open register rows of type П or Р for `key` (docs/plans/owner-questions-later.md; the last column is the status). */
export function openQuestions(register, key) {
  const out = [];
  for (const line of (register ?? '').split('\n')) {
    if (!/^\|\s*Q-\d+/.test(line)) continue;
    const c = cells(line);
    if (!['П', 'Р'].includes(c[1]) || !c[2].split(/[^a-z0-9-]+/).includes(key) || !/^відкрите/u.test(c.at(-1))) continue;
    out.push(c[0]);
  }
  return out;
}

/**
 * Contradictions between the table and the repository: rows 2 and 4 are checked against the views and the register;
 * a `так` needs a «Доказ» (row 3: a PR `#N`). `views`: [{rel, text}] of `*.<key>.md`; `register`: its text.
 */
export function startProblems({ rows, views, register, key, qualityErrors = 0 }) {
  const out = [];
  const row = (n) => rows.find((r) => r.n === n);
  for (const r of rows) if (r.state === 'так' && !r.evidence) out.push(`row ${r.n} says «так» without a «Доказ»`);
  if (row(3)?.state === 'так' && row(3).evidence && !/#\d+/.test(row(3).evidence)) out.push('row 3 says «так», but its «Доказ» names no merged PR «#N»');
  // ПРЛ-5: row 3 «Вичищення вимог злито» is backed by `--release <key>` (checks 1, 4, 5, 17).
  if (row(3)?.state === 'так' && qualityErrors) out.push(`row 3 says «так», but \`--release ${key}\` finds ${qualityErrors} errors`);
  if (row(3)?.state === 'не стосується' && views.length) out.push(`row 3 says «не стосується», but the release has ${views.length} *.${key}.md views for \`--release ${key}\``);
  const { total, gaps } = frRefGaps(views);
  if (row(2)?.state === 'так' && gaps.length) {
    out.push(`row 2 says «так», but ${gaps.length} of ${total} AC/EC in *.${key}.md do not end with «(FR n)»: ${gaps.slice(0, 5).join(', ')}${gaps.length > 5 ? ', …' : ''}`);
  }
  if (row(2)?.state === 'не стосується' && total) out.push(`row 2 says «не стосується», but *.${key}.md have ${total} AC/EC`);
  const open = openQuestions(register, key);
  if (row(4)?.state === 'так' && open.length) out.push(`row 4 says «так», but the register has open П/Р questions for ${key}: ${open.join(', ')}`);
  return out;
}
