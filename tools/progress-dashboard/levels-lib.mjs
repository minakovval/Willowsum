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
  const r = t.resources;
  for (const k of ['processSharePctMax', 'minPrsPerDirection', 'weekDays', 'leadTopPrs']) if (!(r?.[k] > 0)) throw new Error(`thresholds: no resources.${k}`);
  if (!Array.isArray(r.microReleasePlans)) throw new Error('thresholds: no resources.microReleasePlans');
  return { sourceMaxAgeMin: t.sourceMaxAgeMin, pageMaxAgeMin: t.pageMaxAgeMin, publishBudgetMin: t.publishBudgetMin, resources: r };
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

export function levelFile(level, { now, blocks = [], resources }) {
  return { schema: 1, level, builtAt: new Date(now).toISOString(), blocks, numbers: levelNumbers(blocks), ...(resources ? { resources } : {}) };
}

// D1 builds empty frames: the blocks of D2…D6 arrive through `blocks`.
// D3: `resources` (the «Тиждень» resource data, resourcesData below) is put in the week file.
export function buildLevels({ now, at, th, blocks = {}, resources }) {
  const files = Object.fromEntries(LEVELS.map((l) => [l, levelFile(l, { now, blocks: blocks[l] ?? [], resources: l === 'week' ? resources : undefined })]));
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
// D5 (levels-d5.mjs): `over` (the threshold is exceeded), `series` and `marks` (the chart of an indicator and the marks of changes on it).
const D5_BLOCK_KEYS = ['over', 'series', 'marks'];
export const PUBLIC_KEYS = {
  file: ['schema', 'level', 'builtAt', 'blocks', 'numbers', 'resources'],
  meta: ['schema', 'builtAt', 'lastGoodAt', 'checkedAt', 'ok', 'error', 'sources', 'anyStale', 'pageMaxAgeMin', 'publishBudgetMin'],
  numbers: ['blocks', 'withValue', 'have', 'of'],
  source: ['id', 'at', 'ageMin', 'maxAgeMin', 'known', 'stale'],
  block: ['id', 'title', 'question', 'value', 'unit', 'have', 'of', 'threshold', 'owner', 'state', 'href', 'prs', 'spread', 'parts', ...D5_BLOCK_KEYS],
};
// D3: the keys of the resource data, by the kind of object (a new field is added here on purpose; Д-57).
export const RESOURCE_KEYS = {
  resources: ['schema', 'anchor', 'periods'],
  period: ['id', 'from', 'to', 'tokens', 'usd', 'groups', 'undistributed', 'process', 'lead'],
  group: ['name', 'tokens', 'usd', 'share', 'directions'],
  direction: ['name', 'tokens', 'usd', 'share', 'prs', 'fewData'],
  undistributed: ['tokens', 'usd', 'share'],
  process: ['limit', 'tokens', 'share', 'over', 'microTokens', 'microShare', 'coordTokens', 'coordShare', 'days'],
  processDay: ['date', 'tokens', 'processTokens', 'share', 'over'],
  lead: ['tokens', 'usd', 'share', 'byPr', 'byCause', 'byDirection', 'compactions', 'restarts'],
  part: ['name', 'tokens', 'share'],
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
  const resKeys = (r, path) => {
    keys(r, RESOURCE_KEYS.resources, path);
    (r.periods ?? []).forEach((p, i) => {
      const at = `${path}.periods[${i}]`;
      keys(p, RESOURCE_KEYS.period, at);
      (p.groups ?? []).forEach((g, j) => { keys(g, RESOURCE_KEYS.group, `${at}.groups[${j}]`); (g.directions ?? []).forEach((d, k) => keys(d, RESOURCE_KEYS.direction, `${at}.groups[${j}].directions[${k}]`)); });
      if (p.undistributed) keys(p.undistributed, RESOURCE_KEYS.undistributed, `${at}.undistributed`);
      if (p.process) { keys(p.process, RESOURCE_KEYS.process, `${at}.process`); (p.process.days ?? []).forEach((d, j) => keys(d, RESOURCE_KEYS.processDay, `${at}.process.days[${j}]`)); }
      if (p.lead) { keys(p.lead, RESOURCE_KEYS.lead, `${at}.lead`); for (const k of ['byPr', 'byCause', 'byDirection']) (p.lead[k] ?? []).forEach((x, j) => keys(x, RESOURCE_KEYS.part, `${at}.lead.${k}[${j}]`)); }
    });
  };
  const flat = (b, path) => { for (const [k, x] of Object.entries(b ?? {})) for (const y of Array.isArray(x) ? x : [x]) if (y && typeof y === 'object') out.push(`${path}.${k}: nested object`); };
  for (const [name, f] of Object.entries(files)) {
    if (!(name in FILES)) { out.push(`${name}: not a public file`); continue; }
    if (!f || typeof f !== 'object') { out.push(`${name}: not an object`); continue; }
    keys(f, name === 'meta' ? PUBLIC_KEYS.meta : PUBLIC_KEYS.file, name);
    if (f.numbers) keys(f.numbers, PUBLIC_KEYS.numbers, `${name}.numbers`);
    (f.sources ?? []).forEach((s, i) => keys(s, PUBLIC_KEYS.source, `${name}.sources[${i}]`));
    if (f.resources && typeof f.resources === 'object') { if (name === 'week') resKeys(f.resources, `${name}.resources`); else out.push(`${name}.resources: only the week file has resources`); }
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

// ---------- D3: «Тиждень», ресурси (Д-20, Д-22, Д-30, Д-34, Д-35) ----------
// Input: the journal records (docs/metrics/token-report.jsonl after corrections), the directory of directions
// (docs/process/directions.json) and a price function; all passed in, no file access, no wall clock (`now` is a parameter).
// Tokens are the main number (input + cache write + cache read + output); dollars are a hint (Q-087).
export const NO_GROUP = null;
export const COORD_GROUP = 'Координація й сесії';
export const CAUSES = { agent: 'Звіт агента', workflow: 'Workflow', background: 'Фонова команда', github: 'GitHub', merge: 'Злиття', owner: 'Власник', platform: 'Платформа' };
export const PROCESS_GROUP = 'Процес розробки';
const NO_PR = 'без PR';
const TOKEN_KEYS = ['input', 'cacheWrite', 'cacheRead', 'output'];
const sumTok = (ts) => (Array.isArray(ts) ? ts : []).reduce((a, t) => a + TOKEN_KEYS.reduce((s, k) => s + (Number(t?.[k]) || 0), 0), 0);
const pct1 = (part, whole) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);
const usd2 = (x) => Math.round(x * 100) / 100;
const DAYMS = 864e5;
const dateOf = (ms) => new Date(ms).toISOString().slice(0, 10);

// Integer shares of `total` by `weights` ([key, weight] pairs), largest remainder: the parts always add up to `total`.
export function allocate(total, weights) {
  const w = weights.filter(([, x]) => x > 0), sum = w.reduce((a, [, x]) => a + x, 0);
  if (!(total > 0) || !w.length) return [];
  const raw = w.map(([k, x]) => [k, (total * x) / sum]);
  const out = raw.map(([k, x]) => [k, Math.floor(x), x - Math.floor(x)]);
  let left = total - out.reduce((a, [, n]) => a + n, 0);
  for (const o of [...out].sort((a, b) => b[2] - a[2])) { if (left-- <= 0) break; o[1] += 1; }
  return out.map(([k, n]) => [k, n]);
}

// The anchor day is the latest day with records up to `now` (the daily records arrive a day late); the week ends on it.
export function periodDates(records, now, th) {
  const today = dateOf(now), seen = [];
  for (const r of records) for (const d of r.kind === 'pr' ? (r.days ?? []).map((x) => x.date) : [r.date]) if (typeof d === 'string' && d <= today) seen.push(d);
  const anchor = seen.length ? seen.reduce((a, b) => (a > b ? a : b)) : today;
  const end = Date.parse(`${anchor}T00:00:00Z`);
  const span = (n) => Array.from({ length: n }, (_, i) => dateOf(end - (n - 1 - i) * DAYMS));
  return { anchor, day: span(1), week: span(th.resources.weekDays) };
}

function directionIndex(dir) {
  const idx = new Map();
  for (const d of dir.directions) idx.set(d.name, { group: d.group, file: true });
  for (const d of dir.sessionDirections) idx.set(d.name, { group: d.group ?? COORD_GROUP, file: false });
  return idx;
}

function weightsOf(r) {
  const pairs = (o) => Object.entries(o ?? {}).filter(([, v]) => Number(v) > 0).map(([k, v]) => [k, Number(v)]);
  if (r.kind === 'pr') { const l = pairs(r.dirLines); return l.length ? l : typeof r.dir === 'string' ? [[r.dir, 1]] : []; }
  const s = pairs(r.split);
  return s.length ? s : typeof r.dir === 'string' ? [[r.dir, 1]] : typeof r.category === 'string' ? [[r.category, 1]] : [];
}

// One entry per record, day and direction: { day, kind, pr, direction, group, tokens, usd, micro }.
export function resourceEntries(records, { directions, costOf, prices, th, dates }) {
  const idx = directionIndex(directions), out = [], inWin = new Set(dates);
  for (const r of records) {
    const days = r.kind === 'pr' ? (r.days ?? []).map((d) => ({ date: d.date, tok: sumTok([d]) })) : [{ date: r.date, tok: sumTok(r.tokens) }];
    const usdAll = r.kind === 'owner-session' && Number.isFinite(r.usd) ? r.usd : (r.tokens ?? []).reduce((a, t) => a + (costOf(t, prices) ?? 0), 0);
    const tokAll = r.kind === 'pr' ? sumTok(r.tokens) : sumTok(r.tokens);
    const micro = r.kind === 'pr' && th.resources.microReleasePlans.some((p) => String(r.plan ?? '').startsWith(p));
    for (const { date, tok } of days) {
      if (!inWin.has(date) || !(tok > 0)) continue;
      const w = weightsOf(r);
      for (const [name, n] of allocate(tok, w.length ? w : [[null, 1]])) {
        const hit = name === null ? null : idx.get(name);
        out.push({ day: date, kind: r.kind, pr: r.kind === 'pr' ? r.pr : null, direction: hit ? name : null, file: hit?.file ?? false, group: hit?.group ?? NO_GROUP,
          tokens: n, usd: tokAll > 0 ? (usdAll * n) / tokAll : 0, micro });
      }
    }
  }
  return out;
}

// What the period holds in total, counted straight from the records (not from the entries): Д-34 compares with it.
export function periodTotal(records, dates) {
  const inWin = new Set(dates);
  let tokens = 0;
  for (const r of records) {
    if (r.kind === 'pr') for (const d of r.days ?? []) { if (inWin.has(d.date)) tokens += sumTok([d]); }
    else if (inWin.has(r.date)) tokens += sumTok(r.tokens);
  }
  return tokens;
}

const byTokens = (a, b) => b.tokens - a.tokens || String(a.name).localeCompare(String(b.name), 'uk');

function leadParts(records, dates, leadEntries, th) {
  const inWin = new Set(dates), prs = new Map(), causes = new Map(), dirs = new Map();
  let compactions = null, restarts = null;
  for (const r of records) {
    if (r.kind !== 'lead-day' || !inWin.has(r.date)) continue;
    const tok = sumTok(r.tokens);
    const split = (o, label, rest) => { const w = Object.entries(o ?? {}).map(([k, v]) => [label(k), Number(v)]); return allocate(tok, w.some(([, x]) => x > 0) ? w : [[rest, 1]]); };
    for (const [name, n] of split(r.coord?.pr, (k) => (k === '—' ? NO_PR : k), NO_PR)) prs.set(name, (prs.get(name) ?? 0) + n);
    for (const [name, n] of split(r.coord?.cause, (k) => CAUSES[k] ?? 'інше', 'інше')) causes.set(name, (causes.get(name) ?? 0) + n);
    if (Number.isFinite(r.compactions)) compactions = (compactions ?? 0) + r.compactions;
    if (Number.isFinite(r.restarts)) restarts = (restarts ?? 0) + r.restarts;
  }
  for (const e of leadEntries) { const k = e.direction ?? 'не розподілено'; dirs.set(k, (dirs.get(k) ?? 0) + e.tokens); }
  const total = leadEntries.reduce((a, e) => a + e.tokens, 0);
  const list = (m) => [...m].map(([name, tokens]) => ({ name, tokens, share: pct1(tokens, total) })).sort(byTokens);
  const top = list(prs), cut = th.resources.leadTopPrs;
  const rest = top.slice(cut), byPr = top.slice(0, cut);
  if (rest.length) { const t = rest.reduce((a, x) => a + x.tokens, 0); byPr.push({ name: 'інші PR', tokens: t, share: pct1(t, total) }); }
  return { byPr, byCause: list(causes), byDirection: list(dirs), compactions, restarts };
}

export function periodResources(id, dates, records, ctx) {
  const { directions, th } = ctx, entries = resourceEntries(records, { ...ctx, dates });
  const total = periodTotal(records, dates), min = th.resources.minPrsPerDirection;
  const groups = [...directions.groups.map((g) => g.name), COORD_GROUP].map((name) => {
    const mine = entries.filter((e) => e.group === name), tokens = mine.reduce((a, e) => a + e.tokens, 0);
    const names = [...new Set(mine.map((e) => e.direction))];
    const dirs = names.map((d) => {
      const es = mine.filter((e) => e.direction === d), t = es.reduce((a, e) => a + e.tokens, 0);
      const prs = new Set(es.filter((e) => e.kind === 'pr').map((e) => e.pr)).size;
      return { name: d, tokens: t, usd: usd2(es.reduce((a, e) => a + e.usd, 0)), share: pct1(t, total), prs, fewData: es[0].file && prs < min };
    }).sort(byTokens);
    return { name, tokens, usd: usd2(mine.reduce((a, e) => a + e.usd, 0)), share: pct1(tokens, total), directions: dirs };
  });
  const placed = groups.reduce((a, g) => a + g.tokens, 0);
  const lost = entries.filter((e) => e.group === NO_GROUP);
  const undistributed = { tokens: total - placed, usd: usd2(lost.reduce((a, e) => a + e.usd, 0)), share: pct1(total - placed, total) };
  const proc = (es) => es.filter((e) => e.group === PROCESS_GROUP && !e.micro).reduce((a, e) => a + e.tokens, 0);
  const limit = th.resources.processSharePctMax;
  const days = dates.map((date) => {
    const es = entries.filter((e) => e.day === date), tokens = es.reduce((a, e) => a + e.tokens, 0), p = proc(es);
    return { date, tokens, processTokens: p, share: pct1(p, tokens), over: pct1(p, tokens) > limit };
  });
  const pTok = proc(entries), micro = entries.filter((e) => e.micro).reduce((a, e) => a + e.tokens, 0);
  const coord = entries.filter((e) => e.direction === directions.leadStepDirection).reduce((a, e) => a + e.tokens, 0);
  const process = { limit, tokens: pTok, share: pct1(pTok, total), over: pct1(pTok, total) > limit, microTokens: micro, microShare: pct1(micro, total),
    coordTokens: coord, coordShare: pct1(coord, total), days };
  const le = entries.filter((e) => e.kind === 'lead-day'), lt = le.reduce((a, e) => a + e.tokens, 0);
  const lead = { tokens: lt, usd: usd2(le.reduce((a, e) => a + e.usd, 0)), share: pct1(lt, total), ...leadParts(records, dates, le, th) };
  return { id, from: dates[0], to: dates.at(-1), tokens: total, usd: usd2(entries.reduce((a, e) => a + e.usd, 0)), groups, undistributed, process, lead };
}

export function resourcesData({ records, directions, costOf, prices, now, th }) {
  const win = periodDates(records, now, th), ctx = { directions, costOf, prices, th };
  return { schema: 1, anchor: win.anchor, periods: [periodResources('day', win.day, records, ctx), periodResources('week', win.week, records, ctx)] };
}

// Д-6 / АН-14: the weekly data of the page and of the reviewer's query set come from this one function.
// `records` are the corrected journal records (null: no resource data); `journal` the journal lines for the week blocks;
// `dirsFile` is docs/process/directions.json. Nothing is read here and there is no wall clock.
export function weeklyData({ now, th, wth, records, journal, facts, dirsFile, prices, costOf }) {
  const resources = records ? resourcesData({ records, now, th, directions: dirsFile, prices, costOf }) : undefined;
  const week = weekQualityBlocks({ now, th: wth, journal, facts, directions: Object.fromEntries(dirsFile.directions.map((d) => [d.name, d.group])) });
  return { resources, week };
}

// ---------- D2: «Сьогодні», п'ять блоків (Д-10…Д-14) ----------
// Inputs: the published `state.json` (questions, decisions, stuck, limit, current, fcHistory, dataq, main), the journal lines
// (`kind:"main-check"` of A7: the number of violations of the day) and the ages of the sources (`sourceAges`). Numbers and PR
// numbers only. A fact the inputs do not have is «немає даних», never zero. `now` is passed in; no wall clock. A `null` line of
// the journal is skipped. Thresholds: `today.*` of thresholds.json and `reaction.reactionHours` (Q-082, Q-083).
export function loadTodayThresholds(raw) {
  const t = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const pos = (v) => typeof v === 'number' && v > 0;
  const d = t?.today;
  if (!pos(d?.waitDays) || !pos(d?.forecastShiftDays) || !pos(d?.incompleteShareMax) || !pos(t?.reaction?.reactionHours) || !pos(t?.resources?.weekDays)) {
    throw new Error('thresholds: today.waitDays, forecastShiftDays, incompleteShareMax, reaction.reactionHours and resources.weekDays must be positive numbers');
  }
  return { waitDays: d.waitDays, forecastShiftDays: d.forecastShiftDays, incompleteShareMax: d.incompleteShareMax, reactionHours: t.reaction.reactionHours, weekDays: t.resources.weekDays };
}

const OVER = 'вище порога', NORM = 'у нормі';
const isArr = Array.isArray;
const ts = (v) => { const x = Date.parse(typeof v === 'string' ? v : ''); return Number.isFinite(x) ? x : null; };
const daysSince = (at, now) => { const x = ts(at); return x === null ? null : Math.max(0, Math.floor((+now - x) / DAYMS)); };
const dayN = (n) => `${n} дн`;
const todayBlock = (id, title, question, href, o) => ({ id, title, question, owner: 'розробка', href, ...o });
const todayNoData = (id, title, question, href, extra = {}) => todayBlock(id, title, question, href, { value: null, unit: '', state: NO_DATA, ...extra });
const finite = (v) => typeof v === 'number' && Number.isFinite(v);

// Д-10: what the owner has to do and for how long each thing has waited.
export function ownerWaitBlock({ now, state, tth }) {
  const [id, title, q, href] = ['d10-owner', 'Що потрібно від вас', 'Що потрібно від вас?', 'owner.html#focus'];
  const qs = isArr(state?.questions) ? state.questions.filter((x) => x && x.blocking !== false) : null;
  const dec = isArr(state?.decisions?.files) ? state.decisions.files : null;
  const prs = isArr(state?.stuck) ? state.stuck.filter((p) => p && Number.isInteger(p.n) && isArr(p.why) && p.why.includes('owner')) : null;
  if (qs === null && dec === null && prs === null) return todayNoData(id, title, q, href);
  const qDays = qs?.map((x) => (finite(x.days) ? x.days : 0)) ?? [];
  const decDays = dec?.flatMap((f) => { const d = daysSince(f.date, now); return Array(isArr(f.items) ? f.items.length : 0).fill(d); }) ?? [];
  const decN = decDays.length;
  const prDays = prs?.map((p) => (finite(p.age) ? Math.floor(p.age) : 0)) ?? [];
  const max = (xs) => xs.reduce((m, x) => Math.max(m, x ?? 0), 0);
  const unblock = qs?.reduce((s, x) => s + (finite(x.impact?.sp) ? x.impact.sp : 0), 0);
  const total = (qs?.length ?? 0) + decN + (prs?.length ?? 0);
  const over = Math.max(max(qDays), max(decDays), max(prDays)) > tth.waitDays;
  return todayBlock(id, title, q, href, { value: total, unit: 'шт', threshold: tth.waitDays, state: over ? OVER : NORM,
    prs: (prs ?? []).map((p) => p.n).slice(0, 10),
    parts: [`питань: ${qs ? `${qs.length}, найдовше ${dayN(max(qDays))}` : NO_DATA}`, `рішень без схвалення: ${dec ? `${decN}, найдовше ${dayN(max(decDays))}` : NO_DATA}`,
      `PR чекають власника: ${prs ? `${prs.length}, найдовше ${dayN(max(prDays))}` : NO_DATA}`, `розблокує: ${unblock === undefined ? NO_DATA : `${unblock} SP`}`] });
}

// The A7 daily lines: the open violations of the latest line and the day the unbroken run of days with violations began.
export function violationRun(journal) {
  const rows = (isArr(journal) ? journal : []).filter((r) => r && typeof r === 'object' && !isArr(r) && r.kind === 'main-check' && ts(r.date) !== null && finite(r.violations))
    .sort((a, b) => a.date.localeCompare(b.date));
  if (!rows.length) return null;
  const last = rows.at(-1);
  let since = null;
  for (let i = rows.length - 1; i >= 0 && rows[i].violations > 0; i--) {
    if (i < rows.length - 1 && ts(rows[i + 1].date) - ts(rows[i].date) > DAYMS) break;
    since = rows[i].date;
  }
  return { count: last.violations, date: last.date, since: last.violations > 0 ? since : null };
}

// Д-11: is anything broken: the open violations of the rules (A7), the state of `main` (Q-091) and the stuck PRs.
export function brokenBlock({ now, state, journal, tth }) {
  const [id, title, q, href] = ['d11-broken', 'Чи щось зламано?', 'Чи щось зламано?', 'owner.html#risks'];
  const run = violationRun(journal);
  const m = state?.main && typeof state.main === 'object' && ['red', 'green', 'pending'].includes(state.main.state) ? state.main : null;
  const stuck = isArr(state?.stuck) ? state.stuck.filter((p) => p && Number.isInteger(p.n) && isArr(p.why) && p.why.some((w) => w !== 'owner' && w !== 'lead')) : null;
  if (!run && !m && stuck === null) return todayNoData(id, title, q, href);
  const hours = run?.since ? (+now - ts(run.since)) / HOUR : 0;
  const lateViol = !!run && run.count > 0 && hours > tth.reactionHours;
  const over = lateViol || m?.state === 'red';
  const redDays = m?.state === 'red' ? daysSince(m.since, now) : null;
  return todayBlock(id, title, q, href, { value: run ? run.count : null, unit: 'шт', threshold: tth.reactionHours, state: over ? OVER : NORM,
    prs: (stuck ?? []).map((p) => p.n).slice(0, 10),
    parts: [run ? `порушень правил: ${run.count}${run.count > 0 ? `, відкриті ${dayN(Math.floor(hours / 24))}; відповідає: ведучий` : ''}` : `порушень правил: ${NO_DATA}`,
      m ? `стан main: ${m.state === 'red' ? `червоний${redDays === null ? '' : `, ${dayN(redDays)}`}, перевірок ${m.red}` : m.state === 'green' ? 'зелений' : 'перевірка триває'}` : `стан main: ${NO_DATA}`,
      `застряглі PR: ${stuck ? stuck.length : NO_DATA}`] });
}

// Д-12: will the weekly limit last. `weekSnapshots` of the limit box = the readings since the last reset.
export function limitBlock({ now, state, tth }) {
  const [id, title, q, href] = ['d12-limit', 'Чи вистачить ліміту?', 'Чи вистачить ліміту?', 'owner.html#limit'];
  const l = state?.limit;
  if (!l || !finite(l.cap) || !(l.cap > 0) || !finite(l.usedEst)) return todayNoData(id, title, q, href);
  const reset = ts(l.nextReset), exhaust = ts(l.exhaustAt);
  const willRunOut = exhaust !== null && reset !== null && exhaust < reset;
  const days = reset === null ? null : Math.min(tth.weekDays, Math.max(1, Math.ceil((+now - (reset - tth.weekDays * DAYMS)) / DAYMS)));
  const snaps = finite(l.weekSnapshots) ? l.weekSnapshots : null;
  const few = snaps !== null && days !== null && snaps < days;
  const flags = [willRunOut ? 'прогноз вище ліміту' : null, few ? 'знімків менше, ніж днів' : null].filter(Boolean);
  const pct = Math.round((l.usedEst / l.cap) * 100);
  return todayBlock(id, title, q, href, { value: pct, unit: '%', state: flags.length ? flags.join('; ') : NORM,
    parts: [`прогноз: ${exhaust === null ? 'ліміт не вичерпається' : willRunOut ? `вичерпається ${dateOf(exhaust)} до скидання ${dateOf(reset)}` : `вичерпається ${dateOf(exhaust)}, після скидання`}`,
      `знімків: ${snaps === null ? NO_DATA : `${snaps} за ${days ?? '?'} дн тижня`}`] });
}

// Д-13: will the current release be in time. The change per day is the move of the forecast date between the two newest history points.
export function releaseBlock({ state, tth }) {
  const [id, title, q, href] = ['d13-release', 'Чи встигаємо реліз?', 'Чи встигаємо реліз?', 'owner.html#limit'];
  const c = state?.current;
  if (!c || !finite(c.spDone) || !finite(c.spTotal) || !(c.spTotal > 0)) return todayNoData(id, title, q, href);
  const fc = isArr(state.limit?.forecast) ? state.limit.forecast.find((r) => r && r.key === c.key) : null;
  const eta = ts(fc?.eta?.mid);
  const pts = (isArr(state.fcHistory) ? state.fcHistory : []).filter((p) => p && ts(p.date) !== null && typeof p.rel?.[c.key] === 'string' && ts(p.rel[c.key]) !== null)
    .sort((a, b) => a.date.localeCompare(b.date)).slice(-2);
  const shift = pts.length === 2 ? Math.round((ts(pts[1].rel[c.key]) - ts(pts[0].rel[c.key])) / DAYMS) : null;
  return todayBlock(id, title, q, href, { value: Math.round((c.spDone / c.spTotal) * 100), unit: '%', threshold: tth.forecastShiftDays,
    state: shift !== null && shift > tth.forecastShiftDays ? OVER : NORM,
    parts: [`зроблено ${c.spDone} із ${c.spTotal} SP`, `прогнозна дата: ${eta === null ? NO_DATA : dateOf(eta)}`,
      `зміна за добу: ${shift === null ? NO_DATA : `${shift > 0 ? '+' : ''}${dayN(shift)}`}`] });
}

// Д-14: may the numbers be trusted today: the age of the data and the share of incomplete records.
export function trustBlock({ ages, state, tth }) {
  const [id, title, q, href] = ['d14-trust', 'Чи вірити цифрам сьогодні?', 'Чи вірити цифрам сьогодні?', 'owner.html#dataq'];
  const d = state?.dataq;
  const sessions = d && finite(d.sessions7) && d.sessions7 > 0 && finite(d.gaps7) ? d : null;
  const stale = (isArr(ages) ? ages : []).some((a) => a.stale);
  const age = (isArr(ages) ? ages : []).map((a) => `${a.id} ${a.ageMin === null ? 'час невідомий' : `${a.ageMin} хв`}`).join(', ');
  if (!sessions && !isArr(ages)) return todayNoData(id, title, q, href);
  const share = sessions ? sessions.gaps7 / sessions.sessions7 : null;
  return todayBlock(id, title, q, href, { value: sessions ? sessions.gaps7 : null, unit: 'неповних', threshold: Math.round(tth.incompleteShareMax * 100),
    state: stale || (share !== null && share > tth.incompleteShareMax) ? OVER : sessions ? NORM : NO_DATA,
    parts: [`вік даних: ${age || NO_DATA}`, `неповних записів: ${sessions ? `${sessions.gaps7} із ${sessions.sessions7}` : NO_DATA}`] });
}

// The five blocks of «Сьогодні». `ages` = sourceAges(...) of the same build.
export function todayBlocks({ now, state, journal, ages, tth }) {
  return [ownerWaitBlock({ now, state, tth }), brokenBlock({ now, state, journal, tth }), limitBlock({ now, state, tth }), releaseBlock({ state, tth }), trustBlock({ ages, state, tth })];
}
