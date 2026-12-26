// Створено: 2026-12-18
// Мікрореліз dev-analytics, рядок A7 (АН-8; docs/plans/release-dev-analytics.md): the daily completeness check of the
// journal and the repository state. Pure functions (`checkCompleteness`, `renderReport`, `journalLine`, `rulesGrowth`,
// `mergedFromLog`) and a thin CLI (`main`). Reads only: the journal, git history, the register, prices and the rule
// files. No clock (the run day is an argument) and no GitHub call: a merged PR is a squash commit whose subject ends
// with «(#N)» (so the workflow needs `contents: read` only). A rule acts from the merge day of its PR (Q-080): an
// older gap is not a violation. The thresholds come only from the one thresholds file (АН-12, A10:
// `tools/progress-dashboard/thresholds.json`, read by the dashboard too); `completeness.config.json` keeps the rule start
// PRs and the lists. README.md, «Щоденна перевірка повноти».
// Zero dependencies, Node 22.
import { groupOf } from "../pr-rules/lib/directions.mjs";
import { costOf, leadView, modelFamily, parseRecords } from "./records.mjs";

/** The rules of АН-8; each is a key of `config.rules` with the PR whose merge day starts it (Q-080). */
export const RULE_IDS = ["author-record", "lead-day", "owner-session", "register-header", "price-age", "rules-volume", "process-share", "review-model", "rule-start"];

/** The thresholds file the check and the dashboard share (АН-12). */
export const THRESHOLDS_PATH = "tools/progress-dashboard/thresholds.json";

/**
 * The thresholds of the daily check from the one thresholds file: `completeness.*` and `resources.processSharePctMax`
 * (the same limit the dashboard shows). A missing or non-positive value is an error: no threshold has a default in code.
 */
export function completenessThresholds(raw) {
  const t = typeof raw === "string" ? JSON.parse(raw) : raw;
  const c = t?.completeness;
  const pctMax = t?.resources?.processSharePctMax;
  for (const [name, v] of [...["lagDays", "priceMaxAgeDays", "rulesLimit", "shareWindowDays"].map((k) => [`completeness.${k}`, c?.[k]]), ["resources.processSharePctMax", pctMax]]) {
    if (!(typeof v === "number" && v > 0)) throw new Error(`thresholds: ${name} must be a positive number`);
  }
  return { lagDays: c.lagDays, priceMaxAgeDays: c.priceMaxAgeDays, rulesLimit: c.rulesLimit, shareWindowDays: c.shareWindowDays, processShareMax: pctMax / PERCENT };
}

const PERCENT = 100; // the unit of `processSharePctMax`, not a threshold
const DAY = 86400000;
const dayOf = (epochSec) => new Date(epochSec * 1000).toISOString().slice(0, 10);
const toMs = (day) => Date.parse(`${day}T00:00:00Z`);
const addDays = (day, n) => new Date(toMs(day) + n * DAY).toISOString().slice(0, 10);
const daysBetween = (from, to) => Math.round((toMs(to) - toMs(from)) / DAY);
const range = (from, to) => (from > to ? [] : Array.from({ length: daysBetween(from, to) + 1 }, (_, i) => addDays(from, i)));
const pct = (x) => `${(Math.round(x * 1000) / 10).toString().replace(".", ",")} %`;
const total = (t) => (t.input ?? 0) + (t.cacheWrite ?? 0) + (t.cacheRead ?? 0) + (t.output ?? 0);

/** The merged PRs of `git log --format='%ct%x09%s'`: `{ number, epoch, title }`; a commit without «(#N)» at the end is no merged PR. */
export function mergedFromLog(text) {
  const out = [];
  for (const line of text.split("\n")) {
    const tab = line.indexOf("\t");
    if (tab < 0) continue;
    const title = line.slice(tab + 1).trim();
    const m = /\(#(\d{1,7})\)$/.exec(title);
    if (m) out.push({ number: Number(m[1]), epoch: Number(line.slice(0, tab)), title });
  }
  return out;
}

/** The header «Відкритих: N» and the number of rows whose last cell starts with «відкрит»; null when there is no header. */
function registerCounts(text) {
  const header = /Відкритих:\s*(\d+)/.exec(text);
  const open = text.split("\n").filter((l) => /^\|\s*Q-\d+\s*\|/.test(l) && /^відкрит/i.test(l.replace(/\|\s*$/, "").split("|").pop().trim())).length;
  return { header: header ? Number(header[1]) : null, open };
}

/** Process-group and micro-release shares of the cost of the PRs merged in `days`; PRs without a record are not in it. */
function shares({ config, records, merged, prices, days }) {
  const micro = new RegExp(config.microReleaseTitle);
  const byPr = new Map(records.filter((r) => r.kind === "pr").map((r) => [r.pr, r]));
  const acc = { all: 0, process: 0, micro: 0, microProcess: 0 };
  for (const m of merged) {
    if (!days.has(dayOf(m.epoch))) continue;
    const r = byPr.get(m.number);
    if (!r) continue;
    const cost = (r.tokens ?? []).reduce((s, t) => s + (costOf(t, prices) ?? 0), 0);
    const lines = r.dirLines ?? (r.dir ? { [r.dir]: 1 } : {});
    const sum = Object.values(lines).reduce((a, b) => a + b, 0);
    const proc = sum ? Object.entries(lines).filter(([d]) => groupOf(d) === config.processGroup).reduce((s, [, n]) => s + n, 0) / sum : 0;
    acc.all += cost;
    if (micro.test(m.title)) {
      acc.micro += cost;
      acc.microProcess += cost * proc;
    } else acc.process += cost * proc;
  }
  const counted = acc.all - acc.micro;
  return { counted, micro: acc.micro, share: counted > 0 ? acc.process / counted : null, microShare: acc.all > 0 ? acc.micro / acc.all : null };
}

/**
 * The state of the journal and the repository against АН-8. `today` is the run day (UTC); `merged` from `mergedFromLog`;
 * `records` are the journal records after corrections; `prices` is prices.json; `rulesChars` the counted rule volume.
 * A day or PR is checked once it is `lagDays` old (the daily accounting PR of a day merges a day later).
 * Returns `{ violations: [{ check, subject, message }], rows: [string] }`.
 */
export function checkCompleteness({ today, config, records, merged, registerText, prices, rulesChars }) {
  const violations = [];
  const rows = [];
  const add = (check, subject, message) => violations.push({ check, subject, message });
  const last = addDays(today, -config.lagDays);
  const mergeDay = new Map(merged.map((m) => [m.number, dayOf(m.epoch)]));
  const start = {};
  for (const id of RULE_IDS) {
    const pr = config.rules?.[id]?.pr;
    start[id] = Number.isInteger(pr) && mergeDay.has(pr) ? mergeDay.get(pr) : null;
  }
  const on = (id, day) => start[id] !== null && day >= start[id];
  const exempt = (title) => (config.exemptTitles ?? []).some((p) => new RegExp(p).test(title));
  const byPr = new Map(records.filter((r) => r.kind === "pr").map((r) => [r.pr, r]));

  for (const m of merged) {
    const day = dayOf(m.epoch);
    if (!on("author-record", day) || day > last || exempt(m.title)) continue;
    const r = byPr.get(m.number);
    if (!r) add("author-record", `#${m.number}`, `PR #${m.number} (злито ${day}) не має запису pr у журналі`);
    else if (!(r.tokens ?? []).some((t) => t.role === "a" && total(t) > 0)) add("author-record", `#${m.number}`, `запис PR #${m.number} без токенів автора (роль a)`);
  }
  // owner, 2026-12-26: `review-pr` runs on Sonnet; only the security review (role s) and confirmations may be Opus
  for (const m of merged) {
    if (!on("review-model", dayOf(m.epoch))) continue;
    if ((byPr.get(m.number)?.tokens ?? []).some((t) => t.role === "r" && modelFamily(t.model) === "opus" && total(t) > 0)) add("review-model", `#${m.number}`, `PR #${m.number}: рецензія review-pr на Opus, а має бути Sonnet`);
  }
  for (const [kind, id] of [["lead-day", "lead-day"], ["owner-session", "owner-session"]]) {
    if (start[id] === null) continue;
    // the leading of threads (`thread-lead`) is the day's lead record since there is no lead session
    const have = new Set((kind === "lead-day" ? leadView(records) : records).filter((r) => r.kind === kind).map((r) => r.date));
    const skip = new Set(config.exemptDays?.[kind] ?? []);
    for (const day of range(start[id], last)) if (!have.has(day) && !skip.has(day)) add(id, `${kind} ${day}`, `немає запису ${kind} за ${day}`);
  }
  if (on("register-header", today)) {
    const { header, open } = registerCounts(registerText);
    rows.push(`Реєстр питань: у заголовку ${header ?? "—"}, відкритих рядків ${open}`);
    if (header !== open) add("register-header", "owner-questions-later.md", `заголовок реєстру: ${header ?? "немає числа"} відкритих, рядків зі статусом «відкрите» — ${open}`);
  }
  if (on("price-age", today)) {
    const at = prices.checked ?? prices.version;
    const age = daysBetween(at, today);
    rows.push(`Ціни моделей: ${at}, ${age} дн. (межа ${config.priceMaxAgeDays})`);
    if (!(age <= config.priceMaxAgeDays)) add("price-age", "prices.json", `ціни моделей від ${at}: ${age} дн. > ${config.priceMaxAgeDays}`);
  }
  if (on("rules-volume", today)) {
    rows.push(`Обсяг правил: ${rulesChars} (межа ${config.rulesLimit})`);
    if (rulesChars > config.rulesLimit) add("rules-volume", "rules", `обсяг правил ${rulesChars} знаків > межі ${config.rulesLimit}`);
  }
  if (on("process-share", today)) {
    const days = new Set(range(addDays(today, -config.shareWindowDays), addDays(today, -1)));
    const s = shares({ config, records, merged: merged.filter((m) => on("process-share", dayOf(m.epoch))), prices, days });
    rows.push(`Частка групи «${config.processGroup}» без PR мікрорелізів: ${s.share === null ? "немає даних" : pct(s.share)} (межа ${pct(config.processShareMax)}, за ${config.shareWindowDays} дн.)`);
    rows.push(`Частка PR мікрорелізів dev-analytics і dev-dashboard (окремо, не обмежується): ${s.microShare === null ? "немає даних" : pct(s.microShare)}`);
    if (s.share !== null && s.share > config.processShareMax) add("process-share", config.processGroup, `частка «${config.processGroup}» ${pct(s.share)} > ${pct(config.processShareMax)}`);
  }
  for (const id of RULE_IDS) {
    if (start[id] === null) add("rule-start", id, `правило ${id}: немає дати початку дії (PR ${config.rules?.[id]?.pr ?? "не названо"} не злито в main)`);
  }
  return { violations, rows };
}

/** The journal line of the run day: the number of violations and their count per check (Д4, Q-077). */
export function journalLine(date, { violations }) {
  const byCheck = {};
  for (const v of violations) byCheck[v.check] = (byCheck[v.check] ?? 0) + 1;
  return { schema: 1, kind: "main-check", date, violations: violations.length, byCheck };
}

/** The text of the alert issue comment: counts, every violation, the informational rows. No record text. */
export function renderReport({ violations, rows }, today) {
  const L = [`Щоденна перевірка повноти (АН-8), ${today}: порушень ${violations.length}.`, ""];
  for (const v of violations) L.push(`- \`${v.check}\` ${v.subject}: ${v.message}`);
  if (violations.length) L.push("");
  L.push(...rows.map((r) => `- ${r}`));
  return `${L.join("\n")}\n`;
}

/** The PR check of Б5 (Q-089): a PR may not grow the rule volume while the volume is over the limit. */
export function rulesGrowth({ baseChars, headChars, limit }) {
  const ok = !(headChars > limit && headChars > baseChars);
  return { ok, message: ok ? `Обсяг правил: ${baseChars} → ${headChars} (межа ${limit})` : `PR збільшує обсяг правил (${baseChars} → ${headChars}), а він понад межею ${limit}: спершу скоротіть правила (process-limits.md)` };
}

/** The counted volume of the rule files (characters); `read(path)` returns the text or null. */
export const rulesVolume = (cfg, read) => cfg.rulesFiles.reduce((s, f) => s + [...(read(f) ?? "")].length, 0);

const flag = (args, name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

/**
 * CLI. `completeness [--today D] [--config F] [--thresholds F] [--report F] [--journal-out F]` — the daily check; always exit 0 when it
 * ran (violations go to GITHUB_OUTPUT `violations=N`). `completeness rules-growth --base <ref>` — the PR check, exit 1
 * on growth over the limit. `io`: { stdout, stderr, git(args), readFile(path)|null, writeFile, appendFile, output(line) }.
 */
export function main(args, io) {
  const configPath = flag(args, "--config") ?? "tools/token-report/completeness.config.json";
  const thresholdsPath = flag(args, "--thresholds") ?? THRESHOLDS_PATH;
  const volume = rulesVolume;
  if (args[0] === "rules-growth") {
    const base = flag(args, "--base");
    if (!base) return (io.stderr("Usage: completeness rules-growth --base <ref>"), 2);
    // The limit and the counted files come from the BASE config, so a PR cannot raise its own limit or drop a file
    // from the list (security-review #1934). The head config is used only while the base has none (the PR adding it).
    // An unresolvable base throws here (red step), so the head-config fallback below never applies to a missing ref.
    io.git(["rev-parse", "--verify", "--quiet", `${base}^{commit}`]);
    const cfg = JSON.parse(io.git(["show", `${base}:${configPath}`]) || io.readFile(configPath));
    // The same for the limit in the thresholds file: the base's, while the base has no `completeness` section (the PR adding it).
    const baseThresholds = io.git(["show", `${base}:${thresholdsPath}`]);
    const { rulesLimit } = completenessThresholds(baseThresholds.includes('"completeness"') ? baseThresholds : io.readFile(thresholdsPath));
    const r = rulesGrowth({ baseChars: volume(cfg, (f) => io.git(["show", `${base}:${f}`])), headChars: volume(cfg, io.readFile), limit: rulesLimit });
    (r.ok ? io.stdout : io.stderr)(r.message);
    return r.ok ? 0 : 1;
  }
  const config = { ...JSON.parse(io.readFile(configPath)), ...completenessThresholds(io.readFile(thresholdsPath)) };
  const today = flag(args, "--today") ?? new Date().toISOString().slice(0, 10);
  const records = parseRecords(io.readFile("docs/metrics/token-report.jsonl") ?? "");
  const result = checkCompleteness({
    today,
    config,
    records,
    merged: mergedFromLog(io.git(["log", "--format=%ct%x09%s"])),
    registerText: io.readFile("docs/plans/owner-questions-later.md") ?? "",
    prices: JSON.parse(io.readFile("tools/token-report/prices.json")),
    rulesChars: volume(config, io.readFile),
  });
  const report = renderReport(result, today);
  io.stdout(report);
  if (flag(args, "--report")) io.writeFile(flag(args, "--report"), report);
  if (flag(args, "--journal-out")) io.writeFile(flag(args, "--journal-out"), `${JSON.stringify(journalLine(today, result))}\n`);
  io.output?.(`violations=${result.violations.length}`);
  return 0;
}
