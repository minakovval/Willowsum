// Створено: 2026-12-03
// PRC-02, дашборд: блоки «Чекає на вас», «Дефекти», «Техборг» (рішення власника 2026-12-03,
// docs/decisions/log/2026-12-03-owner-defects-debt-waiting.md). Synthetic fixtures only; no clock, no network.
// Run: node --test 'tools/token-report/**/*.test.mjs'
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  closedIssues,
  defects,
  issueList,
  parseRegister,
  releaseOrder,
  renderDefects,
  renderTechDebt,
  renderWaiting,
  techDebt,
  utcDays,
  waitingOnOwner,
} from "../dashboard-blocks.mjs";
import { parsePlan } from "../dashboard.mjs";
import { main } from "../lib.mjs";

const REG_HEAD = ["| Q | Тип | Реліз | Вимоги | Питання | Варіанти (рекомендація) | Потрібна до | Статус |", "|---|---|---|---|---|---|---|---|"];
const qrow = (q, type, rel, question, needed, status) => `| ${q} | ${type} | ${rel} | X-01 | ${question} | а) так | ${needed} | ${status} |`;
const REGISTER = [
  "# Реєстр питань власнику",
  "",
  "| Тип | Блокує | Потрібна до | Якщо відповіді немає |",
  "|---|---|---|---|",
  "| **П** планування | Межі | Затвердження | План |",
  "",
  ...REG_HEAD,
  qrow("Q-001", "П", "vault", "Сейф лишається?", "затвердження плану релізів", "відповідь (2026-12-03): а)"),
  qrow("Q-010", "В", "cloud", "Юрист?", "тега release-cloud (раніше «Коли поставити»: Планування MVP)", "відкрите"),
  qrow("Q-011", "Р", "cloud", "Резервні копії?", "старту cloud", "відкрите; частково вирішено"),
  qrow("Q-012", "Р", "accounts", "Овердрафт?", "старту accounts", "відкрите"),
  qrow("Q-013", "У", "budget", "Порада?", "старту budget", "відкрите"),
  qrow("Q-014", "П", "import → cloud", "Чеки email?", "затвердження плану релізів", "відкрите"),
  qrow("Q-015", "Т", "accounts", "Еталон?", "закриття accounts", "відкрите"),
  qrow("Q-016", "Р", "accounts", "Людина без входу?", "старту accounts", "відкрите"),
  qrow("Q-017", "Р", "budget", "Зняте питання?", "старту budget", "зняте (2026-12-01)"),
  qrow("Q-018", "Р", "budget", "Дивний статус?", "старту budget", "Відкрите"),
].join("\n");
const RELEASES = [
  "## Релізи",
  "",
  "| № | Ключ | Реліз | Що входить |",
  "| --- | --- | --- | --- |",
  "| 1 | poc | PoC | x |",
  "| 2 | accounts | Рахунки | x |",
  "| 3 | import | Імпорт | x |",
  "| 6 | budget | Бюджет | x |",
  "| 8 | cloud | Хмара | x |",
  "| 20 | vault | Сейф | x |",
  "| — | — | До розбору | x |",
].join("\n");
const ASOF = "2026-12-10T12:00:00Z";
const T = (n) => ({ input: n, cacheWrite: 0, cacheRead: 0, output: 0 });
const rec = (n, at, o = {}) => ({ schema: 2, kind: "pr", pr: n, at, work: "робота", process: "1", plan: null, sp: null, diff: null, items: [], tokens: [{ role: "author", model: "m", ...T(100) }], days: [], ...o });
const sp = (n) => ({ sp: n, p10: 1, p50: 2, p90: 3 });
const PLAN = [
  "| # | PR | Що входить | Пункти | Клас | P10/P50/P90 | SP | Моделі | Ч |",
  "| ---: | --- | --- | --- | --- | --- | ---: | --- | :---: |",
  "| 1 | A-01: x | звичайний рядок | A-01 AC1 (1) | UI/потік | 1/2/3 | 3 | S | — |",
  "| 2 | A-02: x | Після B0 (питання власнику, п. 1) | A-02 AC1 (1) | UI/потік | 1/2/3 | 5 | S | — |",
  "| 3 | A-03: x | чекає Q-012 | A-03 AC1 (1) | UI/потік | 1/2/3 | 8 | S | — |",
  "| 4 | A-04: x | закритий рядок | A-04 AC1 (1) | UI/потік | 1/2/3 | 2 | S | — |",
  "| 5 | A-05: x | рядок без числа | A-05 AC1 (1) | UI/потік | 1/2/3 | ? | S | — |",
  "| 6 | A-06: x | згадує відповідь Q-001 | A-06 AC1 (1) | UI/потік | 1/2/3 | 1 | S | — |",
].join("\n");
const planRows = parsePlan(PLAN, "docs/plans/poc-wave-9.md");

const issue = (number, labels, o = {}) => ({ number, title: `Issue ${number}`, state: "open", labels: labels.map((name) => ({ name })), body: "", created_at: "2026-12-01T10:00:00Z", closed_at: null, updated_at: "2026-12-01T10:00:00Z", ...o });

describe("PRC-02 дашборд, «Чекає на вас»: реєстр питань власнику", () => {
  const reg = parseRegister(REGISTER);
  it("reads Q, type, release, «Потрібна до» and status from the register table, not from the type legend", () => {
    assert.equal(reg.length, 10);
    const q = reg.find((r) => r.q === "Q-010");
    assert.deepEqual([q.type, q.release, q.neededBy, q.status, q.open], ["В", "cloud", "тега release-cloud", "відкрите", true]);
  });
  it("a row is open only when its status starts with «відкрите» exactly (lower case); answered and withdrawn rows are not", () => {
    assert.deepEqual(reg.filter((r) => r.open).map((r) => r.q), ["Q-010", "Q-011", "Q-012", "Q-013", "Q-014", "Q-015", "Q-016"]);
    assert.deepEqual(reg.filter((r) => r.unknownStatus).map((r) => r.q), ["Q-018"]);
  });
  it("release order comes from the «Ключ» column of releases.md, in row order", () => {
    assert.deepEqual(releaseOrder(RELEASES), ["poc", "accounts", "import", "budget", "cloud", "vault"]);
    assert.deepEqual(releaseOrder("no table"), []);
  });
});

describe("PRC-02 дашборд, «Чекає на вас»: що блокує і скільки днів", () => {
  const register = parseRegister(REGISTER);
  const since = new Map([["Q-010", "2026-11-16T09:00:00Z"], ["Q-011", "2026-11-16T09:00:00Z"], ["Q-012", "2026-12-03T09:00:00Z"], ["Q-014", "2026-12-03T09:00:00Z"], ["Q-015", "2026-12-03T09:00:00Z"], ["Q-016", "2026-11-20T09:00:00Z"]]);
  const releases = releaseOrder(RELEASES);
  const w = waitingOnOwner({ register, since, releases, asOf: ASOF, planRows: null, records: [] });
  it("lists only open rows of types П, Р, Т, В; type У blocks nothing and is counted apart", () => {
    assert.deepEqual(w.items.map((x) => x.q).sort(), ["Q-010", "Q-011", "Q-012", "Q-014", "Q-015", "Q-016"]);
    assert.equal(w.nonBlocking, 1);
  });
  it("most blocking first: П, then by release order, then Р before Т before В, then more days waiting", () => {
    assert.deepEqual(w.items.map((x) => x.q), ["Q-014", "Q-016", "Q-012", "Q-015", "Q-011", "Q-010"]);
  });
  it("«what blocks» is the «Потрібна до» cell without the old «(раніше …)» note", () => {
    assert.equal(w.items.find((x) => x.q === "Q-010").neededBy, "тега release-cloud");
  });
  it("days waiting are counted from the first appearance of the question to asOf", () => {
    assert.equal(w.items.find((x) => x.q === "Q-010").days, 24);
    assert.equal(w.items.find((x) => x.q === "Q-012").days, 7);
  });
  it("an open row with no known first date has days null and the report says «немає даних», never 0", () => {
    const x = waitingOnOwner({ register, since: new Map(), releases, asOf: ASOF, planRows: null, records: [] });
    assert.ok(x.items.every((i) => i.days === null));
    const text = renderWaiting(x).join("\n");
    assert.match(text, /\| Q-014 \| П \| import → cloud \| затвердження плану релізів \| немає даних \|/);
  });
  it("a row with a status other than the four known ones is named, not guessed open or closed", () => {
    assert.match(renderWaiting(w).join("\n"), /Статус не розпізнано: Q-018/);
  });
  it("without releases.md the order within П/the rest is by type and days, and the report names it", () => {
    const x = waitingOnOwner({ register, since, releases: null, asOf: ASOF, planRows: null, records: [] });
    assert.deepEqual(x.items.map((i) => i.q), ["Q-014", "Q-011", "Q-016", "Q-012", "Q-015", "Q-010"]);
    assert.match(renderWaiting(x).join("\n"), /порядок релізів .* не прочитано/);
  });
  it("without the register the block says «немає даних»", () => {
    const text = renderWaiting(waitingOnOwner({ register: null, since: new Map(), releases, asOf: ASOF, planRows: null, records: [] })).join("\n");
    assert.match(text, /## Чекає на вас\n\nНемає даних: реєстр питань власнику не прочитано/);
  });
  it("the table shows the type, release, what blocks, days and the question", () => {
    const text = renderWaiting(w).join("\n");
    assert.match(text, /\| Q \| Тип \| Реліз \| Блокує \(потрібна до\) \| Днів \| Питання \|/);
    assert.match(text, /\| Q-010 \| В \| cloud \| тега release-cloud \| 24 \| Юрист\? \|/);
    assert.match(text, /Відкритих типу У \(нічого не блокують\): 1\./);
  });
});

describe("PRC-02 дашборд: дати в днях за UTC", () => {
  it("one second across UTC midnight is one day", () => {
    assert.equal(utcDays("2026-12-02T23:59:59Z", "2026-12-03T00:00:01Z"), 1);
  });
  it("a time with an offset is placed on its UTC date (01:30+02:00 on 3 Dec is 2 Dec UTC)", () => {
    assert.equal(utcDays("2026-12-03T01:30:00+02:00", "2026-12-03T10:00:00Z"), 1);
  });
  it("the same UTC date is 0 days; an unparsable or missing time is null", () => {
    assert.equal(utcDays("2026-12-03T00:00:00Z", "2026-12-03T23:59:59Z"), 0);
    assert.equal(utcDays("wave-2", ASOF), null);
    assert.equal(utcDays(null, ASOF), null);
    assert.equal(utcDays("2026-12-03T00:00:00Z", null), null);
  });
});

describe("PRC-02 дашборд, «Чекає на вас»: запас роботи без власника", () => {
  const register = parseRegister(REGISTER);
  const releases = releaseOrder(RELEASES);
  const run = (records) => waitingOnOwner({ register, since: new Map(), releases, asOf: ASOF, planRows, records });
  const closed = rec(40, "2026-11-01T10:00:00Z", { plan: "poc-wave-9.md №4", sp: sp(2) });
  it("open plan rows that name «питання власнику» or an open blocking Q are not work without the owner", () => {
    const r = run([closed]).runway;
    assert.deepEqual(r.ownerRows, ["poc-wave-9.md №2", "poc-wave-9.md №3"]);
    assert.equal(r.freeSp, 4);
    assert.deepEqual(r.noSp, ["poc-wave-9.md №5"]);
  });
  it("pace is the SP of PR records of the 7 UTC dates ending on asOf's date", () => {
    const r = run([closed, rec(41, "2026-12-04T00:00:00Z", { sp: sp(3) }), rec(42, "2026-12-03T23:59:59Z", { sp: sp(13) }), rec(43, "2026-12-10T11:00:00Z", { sp: sp(2) })]).runway;
    assert.equal(r.pace, 5);
    assert.deepEqual(r.pacePrs, [41, 43]);
  });
  it("less than one week of work without the owner gets its own line", () => {
    const x = run([closed, rec(41, "2026-12-05T10:00:00Z", { sp: sp(8) })]);
    assert.equal(x.runway.lessThanWeek, true);
    assert.match(renderWaiting(x).join("\n"), /\*\*Роботи без власника менше ніж на тиждень:\*\* 4 SP у відкритих рядках плану без питань власнику; темп за 7 днів до 2026-12-10 — 8 SP\./);
  });
  it("a week or more of work without the owner is not flagged", () => {
    const x = run([closed, rec(41, "2026-12-05T10:00:00Z", { sp: sp(3) })]);
    assert.equal(x.runway.lessThanWeek, false);
    const text = renderWaiting(x).join("\n");
    assert.doesNotMatch(text, /менше ніж на тиждень/);
    assert.match(text, /Роботи без власника: 4 SP; темп за 7 днів — 3 SP: вистачає щонайменше на тиждень\./);
  });
  it("no PR record with SP in the last 7 days: the pace is «немає даних», not 0, and nothing is flagged", () => {
    const x = run([closed]);
    assert.equal(x.runway.pace, null);
    assert.equal(x.runway.lessThanWeek, null);
    assert.match(renderWaiting(x).join("\n"), /темп за 7 днів: немає даних \(немає записів PR із SP за 2026-12-04…2026-12-10\)/);
  });
  it("without a plan (`--plan`) the runway is named as not computed", () => {
    const x = waitingOnOwner({ register, since: new Map(), releases, asOf: ASOF, planRows: null, records: [] });
    assert.match(renderWaiting(x).join("\n"), /План \(`--plan`\) не задано: запас роботи без власника не обчислено\./);
  });
});

describe("PRC-02 дашборд, «Дефекти»: PR-джерело (D1)", () => {
  const src = defects({
    issues: issueList([
      issue(1, ["bug"], { body: "Серйозність: S2\nПропущено: тестами\nPR-джерело: #50" }),
      issue(2, ["bug"], { body: "Серйозність: S1\nПропущено: рецензією" }),
      issue(3, ["bug"], { body: "Пропущено: тестами\nPR-джерело: #51\nPR-джерело: #52" }),
      issue(4, ["bug"], { body: "PR-джерело: 50\npr-джерело: #50" }),
    ]),
    pulls: null,
    records: [],
    releases: releaseOrder(RELEASES),
    asOf: ASOF,
  });
  it("reads the body line «PR-джерело: #N» exactly; a different form is not read, two different PRs conflict", () => {
    assert.deepEqual(src.bugs.map((b) => b.source), [50, null, "conflict", null]);
  });
  it("names defects with «Пропущено» but no source PR, and lists the source PRs", () => {
    const text = renderDefects(src).join("\n");
    assert.match(text, /PR-джерело: #50 — #1\./);
    assert.match(text, /«PR-джерело» не вказано \(немає даних\): #2, #3, #4\./);
  });
});

describe("PRC-02 дашборд, «Дефекти»", () => {
  const bugs = [
    issue(1, ["bug"], { body: "Кроки: …\nСерйозність: S2\nРеліз: poc\nПропущено: тестами", created_at: "2026-12-05T10:00:00Z" }),
    issue(2, ["bug", "sensitive"], { body: "Серйозність: S1\nПропущено: рецензією", created_at: "2026-12-08T23:30:00Z" }),
    issue(3, ["bug"], { body: "Серйозність: S3\nРеліз: accounts", state: "closed", closed_at: "2026-12-09T10:00:00Z" }),
    issue(4, ["bug"], { body: "серйозність: s2\nРеліз: Poc" }),
    issue(5, ["bug"], { body: "Серйозність: S4" }),
    issue(6, ["bug"], { body: "Серйозність: S1\nСерйозність: S3" }),
    issue(7, ["Bug"], { body: "Серйозність: S1" }),
    issue(8, ["bugfix"], { body: "Серйозність: S1" }),
    issue(9, ["bug"], { body: "Серйозність: S1", pull_request: { url: "x" } }),
  ];
  const releases = releaseOrder(RELEASES);
  const pulls = [{ number: 50, body: "Fixes #1" }, { number: 51, body: "closes: #3 і ще" }, { number: 52, body: "Closes #8" }, { number: 53, body: "See #1" }];
  const records = [rec(50, "2026-12-06T10:00:00Z", { tokens: [{ role: "author", model: "m", ...T(300) }] }), rec(51, "2026-12-07T10:00:00Z"), rec(52, "2026-12-07T10:00:00Z"), rec(53, "2026-12-07T10:00:00Z", { tokens: [{ role: "author", model: "m", ...T(400) }] }), { schema: 2, kind: "lead-day", date: "2026-12-07", tokens: [{ model: "m", ...T(100) }] }];
  const d = defects({ issues: issueList(bugs), pulls, records, releases, asOf: ASOF });
  it("only issues labelled exactly `bug` count; other cases, other labels and pull requests do not", () => {
    assert.deepEqual(d.bugs.map((b) => b.number), [1, 2, 3, 4, 5, 6]);
  });
  it("severity is the body line «Серйозність: S1|S2|S3» exactly; another case or S4 is «без серйозності», two different values are «суперечлива»", () => {
    assert.deepEqual(d.bugs.map((b) => b.severity), ["S2", "S1", "S3", null, null, "conflict"]);
  });
  it("open defects by severity, listed S1 first with days open by UTC date", () => {
    assert.deepEqual(d.open, { S1: 1, S2: 1, S3: 0, none: 2, conflict: 1 });
    assert.deepEqual(d.openList.map((b) => [b.number, b.days]), [[2, 2], [1, 5], [6, 9], [4, 9], [5, 9]]);
  });
  it("origin by release and by «Пропущено» from the body; a defect without the field is named, never counted as zero", () => {
    assert.deepEqual(d.byRelease, [["poc", [1]], ["accounts", [3]]]);
    assert.deepEqual(d.noRelease, [2, 4, 5, 6]);
    assert.deepEqual(d.byMissed, [["тестами", [1]], ["рецензією", [2]]]);
    assert.deepEqual(d.noMissed, [3, 4, 5, 6]);
    const text = renderDefects(d).join("\n");
    assert.match(text, /Реліз не вказано \(немає даних\): #2, #4, #5, #6\./);
    assert.match(text, /«Пропущено» не вказано \(немає даних\): #3, #4, #5, #6\./);
  });
  it("closing keywords of GitHub link a PR to the issues it closes; a plain mention does not", () => {
    assert.deepEqual(closedIssues("Fixes #1, resolved #22; closes: #3 see #4 owner/repo#5"), [1, 22, 3]);
    assert.deepEqual(closedIssues("Fixes minakovval/Willowsum#12, closes MinakovVal/willowsum#13, fixes other/repo#14, fixes xminakovval/Willowsum#15"), [12, 13]);
  });
  it("defects' share of tokens: tokens of PR records that close a `bug` issue ÷ all tokens of the journal", () => {
    assert.deepEqual(d.share.prs, [50, 51]);
    assert.equal(d.share.tokens, 400);
    assert.equal(d.share.total, 1000);
    assert.equal(d.share.share, 0.4);
    assert.match(renderDefects(d).join("\n"), /Частка дефектів у токенах: 40,0 % \(0,4 з 1,0 тис\.; PR: #50, #51\)/);
  });
  it("PR bodies not read: the share is «немає даних», not 0", () => {
    const x = defects({ issues: issueList(bugs), pulls: null, records, releases, asOf: ASOF });
    assert.equal(x.share.share, null);
    assert.match(renderDefects(x).join("\n"), /Частка дефектів у токенах: немає даних \(тіла PR не прочитано\)/);
  });
  it("an empty journal gives no share (no tokens), named", () => {
    const x = defects({ issues: issueList(bugs), pulls, records: [], releases, asOf: ASOF });
    assert.match(renderDefects(x).join("\n"), /Частка дефектів у токенах: немає даних \(у журналі немає токенів\)/);
  });
  it("a release key not in releases.md is flagged", () => {
    const x = defects({ issues: issueList([issue(1, ["bug"], { body: "Реліз: mvp" })]), pulls, records, releases, asOf: ASOF });
    assert.deepEqual(x.byRelease, [["mvp (немає в releases.md)", [1]]]);
  });
  it("issues not read from GitHub: the block says «немає даних»", () => {
    const text = renderDefects(defects({ issues: null, pulls: null, records, releases, asOf: ASOF })).join("\n");
    assert.match(text, /## Дефекти\n\nНемає даних: issues GitHub не прочитано \(`--github`\)\./);
  });
  it("issues read but none labelled `bug`: says so, the share is not shown as 0", () => {
    const text = renderDefects(defects({ issues: [], pulls: null, records, releases, asOf: ASOF })).join("\n");
    assert.match(text, /Issues з міткою `bug` немає\./);
    assert.doesNotMatch(text, /0,0 %/);
  });
  it("the open table lists severity, issue, days open and title", () => {
    assert.match(renderDefects(d).join("\n"), /\| S1 \| #2 \| 2 \| Issue 2 \|/);
    assert.match(renderDefects(d).join("\n"), /Відкритих: 5 — S1: 1, S2: 1, S3: 0, без серйозності: 2, суперечлива: 1; закритих: 1\./);
  });
});

describe("PRC-02 дашборд, «Техборг»", () => {
  const debts = [
    issue(10, ["tech-debt"], { body: "Що: x\nSP: 3", created_at: "2026-11-18T10:00:00Z" }),
    issue(11, ["tech-debt"], { body: "SP: 5 (оцінка)", created_at: "2026-12-04T00:00:00Z" }),
    issue(12, ["tech-debt"], { body: "SP: 2", state: "closed", created_at: "2026-11-01T10:00:00Z", closed_at: "2026-12-03T23:59:59Z" }),
    issue(13, ["tech-debt"], { body: "без оцінки" }),
    issue(14, ["tech-debt"], { body: "SP: 4" }),
    issue(15, ["Tech-debt"], { body: "SP: 8" }),
    issue(16, ["tech-debt"], { body: "SP: 3\nSP: 5" }),
  ];
  const t = techDebt({ issues: issueList(debts), asOf: ASOF });
  it("only issues labelled exactly `tech-debt` count", () => {
    assert.deepEqual(t.items.map((x) => x.number), [10, 11, 12, 13, 14, 16]);
  });
  it("volume is the SP of open debt from the body line «SP: N» (Fibonacci); an issue without a readable SP is named, not counted", () => {
    assert.equal(t.openSp, 8);
    assert.equal(t.openCount, 5);
    assert.deepEqual(t.noSp, [13, 14, 16]);
  });
  it("trend: open SP at the end of each of the last 4 weeks to asOf, by created and closed times", () => {
    assert.deepEqual(t.trend.map((p) => [p.date, p.sp, p.count]), [["2026-11-19", 5, 2], ["2026-11-26", 5, 2], ["2026-12-03", 3, 4], ["2026-12-10", 8, 5]]);
    assert.match(renderTechDebt(t).join("\n"), /Зміна за тиждень: \+5 SP\./);
  });
  it("issues not read: «немає даних»; no asOf: the trend is «немає даних»", () => {
    assert.match(renderTechDebt(techDebt({ issues: null, asOf: ASOF })).join("\n"), /## Техборг\n\nНемає даних: issues GitHub не прочитано \(`--github`\)\./);
    const x = techDebt({ issues: issueList(debts), asOf: null });
    assert.equal(x.trend, null);
    assert.match(renderTechDebt(x).join("\n"), /Динаміка: немає даних \(немає дати звіту\)/);
  });
  it("issues read but none labelled `tech-debt`: says so", () => {
    assert.match(renderTechDebt(techDebt({ issues: [], asOf: ASOF })).join("\n"), /Issues з міткою `tech-debt` немає\./);
  });
  it("the report shows the open volume and the weekly table", () => {
    const text = renderTechDebt(t).join("\n");
    assert.match(text, /Відкрито: 5 issues, 8 SP \(без SP: #13, #14, #16\)\./);
    assert.match(text, /\| 2026-12-03 \| 4 \| 3 \|/);
  });
});

describe("PRC-02 дашборд, блоки в команді dashboard", () => {
  const PRICES = { version: "t", models: { m: { input: 1, cacheWrite: 1, cacheRead: 1, output: 1 } } };
  const base = { "j.jsonl": JSON.stringify(rec(50, ASOF)), "p.json": JSON.stringify(PRICES), "e.json": JSON.stringify({ events: [] }), "r.md": REGISTER, "rel.md": RELEASES };
  const run = (files, extra = [], io = {}) => {
    const out = [];
    const err = [];
    const code = main(["dashboard", "--jsonl", "j.jsonl", "--prices", "p.json", "--events", "e.json", "--register", "r.md", "--releases", "rel.md", ...extra], {
      stdout: (s) => out.push(s), stderr: (s) => err.push(s), readFile: (p) => { if (p in files) return files[p]; throw Object.assign(new Error("x"), { code: "ENOENT" }); }, ...io,
    });
    return { code, out: out.join("\n"), err: err.join("\n") };
  };
  it("«Чекає на вас» comes first; without --github «Дефекти» and «Техборг» say «немає даних»", () => {
    const r = run(base);
    assert.equal(r.code, 0);
    assert.ok(r.out.indexOf("## Чекає на вас") < r.out.indexOf("# Дашборд «В» а)"));
    assert.match(r.out, /## Дефекти\n\nНемає даних: issues GitHub не прочитано/);
    assert.match(r.out, /## Техборг\n\nНемає даних: issues GitHub не прочитано/);
  });
  it("--format json gives the same blocks as the Markdown, in order, each with its title and lines, for the progress page", () => {
    const md = run(base);
    const js = run(base, ["--format", "json"]);
    assert.equal(js.code, 0);
    const doc = JSON.parse(js.out);
    assert.equal(doc.schema, 1);
    assert.match(doc.asOf, /^\d{4}-\d{2}-\d{2}T/);
    assert.deepEqual(doc.blocks.map((b) => b.id), ["waiting", "a", "b", "exit-poc", "defects", "tech-debt"]);
    assert.deepEqual(doc.blocks.map((b) => b.title), ["Чекає на вас", "Дашборд «В» а): ціна SP, залишок, калібрування", "Дашборд «В» б): частки токенів, курс ліміту, прогнози", "Чек-лист умов завершення PoC 2–6", "Дефекти", "Техборг"]);
    for (const b of doc.blocks) {
      assert.ok(md.out.includes(b.markdown.join("\n")), `${b.id}: its lines are the Markdown's`);
      assert.notEqual(b.markdown[0], "");
      assert.notEqual(b.markdown[b.markdown.length - 1], "");
    }
    assert.deepEqual(doc.blocks.find((b) => b.id === "defects").markdown, ["Немає даних: issues GitHub не прочитано (`--github`)."]);
  });
  it("--format other than md or json is exit 1", () => {
    assert.equal(run(base, ["--format", "html"]).code, 1);
  });
  it("days waiting come from git: the oldest commit that added the question text or its Q number", () => {
    const calls = [];
    const git = (args) => {
      calls.push(args);
      if (args[0] !== "log") return "";
      return args.includes("| Q-010 |") ? "2026-12-03T10:00:00+00:00\n" : args.includes("Юрист?") ? "2026-12-01T10:00:00+00:00\n2026-11-16T10:00:00+00:00\n" : "";
    };
    const r = run(base, [], { git });
    assert.match(r.out, /\| Q-010 \| В \| cloud \| тега release-cloud \| 24 \|/);
    assert.ok(calls.some((a) => a[0] === "log" && a.includes("-S") && a.includes("Юрист?")));
  });
  it("a shallow clone is named: the days are a lower bound", () => {
    const git = (args) => (args[0] === "rev-parse" ? "true\n" : args[0] === "log" ? "2026-12-01T10:00:00+00:00\n" : "");
    const r = run(base, [], { git });
    assert.match(r.out, /Історія git неповна \(shallow clone\): дні — щонайменше стільки/);
    assert.match(r.out, /\| Q-010 \| В \| cloud \| тега release-cloud \| 9 \|/);
    assert.doesNotMatch(run(base, [], { git: (args) => (args[0] === "rev-parse" ? "false\n" : "") }).out, /shallow/);
  });
  it("«зараз» includes the date of HEAD, so stale data does not undercount the days", () => {
    const git = (args) => (args[0] === "log" && args.includes("-1") ? "2026-12-20T10:00:00+00:00\n" : args[0] === "log" ? "2026-12-01T10:00:00+00:00\n" : "");
    const r = run(base, [], { git });
    assert.match(r.out, /\| Q-010 \| В \| cloud \| тега release-cloud \| 19 \|/);
  });
  it("git output that is not a date gives «немає даних», not a number", () => {
    const r = run(base, [], { git: () => "wave-2\nwave-3\n" });
    assert.match(r.out, /\| Q-010 \| В \| cloud \| тега release-cloud \| немає даних \|/);
  });
  it("--github reads the `bug` and `tech-debt` issues and the PR bodies through gh api REST", () => {
    const calls = [];
    const gh = (args) => {
      calls.push(args.join(" "));
      const url = args[args.length - 1];
      if (url.includes("/labels?")) return JSON.stringify([[{ name: "bug" }, { name: "tech-debt" }]]);
      if (url.includes("labels=bug")) return JSON.stringify([[issue(1, ["bug"], { body: "Серйозність: S1" })]]);
      if (url.includes("labels=tech-debt")) return JSON.stringify([[issue(10, ["tech-debt"], { body: "SP: 3" })]]);
      if (url.includes("/pulls?")) return JSON.stringify([[{ number: 50, body: "Fixes #1" }]]);
      throw new Error(`unexpected ${url}`);
    };
    const r = run(base, ["--github"], { gh });
    assert.equal(r.code, 0);
    assert.deepEqual(calls, [
      "api --paginate --slurp repos/{owner}/{repo}/labels?per_page=100",
      "api --paginate --slurp repos/{owner}/{repo}/issues?state=all&labels=bug&per_page=100",
      "api --paginate --slurp repos/{owner}/{repo}/issues?state=all&labels=tech-debt&per_page=100",
      "api --paginate --slurp repos/{owner}/{repo}/pulls?state=all&per_page=100",
    ]);
    assert.match(r.out, /\| S1 \| #1 \|/);
    assert.match(r.out, /Частка дефектів у токенах: 100,0 %/);
    assert.match(r.out, /Відкрито: 1 issues, 3 SP\./);
  });
  it("a label the repository does not have is «немає даних», not zero issues", () => {
    const gh = (args) => {
      const url = args[args.length - 1];
      if (url.includes("/labels?")) return JSON.stringify([[{ name: "bug" }]]);
      if (url.includes("/issues?")) return JSON.stringify([[]]);
      throw new Error(`unexpected ${url}`);
    };
    const r = run(base, ["--github"], { gh });
    assert.equal(r.code, 0);
    assert.match(r.out, /## Техборг\n\nНемає даних: мітки `tech-debt` у репозиторії немає/);
    assert.match(r.out, /## Дефекти\n\nIssues з міткою `bug` немає\./);
    assert.match(renderTechDebt(techDebt({ issues: [], asOf: ASOF, labelExists: false })).join("\n"), /Немає даних: мітки `tech-debt`/);
    assert.match(renderDefects(defects({ issues: [], pulls: null, records: [], releases: null, asOf: ASOF, labelExists: false })).join("\n"), /Немає даних: мітки `bug`/);
  });
  it("a gh failure is a warning and the blocks say «немає даних»", () => {
    const r = run(base, ["--github"], { gh: () => { throw new Error("HTTP 502"); } });
    assert.equal(r.code, 0);
    assert.match(r.err, /warning: .*HTTP 502/);
    assert.match(r.out, /## Дефекти\n\nНемає даних: issues GitHub не прочитано/);
  });
  it("an explicit --register that cannot be read is exit 1; the default register missing is «немає даних»", () => {
    const { "r.md": _gone, ...noRegister } = base;
    assert.equal(run(noRegister).code, 1);
    const out = [];
    const code = main(["dashboard", "--jsonl", "j.jsonl", "--prices", "p.json", "--events", "e.json"], {
      stdout: (s) => out.push(s), stderr: () => {}, readFile: (p) => { if (p in base) return base[p]; throw Object.assign(new Error("x"), { code: "ENOENT" }); },
    });
    assert.equal(code, 0);
    assert.match(out.join("\n"), /Немає даних: реєстр питань власнику не прочитано/);
  });
});
