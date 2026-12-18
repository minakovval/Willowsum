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

// ---------- Д-57 / П8: what may be in the public data ----------
// An allowlist of keys per place and a scan of every string. Anything else throws; a new field is added here on purpose.
export const PUBLIC_KEYS = {
  file: ['schema', 'level', 'builtAt', 'blocks', 'numbers', 'resources'],
  meta: ['schema', 'builtAt', 'lastGoodAt', 'checkedAt', 'ok', 'error', 'sources', 'anyStale', 'pageMaxAgeMin', 'publishBudgetMin'],
  numbers: ['blocks', 'withValue', 'have', 'of'],
  source: ['id', 'at', 'ageMin', 'maxAgeMin', 'known', 'stale'],
  block: ['id', 'title', 'question', 'value', 'unit', 'have', 'of', 'threshold', 'owner', 'state', 'href', 'prs'],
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
