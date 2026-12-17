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

// ---------- Д-57 / П8: what may be in the public data ----------
// An allowlist of keys per place and a scan of every string. Anything else throws; a new field is added here on purpose.
export const PUBLIC_KEYS = {
  file: ['schema', 'level', 'builtAt', 'blocks', 'numbers'],
  meta: ['schema', 'builtAt', 'lastGoodAt', 'checkedAt', 'ok', 'error', 'sources', 'anyStale', 'pageMaxAgeMin', 'publishBudgetMin'],
  numbers: ['blocks', 'withValue', 'have', 'of'],
  source: ['id', 'at', 'ageMin', 'maxAgeMin', 'known', 'stale'],
  block: ['id', 'title', 'question', 'value', 'unit', 'have', 'of', 'threshold', 'owner', 'state', 'href', 'prs'],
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
