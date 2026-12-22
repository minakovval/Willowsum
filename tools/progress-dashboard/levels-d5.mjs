// «Дашборд розробки» D5 (docs/plans/release-dev-dashboard.md): «Тиждень», процес і довіра; пороги, позначки змін
// (Д-26…Д-29, Д-31…Д-33, Д-36). Pure functions, a separate module so D2, D5 and D6 merge cleanly; the CLI is levels.mjs.
// Inputs are plain data: the A8 process change log (parsed), the journal lines (`main-check`, `correction`, `pr`), the A6
// GitHub facts, the limit snapshots and the published state.json. No file access, no wall clock (`now` is passed in).
// A fact the inputs do not have is `value: null` with state NO_DATA, never zero. Only numbers, dates, PR numbers, ids and
// short titles leave this code; a text that would fail the public check (Д-57) is replaced by NO_DATA.
import { NO_DATA, publicProblems, weekPrs, levelNumbers, promoPart } from './levels-lib.mjs';

const DAY = 864e5;
const ok = (v) => typeof v === 'number' && Number.isFinite(v);
const pos = (v) => ok(v) && v > 0;
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const dayMs = (s) => Date.parse(`${s}T00:00:00Z`);
const r1 = (x) => Math.round(x * 10) / 10;
const median = (xs) => { if (!xs.length) return null; const a = [...xs].sort((x, y) => x - y), m = a.length >> 1; return a.length % 2 ? a[m] : (a[m - 1] + a[m]) / 2; };
const objs = (list, kind) => (Array.isArray(list) ? list : []).filter((r) => r && typeof r === 'object' && !Array.isArray(r) && (kind === undefined || r.kind === kind));

/** The thresholds of D5 from the one thresholds file (АН-12): every number is read from `process`, `reaction`, `completeness`, `sourceMaxAgeMin`. */
export function loadProcessThresholds(raw) {
  const t = typeof raw === 'string' ? JSON.parse(raw) : raw;
  const p = t?.process ?? {};
  for (const k of ['changeWindowDays', 'changeBlocksMax', 'chartWeeks', 'effectMinPct', 'forecastShiftDaysMax', 'scopeChangeItemsMax', 'snapshotsMinPerWeek', 'limitShareMax', 'releaseEtaWeeksMax', 'completenessMinPct', 'restoredMax', 'restoredListMax', 'changedSharePctMax']) {
    if (!pos(p[k])) throw new Error(`thresholds: process.${k} must be a positive number`);
  }
  for (const k of ['violationsMax', 'sizeExceptionsMax']) if (!(ok(p[k]) && p[k] >= 0)) throw new Error(`thresholds: process.${k} must be a number, 0 or more`);
  if (!pos(t?.reaction?.reactionHours) || !pos(t?.completeness?.rulesLimit) || !pos(t?.sourceMaxAgeMin?.github) || !pos(t?.sourceMaxAgeMin?.limit)) throw new Error('thresholds: reaction.reactionHours, completeness.rulesLimit, sourceMaxAgeMin are needed');
  return { ...p, reactionHours: t.reaction.reactionHours, rulesLimit: t.completeness.rulesLimit, sourceMaxAgeMin: t.sourceMaxAgeMin };
}

const safe = (s, n = 110) => {
  if (typeof s !== 'string' || !s.trim()) return null;
  const t = s.length > n ? `${s.slice(0, n - 1)}…` : s;
  return publicProblems({ week: { schema: 1, blocks: [{ id: 'x', title: t }] } }).length ? null : t;
};
const safeId = (s) => (typeof s === 'string' && /^[\w.-]{1,40}$/u.test(s) ? s : null);

const T = 'Чи допомогли зміни процесу?';
const block = (id, title, question, o) => ({ id, title, question, owner: 'розробка', href: '#week', ...o });
const noData = (id, title, question, extra = {}) => block(id, title, question, { value: null, unit: '', state: NO_DATA, ...extra });
// Д-32: every number carries its threshold from the file and says whether it is exceeded.
const limited = (b, threshold, over) => ({ ...b, threshold, over, state: over ? 'вище порога' : (b.state ?? 'у нормі') });

// Д-33: the weekly chart of an indicator and the marks of the changes on it. `series`: one number or null per week,
// the oldest first; a mark is "<week index> <date> <kind>" (kind: процес | визначення).
export function weeklySeries(items, { now, weeks, periodDays }) {
  const bins = Array.from({ length: weeks }, () => []);
  for (const { at, v } of items) {
    const age = +now - at;
    if (!(age >= 0) || !ok(v)) continue;
    const i = weeks - 1 - Math.floor(age / (periodDays * DAY));
    if (i >= 0 && i < weeks) bins[i].push(v);
  }
  return bins.map((b) => (b.length ? r1(median(b)) : null));
}
export function changeMarks(changes, { now, weeks, periodDays }) {
  const out = [];
  for (const c of changes) {
    const at = dayMs(c.date), age = +now - at;
    if (!Number.isFinite(at) || age < 0) continue;
    const i = weeks - 1 - Math.floor(age / (periodDays * DAY));
    if (i >= 0 && i < weeks) out.push(`${i} ${c.date} ${c.kind}`);
  }
  return out;
}

const tokensOfPr = (j) => (Array.isArray(j.tokens) ? j.tokens : []).filter((t) => t && typeof t === 'object')
  .reduce((s, t) => s + (ok(t.input) ? t.input : 0) + (ok(t.cacheWrite) ? t.cacheWrite : 0) + (ok(t.cacheRead) ? t.cacheRead : 0) + (ok(t.output) ? t.output : 0), 0);
const prPoints = (journal) => objs(journal, 'pr').filter((j) => Array.isArray(j.tokens) && j.tokens.length && Number.isFinite(Date.parse(j.at ?? '')))
  .map((j) => ({ at: Date.parse(j.at), v: tokensOfPr(j) / 1000 }));
const med = (pts, from, to) => { const xs = pts.filter((p) => p.at > from && p.at <= to).map((p) => p.v); return xs.length ? r1(median(xs)) : null; };

// Д-26: one block per change of the process (A8 log): date, expected effect, indicator, before and after, state.
// The indicator is the same for every change: the median tokens per merged PR in `periodDays` before and after the date.
export function processChangeBlocks({ now, th, pth, changeLog, journal, definitionChanges = [] }) {
  const events = (Array.isArray(changeLog?.events) ? changeLog.events : []).filter((e) => e && typeof e === 'object' && safeId(e.id) && Number.isFinite(dayMs(e.date)));
  const closed = new Set((Array.isArray(changeLog?.checks) ? changeLog.checks : []).filter((c) => c && typeof c.check === 'string').map((c) => c.check));
  const pts = prPoints(journal), P = th.periodDays * DAY, today = day(+now);
  const since = +now - pth.changeWindowDays * DAY;
  const shown = events.filter((e) => dayMs(e.date) >= since && dayMs(e.date) <= +now).sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id)).slice(0, pth.changeBlocksMax);
  const all = [...events.map((e) => ({ date: e.date, kind: 'процес' })), ...objs(definitionChanges).filter((d) => Number.isFinite(dayMs(d.date))).map((d) => ({ date: d.date, kind: 'визначення' }))];
  const frame = { now, weeks: pth.chartWeeks, periodDays: th.periodDays };
  const series = weeklySeries(pts, frame), marks = changeMarks(all, frame);
  return shown.map((e) => {
    const at = dayMs(e.date), before = med(pts, at - P, at), after = med(pts, at, at + P);
    const early = !closed.has(e.id) && e.checkOn > today;
    const verdict = early ? 'ще рано' : before === null || after === null ? NO_DATA : after <= before * (1 - pth.effectMinPct / 100) ? 'справдилось' : 'ні';
    const b = block(`d26-${e.id}`, `Зміна ${e.id} від ${e.date}`, T, { value: after, unit: 'тис. токенів на PR після', series, marks, ...(Number.isInteger(e.pr) ? { prs: [e.pr] } : {}),
      parts: [`очікуваний ефект: ${safe(e.effect, 90) ?? NO_DATA}`, `показник: ${safe(e.metric, 60) ?? NO_DATA}; рахуємо токени на PR`, `до: ${before ?? NO_DATA}`, `після: ${after ?? NO_DATA}`, `перевірка: ${e.checkOn}${closed.has(e.id) ? ', закрито' : ''}`] });
    return { ...limited(b, pth.effectMinPct, verdict === 'ні'), state: verdict };
  });
}

// Д-27: rules kept. Violations by kind from the daily check lines, the reaction time, size exceptions, the volume of the rules.
export function ruleBlocks({ now, th, pth, journal, facts, rulesChars }) {
  const Q = 'Чи виконуються правила?', P = th.periodDays;
  const lines = new Map();
  for (const l of objs(journal, 'main-check')) if (typeof l.date === 'string' && Number.isFinite(dayMs(l.date)) && ok(l.violations)) lines.set(l.date, l);
  const inWin = (d) => dayMs(d) > +now - P * DAY && dayMs(d) <= +now;
  const win = [...lines.values()].filter((l) => inWin(l.date));
  const frame = { now, weeks: pth.chartWeeks, periodDays: P };
  const series = weeklySeries([...lines.values()].map((l) => ({ at: dayMs(l.date), v: l.violations })).filter((x) => +now - x.at >= 0), frame);
  const marks = changeMarks(objs(journal, 'process-mark').map((m) => ({ date: m.date, kind: 'процес' })), frame);
  const byCheck = {};
  for (const l of win) for (const [k, n] of Object.entries(l.byCheck && typeof l.byCheck === 'object' ? l.byCheck : {})) if (/^[a-z][a-z-]{0,30}$/u.test(k) && ok(n)) byCheck[k] = (byCheck[k] ?? 0) + n;
  const total = win.reduce((s, l) => s + l.violations, 0);
  const viol = win.length
    ? limited(block('d27-violations', 'Порушення правил за період', Q, { value: total, unit: 'шт', have: win.length, of: P, series, marks, parts: Object.entries(byCheck).sort(([a], [b]) => a.localeCompare(b)).map(([k, n]) => `${k}: ${n}`) }), pth.violationsMax, total > pth.violationsMax)
    : { ...noData('d27-violations', 'Порушення правил за період', Q, { have: 0, of: P }), threshold: pth.violationsMax, over: false };
  const reaction = { ...noData('d27-reaction', 'Час до реакції на порушення', Q, { unit: 'год' }), threshold: pth.reactionHours, over: false };
  const w = weekPrs({ now, journal, facts, days: P }), wf = w.filter(({ f }) => f && Array.isArray(f.labels));
  const exc = wf.filter(({ f }) => f.labels.includes('size-exception'));
  const sizeEx = wf.length
    ? limited(block('d27-exceptions', 'Винятки за розміром PR', Q, { value: exc.length, unit: 'шт', have: wf.length, of: w.length, ...(exc.length ? { prs: exc.map(({ pr }) => pr).slice(0, pth.restoredListMax) } : {}) }), pth.sizeExceptionsMax, exc.length > pth.sizeExceptionsMax)
    : { ...noData('d27-exceptions', 'Винятки за розміром PR', Q, { have: 0, of: w.length }), threshold: pth.sizeExceptionsMax, over: false };
  const vol = ok(rulesChars) ? limited(block('d27-rules', 'Обсяг правил', Q, { value: rulesChars, unit: 'знаків' }), pth.rulesLimit, rulesChars > pth.rulesLimit)
    : { ...noData('d27-rules', 'Обсяг правил', Q, { unit: 'знаків' }), threshold: pth.rulesLimit, over: false };
  return [viol, reaction, sizeEx, vol];
}

const dayOrNull = (s) => (typeof s === 'string' && Number.isFinite(dayMs(s.slice(0, 10))) ? s.slice(0, 10) : null);

// Д-28: releases — the current one (SP done of total, forecast date), each release ahead (weeks to ready), scope moved in the week.
export function releaseBlocks({ now, pth, state }) {
  const Q = 'Релізи: стан і прогноз', out = [];
  const cur = state?.current, fc = Array.isArray(state?.limit?.forecast) ? state.limit.forecast.filter((r) => r && typeof r === 'object') : [];
  const curKey = safeId(cur?.key);
  if (curKey && ok(cur.spDone) && ok(cur.spTotal)) {
    const eta = dayOrNull(fc.find((r) => r.key === cur.key)?.eta?.mid);
    out.push(limited(block('d28-current', `Поточний реліз ${curKey}`, Q, { value: cur.spDone, unit: `SP із ${cur.spTotal}`, parts: [`прогноз: ${eta ?? NO_DATA}`, `рядків плану: ${ok(cur.rowsDone) && ok(cur.rowsTotal) ? `${cur.rowsDone} із ${cur.rowsTotal}` : NO_DATA}`] }), pth.releaseEtaWeeksMax, false));
  } else out.push({ ...noData('d28-current', 'Поточний реліз', Q), threshold: pth.releaseEtaWeeksMax, over: false });
  for (const r of fc.filter((x) => safeId(x.key)).slice(0, pth.changeBlocksMax)) {
    const weeks = r.eta && ok(r.eta.weeks) ? r1(r.eta.weeks) : null, eta = dayOrNull(r.eta?.mid);
    out.push(weeks === null ? { ...noData(`d28-${r.key}`, `Реліз ${r.key}`, Q, { unit: 'тижнів' }), threshold: pth.releaseEtaWeeksMax, over: false }
      : limited(block(`d28-${r.key}`, `Реліз ${r.key}`, Q, { value: weeks, unit: 'тижнів до готовності', parts: [`SP залишилось: ${ok(r.sp) ? r.sp : NO_DATA}`, `прогноз: ${eta ?? NO_DATA}`, `стан: ${safe(r.status, 30) ?? NO_DATA}`] }), pth.releaseEtaWeeksMax, weeks > pth.releaseEtaWeeksMax));
  }
  const rel = Array.isArray(state?.scope?.releases) ? state.scope.releases.filter((x) => x && ok(x.was) && ok(x.now) && safeId(x.release)) : null;
  out.push(rel
    ? limited(block('d28-scope', 'Зміна обсягу релізів за тиждень', Q, { value: rel.reduce((s, x) => s + Math.abs(x.now - x.was), 0), unit: 'пунктів вимог', parts: rel.filter((x) => x.now !== x.was).map((x) => `${x.release}: ${x.was} → ${x.now}`) }), pth.scopeChangeItemsMax,
      rel.reduce((s, x) => s + Math.abs(x.now - x.was), 0) > pth.scopeChangeItemsMax)
    : { ...noData('d28-scope', 'Зміна обсягу релізів за тиждень', Q, { unit: 'пунктів вимог' }), threshold: pth.scopeChangeItemsMax, over: false });
  return out;
}

// Д-29: the weekly limit and the forecast, the shift of the forecast date over the period, the completeness of the snapshots.
export function limitBlocks({ now, th, pth, state, snapshots }) {
  const Q = 'Ліміт і прогноз', lim = state?.limit, out = [];
  out.push(lim && ok(lim.pctEst)
    ? limited(block('d29-limit', 'Витрачено від тижневого ліміту (оцінка)', Q, { value: r1(lim.pctEst * 100), unit: '%', parts: [`вичерпається: ${dayOrNull(lim.exhaustAt) ?? NO_DATA}`, `скидання: ${dayOrNull(lim.nextReset) ?? NO_DATA}`, ...[promoPart(lim.promo, lim.recordedUntil)].filter(Boolean)] }), pth.limitShareMax * 100, lim.pctEst > pth.limitShareMax)
    : { ...noData('d29-limit', 'Витрачено від тижневого ліміту (оцінка)', Q, { unit: '%' }), threshold: pth.limitShareMax * 100, over: false });
  // accuracy: the forecast date of each release on the last history point at least `periodDays` old against the newest point
  const hist = (Array.isArray(state?.fcHistory) ? state.fcHistory : []).filter((h) => h && dayOrNull(h.date) && h.rel && typeof h.rel === 'object').sort((a, b) => a.date.localeCompare(b.date));
  const newest = hist[hist.length - 1], cutoff = day(+now - th.periodDays * DAY), old = [...hist].reverse().find((h) => h.date <= cutoff);
  const shifts = newest && old && newest !== old ? Object.entries(newest.rel).filter(([k, v]) => safeId(k) && dayOrNull(v) && dayOrNull(old.rel[k])).map(([k, v]) => [k, Math.round((dayMs(v) - dayMs(old.rel[k])) / DAY)]) : [];
  const worst = shifts.reduce((m, [, d]) => Math.max(m, Math.abs(d)), 0);
  out.push(shifts.length
    ? limited(block('d29-accuracy', 'Зсув прогнозу релізів за період', Q, { value: worst, unit: 'днів (найбільший)', have: shifts.length, of: shifts.length, parts: shifts.map(([k, d]) => `${k}: ${d > 0 ? '+' : ''}${d} дн.`) }), pth.forecastShiftDaysMax, worst > pth.forecastShiftDaysMax)
    : { ...noData('d29-accuracy', 'Зсув прогнозу релізів за період', Q, { unit: 'днів' }), threshold: pth.forecastShiftDaysMax, over: false });
  const snaps = objs(snapshots).map((s) => Date.parse(s.at ?? '')).filter((ms) => Number.isFinite(ms));
  const days = new Set(snaps.filter((ms) => ms > +now - th.periodDays * DAY && ms <= +now).map(day));
  out.push(snapshots == null ? { ...noData('d29-snapshots', 'Знімків ліміту за період', Q, { unit: 'шт' }), threshold: pth.snapshotsMinPerWeek, over: false }
    : { ...block('d29-snapshots', 'Знімків ліміту за період', Q, { value: days.size, unit: 'днів зі знімком', have: days.size, of: th.periodDays }), threshold: pth.snapshotsMinPerWeek, over: days.size < pth.snapshotsMinPerWeek,
      state: days.size < pth.snapshotsMinPerWeek ? 'вище порога' : 'у нормі' });
  return out;
}

// Д-31 and Д-36: how far the numbers can be trusted. `sources` are the ages (sourceAges of levels-lib), `numbers` the shared
// counts of the other week blocks (levelNumbers). Corrections of the journal: «latest-totals» are fixed records, «retro-step-split» are restored backwards.
export function trustBlocks({ pth, sources, numbers, journal }) {
  const Q = 'Наскільки можна вірити цифрам?', out = [];
  for (const id of ['github', 'limit']) {
    const s = (Array.isArray(sources) ? sources : []).find((x) => x && x.id === id), max = pth.sourceMaxAgeMin[id];
    out.push(s && ok(s.ageMin) && s.known
      ? limited(block(`d31-${id}`, `Вік джерела «${id}»`, Q, { value: s.ageMin, unit: 'хв' }), max, s.ageMin > max)
      : { ...noData(`d31-${id}`, `Вік джерела «${id}»`, Q, { unit: 'хв' }), threshold: max, over: true });
  }
  const have = ok(numbers?.have) ? numbers.have : null, of = ok(numbers?.of) ? numbers.of : null;
  const corr = objs(journal, 'correction'), restored = corr.filter((c) => c.reason === 'retro-step-split'), fixed = corr.filter((c) => c.reason === 'latest-totals');
  out.push(have !== null && of > 0
    ? limited(block('d31-complete', 'Повнота записів блоків тижня', Q, { value: Math.round((have / of) * 1000) / 10, unit: '%', have, of, parts: [`виправлених записів: ${fixed.length}`, `відновлених записів: ${restored.length}`] }), pth.completenessMinPct, (have / of) * 100 < pth.completenessMinPct)
    : { ...noData('d31-complete', 'Повнота записів блоків тижня', Q, { unit: '%' }), threshold: pth.completenessMinPct, over: true });
  const targets = restored.map((c) => safe(c.target, 60)).filter(Boolean);
  out.push(!Array.isArray(journal) ? { ...noData('d36-restored', 'Відновлено заднім числом', 'Чи є відновлені заднім числом дані?', { unit: 'записів' }), threshold: pth.restoredMax, over: false } : limited(block('d36-restored', 'Відновлено заднім числом', 'Чи є відновлені заднім числом дані?', { value: restored.length, unit: 'записів', parts: targets.slice(0, pth.restoredListMax) }), pth.restoredMax, restored.length > pth.restoredMax));
  return out;
}

// ПРЛ-18: the share of the release's FR/AC/EC items changed after the baseline tag, from the JSON `req-check --changed-since … --changed-json`
// (`changed`: {tag, release, changed, total}). A missing or malformed input is «немає даних», never 0 %. No `have`/`of`:
// those are data completeness (Д-31, «є для k із N» on the page), and every item of the release has its data. The threshold is process.changedSharePctMax (Д-32).
export function changedShareBlock({ changed, pth }) {
  const Q = 'Скільки вимог змінилось після базової позначки?', id = 'prl18-changed', title = 'Змінені вимоги релізу після базової позначки';
  const c = changed, valid = c && typeof c === 'object' && Number.isInteger(c.changed) && Number.isInteger(c.total) && c.total > 0 && c.changed >= 0 && c.changed <= c.total;
  if (!valid) return { ...noData(id, title, Q, { unit: '%' }), threshold: pth.changedSharePctMax, over: false };
  const value = r1((c.changed / c.total) * 100);
  return limited(block(id, title, Q, { value, unit: '%', parts: [`${c.changed} з ${c.total}`, `позначка: ${safe(c.tag, 60) ?? NO_DATA}`] }), pth.changedSharePctMax, value > pth.changedSharePctMax);
}

// The one entry of the CLI: the blocks D5 adds to the week file, in the order of the page.
// `weekBlocks` are the blocks D4 already put in the week file: the completeness of Д-31 counts them with the D5 blocks before it.
export function processTrustBlocks(a) {
  const head = [changedShareBlock(a), ...processChangeBlocks(a), ...ruleBlocks(a), ...releaseBlocks(a), ...limitBlocks(a)];
  return [...head, ...trustBlocks({ ...a, numbers: a.numbers ?? levelNumbers([...(Array.isArray(a.weekBlocks) ? a.weekBlocks : []), ...head]) })];
}


