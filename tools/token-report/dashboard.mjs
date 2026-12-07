// Створено: 2026-12-03
// PRC-02, дашборд «В» а) (owner, 2026-12-03, docs/decisions/log/2026-12-03-owner-sp-standard-and-tracking.md, §3
// «Похідні метрики»): the rolling price of one SP by class × author model, the remaining scope in SP and in items,
// and the calibration of the estimate against the actual diff. Pure functions over the schema-2 records; the Markdown
// is the output format of the report path (as `view`). Missing data is named in the output, never replaced by a default.
// Not here: token shares, tokens per 1 % of the limit, P50/P80 calibration, CUSUM (dashboard-b.mjs, row 33). README.md, «dashboard».
import { PLAN_FILE_NAME } from "../pr-rules/lib/sp-line.mjs";
import { costOf, modelFamily, spOfLines } from "./records.mjs";

export const MIN_WINDOW = 20;
export const MAX_WINDOW = 40;
export const DEFAULT_WINDOW = 30;
export const NO_CLASS = "без класу";

const TOKEN_KEYS = ["input", "cacheWrite", "cacheRead", "output"];
const sumTokens = (ts) => ts.reduce((a, t) => a + TOKEN_KEYS.reduce((s, k) => s + (t[k] ?? 0), 0), 0);
const day = (r) => r.at.slice(0, 10);
const num = (x, d = 1) => x.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d }).replace(/,/g, " ").replace(".", ",");

/** The plan rows of a `poc-wave-N.md` / `wave-N.md` text: [{ key: «poc-wave-3.md №32», class, sp, text }]; `sp` null when the cell is not a number; `text` — the row's cells. */
export function parsePlan(text, file) {
  const name = file.split("/").pop();
  const rows = [];
  let cols = null;
  for (const line of text.split("\n")) {
    if (!line.startsWith("|")) {
      cols = null;
      continue;
    }
    const cells = line.replace(/^\||\|\s*$/g, "").split(/(?<!\\)\|/).map((c) => c.trim());
    if (cells[0] === "#" && cells.includes("Клас") && cells.includes("SP")) {
      cols = { cls: cells.indexOf("Клас"), sp: cells.indexOf("SP") };
      continue;
    }
    if (!cols || /^:?-+:?$/.test(cells[0])) continue;
    const sp = /^\d{1,2}$/.test(cells[cols.sp] ?? "") ? Number(cells[cols.sp]) : null;
    rows.push({ key: `${name} №${cells[0]}`, class: cells[cols.cls] || null, sp, text: cells.join(" | ") });
  }
  return rows;
}

/** The plan-row key of a record's «Рядок плану»: «docs/plans/poc-wave-3.md №32 (…)» → «poc-wave-3.md №32»; null otherwise. */
export function planKey(plan) {
  const m = /^(?:docs\/plans\/)?(\S+?\.md) (№[0-9A-Za-zА-Яа-яІіЇїЄєҐґ]+)(?=\s|$|[,.;:)])/.exec(plan ?? "");
  return m && PLAN_FILE_NAME.test(m[1]) ? `${m[1]} ${m[2]}` : null;
}

/**
 * The plan file with the highest wave number among the names of both forms (`wave-4.md` beats `poc-wave-3.md`); null
 * when none. On the same N `wave-N.md` wins over `poc-wave-N.md`, whatever the directory order (#1060).
 */
export function latestPlanName(names) {
  let best = null;
  let bestN = -1;
  for (const name of names) {
    const m = PLAN_FILE_NAME.exec(name);
    if (!m) continue;
    const n = Number(m[1]);
    if (n > bestN || (n === bestN && !name.startsWith("poc-"))) [best, bestN] = [name, n];
  }
  return best;
}

/** Days left out of the SP-price statistics by events.json `exclude`: a Set of YYYY-MM-DD. */
export function excludedDays(events) {
  const out = new Set();
  for (const e of events ?? []) {
    const ex = e.exclude;
    if (ex === true) out.add(String(e.at).slice(0, 10));
    else if (ex && typeof ex === "object" && /^\d{4}-\d{2}-\d{2}$/.test(ex.from) && /^\d{4}-\d{2}-\d{2}$/.test(ex.to)) {
      for (let t = Date.parse(ex.from); t <= Date.parse(ex.to); t += 864e5) out.add(new Date(t).toISOString().slice(0, 10));
    }
  }
  return out;
}

/**
 * Author roles of a record's tokens: `a` — the ledger letter records.mjs writes (r, s, f, c for review, security, fix,
 * confirm; README.md, «Записи») — and `author`, the `--run` role name. Checking only `author` left every journal PR
 * «no author tokens» and the SP price empty (owner, 2026-12-04).
 */
const AUTHOR_ROLES = new Set(["a", "author"]);

/** The author model family of a PR record: the family with most tokens in an author role (an old row with an exact id counts under its family, #1028); null without author tokens. */
export function authorModel(r) {
  const by = new Map();
  for (const t of r.tokens.filter((x) => AUTHOR_ROLES.has(x.role))) by.set(modelFamily(t.model), (by.get(modelFamily(t.model)) ?? 0) + sumTokens([t]));
  const best = [...by].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
  return best ? best[0] : null;
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/**
 * Price of one SP. Groups: class × author model × process version (a process change is not an anomaly: before and
 * after are counted apart, events rule 4). Per group: `n`, the rolling price (tokens ÷ SP over the last `window` PRs,
 * only from MIN_WINDOW PRs), the series of rolling values and the daily points (tokens of the PRs of a day ÷ their SP).
 * `skipped`: PRs left out, each with the reason.
 */
export function spPrice(records, { classOf, window = DEFAULT_WINDOW, excluded = new Set(), prices }) {
  if (!Number.isInteger(window) || window < MIN_WINDOW || window > MAX_WINDOW) throw new RangeError(`window: ${MIN_WINDOW}…${MAX_WINDOW} PRs`);
  const skipped = [];
  const groups = new Map();
  const prs = records.filter((r) => r.kind === "pr").sort((a, b) => (a.at ?? "").localeCompare(b.at ?? "") || a.pr - b.pr);
  for (const r of prs) {
    if (!r.sp) skipped.push({ pr: r.pr, reason: "no SP in the PR body" });
    else if (!r.at) skipped.push({ pr: r.pr, reason: "no time" });
    else if (excluded.has(day(r))) skipped.push({ pr: r.pr, reason: `day ${day(r)} excluded by events.json` });
    else if (!authorModel(r)) skipped.push({ pr: r.pr, reason: "no author tokens" });
    else {
      const cls = classOf(r) ?? NO_CLASS;
      const key = `${cls}\u0000${authorModel(r)}\u0000${r.process}`;
      if (!groups.has(key)) groups.set(key, { class: cls, model: authorModel(r), process: r.process, prs: [] });
      groups.get(key).prs.push({ pr: r.pr, day: day(r), sp: r.sp.sp, tokens: sumTokens(r.tokens), usd: r.tokens.map((t) => costOf(t, prices)) });
    }
  }
  const price = (xs) => {
    const sp = xs.reduce((a, x) => a + x.sp, 0);
    const usd = xs.flatMap((x) => x.usd);
    return { tokensPerSp: xs.reduce((a, x) => a + x.tokens, 0) / sp, usdPerSp: usd.some((u) => u === null) ? null : usd.reduce((a, u) => a + u, 0) / sp };
  };
  const out = [...groups.values()].sort((a, b) => a.class.localeCompare(b.class) || a.model.localeCompare(b.model) || a.process.localeCompare(b.process));
  for (const g of out) {
    g.n = g.prs.length;
    g.series = [];
    for (let i = MIN_WINDOW - 1; i < g.n; i++) g.series.push({ day: g.prs[i].day, ...price(g.prs.slice(Math.max(0, i + 1 - window), i + 1)) });
    g.rolling = g.series.length ? g.series[g.series.length - 1] : null;
    const days = [...new Set(g.prs.map((p) => p.day))];
    g.points = days.map((d) => {
      const xs = g.prs.filter((p) => p.day === d);
      const roll = g.series.filter((s) => s.day <= d).pop() ?? null;
      return { day: d, prs: xs.length, ...price(xs), rolling: roll ? roll.tokensPerSp : null };
    });
  }
  return { groups: out, skipped };
}

/**
 * Remaining scope. SP: the plan rows without a PR record (`plan` of a record = the row key), summed by the plan's SP
 * column; a row whose SP is not a number is listed, not counted. Items: PoC total − covered of the last history point.
 */
export function remaining(planRows, records, history) {
  const done = new Set(records.filter((r) => r.kind === "pr").map((r) => planKey(r.plan)).filter(Boolean));
  const open = planRows.filter((p) => !done.has(p.key));
  const out = {
    rows: planRows.length,
    open: open.length,
    sp: open.reduce((a, p) => a + (p.sp ?? 0), 0),
    noSp: open.filter((p) => p.sp === null).map((p) => p.key),
    items: null,
    itemsAt: null,
  };
  const last = history?.points?.[history.points.length - 1];
  if (last) {
    out.items = last[5] - last[4];
    out.itemsAt = last[1];
  }
  return out;
}

/**
 * Estimate against fact per PR with an SP line: actual = test + src + doc lines (no generated), ratio = actual ÷ P50,
 * `inside` = P10 ≤ actual ≤ P90. Per class: n, PRs inside, the median ratio — the estimator's correction factor
 * (multiply the P50 of that class by it), and the median SP drift (SP of the actual lines − SP written).
 */
export function calibration(records, { classOf }) {
  const rows = [];
  const skipped = [];
  for (const r of records.filter((x) => x.kind === "pr")) {
    if (!r.sp) skipped.push({ pr: r.pr, reason: "no SP in the PR body" });
    else if (!r.diff) skipped.push({ pr: r.pr, reason: "no diff (the PR files were not read)" });
    else {
      const actual = r.diff.test + r.diff.src + r.diff.doc;
      rows.push({ pr: r.pr, at: r.at ?? null, class: classOf(r) ?? NO_CLASS, sp: r.sp.sp, p10: r.sp.p10, p50: r.sp.p50, p90: r.sp.p90, actual, ratio: actual / r.sp.p50, spActual: spOfLines(actual), inside: actual >= r.sp.p10 && actual <= r.sp.p90 });
    }
  }
  const classes = [...new Set(rows.map((x) => x.class))].sort().map((c) => {
    const xs = rows.filter((x) => x.class === c);
    return { class: c, n: xs.length, inside: xs.filter((x) => x.inside).length, correction: median(xs.map((x) => x.ratio)), spDrift: median(xs.map((x) => Math.log2(x.spActual / x.sp))) };
  });
  return { rows, classes, skipped };
}

/**
 * PRs left out of a statistic: one line of counts per reason (most first), then the full list in a closed
 * `<details>` — the page renders exactly these marker lines as a collapsed block (owner, 2026-12-04: dozens of
 * «#N (no SP in the PR body)» drowned the block). No lines when nothing is left out.
 */
export function skippedLines(label, skipped, what) {
  if (!skipped.length) return [];
  const by = new Map();
  for (const s of skipped) by.set(s.reason, (by.get(s.reason) ?? 0) + 1);
  const counts = [...by].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([r, n]) => `${r}: ${n}`).join(", ");
  return [
    `${label}: ${skipped.length} PR — ${counts}.`,
    "",
    `<details><summary>Усі ${skipped.length} PR ${what}</summary>`,
    "",
    `${skipped.map((s) => `#${s.pr} (${s.reason})`).join("; ")}.`,
    "",
    "</details>",
    "",
  ];
}

/** The Markdown report. `data`: { price, remaining, calibration, window, pricesVersion, excludedCount }. */
export function renderDashboard(data) {
  const { price, remaining: rem, calibration: cal } = data;
  const L = [`# Дашборд «В» а): ціна SP, залишок, калібрування`, "", `Ціни моделей: версія ${data.pricesVersion}. Вікно ціни: ${data.window} PR (від ${MIN_WINDOW}).`, ""];
  L.push("## Ціна SP, ковзна", "");
  if (price.groups.length === 0) L.push("Немає PR із SP і токенами автора: ціну SP не обчислено.", "");
  else {
    L.push("| Клас | Модель автора | Процес | PR | Ковзна, тис. токенів/SP | ≈ USD/SP | Примітка |", "| --- | --- | --- | ---: | ---: | ---: | --- |");
    for (const g of price.groups) {
      const r = g.rolling;
      L.push(`| ${g.class} | ${g.model} | ${g.process} | ${g.n} | ${r ? num(r.tokensPerSp / 1e3) : "—"} | ${r && r.usdPerSp !== null ? num(r.usdPerSp, 2) : "—"} | ${r ? "" : `${g.n} < ${MIN_WINDOW} PR: ковзну не обчислено, лише точки`} |`);
    }
    L.push("", "### Денні значення (точки)", "", "| Клас | Модель автора | Процес | День | PR | тис. токенів/SP | Ковзна на день |", "| --- | --- | --- | --- | ---: | ---: | ---: |");
    for (const g of price.groups) for (const p of g.points) L.push(`| ${g.class} | ${g.model} | ${g.process} | ${p.day} | ${p.prs} | ${num(p.tokensPerSp / 1e3)} | ${p.rolling === null ? "—" : num(p.rolling / 1e3)} |`);
    L.push("");
  }
  if (data.excludedCount) L.push(`Виключено днями з \`events.json\`: ${data.excludedCount} PR.`, "");
  L.push(...skippedLines("Не в ціні", price.skipped, "поза ціною"));
  L.push("## Залишок", "");
  if (!rem) L.push("План не задано (`--plan`): залишок у SP не обчислено.", "");
  else {
    L.push(`- У SP: ${rem.sp} (відкритих рядків плану ${rem.open} з ${rem.rows}; рядок закрито, коли є запис PR з цим «Рядок плану»).`);
    if (rem.noSp.length) L.push(`- Рядки без числа SP, не пораховані: ${rem.noSp.join(", ")}.`);
    L.push(rem.items === null ? "- У пунктах: історію (`--history`) не задано чи вона порожня — не обчислено." : `- У пунктах PoC: ${rem.items} (за останньою точкою історії ${rem.itemsAt}).`, "");
  }
  L.push("## Калібрування оцінки проти факту", "");
  if (cal.rows.length === 0) L.push("Немає PR із SP і diff.", "");
  else {
    L.push("Факт — рядки test + src + doc без згенерованих; поправка — медіана факт ÷ P50 класу (помножити P50 на неї).", "", "| Клас | PR | У P10–P90 | Поправка | Зсув SP, log₂ |", "| --- | ---: | ---: | ---: | ---: |");
    for (const c of cal.classes) L.push(`| ${c.class} | ${c.n} | ${c.inside} | ×${num(c.correction, 2)} | ${num(c.spDrift, 1)} |`);
    L.push("", "| PR | Клас | SP | P10 / P50 / P90 | Факт | Факт ÷ P50 | SP за фактом |", "| ---: | --- | ---: | --- | ---: | ---: | ---: |");
    for (const x of cal.rows) L.push(`| #${x.pr} | ${x.class} | ${x.sp} | ${x.p10} / ${x.p50} / ${x.p90} | ${x.actual} | ×${num(x.ratio, 2)} | ${x.spActual} |`);
    L.push("");
  }
  L.push(...skippedLines("Не в калібруванні", cal.skipped, "поза калібруванням"));
  return L;
}
