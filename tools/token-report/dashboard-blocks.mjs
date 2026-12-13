// Створено: 2026-12-03
// PRC-02, дашборд: блоки «Чекає на вас», «Дефекти», «Техборг» (рішення власника 2026-12-03, «Час власника»,
// «Дефекти», «Техборг»: docs/decisions/log/2026-12-03-owner-defects-debt-waiting.md). Pure functions: the register text,
// the first dates of its questions (git), releases.md, the plan rows, the PR records and the GitHub issues and PR bodies
// are passed in; no clock is read («now» is `asOf`), no network. Missing data is named, never replaced by a zero.
// README.md, «dashboard», блоки власника, дефектів і боргу.
import { planKey } from "./dashboard.mjs";

export const BLOCKING = ["П", "Р", "Т", "В"];
export const SEVERITIES = ["S1", "S2", "S3"];
export const MISSED = ["тестами", "рецензією", "тестами і рецензією"];
export const FIB = new Set([1, 2, 3, 5, 8, 13, 21, 34]);
export const TREND_WEEKS = 4;
const STATUSES = ["відкрите", "відповідь", "за замовчуванням", "зняте"];
const QUESTION_MAX = 120;

const TOKEN_KEYS = ["input", "cacheWrite", "cacheRead", "output"];
const sumTokens = (ts) => (ts ?? []).reduce((a, t) => a + TOKEN_KEYS.reduce((s, k) => s + (t[k] ?? 0), 0), 0);
const cellsOf = (line) => line.replace(/^\||\|\s*$/g, "").split(/(?<!\\)\|/).map((c) => c.trim());
const isDivider = (cells) => cells.every((c) => /^:?-+:?$/.test(c));
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;
const utcDate = (iso) => {
  const t = typeof iso === "string" && ISO.test(iso) ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : null;
};
const addDays = (date, n) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
const pct = (x) => `${(x * 100).toFixed(1).replace(".", ",")} %`;
const thousands = (x) => (x / 1e3).toFixed(1).replace(".", ",");
const refs = (ns) => ns.map((n) => `#${n}`).join(", ");

/** Whole days between the UTC dates of two instants (an offset is converted to UTC first); null when either is unknown. */
export function utcDays(fromIso, toIso) {
  const a = utcDate(fromIso);
  const b = utcDate(toIso);
  return a && b ? Math.round((Date.parse(b) - Date.parse(a)) / 864e5) : null;
}

/** The earliest of the given ISO times, or null. */
export function earliest(times) {
  const ok = times.filter((t) => typeof t === "string" && ISO.test(t) && Number.isFinite(Date.parse(t)));
  return ok.length ? ok.reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a)) : null;
}

/** The latest of the given ISO times, or null. */
export function latest(times) {
  const ok = times.filter((t) => typeof t === "string" && ISO.test(t) && Number.isFinite(Date.parse(t)));
  return ok.length ? ok.reduce((a, b) => (Date.parse(b) > Date.parse(a) ? b : a)) : null;
}

/**
 * Rows of the owner-question register (docs/plans/owner-questions-later.md): the table whose header starts «| Q | Тип |».
 * `open` — the status starts with «відкрите» exactly; `unknownStatus` — none of the four statuses of the register format.
 */
export function parseRegister(text) {
  const rows = [];
  let cols = null;
  for (const line of text.split("\n")) {
    if (!line.startsWith("|")) {
      cols = null;
      continue;
    }
    const cells = cellsOf(line);
    if (cells[0] === "Q" && cells[1] === "Тип") {
      cols = Object.fromEntries(["Реліз", "Питання", "Потрібна до", "Статус"].map((h) => [h, cells.indexOf(h)]));
      continue;
    }
    if (!cols || isDivider(cells) || !/^Q-\d{3}$/.test(cells[0])) continue;
    const status = cells[cols["Статус"]] ?? "";
    const known = STATUSES.find((s) => status === s || status.startsWith(`${s} `) || status.startsWith(`${s};`) || status.startsWith(`${s}(`) || status.startsWith(`${s}:`)) ?? null;
    const needed = cells[cols["Потрібна до"]] ?? "";
    const cut = needed.indexOf(" (раніше");
    rows.push({
      q: cells[0],
      type: cells[1],
      release: cells[cols["Реліз"]] ?? "",
      question: cells[cols["Питання"]] ?? "",
      neededBy: cut >= 0 ? needed.slice(0, cut) : needed,
      status: known ?? status,
      open: known === "відкрите",
      unknownStatus: known === null,
    });
  }
  return rows;
}

/** Release keys in plan order: the «Ключ» column of the table in docs/plans/releases.md; [] when there is none. */
export function releaseOrder(text) {
  const keys = [];
  let col = -1;
  for (const line of text.split("\n")) {
    if (!line.startsWith("|")) {
      col = -1;
      continue;
    }
    const cells = cellsOf(line);
    if (cells.includes("Ключ")) {
      col = cells.indexOf("Ключ");
      continue;
    }
    if (col < 0 || isDivider(cells)) continue;
    if (/^[a-z0-9-]+$/.test(cells[col] ?? "")) keys.push(cells[col]);
  }
  return keys;
}

const releaseIndex = (cell, releases) => {
  const idx = (cell.match(/[a-z0-9-]+/g) ?? []).map((k) => releases.indexOf(k)).filter((i) => i >= 0);
  return idx.length ? Math.min(...idx) : releases.length;
};

/**
 * «Чекає на вас». `register`: parseRegister rows or null; `since`: Map Q → ISO time of the question's first appearance;
 * `shallow`: true when git history is cut (a shallow clone), so the days are a lower bound;
 * `releases`: keys in order or null; `planRows`: parsePlan rows (with `text`) or null; `records`: PR records.
 * Items: open rows of types П, Р, Т, В, most blocking first — П (blocks the release plan), then the earliest release of
 * the row, then Р (start) before Т (close) before В (publishing), then more days waiting, then Q.
 * Runway: open plan rows not naming «питання власнику» or an open blocking Q, in SP, against the pace — SP of the PR
 * records of the 7 UTC dates ending on asOf's date; `lessThanWeek` null when the pace is unknown.
 */
export function waitingOnOwner({ register, since, shallow = null, releases, asOf, planRows, records }) {
  if (!register) return { register: false, asOf };
  const order = releases ?? [];
  const blocking = register.filter((r) => r.open && BLOCKING.includes(r.type));
  const items = blocking
    .map((r) => {
      const at = since?.get(r.q) ?? null;
      return { q: r.q, type: r.type, release: r.release, neededBy: r.neededBy, question: r.question, since: at, days: utcDays(at, asOf), rel: releaseIndex(r.release, order) };
    })
    .sort((a, b) => (a.type === "П" ? 0 : 1) - (b.type === "П" ? 0 : 1) || a.rel - b.rel || BLOCKING.indexOf(a.type) - BLOCKING.indexOf(b.type) || (b.days ?? -1) - (a.days ?? -1) || a.q.localeCompare(b.q))
    .map(({ rel, ...x }) => x);
  const out = {
    register: true,
    asOf,
    shallow,
    releasesKnown: Boolean(releases && releases.length),
    items,
    nonBlocking: register.filter((r) => r.open && !BLOCKING.includes(r.type)).length,
    unknownStatus: register.filter((r) => r.unknownStatus).map((r) => r.q),
    runway: null,
  };
  if (planRows) {
    const openQ = new Set(blocking.map((r) => r.q));
    const done = new Set((records ?? []).filter((r) => r.kind === "pr").map((r) => planKey(r.plan)).filter(Boolean));
    const open = planRows.filter((p) => !done.has(p.key));
    const needsOwner = (p) => /питання власнику/iu.test(p.text ?? "") || (p.text?.match(/Q-\d{3}/g) ?? []).some((q) => openQ.has(q));
    const free = open.filter((p) => !needsOwner(p));
    const end = utcDate(asOf);
    const start = end ? addDays(end, -6) : null;
    const pacePrs = end ? (records ?? []).filter((r) => r.kind === "pr" && r.sp && utcDate(r.at) && utcDate(r.at) >= start && utcDate(r.at) <= end).sort((a, b) => a.pr - b.pr) : [];
    const pace = pacePrs.length ? pacePrs.reduce((a, r) => a + r.sp.sp, 0) : null;
    const freeSp = free.reduce((a, p) => a + (p.sp ?? 0), 0);
    out.runway = { ownerRows: open.filter(needsOwner).map((p) => p.key), freeSp, noSp: free.filter((p) => p.sp === null).map((p) => p.key), pace, pacePrs: pacePrs.map((r) => r.pr), start, end, lessThanWeek: pace === null ? null : freeSp < pace };
  }
  return out;
}

const shorten = (s) => {
  if ([...s].length <= QUESTION_MAX) return s;
  const cut = [...s].slice(0, QUESTION_MAX).join("").replace(/\\$/, "");
  return `${cut}…`;
};

/** The Markdown of «Чекає на вас». */
export function renderWaiting(w) {
  const L = ["## Чекає на вас", ""];
  if (!w.register) return [...L, "Немає даних: реєстр питань власнику не прочитано (`--register`, за замовчуванням `docs/plans/owner-questions-later.md`).", ""];
  L.push(`Джерело — реєстр питань власнику: рядки зі статусом «відкрите» типів П, Р, Т, В; від найбільш блокуючого (П, далі раніший реліз, далі Р → Т → В, далі довше чекає). Днів — від першої появи питання в реєстрі (git) до ${utcDate(w.asOf) ?? "— (немає дати звіту)"}.`, "");
  if (w.shallow) L.push("Історія git неповна (shallow clone): дні — щонайменше стільки; точніше — після `git fetch --unshallow`.", "");
  if (!w.releasesKnown) L.push("Немає даних: порядок релізів (`--releases`, `docs/plans/releases.md`) не прочитано — рядки впорядковано лише за типом і днями.", "");
  if (w.items.length === 0) L.push("Відкритих питань, що блокують, немає.", "");
  else {
    L.push("| Q | Тип | Реліз | Блокує (потрібна до) | Днів | Питання |", "| --- | --- | --- | --- | ---: | --- |");
    for (const x of w.items) L.push(`| ${x.q} | ${x.type} | ${x.release} | ${x.neededBy} | ${x.days === null ? "немає даних" : x.days} | ${shorten(x.question)} |`);
    L.push("");
  }
  L.push(`Відкритих типу У (нічого не блокують): ${w.nonBlocking}.`, "");
  if (w.unknownStatus.length) L.push(`Статус не розпізнано: ${w.unknownStatus.join(", ")} — не враховано.`, "");
  const r = w.runway;
  if (!r) L.push("План (`--plan`) не задано: запас роботи без власника не обчислено.", "");
  else {
    const extra = [r.ownerRows.length ? `рядки з питаннями власнику: ${r.ownerRows.join(", ")}` : "", r.noSp.length ? `без числа SP, не пораховано: ${r.noSp.join(", ")}` : ""].filter(Boolean).join("; ");
    if (r.pace === null) L.push(`Роботи без власника: ${r.freeSp} SP; темп за 7 днів: немає даних (немає записів PR із SP за ${r.start ?? "—"}…${r.end ?? "—"}) — запас не оцінено.`);
    else if (r.lessThanWeek) L.push(`**Роботи без власника менше ніж на тиждень:** ${r.freeSp} SP у відкритих рядках плану без питань власнику; темп за 7 днів до ${r.end} — ${r.pace} SP.`);
    else L.push(`Роботи без власника: ${r.freeSp} SP; темп за 7 днів — ${r.pace} SP: вистачає щонайменше на тиждень.`);
    if (extra) L.push(`(${extra}.)`);
    L.push("");
  }
  return L;
}

/** Issues from the pages of `gh api --paginate --slurp …/issues` (or a flat list), without pull requests. */
export function issueList(pages) {
  const flat = (Array.isArray(pages) ? pages : []).flat();
  if (!flat.every((i) => i && typeof i.number === "number")) throw new Error("not an issue list");
  return flat.filter((i) => !i.pull_request);
}

const hasLabel = (issue, name) => (issue.labels ?? []).some((l) => (typeof l === "string" ? l : l?.name) === name);

/** Body line patterns of the issue forms (.github/ISSUE_TEMPLATE/), shared with the tests. */
export const FIELD_RES = {
  severity: /^Серйозність: (S[123])[ \t]*$/gm,
  release: /^Реліз: ([a-z0-9-]+)[ \t]*$/gm,
  missed: /^Пропущено: (тестами і рецензією|тестами|рецензією)[ \t]*$/gm,
  source: /^PR-джерело: #(\d+)[ \t]*$/gm,
  sp: /^SP: (\d{1,2})(?=[ \t]|$)/gm,
};

/** One value of a body line «<field>: <value>»: the value, null when absent, "conflict" when two lines differ. */
export const fieldOf = (body, re) => {
  const vals = [...new Set([...String(body ?? "").matchAll(re)].map((m) => m[1]))];
  return vals.length === 0 ? null : vals.length === 1 ? vals[0] : "conflict";
};

/**
 * Issue numbers a PR body closes by a GitHub closing keyword (close/fix/resolve forms, then «#N» or the full name of
 * this repository «minakovval/Willowsum#N», case as GitHub does; other repositories' refs are not counted).
 */
export function closedIssues(body) {
  return [...String(body ?? "").matchAll(/(?<![\w/])(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+(?:minakovval\/Willowsum)?#(\d+)\b/gi)].map((m) => Number(m[1]));
}

/**
 * «Дефекти». `issues`: issueList or null (not read); `labelExists`: false when the repository has no `bug` label (no
 * source: «немає даних», not «no defects»); `pulls`: [{number, body}] or null; `releases`: keys or null.
 * Severity — the body line «Серйозність: S1|S2|S3»; origin — «Реліз: <key>» and «Пропущено: тестами|рецензією|тестами і
 * рецензією». Share of tokens: tokens of PR records whose PR closes a `bug` issue ÷ all tokens of the journal.
 */
export function defects({ issues, pulls, records, releases, asOf, labelExists = true }) {
  if (!issues) return { read: false };
  if (!labelExists) return { read: true, noLabel: true };
  const bugs = issues
    .filter((i) => hasLabel(i, "bug"))
    .map((i) => ({
      number: i.number,
      title: i.title ?? "",
      open: i.state === "open",
      createdAt: i.created_at ?? null,
      days: utcDays(i.created_at, asOf),
      severity: fieldOf(i.body, FIELD_RES.severity),
      release: fieldOf(i.body, FIELD_RES.release),
      missed: fieldOf(i.body, FIELD_RES.missed),
      // D1 (review 57): the PR whose merge let the defect through; «PR-джерело: #N» next to «Пропущено:».
      source: ((v) => (/^\d+$/.test(v ?? "") ? Number(v) : v))(fieldOf(i.body, FIELD_RES.source)),
    }))
    .sort((a, b) => a.number - b.number);
  const openBugs = bugs.filter((b) => b.open);
  const rank = (s) => (s === "conflict" ? 3 : s === null ? 4 : SEVERITIES.indexOf(s));
  const open = { S1: 0, S2: 0, S3: 0, none: 0, conflict: 0 };
  for (const b of openBugs) open[b.severity === null ? "none" : b.severity] += 1;
  const openList = [...openBugs].sort((a, b) => rank(a.severity) - rank(b.severity) || (a.createdAt ?? "").localeCompare(b.createdAt ?? "") || a.number - b.number);
  const known = releases ?? [];
  const relLabel = (k) => (known.length && !known.includes(k) ? `${k} (немає в releases.md)` : k);
  const withRelease = bugs.filter((b) => b.release && b.release !== "conflict");
  const relKeys = [...new Set(withRelease.map((b) => b.release))].sort((a, b) => releaseIndex(a, known) - releaseIndex(b, known) || a.localeCompare(b));
  const byRelease = relKeys.map((k) => [relLabel(k), withRelease.filter((b) => b.release === k).map((b) => b.number)]);
  const byMissed = MISSED.map((m) => [m, bugs.filter((b) => b.missed === m).map((b) => b.number)]).filter(([, ns]) => ns.length);
  let share;
  if (bugs.length === 0) share = { share: null, reason: "issues `bug` немає — PR дефектів немає" };
  else if (!pulls) share = { share: null, reason: "тіла PR не прочитано" };
  else {
    const bugSet = new Set(bugs.map((b) => b.number));
    const prs = new Set(pulls.filter((p) => closedIssues(p.body).some((n) => bugSet.has(n))).map((p) => p.number));
    const recs = records ?? [];
    const total = recs.reduce((a, r) => a + sumTokens(r.tokens), 0);
    const hit = recs.filter((r) => r.kind === "pr" && prs.has(r.pr));
    const tokens = hit.reduce((a, r) => a + sumTokens(r.tokens), 0);
    share = total > 0 ? { share: tokens / total, tokens, total, prs: hit.map((r) => r.pr).sort((a, b) => a - b) } : { share: null, reason: "у журналі немає токенів" };
  }
  return {
    read: true,
    bugs,
    open,
    closed: bugs.length - openBugs.length,
    openList,
    byRelease,
    noRelease: bugs.filter((b) => !b.release || b.release === "conflict").map((b) => b.number),
    byMissed,
    noMissed: bugs.filter((b) => !b.missed || b.missed === "conflict").map((b) => b.number),
    bySource: [...new Set(bugs.filter((b) => typeof b.source === "number").map((b) => b.source))]
      .sort((a, b) => a - b)
      .map((pr) => [pr, bugs.filter((b) => b.source === pr).map((b) => b.number)]),
    noSource: bugs.filter((b) => typeof b.source !== "number").map((b) => b.number),
    share,
  };
}

const SEV_LABEL = { conflict: "суперечлива", null: "без серйозності" };

/** The Markdown of «Дефекти». */
export function renderDefects(d) {
  const L = ["## Дефекти", ""];
  if (!d.read) return [...L, "Немає даних: issues GitHub не прочитано (`--github`).", ""];
  if (d.noLabel) return [...L, "Немає даних: мітки `bug` у репозиторії немає — дефекти не обліковано.", ""];
  if (d.bugs.length === 0) return [...L, "Issues з міткою `bug` немає.", ""];
  const o = d.open;
  L.push(`Відкритих: ${d.openList.length} — S1: ${o.S1}, S2: ${o.S2}, S3: ${o.S3}, без серйозності: ${o.none}, суперечлива: ${o.conflict}; закритих: ${d.closed}.`, "");
  L.push("Серйозність — рядок тіла «Серйозність: S1|S2|S3»; походження — «Реліз: <ключ>» і «Пропущено: тестами|рецензією|тестами і рецензією», PR, що пропустив дефект, — «PR-джерело: #N».", "");
  if (d.openList.length) {
    L.push("| Серйозність | Issue | Днів відкрито | Назва |", "| --- | --- | ---: | --- |");
    for (const b of d.openList) L.push(`| ${SEV_LABEL[b.severity] ?? b.severity} | #${b.number} | ${b.days === null ? "немає даних" : b.days} | ${b.title.replace(/\|/g, "\\|")} |`);
    L.push("");
  }
  const s = d.share;
  L.push(s.share === null ? `Частка дефектів у токенах: немає даних (${s.reason}).` : `Частка дефектів у токенах: ${pct(s.share)} (${thousands(s.tokens)} з ${thousands(s.total)} тис.; PR: ${s.prs.length ? refs(s.prs) : "жоден PR із записом не закриває issue `bug`"}).`, "");
  L.push(`Походження за релізом: ${d.byRelease.length ? d.byRelease.map(([k, ns]) => `${k} — ${ns.length} (${refs(ns)})`).join("; ") : "—"}.`);
  if (d.noRelease.length) L.push(`Реліз не вказано (немає даних): ${refs(d.noRelease)}.`);
  L.push(`Пропущено: ${d.byMissed.length ? d.byMissed.map(([k, ns]) => `${k} — ${ns.length} (${refs(ns)})`).join("; ") : "—"}.`);
  if (d.noMissed.length) L.push(`«Пропущено» не вказано (немає даних): ${refs(d.noMissed)}.`);
  for (const [pr, ns] of d.bySource) L.push(`PR-джерело: #${pr} — ${refs(ns)}.`);
  if (d.noSource.length) L.push(`«PR-джерело» не вказано (немає даних): ${refs(d.noSource)}.`);
  L.push("");
  return L;
}

/**
 * «Техборг». `issues`: issueList or null; `labelExists`: false when the repository has no `tech-debt` label (named,
 * not shown as zero debt). Volume — SP of the open `tech-debt` issues from the body line «SP: N» (N a
 * Fibonacci number 1…34); an issue without one SP is named. Trend — open issues and SP at the end of each UTC date
 * asOf − 21, − 14, − 7 days and at asOf, by `created_at` / `closed_at` (SP as written now).
 */
export function techDebt({ issues, asOf, labelExists = true }) {
  if (!issues) return { read: false };
  if (!labelExists) return { read: true, noLabel: true };
  const items = issues
    .filter((i) => hasLabel(i, "tech-debt"))
    .map((i) => {
      const v = fieldOf(i.body, FIELD_RES.sp);
      const sp = v !== null && v !== "conflict" && FIB.has(Number(v)) ? Number(v) : null;
      return { number: i.number, open: i.state === "open", sp, createdAt: i.created_at ?? null, closedAt: i.closed_at ?? null };
    })
    .sort((a, b) => a.number - b.number);
  const open = items.filter((x) => x.open);
  const end = utcDate(asOf);
  let trend = null;
  if (end) {
    trend = [];
    for (let k = TREND_WEEKS - 1; k >= 0; k--) {
      const date = addDays(end, -7 * k);
      const t = k === 0 ? Date.parse(asOf) : Date.parse(`${date}T23:59:59.999Z`);
      const at = items.filter((x) => x.createdAt && Date.parse(x.createdAt) <= t && (!x.closedAt || Date.parse(x.closedAt) > t));
      trend.push({ date, count: at.length, sp: at.reduce((a, x) => a + (x.sp ?? 0), 0) });
    }
  }
  return { read: true, items, openCount: open.length, openSp: open.reduce((a, x) => a + (x.sp ?? 0), 0), noSp: open.filter((x) => x.sp === null).map((x) => x.number), trend };
}

/** The Markdown of «Техборг». */
export function renderTechDebt(t) {
  const L = ["## Техборг", ""];
  if (!t.read) return [...L, "Немає даних: issues GitHub не прочитано (`--github`).", ""];
  if (t.noLabel) return [...L, "Немає даних: мітки `tech-debt` у репозиторії немає — борг не обліковано.", ""];
  if (t.items.length === 0) return [...L, "Issues з міткою `tech-debt` немає.", ""];
  L.push(`Відкрито: ${t.openCount} issues, ${t.openSp} SP${t.noSp.length ? ` (без SP: ${refs(t.noSp)})` : ""}.`, "", "SP — рядок тіла «SP: N» (число Фібоначчі); issue без нього в обсяг не входить.", "");
  if (!t.trend) L.push("Динаміка: немає даних (немає дати звіту).", "");
  else {
    L.push("| На кінець дня (UTC) | Відкрито issues | SP |", "| --- | ---: | ---: |");
    for (const p of t.trend) L.push(`| ${p.date} | ${p.count} | ${p.sp} |`);
    const d = t.trend[t.trend.length - 1].sp - t.trend[t.trend.length - 2].sp;
    L.push("", `Зміна за тиждень: ${d > 0 ? "+" : ""}${d} SP. Минулі точки — за датами відкриття й закриття issues і їхнім SP зараз.`, "");
  }
  return L;
}
