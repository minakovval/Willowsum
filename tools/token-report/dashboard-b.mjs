// Створено: 2026-12-03
// PRC-02, дашборд «В» б) (owner, 2026-12-03, docs/decisions/log/2026-12-03-owner-sp-standard-and-tracking.md, §3
// «Похідні метрики»): token shares work / overhead / scope change per weekly-limit week, tokens per 1 % of the limit,
// the lead's share, calibration of the P50/P80 forecasts against facts, the corridor after a process change, CUSUM as a
// hint. Pure functions over the schema-2 records and the journals of docs/metrics; no clock is read: «now» is passed in
// (`asOf`). Missing data is named in the output, never replaced by a default or a zero. README.md, «dashboard» б).
import { DEFAULT_WINDOW } from "./dashboard.mjs";
import { effectiveSplit, SPLIT_COLUMN } from "./records.mjs";

export const FORECAST_WINDOW = 20;
export const P80_OK = [13, 19];
export const P50_OK = [7, 13];
export const CORRIDOR = [{ upTo: 10, band: 0.5 }, { upTo: 20, band: 0.3 }];
export const CUSUM_BASE = 10;

const TOKEN_KEYS = ["input", "cacheWrite", "cacheRead", "output"];
const sum = (t) => TOKEN_KEYS.reduce((s, k) => s + (t[k] ?? 0), 0);
const ratio = (a, b) => (b > 0 ? a / b : null);
const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const pct = (x) => (x === null ? "—" : `${(x * 100).toFixed(1).replace(".", ",")} %`);
const num = (x, d = 0) => (x === null || x === undefined ? "—" : x.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d }).replace(/,/g, " ").replace(".", ","));

/**
 * Weeks of the limit from the snapshots, keyed by the UTC date of `resetAt` (one reset written as «17:00Z» and
 * «17:00:00Z», or moved by an hour, is still one week), ascending; a week is the 7 UTC dates ending on that date.
 * `resetAt`: the latest one written for the week. Token shares are at day granularity (records carry UTC dates only, not
 * call times), so the reset day goes wholly to the week it ends; the `week` forecast fact uses the reset instant itself.
 */
export function limitWeeks(snapshots) {
  const byEnd = new Map();
  for (const s of snapshots ?? []) {
    const end = s.resetAt.slice(0, 10);
    if (!byEnd.has(end) || Date.parse(s.resetAt) > Date.parse(byEnd.get(end))) byEnd.set(end, s.resetAt);
  }
  return [...byEnd.keys()].sort().map((end) => ({ resetAt: byEnd.get(end), end, start: addDays(end, -6) }));
}

const weekOf = (date, weeks) => weeks.find((w) => date >= w.start && date <= w.end) ?? null;

/**
 * Token shares by week of the limit. Work kind of a PR record (`work`) takes the tokens of its days; the lead's own day
 * counts as overhead; owner sessions (`owner-session`) count under their `category` (default «Вимоги», column `requirements`; or a work kind; owner, 2026-12-11) and are also shown as `owner`, a part of the categories, not an extra. `lead`: the lead's own days (shown apart, it is also inside overhead). `unplaced`: tokens whose
 * day is unknown or outside the known weeks — named, not spread. A share is null when the week has no tokens; the
 * lead's share is also null when no lead-day record falls in the week (unknown, not 0 %). The overall `leadShare`
 * counts every lead-day record, unplaced ones included (they are in the total too); null without any lead-day record.
 * `leadDays`: the dates the lead recorded.
 */
export function tokenShares(records, weeks) {
  const rows = weeks.map((w) => ({ ...w, work: 0, overhead: 0, scope: 0, requirements: 0, owner: 0, lead: 0, leadRecorded: false, total: 0 }));
  const unplaced = { tokens: 0, days: new Set() };
  const leadDays = new Set();
  let leadAll = 0;
  // a record with a split (owner, 2026-12-11): its tokens go to the columns of its categories by their shares
  const putSplit = (r, tokens, lead, owner) => {
    for (const [cat, pct] of Object.entries(effectiveSplit(r))) put(r.date, SPLIT_COLUMN[cat], (tokens * pct) / 100, lead, owner);
  };
  const put = (date, kind, tokens, lead, owner = false) => {
    if (lead) {
      leadAll += tokens;
      leadDays.add(date ?? "—");
    }
    const w = date && /^\d{4}-/.test(date) ? weekOf(date, weeks) : null;
    if (!w) {
      unplaced.tokens += tokens;
      unplaced.days.add(date ?? "—");
      return;
    }
    const row = rows[weeks.indexOf(w)];
    row[kind] += tokens;
    row.total += tokens;
    if (owner) row.owner += tokens;
    if (lead) {
      row.lead += tokens;
      row.leadRecorded = true;
    }
  };
  const KIND = { робота: "work", дефект: "work", накладні: "overhead", "зміна обсягу": "scope" };
  for (const r of records) {
    if (r.kind === "owner-session") {
      // owner decision 2026-12-11: an owner session counts under its category (default «Вимоги»); `owner` only shows how much of it came from owner sessions
      const tokens = r.tokens.reduce((a, t) => a + sum(t), 0);
      putSplit(r, tokens, false, true);
    }
    else if (r.kind === "lead-day") {
      // the lead's day: «Ведучий» (coordination) is overhead, the rest by its split; an old record without one is all overhead
      const tokens = r.tokens.reduce((a, t) => a + sum(t), 0);
      if (r.split) putSplit(r, tokens, true, false);
      else put(r.date, "overhead", tokens, true);
    }
    else if (r.kind === "pr") {
      const kind = KIND[r.work] ?? "work";
      const dayTotal = r.days.reduce((a, d) => a + sum(d), 0);
      for (const d of r.days) put(d.date, kind, sum(d), false);
      const all = r.tokens.reduce((a, t) => a + sum(t), 0);
      if (all > dayTotal) put(null, kind, all - dayTotal, false);
    }
  }
  const shares = rows.map(({ leadRecorded, ...w }) => ({ ...w, workShare: ratio(w.work, w.total), overheadShare: ratio(w.overhead, w.total), scopeShare: ratio(w.scope, w.total), requirementsShare: ratio(w.requirements, w.total), ownerShare: ratio(w.owner, w.total), leadShare: leadRecorded ? ratio(w.lead, w.total) : null }));
  const total = shares.reduce((a, w) => a + w.total, 0) + unplaced.tokens;
  return { weeks: shares, unplaced: { tokens: unplaced.tokens, days: [...unplaced.days].sort() }, leadShare: leadDays.size ? ratio(leadAll, total) : null, leadDays: [...leadDays].sort() };
}

// Why a limit week's rate cannot be compared with others (owner, 2026-12-22): a holiday promotion makes a token take less of
// the limit, and after an off-schedule reset the percentage counts only part of the week. null: comparable.
function notComparable(resetAt, { promotions = [], resets = [] }) {
  const end = Date.parse(resetAt), start = end - 7 * 864e5;
  return [promotions.some((p) => p.from < end && p.to > start) ? "акція" : null,
    resets.some((r) => r.at > start && r.at < end) ? "позачергове скидання" : null].filter(Boolean).join(", ") || null;
}

/**
 * «Tokens per 1 % of the limit» per week: project tokens ÷ used % of the week's last snapshot; null at 0 %, and null with
 * `skip` (the reason) for a week a promotion or an off-schedule reset touches (`periods` of limit-periods.json).
 */
export function limitRate(snapshots, periods = {}) {
  const byWeek = new Map();
  for (const s of [...(snapshots ?? [])].sort((a, b) => a.date.localeCompare(b.date) || Date.parse(a.at) - Date.parse(b.at))) byWeek.set(s.resetAt.slice(0, 10), s);
  return [...byWeek.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, s]) => s).map((s) => {
    const skip = notComparable(s.resetAt, periods);
    return { resetAt: s.resetAt, date: s.date, usedPct: s.weeklyUsedPct, tokens: s.projectTokens, perPct: !skip && s.weeklyUsedPct > 0 ? s.projectTokens / s.weeklyUsedPct : null, ...(skip ? { skip } : {}) };
  });
}

const coveredAt = (history, iso) => {
  const t = Date.parse(iso);
  const hit = (history?.points ?? []).filter((p) => Date.parse(p[1]) <= t).sort((a, b) => Date.parse(a[1]) - Date.parse(b[1])).pop();
  return hit ? hit[4] : null;
};

/**
 * Calibration of the daily forecasts (forecast-journal): of the last FORECAST_WINDOW resolved ones, how many facts reached
 * the P80 (the cautious count) and the P50. Fact of `week`: items covered at the week's end − at the forecast time
 * (history.json); the week ends at the reset instant (`resetAt` of the limit week ending on `weekEnd`, from `weeks`), or
 * at 23:59:59Z of `weekEnd` when no snapshot names that reset;
 * of `pr20`: items named by the tests of the next 20 PRs after the forecast. A forecast is resolved only when `asOf`
 * (the latest known time, passed in) has passed its end. `wave` (a date) has no fact until the wave ends: not scored.
 */
export function forecastCalibration(forecasts, { history, records, asOf, weeks = [] }) {
  const prs = (records ?? []).filter((r) => r.kind === "pr" && r.at).sort((a, b) => a.at.localeCompare(b.at) || a.pr - b.pr);
  const out = {};
  for (const kind of ["week", "pr20"]) {
    const resolved = [];
    const open = [];
    for (const f of forecasts ?? []) {
      const pair = f.forecast?.[kind];
      let fact = null;
      let why = null;
      if (kind === "week") {
        const end = weeks.find((w) => w.end === f.weekEnd)?.resetAt ?? `${f.weekEnd}T23:59:59Z`;
        if (!asOf || Date.parse(asOf) <= Date.parse(end)) why = "тиждень ще не скінчився";
        else {
          const a = coveredAt(history, f.at);
          const b = coveredAt(history, end);
          if (a === null || b === null) why = "немає точки історії на момент прогнозу чи на кінець тижня";
          else fact = b - a;
        }
      } else {
        const next = prs.filter((r) => r.at > f.at).slice(0, 20);
        if (next.length < 20) why = `лише ${next.length} з 20 PR після прогнозу`;
        else fact = next.reduce((a, r) => a + r.items.length, 0);
      }
      if (fact === null) open.push({ date: f.date, reason: why });
      else resolved.push({ date: f.date, p50: pair.p50, p80: pair.p80, fact, hit50: fact >= pair.p50, hit80: fact >= pair.p80 });
    }
    resolved.sort((a, b) => a.date.localeCompare(b.date));
    const last = resolved.slice(-FORECAST_WINDOW);
    const h50 = last.filter((x) => x.hit50).length;
    const h80 = last.filter((x) => x.hit80).length;
    const full = last.length === FORECAST_WINDOW;
    const verdict = (h, [lo, hi], what) => (!full ? null : h < lo ? `${what}: надто оптимістичний` : h > hi ? `${what}: надто обережний` : `${what}: у межах`);
    out[kind] = { n: last.length, hit50: h50, hit80: h80, verdict50: verdict(h50, P50_OK, "P50"), verdict80: verdict(h80, P80_OK, "P80"), rows: last, open };
  }
  return out;
}

const prevProcess = (groups, g) => {
  const v = Number(g.process);
  if (!Number.isFinite(v)) return null;
  return groups.filter((x) => x.class === g.class && x.model === g.model && Number.isFinite(Number(x.process)) && Number(x.process) < v).sort((a, b) => Number(a.process) - Number(b.process)).pop() ?? null;
};

/**
 * Corridor after a process change: the first 10 PRs of a new process version must price within ±50 % of the reference
 * (tokens ÷ SP of the last `window` PRs of the previous version of the same class × author model — the `--window` of the
 * SP price, DEFAULT_WINDOW by default), the next 10 within ±30 %. Groups are those of `spPrice`. No previous version →
 * the group is not scored.
 */
export function corridor(groups, { window = DEFAULT_WINDOW } = {}) {
  const out = [];
  for (const g of groups) {
    const prev = prevProcess(groups, g);
    if (!prev) continue;
    const base = prev.prs.slice(-window);
    const baseSp = base.reduce((a, p) => a + p.sp, 0);
    const reference = ratio(base.reduce((a, p) => a + p.tokens, 0), baseSp);
    const rows = g.prs.slice(0, CORRIDOR[CORRIDOR.length - 1].upTo).map((p, i) => {
      const band = CORRIDOR.find((c) => i < c.upTo).band;
      const price = ratio(p.tokens, p.sp);
      const dev = reference === null || price === null ? null : price / reference - 1;
      return { pr: p.pr, n: i + 1, band, price, dev, inside: dev === null ? null : Math.abs(dev) <= band };
    });
    out.push({ class: g.class, model: g.model, process: g.process, prevProcess: prev.process, reference, baseN: base.length, window, rows, outside: rows.filter((r) => r.inside === false).length });
  }
  return out;
}

/**
 * CUSUM over ln(actual ÷ P50) of the PRs in time order — only a hint of an unrecorded change (a new model version),
 * never a conclusion. Baseline: the first CUSUM_BASE PRs (mean μ, sample σ); k = 0,5 σ, alarm h = 4 σ, both sides.
 */
export function cusum(calRows) {
  const xs = calRows.filter((r) => r.actual > 0 && r.p50 > 0).sort((a, b) => (a.at ?? "").localeCompare(b.at ?? "") || a.pr - b.pr);
  const res = { n: xs.length, skipped: calRows.length - xs.length, mu: null, sigma: null, signal: null, reason: null };
  if (xs.length <= CUSUM_BASE) return { ...res, reason: `потрібно більше ніж ${CUSUM_BASE} PR із P50 і diff` };
  const ln = xs.map((r) => Math.log(r.actual / r.p50));
  const base = ln.slice(0, CUSUM_BASE);
  const mu = base.reduce((a, b) => a + b, 0) / base.length;
  const sigma = Math.sqrt(base.reduce((a, b) => a + (b - mu) ** 2, 0) / (base.length - 1));
  res.mu = mu;
  res.sigma = sigma;
  if (!(sigma > 0)) return { ...res, reason: "в основі немає розкиду (σ = 0)" };
  let hi = 0;
  let lo = 0;
  for (let i = CUSUM_BASE; i < xs.length; i++) {
    hi = Math.max(0, hi + (ln[i] - mu - 0.5 * sigma));
    lo = Math.max(0, lo + (mu - ln[i] - 0.5 * sigma));
    if (hi > 4 * sigma || lo > 4 * sigma) {
      res.signal = { pr: xs[i].pr, at: xs[i].at, direction: hi > 4 * sigma ? "вгору" : "вниз" };
      break;
    }
  }
  return res;
}

/** The Markdown of part б). `data`: { shares|null, rate|null, forecast|null, corridor, cusum }; null = the source was not given. */
export function renderDashboardB(data) {
  const L = ["# Дашборд «В» б): частки токенів, курс ліміту, прогнози", ""];
  L.push("## Частки токенів за тиждень ліміту", "");
  if (!data.shares) L.push("Немає даних: знімків ліміту (`--limits`) не задано, тижні не визначені.", "");
  else if (data.shares.weeks.length === 0) L.push("Немає даних: у знімках ліміту порожньо, тижні не визначені.", "");
  else {
    L.push("| Тиждень (до) | Токени, тис. | Робота | Накладні | Зміна обсягу | Вимоги | Ведучий | З них сесії власника |", "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
    const lead = (x) => (x === null ? "немає даних" : pct(x));
    for (const w of data.shares.weeks) L.push(`| ${w.end} | ${num(w.total / 1e3, 1)} | ${pct(w.workShare)} | ${pct(w.overheadShare)} | ${pct(w.scopeShare)} | ${pct(w.requirementsShare)} | ${lead(w.leadShare)} | ${pct(w.ownerShare)} |`);
    const days = data.shares.leadDays ?? [];
    L.push("", days.length
      ? `Частка ведучого в усіх токенах: ${lead(data.shares.leadShare)} (його власні дні входять і в «накладні»; дні з записом ведучого: ${days.join(", ")} — інші дні його токенів не містять, тож частка нижня межа).`
      : "Частка ведучого в усіх токенах: немає даних (жодного запису `lead-day` у журналі: ведучий записує свій день командою `node tools/token-report/index.mjs lead-day <transcript.jsonl> --date YYYY-MM-DD`).", "");
    L.push("Межа тижня — дата скидання: токени PR записано лише за датами UTC, тож увесь день скидання входить у тиждень, що на ньому закінчується (і години після скидання). Факт прогнозу «до кінця тижня» береться на мить скидання.", "");
    if (data.shares.unplaced.tokens) L.push(`Поза відомими тижнями чи без дня: ${num(data.shares.unplaced.tokens / 1e3, 1)} тис. токенів (${data.shares.unplaced.days.join(", ")}).`, "");
  }
  L.push("## Курс «токени за 1 % ліміту»", "");
  if (!data.rate || data.rate.length === 0) L.push("Немає даних: знімків тижневого ліміту (`--limits`) немає — курс не обчислено.", "");
  else {
    L.push("| Скидання | Останній знімок | Використано, % | Токени проєкту, тис. | Тис. токенів за 1 % |", "| --- | --- | ---: | ---: | ---: |");
    for (const r of data.rate) L.push(`| ${r.resetAt} | ${r.date} | ${num(r.usedPct, 1)} | ${num(r.tokens / 1e3, 1)} | ${r.skip ? `не порівнювати (${r.skip})` : r.perPct === null ? "— (0 %)" : num(r.perPct / 1e3, 1)} |`);
    L.push("", "Токени проєкту ÷ використаний % усього ліміту (в ліміт входять і інші проєкти): курс наближений.", "");
  }
  L.push("## Калібрування прогнозів", "");
  if (!data.forecast) L.push("Немає даних: журналу прогнозів (`--forecasts`) не задано.", "");
  else {
    L.push(`З останніх ${FORECAST_WINDOW} розв'язаних у P80 мають потрапити ${P80_OK[0]}–${P80_OK[1]}, у P50 — ${P50_OK[0]}–${P50_OK[1]} (факт не менший за прогноз).`, "", "| Прогноз | Розв'язано | У P80 | У P50 | Висновок |", "| --- | ---: | ---: | ---: | --- |");
    for (const [kind, label] of [["week", "пункти до кінця тижня"], ["pr20", "пункти в наступних 20 PR"]]) {
      const c = data.forecast[kind];
      const v = c.n === 0 ? "немає розв'язаних прогнозів" : c.verdict80 === null ? `менше ${FORECAST_WINDOW}: висновку немає` : `${c.verdict80}; ${c.verdict50}`;
      L.push(`| ${label} | ${c.n} | ${c.n ? c.hit80 : "—"} | ${c.n ? c.hit50 : "—"} | ${v} |`);
    }
    L.push("", "Прогноз дати кінця хвилі не оцінюється, доки хвиля не скінчилась.", "");
    const open = [["week", "до кінця тижня"], ["pr20", "наступні 20 PR"]].flatMap(([k, label]) => data.forecast[k].open.map((o) => `${label}, ${o.date} (${o.reason})`));
    if (open.length) L.push(`Ще без факту: ${open.join("; ")}.`, "");
  }
  L.push("## Коридор після зміни процесу", "");
  if (data.corridor.length === 0) L.push("Немає даних: жодної групи з попередньою версією процесу того ж класу й моделі.", "");
  else {
    L.push(`Перші 10 PR нової версії — ±50 % від ціни SP останніх до ${data.corridor[0].window} PR попередньої версії (\`--window\`), наступні 10 — ±30 %.`, "", "| Клас | Модель | Процес | Базова, тис. токенів/SP | PR у коридорі | Поза коридором |", "| --- | --- | --- | ---: | ---: | ---: |");
    for (const c of data.corridor) L.push(`| ${c.class} | ${c.model} | ${c.prevProcess} → ${c.process} | ${c.reference === null ? "—" : num(c.reference / 1e3, 1)} (PR: ${c.baseN}) | ${c.rows.filter((r) => r.inside).length} з ${c.rows.length} | ${c.outside} |`);
    L.push("");
  }
  L.push("## CUSUM (лише підказка)", "");
  const c = data.cusum;
  if (c.reason) L.push(`Немає даних: ${c.reason}.`, "");
  else if (!c.signal) L.push(`Сигналу немає (${c.n} PR, основа — перші ${CUSUM_BASE}).`, "");
  else L.push(`Підказка: після PR #${c.signal.pr} (${c.signal.at.slice(0, 10)}) відношення факт ÷ P50 зсунулось ${c.signal.direction}. Це привід перевірити незаписану зміну (наприклад, нову версію моделі), а не висновок.`, "");
  if (data.ownerGaps !== undefined) {
    L.push("## Облік сесій власника", "");
    if (data.ownerGaps === null) L.push("Немає даних: дата дашборду невідома.", "");
    else if (data.ownerGaps.length === 0) L.push("Кожен день від 2026-12-11 має запис про сесії власника.", "");
    else L.push(`Немає запису про сесії власника за ${data.ownerGaps.length} дн.: ${data.ownerGaps.join(", ")}. Закрити: \`owner-day\` (\`tools/token-report/README.md\`, «Сесії власника»).`, "");
  }
  return L;
}
