// Створено: 2026-12-18
// Мікрореліз dev-analytics, рядок A9 (АН-9; docs/plans/release-dev-analytics.md): the accounting that must not live in the
// lead's memory — the daily weekly-limit snapshot from the owner's `owner-limit` issue (command `limit-snapshot`) and
// the blind forecast that `batch` writes to docs/metrics/forecast-journal.jsonl itself. Numbers only: nothing from an
// issue body but the percent leaves this module. README.md, «АН-9». Pure functions plus two small runners; Node 22.
import fs from "node:fs";
import { journalErrors, limitErrors } from "./journal.mjs";
import { parsePlan, remaining } from "./dashboard.mjs";
import { leadView, parseRecords, processVersion } from "./records.mjs";

const DAY = 86_400_000;
const HISTORY_DAYS = 20; // working days of history the pace is taken from
const WINDOW_DAYS = 5; // the pace window: rolling sums of 5 working days
const PR_WINDOW = 20; // «pr20»: the next 20 PRs
const TOKEN_KEYS = ["input", "cacheWrite", "cacheRead", "output"];
const MARKER = /<!-- owner-limit (\d+(?:\.\d+)?) -->/u;

const day = (iso) => String(iso).slice(0, 10);
const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
/** Monday to Friday (UTC). */
export const isWorkday = (date) => ![0, 6].includes(new Date(`${date}T00:00:00Z`).getUTCDay());
const workdaysBetween = (from, to) => {
  let n = 0;
  for (let d = from; d <= to; d = addDays(d, 1)) if (isWorkday(d)) n++;
  return n;
};
/** `n` working days after `date` (n ≥ 0; 0 = the date itself). */
function addWorkdays(date, n) {
  let d = date;
  for (let left = n; left > 0; ) {
    d = addDays(d, 1);
    if (isWorkday(d)) left--;
  }
  return d;
}
/** The `p`-th quantile (0…1, lower rank) of numbers. */
const quantile = (xs, p) => [...xs].sort((a, b) => a - b)[Math.max(0, Math.min(xs.length - 1, Math.floor(p * (xs.length - 1) + 1e-9)))];

// ---------- the weekly-limit snapshot ----------

/**
 * The readings of `owner-limit` issues: [{ n, at, pct }] of the issues the repository owner wrote (a label or the
 * marker in the body; the label can be lost on GitHub's mobile site, #1298). Another account's issue is never a reading.
 */
export function limitReadings(issues, owner) {
  const by = new Map();
  for (const i of issues ?? []) {
    if (!i || i.pull_request || i.user?.login !== owner) continue;
    const pct = Number(MARKER.exec(i.body ?? "")?.[1]);
    if (pct > 0 && pct <= 100 && Number.isFinite(Date.parse(i.created_at))) by.set(i.number, { n: i.number, at: new Date(Date.parse(i.created_at)).toISOString().replace(/\.\d+Z$/, "Z"), pct });
  }
  return [...by.values()].sort((a, b) => a.at.localeCompare(b.at));
}

/** The next reset after `at`: the previous snapshot's `resetAt`, advanced by whole weeks. */
export function nextReset(prevResetAt, at) {
  let t = Date.parse(prevResetAt);
  while (t < Date.parse(at)) t += 7 * DAY;
  return new Date(t).toISOString().replace(/\.\d+Z$/, "Z");
}

/** Tokens of the project in the limit week: PR days, lead days and owner sessions from `weekStart` to `date` (UTC dates). */
export function weekTokens(records, weekStart, date) {
  const sum = (t) => TOKEN_KEYS.reduce((a, k) => a + (Number.isFinite(t?.[k]) ? t[k] : 0), 0);
  const inWeek = (d) => d >= weekStart && d <= date;
  let total = 0;
  for (const r of records) {
    if (r.kind === "pr") for (const d of r.days ?? []) if (inWeek(d.date)) total += sum(d);
    if ((r.kind === "lead-day" || r.kind === "owner-session") && inWeek(r.date)) for (const t of r.tokens ?? []) total += sum(t);
  }
  return total;
}

/**
 * The snapshot line of `date` (limit-snapshots.jsonl, schema 1) from the newest reading of that UTC day, or why there is
 * none. `prev`: the last snapshot (its reset gives the next one); `reset`: an ISO time for the very first line.
 * @returns {{ record: object|null, reason?: string }}
 */
export function limitSnapshot({ readings, date, prev, reset, records }) {
  const mine = readings.filter((r) => day(r.at) === date);
  if (!mine.length) return { record: null, reason: `no owner-limit reading on ${date}` };
  const last = mine.at(-1);
  const resetAt = prev ? nextReset(prev.resetAt, last.at) : reset;
  if (!resetAt) return { record: null, reason: "the first snapshot needs --reset <ISO time of the next weekly reset>" };
  const weekStart = day(new Date(Date.parse(resetAt) - 7 * DAY).toISOString());
  const record = { schema: 1, date, at: last.at, weeklyUsedPct: last.pct, resetAt, projectTokens: weekTokens(records, weekStart, date), otherTokens: null, note: `з issue owner-limit #${last.n}` };
  const errs = limitErrors(record);
  return errs.length ? { record: null, reason: errs.join("; ") } : { record };
}

/** `limit-snapshot`: reads the owner's readings with `io.gh`, appends one line to --jsonl; returns the exit code. */
export function runLimitSnapshot(opts, io, { readFile, exists, UsageError }) {
  if (!opts.jsonl) throw new UsageError("limit-snapshot needs --jsonl <docs/metrics/limit-snapshots.jsonl> [--tokens <token-report.jsonl>] [--date YYYY-MM-DD] [--reset <ISO>]");
  const date = opts.date ?? (io.now ? io.now() : new Date()).toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new UsageError("--date: YYYY-MM-DD");
  const old = exists(opts.jsonl) ? readFile(opts.jsonl) : "";
  const errs = journalErrors("limits", old, opts.jsonl);
  if (errs.length) throw new UsageError(errs.join("\n"));
  const lines = old.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  if (lines.some((l) => l.date === date)) {
    io.stderr(`skipped ${date}: already in ${opts.jsonl}`);
    return 0;
  }
  const json = (args) => JSON.parse(io.gh(args));
  const owner = json(["api", "repos/{owner}/{repo}"]).owner?.login;
  const since = `${addDays(date, -1)}T00:00:00Z`;
  const issues = [
    ...json(["api", "repos/{owner}/{repo}/issues?labels=owner-limit&state=all&sort=created&direction=desc&per_page=100"]),
    ...json(["api", `repos/{owner}/{repo}/issues?creator=${owner}&state=all&since=${since}&per_page=100`]),
  ];
  const tokens = opts.tokens && exists(opts.tokens) ? leadView(parseRecords(readFile(opts.tokens), opts.tokens)) : [];
  const { record, reason } = limitSnapshot({ readings: limitReadings(issues, owner), date, prev: lines.at(-1), reset: opts.reset, records: tokens });
  if (!record) {
    io.stderr(`no snapshot: ${reason}`);
    return 1;
  }
  io.stdout(JSON.stringify(record));
  if (!opts["dry-run"]) (io.writeFile ?? ((p, t) => fs.writeFileSync(p, t, "utf8")))(opts.jsonl, `${old}${old && !old.endsWith("\n") ? "\n" : ""}${JSON.stringify(record)}\n`);
  return 0;
}

// ---------- the blind forecast ----------

/** The end date of the limit week that contains `date`: the date of the latest snapshot's reset, moved by whole weeks. */
export function weekEndOf(limits, date) {
  const last = [...(limits ?? [])].sort((a, b) => a.date.localeCompare(b.date)).at(-1);
  if (!last) return null;
  let end = day(last.resetAt);
  while (end < date) end = addDays(end, 7);
  return end;
}

/** Working-day series of `value(record)` summed by the date of the record, the last HISTORY_DAYS working days before `date`. */
function dailySeries(recs, date, value) {
  const by = new Map();
  for (const r of recs) by.set(day(r.at), (by.get(day(r.at)) ?? 0) + value(r));
  const days = [];
  for (let d = addDays(date, -1); days.length < HISTORY_DAYS && d >= addDays(date, -90); d = addDays(d, -1)) if (isWorkday(d)) days.unshift(d);
  return days.map((d) => by.get(d) ?? 0);
}
/** Rolling WINDOW_DAYS-day sums ÷ WINDOW_DAYS: the per-day paces seen in the history (P50 = median, cautious = 20th percentile). */
const paces = (series) => (series.length < WINDOW_DAYS ? [] : series.slice(WINDOW_DAYS - 1).map((_, i) => series.slice(i, i + WINDOW_DAYS).reduce((a, b) => a + b, 0) / WINDOW_DAYS));

const itemsOf = (r) => (Array.isArray(r.items) ? new Set(r.items).size : 0);
const spOf = (r) => (Number.isFinite(r.sp?.sp) ? r.sp.sp : 0);

/**
 * The daily blind forecast (forecast-journal.jsonl, schema 1) of `date`, from the PR records merged before that day only:
 * `pr20` (items in the next 20 PRs), `week` (items to `weekEnd`), `wave` (the date the open SP of the wave plan end).
 * P80 is the cautious value: the 20th percentile of the paces seen in the last 20 working days.
 * @returns {{ record: object|null, warnings: string[] }}
 */
export function buildForecast({ date, at, records, events, planText, planName, weekEnd }) {
  const warnings = [];
  const cut = `${date}T00:00:00`;
  const prs = (records ?? []).filter((r) => r.kind === "pr" && typeof r.at === "string" && r.at < cut).sort((a, b) => a.at.localeCompare(b.at) || a.pr - b.pr);
  const none = (why) => ({ record: null, warnings: [...warnings, `no forecast for ${date}: ${why}`] });
  if (!prs.length) return none("no PR records before that day");
  if (!weekEnd || weekEnd < date) return none("the end of the limit week is unknown (no weekly-limit snapshot; give --week-end)");
  if (!planText) return none("no wave plan (--plan, --plans)");
  // pr20: sums of 20 consecutive PRs; fewer PRs: the mean scaled to 20
  const counts = prs.map(itemsOf);
  const windows = counts.length >= PR_WINDOW ? counts.slice(PR_WINDOW - 1).map((_, i) => counts.slice(i, i + PR_WINDOW).reduce((a, b) => a + b, 0)) : [(counts.reduce((a, b) => a + b, 0) / counts.length) * PR_WINDOW];
  const pr50 = Math.round(quantile(windows, 0.5));
  const pr20 = { p50: pr50, p80: Math.min(pr50, Math.floor(quantile(windows, 0.2))) };
  // week: pace of items per working day × working days left (today included) until weekEnd
  const itemPaces = paces(dailySeries(prs, date, itemsOf));
  if (!itemPaces.length) return none("fewer than 5 working days of history");
  const left = workdaysBetween(date, weekEnd);
  const week50 = Math.round(quantile(itemPaces, 0.5) * left);
  const week = { p50: week50, p80: Math.min(week50, Math.floor(quantile(itemPaces, 0.2) * left)) };
  // wave: open SP of the plan ÷ SP per working day
  const open = remaining(parsePlan(planText, planName), prs, null).sp;
  const spPaces = paces(dailySeries(prs, date, spOf));
  const positive = spPaces.filter((p) => p > 0);
  if (open > 0 && !positive.length) return none("no SP merged in the last 20 working days: the wave date cannot be told");
  const dateAt = (pace) => (open <= 0 ? date : addWorkdays(date, Math.ceil(open / pace)));
  const wave50 = dateAt(quantile(spPaces, 0.5) || Math.min(...positive));
  const wave80 = dateAt(Math.max(quantile(spPaces, 0.2), Math.min(...positive, Infinity)));
  const wave = { p50: wave50, p80: wave80 < wave50 ? wave50 : wave80 };
  // baseline: the naive pace of the last 5 working days
  const last5 = (value) => dailySeries(prs, date, value).slice(-WINDOW_DAYS).reduce((a, b) => a + b, 0) / WINDOW_DAYS;
  const pace5d = Math.round(last5(itemsOf) * 100) / 100;
  const sp5 = last5(spOf);
  const baseline = { pace5d, week: Math.round(pace5d * left), wave: open <= 0 ? date : sp5 > 0 ? dateAt(sp5) : null };
  const waveName = planName.replace(/^.*\//, "").replace(/\.md$/, "");
  const record = { schema: 1, date, at, process: processVersion(events, at), wave: waveName, weekEnd, forecast: { pr20, week, wave }, dashboard: { pr20: null, week: null, wave: null }, baseline };
  return { record, warnings };
}

/**
 * `batch` calls it after the records are written: appends the day's forecast to the sibling forecast journal, unless the
 * day has one. Returns nothing; every reason not to write is a warning on stderr (never a silent skip).
 */
export function writeForecast(opts, io, { readFile, exists, events }) {
  const dir = opts.jsonl.replace(/[^/]*$/, "");
  const path = opts.forecasts ?? `${dir}forecast-journal.jsonl`;
  const warn = (m) => io.stderr(`warning: ${m}`);
  if (!exists(path)) return warn(`forecast journal ${path} not found — no forecast written`);
  const now = io.now ? io.now() : new Date();
  const date = opts["forecast-date"] ?? now.toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return warn("--forecast-date: YYYY-MM-DD");
  const old = readFile(path);
  if (old.split("\n").some((l) => l.includes(`"date":"${date}"`))) return io.stderr(`skipped forecast ${date}: already in ${path}`);
  const limitsPath = opts.limits ?? `${dir}limit-snapshots.jsonl`;
  const limits = exists(limitsPath) ? readFile(limitsPath).split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const plansDir = opts.plans ?? ["docs", "plans"].join("/") /* the repository's plan folder (the tools' own list of folders is forbidden: AN-1) */;
  let planName = opts.plan && opts.plan !== "latest" ? opts.plan : null;
  if (!planName && exists(plansDir)) {
    const names = (io.list ?? ((d) => fs.readdirSync(d)))(plansDir).filter((n) => /^(?:poc-)?wave-(\d+)\.md$/.test(n));
    planName = names.sort((a, b) => Number(/(\d+)/.exec(b)[1]) - Number(/(\d+)/.exec(a)[1]) || a.localeCompare(b)).at(0) ?? null;
  }
  const planPath = planName ? (planName.includes("/") ? planName : `${plansDir}/${planName}`) : null;
  const planText = planPath && exists(planPath) ? readFile(planPath) : null;
  const at = `${date}T${now.toISOString().slice(11, 19)}Z`;
  const { record, warnings } = buildForecast({ date, at, records: parseRecords(readFile(opts.jsonl), opts.jsonl), events: events ?? [], planText, planName: planName ?? "", weekEnd: opts["week-end"] ?? weekEndOf(limits, date) });
  for (const w of warnings) warn(w);
  if (!record) return;
  const next = `${old}${old && !old.endsWith("\n") ? "\n" : ""}${JSON.stringify(record)}\n`;
  const errs = journalErrors("forecast", next, path);
  if (errs.length) return warn(`forecast not written: ${errs.join("; ")}`);
  (io.writeFile ?? ((p, t) => fs.writeFileSync(p, t, "utf8")))(path, next);
  io.stderr(`forecast ${date} appended to ${path}`);
}
