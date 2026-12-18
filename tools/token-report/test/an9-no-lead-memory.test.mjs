// Створено: 2026-12-18
// Мікрореліз dev-analytics, A9 (АН-9): облік без пам'яті ведучого — знімок ліміту з issue `owner-limit`, прогноз від
// `batch`, розподіл дня ведучого за напрямами кроків. Один тест на критерій «готово». Журнали й логи — синтетичні.
// Run: node --test tools/token-report/test/an9-no-lead-memory.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import { buildForecast, limitReadings, limitSnapshot, nextReset, weekEndOf } from "../forecast.mjs";
import { forecastErrors, journalErrors, limitErrors } from "../journal.mjs";
import { OWNER_TALK, RESTART, prDirections, refineLeadSteps } from "../lead-dirs.mjs";
import { main } from "../lib.mjs";
import { LEAD } from "../steps.mjs";

const j = (o) => JSON.stringify(o);
const tmp = () => fs.mkdtempSync(`${process.env.TMPDIR ?? "/tmp"}/a9-`);
function run(argv, io = {}) {
  const out = [];
  const err = [];
  const code = main(argv, { stdout: (s) => out.push(s), stderr: (s) => err.push(s), gh: () => assert.fail("gh must not be called"), ...io });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

// ---- АН-9, частина 1: знімок тижневого ліміту пише команда ----
const issue = (number, login, created_at, pct, extra = {}) => ({ number, user: { login }, created_at, body: `Показання\n<!-- owner-limit ${pct} -->`, ...extra });
const ghFor = (labelled, own = []) => (args) => {
  const path = args.at(-1);
  if (path === "repos/{owner}/{repo}") return j({ owner: { login: "boss" } });
  if (path.includes("labels=owner-limit")) return j(labelled);
  if (path.includes("creator=boss")) return j(own);
  assert.fail(`unexpected ${path}`);
};
const PREV = { schema: 1, date: "2026-12-04", at: "2026-12-04T07:45:00Z", weeklyUsedPct: 40, resetAt: "2026-12-10T02:00:00Z", projectTokens: 10, otherTokens: null };
const PR_REC = { schema: 2, kind: "pr", pr: 1, at: "2026-12-11T10:00:00.000Z", tokens: [], days: [{ date: "2026-12-11", input: 1, cacheWrite: 2, cacheRead: 3, output: 4 }, { date: "2026-12-01", input: 1000 }] };

describe("АН-9: команда limit-snapshot пише знімок із issue owner-limit", () => {
  it("рядок за день: відсоток з issue власника, скидання — наступне після попереднього знімка, токени тижня з журналу", () => {
    const dir = tmp();
    fs.writeFileSync(`${dir}/l.jsonl`, `${j(PREV)}\n`);
    fs.writeFileSync(`${dir}/t.jsonl`, `${j(PR_REC)}\n`);
    const gh = ghFor([issue(7, "boss", "2026-12-11T08:00:00Z", 25), issue(9, "boss", "2026-12-11T18:30:00Z", 31.5)]);
    const r = run(["limit-snapshot", "--jsonl", `${dir}/l.jsonl`, "--tokens", `${dir}/t.jsonl`, "--date", "2026-12-11"], { gh });
    assert.equal(r.code, 0, r.err);
    const lines = fs.readFileSync(`${dir}/l.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(lines.length, 2);
    assert.deepEqual(lines[1], { schema: 1, date: "2026-12-11", at: "2026-12-11T18:30:00Z", weeklyUsedPct: 31.5, resetAt: "2026-12-17T02:00:00Z", projectTokens: 10, otherTokens: null, note: "з issue owner-limit #9" });
    assert.deepEqual(limitErrors(lines[1]), []);
    assert.equal(journalErrors("limits", fs.readFileSync(`${dir}/l.jsonl`, "utf8")).length, 0);
  });

  it("issue без мітки, але з маркером, рахується; issue чужого облікового запису і PR — ні", () => {
    const own = [issue(5, "boss", "2026-12-11T09:00:00Z", 20)];
    const forged = issue(6, "mallory", "2026-12-11T10:00:00Z", 99);
    const pr = issue(8, "boss", "2026-12-11T11:00:00Z", 77, { pull_request: {} });
    assert.deepEqual(limitReadings([...own, forged, pr, issue(10, "boss", "2026-12-11T12:00:00Z", 0), issue(11, "boss", "2026-12-11T12:00:00Z", 101)], "boss").map((x) => [x.n, x.pct]), [[5, 20]]);
  });

  it("немає показання за день — рядка немає, код 1 і причина; повторний запуск за той самий день нічого не дописує", () => {
    const dir = tmp();
    fs.writeFileSync(`${dir}/l.jsonl`, `${j(PREV)}\n`);
    const none = run(["limit-snapshot", "--jsonl", `${dir}/l.jsonl`, "--date", "2026-12-11"], { gh: ghFor([issue(7, "boss", "2026-12-10T08:00:00Z", 25)]) });
    assert.equal(none.code, 1);
    assert.match(none.err, /no owner-limit reading on 2026-12-11/);
    assert.equal(fs.readFileSync(`${dir}/l.jsonl`, "utf8"), `${j(PREV)}\n`);
    const gh = ghFor([issue(7, "boss", "2026-12-11T08:00:00Z", 25)]);
    assert.equal(run(["limit-snapshot", "--jsonl", `${dir}/l.jsonl`, "--date", "2026-12-11"], { gh }).code, 0);
    const again = run(["limit-snapshot", "--jsonl", `${dir}/l.jsonl`, "--date", "2026-12-11"], { gh });
    assert.match(again.err, /skipped 2026-12-11: already in/);
    assert.equal(fs.readFileSync(`${dir}/l.jsonl`, "utf8").trim().split("\n").length, 2);
  });

  it("перший знімок без попереднього потребує --reset; --dry-run нічого не пише", () => {
    const dir = tmp();
    const gh = ghFor([issue(7, "boss", "2026-12-11T08:00:00Z", 25)]);
    assert.match(run(["limit-snapshot", "--jsonl", `${dir}/l.jsonl`, "--date", "2026-12-11"], { gh }).err, /needs --reset/);
    const dry = run(["limit-snapshot", "--jsonl", `${dir}/l.jsonl`, "--date", "2026-12-11", "--reset", "2026-12-14T02:00:00Z", "--dry-run"], { gh });
    assert.equal(dry.code, 0, dry.err);
    assert.equal(fs.existsSync(`${dir}/l.jsonl`), false);
    assert.equal(nextReset("2026-12-10T02:00:00Z", "2026-12-25T00:00:00Z"), "2026-12-31T02:00:00Z");
    assert.equal(limitSnapshot({ readings: [], date: "2026-12-11", records: [] }).record, null);
  });
});

// ---- АН-9, частина 2: batch сам пише прогноз ----
const CLOSED = (n) => Array.from({ length: n }, (_, i) => `BUD-0${i}@PoC AC1`);
/** 12 робочих днів (пн–пт) від 2026-11-30 по одному PR з 3 пунктами і 2 SP. */
function history() {
  const days = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11"];
  return days.map((d, i) => ({ schema: 2, kind: "pr", pr: 100 + i, at: `${d}T10:00:00.000Z`, sp: { sp: 2, p10: 1, p50: 2, p90: 3 }, items: CLOSED(3), plan: `wave-13.md №${i + 1}`, tokens: [], days: [] }));
}
const PLAN = ["| # | PR | Що входить | Статус | Клас | P10/P50/P90 рядків | SP |", "| ---: | --- | --- | --- | --- | --- | --- |", ...Array.from({ length: 14 }, (_, i) => `| ${i + 1} | R${i + 1} | x | не почато | процес | 1/2/3 | 2 |`), ""].join("\n");
const LIMITS = [{ schema: 1, date: "2026-12-08", at: "2026-12-08T08:00:00Z", weeklyUsedPct: 30, resetAt: "2026-12-14T02:00:00Z", projectTokens: 5, otherTokens: null }];

describe("АН-9: прогноз, який пише batch", () => {
  it("buildForecast: сліпий (лише PR до дня), P80 не більше P50, дата P80 не раніша, запис проходить journal-check", () => {
    const records = [...history(), { ...history()[0], pr: 999, at: "2026-12-12T09:00:00.000Z", items: CLOSED(40) }];
    const { record, warnings } = buildForecast({ date: "2026-12-12", at: "2026-12-12T20:00:00Z", records, events: [{ at: "2026-12-03T14:03Z", process: "1" }], planText: PLAN, planName: "wave-13.md", weekEnd: "2026-12-14" });
    assert.deepEqual(warnings, []);
    assert.deepEqual(forecastErrors(record), []);
    assert.equal(record.process, "1");
    assert.equal(record.wave, "wave-13");
    assert.equal(record.forecast.pr20.p50, 60, "10 PR × 3 пункти, масштаб до 20; PR дня прогнозу (40 пунктів) не враховано");
    assert.ok(record.forecast.pr20.p80 <= record.forecast.pr20.p50);
    assert.ok(record.forecast.wave.p80 >= record.forecast.wave.p50);
    assert.deepEqual(record.dashboard, { pr20: null, week: null, wave: null });
    assert.equal(record.baseline.pace5d, 3);
  });

  it("кінець тижня — з останнього знімка ліміту; без знімка й без --week-end прогнозу немає, причина названа", () => {
    assert.equal(weekEndOf(LIMITS, "2026-12-12"), "2026-12-14");
    assert.equal(weekEndOf(LIMITS, "2026-12-15"), "2026-12-21");
    assert.equal(weekEndOf([], "2026-12-12"), null);
    const r = buildForecast({ date: "2026-12-12", at: "2026-12-12T20:00:00Z", records: history(), events: [], planText: PLAN, planName: "wave-13.md", weekEnd: null });
    assert.equal(r.record, null);
    assert.match(r.warnings.join(), /end of the limit week is unknown/);
    assert.match(buildForecast({ date: "2026-12-12", at: "2026-12-12T20:00:00Z", records: [], events: [], planText: PLAN, planName: "wave-13.md", weekEnd: "2026-12-14" }).warnings.join(), /no PR records/);
  });

  it("batch --jsonl дописує прогноз дня поруч із журналом токенів, а другий запуск того ж дня — ні", () => {
    const dir = tmp();
    const sub = `${dir}/lead/subagents`;
    fs.mkdirSync(sub, { recursive: true });
    fs.mkdirSync(`${dir}/plans`);
    fs.writeFileSync(`${sub}/agent-a1.meta.json`, j({ agentType: "pr-author", description: "Author PR #301", model: "sonnet", finished: true }));
    fs.writeFileSync(`${sub}/agent-a1.jsonl`, [j({ type: "user", timestamp: "2026-12-11T09:00:00Z", message: { role: "user", content: "go" } }), j({ type: "assistant", timestamp: "2026-12-11T09:05:00Z", message: { id: "m1", model: "claude-sonnet-4-5", usage: { input_tokens: 1, output_tokens: 1 } } })].join("\n"));
    fs.writeFileSync(`${dir}/body.md`, fs.readFileSync(new URL("fixtures/body180.md", import.meta.url), "utf8"));
    fs.writeFileSync(`${dir}/t.jsonl`, `${history().map(j).join("\n")}\n`);
    fs.writeFileSync(`${dir}/forecast-journal.jsonl`, "");
    fs.writeFileSync(`${dir}/limit-snapshots.jsonl`, `${LIMITS.map(j).join("\n")}\n`);
    fs.writeFileSync(`${dir}/plans/wave-13.md`, PLAN);
    fs.writeFileSync(`${dir}/events.json`, j({ schema: 2, events: [{ at: "2026-12-03T14:03Z", pr: 945, process: "1" }] }));
    const runs = fs.readFileSync(new URL("fixtures/runs.json", import.meta.url), "utf8");
    const gh = (args) => {
      const path = args.at(-1);
      if (path.includes("/pulls?state=all")) return j([{ number: 301, head: { ref: "b301" } }]);
      if (path.endsWith("/pulls/301")) return j({ number: 301, body: "SP: 3 (P10 200 · P50 400 · P90 700 рядків)\nРядок плану: wave-13.md №11", head: { ref: "b301" } });
      if (path.includes("/pulls/301/files")) return j([[]]);
      return runs;
    };
    const args = ["batch", "--subagents", sub, "--body", `${dir}/body.md`, "--since", "2026-12-11T00:00:00Z", "--events", `${dir}/events.json`, "--jsonl", `${dir}/t.jsonl`, "--plans", `${dir}/plans`, "--forecast-date", "2026-12-12"];
    const r = run(args, { gh });
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /forecast 2026-12-12 appended/);
    const f = fs.readFileSync(`${dir}/forecast-journal.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(f.length, 1);
    assert.equal(f[0].date, "2026-12-12");
    assert.equal(f[0].weekEnd, "2026-12-14");
    assert.equal(journalErrors("forecast", fs.readFileSync(`${dir}/forecast-journal.jsonl`, "utf8")).length, 0);
    const again = run(args, { gh });
    assert.match(again.err, /skipped forecast 2026-12-12: already in/);
    assert.equal(fs.readFileSync(`${dir}/forecast-journal.jsonl`, "utf8").trim().split("\n").length, 1);
  });

  it("без журналу прогнозів поруч batch не мовчить: попередження, запис токенів не страждає", () => {
    const dir = tmp();
    fs.writeFileSync(`${dir}/t.jsonl`, "");
    const sub = `${dir}/lead/subagents`;
    fs.mkdirSync(sub, { recursive: true });
    fs.writeFileSync(`${dir}/body.md`, fs.readFileSync(new URL("fixtures/body180.md", import.meta.url), "utf8"));
    const r = run(["batch", "--subagents", sub, "--body", `${dir}/body.md`, "--since", "2026-12-11T00:00:00Z", "--jsonl", `${dir}/t.jsonl`], { gh: () => j([]) });
    assert.match(r.err, /warning: forecast journal .* not found — no forecast written/);
  });
});

// ---- АН-9, частина 3: lead-day за напрямами кроків ----
const step = (id, kinds) => ({ id, kinds, calls: [] });
describe("АН-9: lead-day розподіляє день ведучого за напрямами кроків", () => {
  it("refineLeadSteps: власник → «Спілкування…», платформа → «Відновлення…», PR з напрямом у журналі → цей напрям; редагування файлу лишається", () => {
    const prDir = prDirections([{ kind: "pr", pr: 50, dir: "Інструменти обліку" }, { kind: "pr", pr: 51 }]);
    const turns = [
      { cause: "owner", pr: "#50", ids: ["a"] },
      { cause: "platform", ids: ["b"] },
      { cause: "agent", pr: "#50", ids: ["c", "d"] },
      { cause: "agent", pr: "#51", ids: ["e"] },
      { cause: "github", ids: ["f"] },
    ];
    const steps = ["a", "b", "c", "e", "f", "z"].map((id) => step(id, [LEAD])).concat(step("d", ["Планування"]));
    const out = Object.fromEntries(refineLeadSteps(steps, turns, prDir).map((s) => [s.id, s.kinds[0]]));
    assert.deepEqual(out, { a: OWNER_TALK, b: RESTART, c: "Інструменти обліку", d: "Планування", e: LEAD, f: LEAD, z: LEAD });
  });

  it("команда lead-day: запис дня має розподіл за напрямами, а не «Координація без PR: 100»", () => {
    const dir = tmp();
    const call = (id, ts, text, tools = true) => j({ type: "assistant", timestamp: ts, message: { id, model: "claude-sonnet-4-5", usage: { input_tokens: 10, output_tokens: 10 }, content: tools ? [{ type: "tool_use", id: `t${id}`, name: "Bash", input: { command: "ls" } }] : [{ type: "text", text }] } });
    const owner = (ts, text) => j({ type: "user", timestamp: ts, origin: { kind: "human" }, message: { role: "user", content: text } });
    const toolResult = (ts, id) => j({ type: "user", timestamp: ts, message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content: "ok" }] } });
    fs.writeFileSync(`${dir}/lead.jsonl`, [
      owner("2026-12-11T08:00:00Z", "привіт"), call("m1", "2026-12-11T08:00:05Z"), toolResult("2026-12-11T08:00:06Z", "tm1"), call("m2", "2026-12-11T08:00:10Z", "готово", false),
      j({ type: "user", timestamp: "2026-12-11T09:00:00Z", message: { role: "user", content: "<task-notification><task-type>queued-remote-notifications</task-type><summary>Reminder</summary></task-notification>" } }), call("m3", "2026-12-11T09:00:05Z", "ok", false),
    ].join("\n"));
    fs.writeFileSync(`${dir}/t.jsonl`, "");
    const r = run(["lead-day", `${dir}/lead.jsonl`, "--date", "2026-12-11", "--jsonl", `${dir}/t.jsonl`]);
    assert.equal(r.code, 0, r.err);
    const rec = JSON.parse(fs.readFileSync(`${dir}/t.jsonl`, "utf8").trim());
    assert.deepEqual(Object.keys(rec.split).sort(), [OWNER_TALK, RESTART].sort());
    assert.equal(Object.values(rec.split).reduce((a, b) => a + b, 0), 100);
  });
});
