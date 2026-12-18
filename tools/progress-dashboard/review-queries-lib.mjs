// АН-14 (A12, docs/plans/release-dev-analytics.md): the reviewer's query set. Pure functions; the weekly numbers come from the
// same functions as the dashboard page (Д-6): `weeklyData`, `levelNumbers`, `weekPrs` of levels-lib.mjs and `checkCompleteness`
// of tools/token-report/completeness.mjs. Numbers only (Д-1: no session log). No file access, no wall clock: `now` is a parameter.
import { createHash } from 'node:crypto';
import { weeklyData, levelNumbers, weekPrs, actualSp, NO_DATA } from './levels-lib.mjs';
import { checkCompleteness } from '../token-report/completeness.mjs';

const DAYMS = 864e5;
const BLOCK_GROUPS = { quality: ['d21-', 'd24-', 'd25-'], time: ['d23-'] };
const blocksOf = (blocks, kind) => blocks.filter((b) => BLOCK_GROUPS[kind].some((p) => b.id.startsWith(p)));
const show = (b) => (b.value === null || b.value === undefined ? NO_DATA : `${b.value} ${b.unit}`.trim());
const blockRow = (b) => [b.title, show(b), b.of === undefined ? '' : `${b.have}/${b.of}`, b.state ?? '', (b.prs ?? []).map((p) => `#${p}`).join(' ')];
const BLOCK_HEAD = ['Показник', 'Значення', 'Є/усього', 'Стан', 'PR'];

/** АН-14: the size of the sample for the manual check, `week.reviewSample` of thresholds.json. */
export function loadSampleSize(raw) {
  const n = (typeof raw === 'string' ? JSON.parse(raw) : raw)?.week?.reviewSample;
  if (!Number.isInteger(n) || n < 1) throw new Error('thresholds: week.reviewSample must be a positive integer');
  return n;
}

/** The window of the week that starts on `start` (YYYY-MM-DD): the dashboard window is (now - periodDays, now]. */
export const weekNow = (start, wth) => {
  const ms = Date.parse(`${start}T00:00:00Z`);
  if (!/^\d{4}-\d\d-\d\d$/.test(String(start)) || !Number.isFinite(ms)) throw new Error(`--week: expected YYYY-MM-DD, got ${start}`);
  return new Date(ms + wth.periodDays * DAYMS);
};

/**
 * The five weekly tables. `input`: { now, th (loadThresholds), wth (loadWeekThresholds), records, journal, facts, dirsFile, prices, costOf,
 * completeness: the arguments of checkCompleteness without `records` }. Returns { week: {from, to}, tables: { id: {title, head, rows} } }.
 */
export function reviewTables(input) {
  const { now, wth, completeness } = input;
  const data = weeklyData(input);
  const week = data.resources?.periods.find((p) => p.id === 'week');
  const dirRows = (week?.groups ?? []).flatMap((g) => g.directions.map((d) => [g.name, d.name, d.tokens, `${d.share} %`, d.prs, d.fewData ? 'мало даних' : '']));
  if (week) dirRows.push(['—', 'не розподілено', week.undistributed.tokens, `${week.undistributed.share} %`, '', '']);
  const check = checkCompleteness({ ...completeness, records: input.records ?? [] });
  const numbers = levelNumbers(data.week);
  return {
    week: { from: new Date(+now - wth.periodDays * DAYMS).toISOString(), to: new Date(+now).toISOString() },
    tables: {
      directions: { title: 'Напрями (токени за тиждень)', head: ['Група', 'Напрям', 'Токени', 'Частка', 'PR', 'Примітка'], rows: dirRows },
      quality: { title: 'Якість і вартість результату', head: BLOCK_HEAD, rows: blocksOf(data.week, 'quality').map(blockRow) },
      time: { title: 'Час', head: BLOCK_HEAD, rows: blocksOf(data.week, 'time').map(blockRow) },
      violations: { title: 'Порушення (перевірка повноти, АН-8)', empty: 'порушень немає', head: ['Перевірка', 'Предмет', 'Повідомлення'], rows: check.violations.map((v) => [v.check, v.subject, v.message]) },
      completeness: { title: 'Повнота даних', head: ['Показник', 'Значення'],
        rows: [['блоків тижня', numbers.blocks], ['блоків зі значенням', numbers.withValue], ['є / усього (сума по блоках)', `${numbers.have}/${numbers.of}`], ...check.rows.map((r) => ['перевірка повноти', r])] },
    },
  };
}

/** `n` records of the week for the manual check: the order is by a hash of the week start and the PR number, shown by PR number. */
export function sampleRecords({ now, wth, journal, facts, n }) {
  const from = new Date(+now - wth.periodDays * DAYMS).toISOString().slice(0, 10);
  const key = (pr) => createHash('sha256').update(`${from}:${pr}`).digest('hex');
  return weekPrs({ now, journal, facts, days: wth.periodDays })
    .sort((a, b) => (key(a.pr) < key(b.pr) ? -1 : key(a.pr) > key(b.pr) ? 1 : a.pr - b.pr))
    .slice(0, n).sort((a, b) => a.pr - b.pr)
    .map(({ pr, j, f }) => {
      const lines = ['test', 'src', 'doc'].every((k) => Number.isFinite(j.diff?.[k])) ? j.diff.test + j.diff.src + j.diff.doc : null;
      return { pr, dir: j.dir ?? null, work: j.work ?? null, lines, sp: lines === null ? null : actualSp(lines), mergedAt: f?.mergedAt ?? null, rounds: f?.rounds ?? null };
    });
}

const cell = (v) => String(v ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' ');
const table = (t) => (t.rows.length ? [`| ${t.head.join(' | ')} |`, `|${t.head.map(() => '---').join('|')}|`, ...t.rows.map((r) => `| ${r.map(cell).join(' | ')} |`)].join('\n') : (t.empty ?? NO_DATA));

export function renderReview({ week, tables }, sample, sampleSize) {
  const out = [`# Запити рецензента: тиждень ${week.from.slice(0, 10)} — ${week.to.slice(0, 10)}`, ''];
  for (const t of Object.values(tables)) out.push(`## ${t.title}`, '', table(t), '');
  out.push(`## Вибірка для ручної звірки (до ${sampleSize})`, '', table({ head: ['PR', 'Напрям', 'Вид', 'Рядків', 'SP', 'Злито', 'Кіл'],
    rows: sample.map((s) => [`#${s.pr}`, s.dir, s.work, s.lines, s.sp, s.mergedAt, s.rounds]) }), '');
  return `${out.join('\n')}`;
}
