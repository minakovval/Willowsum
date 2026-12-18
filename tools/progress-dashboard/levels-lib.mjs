// «Дашборд розробки» D1 (docs/plans/release-dev-dashboard.md): pure functions that build the level files
// (today.json, week.json, review.json) and meta.json (age of every source, build state). Д-53: all arithmetic is here,
// the page (levels.html + levels-view.mjs) only draws. Д-1/П5: the inputs are the published state.json (built from the
// repository files and GitHub data), never a session log. No file or network access in this module.

export const LEVELS = ['today', 'week', 'review'];
export const FILES = { today: 'today.json', week: 'week.json', review: 'review.json', meta: 'meta.json' };
// Д-1: every source of the level files, and none of them needs an agent to run something.
export const SOURCES = {
  github: { what: 'state.json: PR, CI, рев\'ю, порушення з GitHub і файлів репозиторію', agent: false },
  limit: { what: 'знімок тижневого ліміту (docs/metrics/limit-snapshots.jsonl або форма власника)', agent: false },
};
const MIN = 6e4;

export function loadThresholds(raw) {
  const t = typeof raw === 'string' ? JSON.parse(raw) : raw;
  for (const id of Object.keys(SOURCES)) if (!(t.sourceMaxAgeMin?.[id] > 0)) throw new Error(`thresholds: no sourceMaxAgeMin.${id}`);
  if (!(t.pageMaxAgeMin > 0) || !(t.publishBudgetMin > 0)) throw new Error('thresholds: pageMaxAgeMin and publishBudgetMin must be positive');
  return { sourceMaxAgeMin: t.sourceMaxAgeMin, pageMaxAgeMin: t.pageMaxAgeMin, publishBudgetMin: t.publishBudgetMin };
}

// Д-3: age of each source; an unknown or unparsable time counts as stale (it is not hidden).
export function sourceAges(at, now, th) {
  return Object.keys(SOURCES).map((id) => {
    const ms = Date.parse(at?.[id] ?? '');
    const known = Number.isFinite(ms);
    const maxAgeMin = th.sourceMaxAgeMin[id];
    const ageMin = known ? Math.max(0, Math.round((+now - ms) / MIN)) : null;
    return { id, at: known ? new Date(ms).toISOString() : null, ageMin, maxAgeMin, known, stale: !known || ageMin > maxAgeMin };
  });
}

// Д-6: the one place that turns blocks into numbers. The page files and the reviewer's query set (АН-14) both call it.
export function levelNumbers(blocks) {
  const list = Array.isArray(blocks) ? blocks : [];
  let have = 0, of = 0;
  for (const b of list) { have += Number(b?.have) || 0; of += Number(b?.of) || 0; }
  return { blocks: list.length, withValue: list.filter((b) => b && b.value !== undefined && b.value !== null).length, have, of };
}
export const reviewerQueries = (files) => Object.fromEntries(LEVELS.map((l) => [l, levelNumbers(files[l]?.blocks)]));

export function levelFile(level, { now, blocks = [] }) {
  return { schema: 1, level, builtAt: new Date(now).toISOString(), blocks, numbers: levelNumbers(blocks) };
}

// D1 builds empty frames: the blocks of D2…D6 arrive through `blocks`.
export function buildLevels({ now, at, th, blocks = {} }) {
  const files = Object.fromEntries(LEVELS.map((l) => [l, levelFile(l, { now, blocks: blocks[l] ?? [] })]));
  const ages = sourceAges(at, now, th);
  const builtAt = new Date(now).toISOString();
  files.meta = { schema: 1, builtAt, lastGoodAt: builtAt, ok: true, sources: ages, anyStale: ages.some((a) => a.stale),
    pageMaxAgeMin: th.pageMaxAgeMin, publishBudgetMin: th.publishBudgetMin };
  return files;
}

// Д-4: a failed build keeps the previous files and says so. The error text is not published (only the code).
export function buildOrFallback(build, prev, now, th) {
  try { return { ok: true, files: build() }; } catch {
    const old = prev?.meta;
    const files = { ...prev, meta: { schema: 1, ...old, ok: false, error: 'build-failed', checkedAt: new Date(now).toISOString(),
      lastGoodAt: old?.lastGoodAt ?? old?.builtAt ?? null, pageMaxAgeMin: th.pageMaxAgeMin, publishBudgetMin: th.publishBudgetMin } };
    return { ok: false, files };
  }
}

// Д-2: minutes from the merge to the publication and whether it fits the budget (Q-086).
export function publishLag(mergedAt, publishedAt, th) {
  const min = (Date.parse(publishedAt) - Date.parse(mergedAt)) / MIN;
  return { min: Math.round(min * 10) / 10, ok: Number.isFinite(min) && min >= 0 && min <= th.publishBudgetMin };
}

// ---------- D4: «Тиждень», результат і якість (Д-21, Д-23, Д-24, Д-25) ----------
// Inputs are plain data: the journal records `kind:"pr"` (docs/metrics/token-report.jsonl) and the GitHub facts rows
// `kind:"gh-facts"` (A6). Only numbers and PR numbers leave this code. A fact the inputs do not have is `value: null`
// with state NO_DATA, never zero. `now` is passed in; no wall clock here.
export const NO_DATA = 'немає даних';
const SP_SCALE = [1, 2, 3, 5, 8, 13, 21, 34];
// docs/process/sp.md: the Fibonacci step nearest to (changed lines / 100)^0.72; the same formula as state-lib `spOfLines`.
export const actualSp = (lines) => { if (!(lines > 0)) return 0; const v = (lines / 100) ** 0.72; return SP_SCALE.reduce((a, b) => (Math.abs(b - v) < Math.abs(a - v) ? b : a)); };
const HOUR = 36e5;

export function loadWeekThresholds(raw) {
  const t = (typeof raw === 'string' ? JSON.parse(raw) : raw)?.week;
  const pos = (v) => typeof v === 'number' && v > 0;
  if (!pos(t?.periodDays) || !Number.isInteger(t?.topN) || t.topN < 1 || !pos(t?.reworkShareMax) || !pos(t?.secondRoundShareMax)) throw new Error('thresholds: week.periodDays, topN, reworkShareMax, secondRoundShareMax must be positive');
  return { periodDays: t.periodDays, topN: t.topN, reworkShareMax: t.reworkShareMax, secondRoundShareMax: t.secondRoundShareMax };
}

const rowsOf = (list, kind) => (Array.isArray(list) ? list : []).filter((r) => r && typeof r === 'object' && !Array.isArray(r) && r.kind === kind && Number.isInteger(r.pr));
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const tokensOf = (rec, roles) => (Array.isArray(rec.tokens) ? rec.tokens : []).filter((t) => t && (!roles || roles.includes(t.role)))
  .reduce((s, t) => s + (num(t.input) ?? 0) + (num(t.cacheWrite) ?? 0) + (num(t.cacheRead) ?? 0) + (num(t.output) ?? 0), 0);
const hasTokens = (rec) => Array.isArray(rec.tokens) && rec.tokens.length > 0;
const median = (xs) => { if (!xs.length) return null; const a = [...xs].sort((x, y) => x - y), m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
const quant = (xs, q) => { const a = [...xs].sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.floor(q * a.length))]; };
const r1 = (x) => Math.round(x * 10) / 10;
const topPrs = (items, key, n) => items.filter((i) => i[key] !== null).sort((a, b) => b[key] - a[key] || a.pr - b.pr).slice(0, n).map((i) => i.pr);
const fmtSpread = (xs, unit) => (xs.length ? `від ${r1(xs.reduce((m, x) => Math.min(m, x), Infinity))} до ${r1(xs.reduce((m, x) => Math.max(m, x), -Infinity))} ${unit}; середина ${r1(quant(xs, 0.25))}–${r1(quant(xs, 0.75))}` : null);

// The PRs of the period: merge time from the GitHub facts, else the journal's first-brief time. [from, to] by `now` and days.
export function weekPrs({ now, journal, facts, days }) {
  const to = +now, from = to - days * 864e5;
  const fMap = new Map(rowsOf(facts, 'gh-facts').map((f) => [f.pr, f]));
  const out = [];
  for (const j of rowsOf(journal, 'pr')) {
    const f = fMap.get(j.pr) ?? null;
    const at = Date.parse(f?.mergedAt ?? j.at ?? '');
    if (Number.isFinite(at) && at > from && at <= to) out.push({ pr: j.pr, j, f });
  }
  return out.sort((a, b) => a.pr - b.pr);
}

const block = (id, title, question, o) => ({ id, title, question, owner: 'розробка', href: '#week', ...o });
const noData = (id, title, question, extra = {}) => block(id, title, question, { value: null, unit: '', state: NO_DATA, ...extra });
const medianBlock = (id, title, question, xs, unit, have, of, extra = {}) => (xs.length
  ? block(id, title, question, { value: r1(median(xs)), unit, have, of, spread: fmtSpread(xs, unit), ...extra })
  : noData(id, title, question, { have: 0, of }));

// directions: { "<direction>": "<group>" } from docs/process/directions.json; the product group is the first of the two.
export function weekQualityBlocks({ now, journal, facts, th, directions = {}, productGroup = 'Продукт' }) {
  const w = weekPrs({ now, journal, facts, days: th.periodDays });
  const n = w.length, N = th.topN;
  // Д-21: tokens per actual SP for the product directions (Q-092: SP from the changed lines of the merged PR), tokens per PR for the rest.
  const cost = w.map(({ pr, j }) => {
    const tokens = hasTokens(j) ? tokensOf(j) : null;
    const lines = ['test', 'src', 'doc'].every((k) => num(j.diff?.[k]) !== null) ? j.diff.test + j.diff.src + j.diff.doc : null;
    const sp = lines === null ? null : actualSp(lines);
    return { pr, tokens, sp, perSp: tokens !== null && sp > 0 ? tokens / sp : null, product: directions[j.dir] === productGroup };
  });
  const prod = cost.filter((c) => c.product), rest = cost.filter((c) => !c.product);
  const kt = (x) => x / 1000;
  const b21a = medianBlock('d21-product', 'Токени на SP, продукт', 'Скільки коштує одиниця результату?', prod.filter((c) => c.perSp !== null).map((c) => kt(c.perSp)), 'тис. токенів на SP',
    prod.filter((c) => c.perSp !== null).length, prod.length, { prs: topPrs(prod.map((c) => ({ ...c, perSp: c.perSp })), 'perSp', N) });
  const b21b = medianBlock('d21-other', 'Токени на PR, решта напрямів', 'Скільки коштує одиниця результату?', rest.filter((c) => c.tokens !== null).map((c) => kt(c.tokens)), 'тис. токенів на PR',
    rest.filter((c) => c.tokens !== null).length, rest.length, { prs: topPrs(rest, 'tokens', N) });

  // Д-23: where the time stands. Times come from the GitHub facts only; the lead's waiting has no source yet.
  const wf = w.filter(({ f }) => f);
  const hrs = (a, b) => { const x = (Date.parse(b) - Date.parse(a)) / HOUR; return Number.isFinite(x) && x >= 0 ? x : null; };
  const firstRev = wf.map(({ pr, f }) => ({ pr, v: f.firstReviewAt ? hrs(f.createdAt, f.firstReviewAt) : null })).filter((x) => x.v !== null);
  const toMerge = wf.map(({ pr, f }) => ({ pr, v: hrs(f.createdAt, f.mergedAt) })).filter((x) => x.v !== null);
  const ci = wf.map(({ pr, f }) => ({ pr, v: num(f.ciMin) })).filter((x) => x.v !== null);
  const t23 = 'Де стоїть час?';
  const b23a = medianBlock('d23-review', 'Від створення до першого рев\'ю', t23, firstRev.map((x) => x.v), 'год', firstRev.length, n);
  const b23b = medianBlock('d23-merge', 'Від створення до злиття', t23, toMerge.map((x) => x.v), 'год', toMerge.length, n, { prs: topPrs(toMerge.map((x) => ({ pr: x.pr, v: x.v })), 'v', N) });
  const b23c = ci.length ? block('d23-ci', 'Хвилини CI', t23, { value: r1(ci.reduce((s, x) => s + x.v, 0)), unit: 'хв', have: ci.length, of: n, prs: topPrs(ci, 'v', N) }) : noData('d23-ci', 'Хвилини CI', t23, { have: 0, of: n });
  const b23d = noData('d23-lead', 'Очікування ведучого', t23, { have: 0, of: n });

  // Д-24: quality.
  const t24 = 'Яка якість?';
  const second = wf.filter(({ f }) => num(f.rounds) !== null);
  const withSecond = second.filter(({ f }) => f.rounds >= 1);
  const share = second.length ? withSecond.length / second.length : null;
  const kinds = ['ready', 'changes', 'security', 'inline'];
  const remarkRows = wf.filter(({ f }) => f.remarks && typeof f.remarks === 'object');
  const remarks = Object.fromEntries(kinds.map((k) => [k, remarkRows.reduce((s, { f }) => s + (num(f.remarks[k]) ?? 0), 0)]));
  const b24a = share === null ? noData('d24-second', 'Частка PR з другим колом', t24, { have: 0, of: n })
    : block('d24-second', 'Частка PR з другим колом', t24, { value: Math.round(share * 100), unit: '%', have: second.length, of: n, threshold: Math.round(th.secondRoundShareMax * 100),
      state: share > th.secondRoundShareMax ? 'вище порога' : 'у нормі', prs: withSecond.map(({ pr }) => pr).slice(0, N),
      parts: [`причина — зауваження: змін ${remarks.changes}, безпека ${remarks.security}`, `конфлікти під час злиття: ${wf.reduce((s, { f }) => s + (num(f.conflicts) ?? 0), 0)}`] });
  const b24b = remarkRows.length ? block('d24-remarks', 'Зауваження рецензій за видами', t24, { value: kinds.reduce((s, k) => s + remarks[k], 0), unit: 'шт', have: remarkRows.length, of: n, parts: kinds.map((k) => `${k}: ${remarks[k]}`) })
    : noData('d24-remarks', 'Зауваження рецензій за видами', t24, { have: 0, of: n });
  // Defects after the merge: the PRs of the period labelled «дефект» in the journal («Вид роботи»); the link to the PR with the fault is not recorded.
  const kindKnown = w.filter(({ j }) => typeof j.work === 'string');
  const b24c = kindKnown.length ? block('d24-defects', 'PR-дефекти за період', t24, { value: kindKnown.filter(({ j }) => j.work === 'дефект').length, unit: 'шт', have: kindKnown.length, of: n, prs: kindKnown.filter(({ j }) => j.work === 'дефект').map(({ pr }) => pr).slice(0, N) })
    : noData('d24-defects', 'PR-дефекти за період', t24, { have: 0, of: n });
  const syncs = wf.filter(({ f }) => num(f.syncs) !== null);
  const b24d = syncs.length ? block('d24-syncs', 'Синхронізації на PR', t24, { value: r1(syncs.reduce((s, { f }) => s + f.syncs, 0) / syncs.length), unit: 'шт на PR', have: syncs.length, of: n, prs: topPrs(syncs.map(({ pr, f }) => ({ pr, v: f.syncs })), 'v', N) })
    : noData('d24-syncs', 'Синхронізації на PR', t24, { have: 0, of: n });

  // Д-25: the cost of rework = the tokens of fixes (role f) and confirmations (role c) as a share of the PR tokens.
  // The tokens of syncs have no role in the journal: the part says so instead of counting zero.
  const t25 = 'Скільки коштує переробка?';
  const withTok = w.filter(({ j }) => hasTokens(j));
  const total = withTok.reduce((s, { j }) => s + tokensOf(j), 0);
  const rework = withTok.map(({ pr, j }) => ({ pr, v: tokensOf(j, ['f', 'c']) }));
  const reworkSum = rework.reduce((s, x) => s + x.v, 0);
  const rs = total > 0 ? reworkSum / total : null;
  const b25 = rs === null ? noData('d25-rework', 'Переробка, частка токенів PR', t25, { have: 0, of: n })
    : block('d25-rework', 'Переробка, частка токенів PR', t25, { value: Math.round(rs * 1000) / 10, unit: '%', have: withTok.length, of: n, threshold: Math.round(th.reworkShareMax * 100),
      state: rs > th.reworkShareMax ? 'вище порога' : 'у нормі', prs: topPrs(rework, 'v', N).filter((p) => rework.find((x) => x.pr === p).v > 0),
      parts: [`виправлення і підтвердження: ${Math.round(kt(reworkSum))} тис. токенів`, `синхронізації: ${NO_DATA}`] });
  return [b21a, b21b, b23a, b23b, b23c, b23d, b24a, b24b, b24c, b24d, b25];
}

// ---------- Д-57 / П8: what may be in the public data ----------
// An allowlist of keys per place and a scan of every string. Anything else throws; a new field is added here on purpose.
export const PUBLIC_KEYS = {
  file: ['schema', 'level', 'builtAt', 'blocks', 'numbers'],
  meta: ['schema', 'builtAt', 'lastGoodAt', 'checkedAt', 'ok', 'error', 'sources', 'anyStale', 'pageMaxAgeMin', 'publishBudgetMin'],
  numbers: ['blocks', 'withValue', 'have', 'of'],
  source: ['id', 'at', 'ageMin', 'maxAgeMin', 'known', 'stale'],
  block: ['id', 'title', 'question', 'value', 'unit', 'have', 'of', 'threshold', 'owner', 'state', 'href', 'prs', 'spread', 'parts'],
};
const FORBIDDEN = [
  [/[\w.+-]+@[\w-]+\.[\w.-]+/u, 'e-mail'],
  [/\b(?:gh[pousr]_|github_pat_|sk-[A-Za-z0-9]|AKIA|xox[bap]-)[\w-]{6,}/u, 'service token'],
  [/ocid1\.[a-z0-9_.-]+/iu, 'OCID'],
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/u, 'IP address'],
  [/(?:^|[\s"'(])\/(?:home|root|tmp|Users)\//u, 'local path'],
  [/\.claude\/|\.jsonl\b|transcript/iu, 'session log'],
  [/\bhttps?:\/\/\S+/u, 'foreign URL'],
  [/\b[A-Za-z][\w.-]*\/[A-Za-z][\w.-]*\b/u, 'repository name or path'],
];
const MAX_TEXT = 120;
export function publicProblems(files) {
  const out = [];
  const keys = (o, allowed, path) => { for (const k of Object.keys(o)) if (!allowed.includes(k)) out.push(`${path}.${k}: key is not on the public list`); };
  const text = (v, path) => {
    if (typeof v === 'string') {
      if (v.length > MAX_TEXT) out.push(`${path}: text longer than ${MAX_TEXT}`);
      const own = v.replace(/https:\/\/(?:github\.com\/minakovval\/Willowsum|minakovval\.github\.io\/Willowsum)\//gu, '');
      for (const [re, what] of FORBIDDEN) if (re.test(own)) out.push(`${path}: ${what}`);
    } else if (Array.isArray(v)) v.forEach((x, i) => text(x, `${path}[${i}]`));
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { text(k, `${path}[key]`); text(x, `${path}.${k}`); }
  };
  // A block field is a primitive or a list of primitives: a nested object would carry keys outside PUBLIC_KEYS.
  const flat = (b, path) => { for (const [k, x] of Object.entries(b ?? {})) for (const y of Array.isArray(x) ? x : [x]) if (y && typeof y === 'object') out.push(`${path}.${k}: nested object`); };
  for (const [name, f] of Object.entries(files)) {
    if (!(name in FILES)) { out.push(`${name}: not a public file`); continue; }
    if (!f || typeof f !== 'object') { out.push(`${name}: not an object`); continue; }
    keys(f, name === 'meta' ? PUBLIC_KEYS.meta : PUBLIC_KEYS.file, name);
    if (f.numbers) keys(f.numbers, PUBLIC_KEYS.numbers, `${name}.numbers`);
    (f.sources ?? []).forEach((s, i) => keys(s, PUBLIC_KEYS.source, `${name}.sources[${i}]`));
    (name === 'meta' ? [] : f.blocks ?? []).forEach((b, i) => { keys(b, PUBLIC_KEYS.block, `${name}.blocks[${i}]`); flat(b, `${name}.blocks[${i}]`); });
    text(f, name);
  }
  return out;
}
export function assertPublic(files) {
  const p = publicProblems(files);
  if (p.length) throw new Error(`public data: ${p.join('; ')}`);
  return files;
}
