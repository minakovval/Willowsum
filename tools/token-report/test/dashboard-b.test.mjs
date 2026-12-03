// Створено: 2026-12-03
// PRC-02, дашборд «В» б): частки токенів, курс ліміту, частка ведучого, калібрування прогнозів, коридор, CUSUM.
// Synthetic fixtures only; no clock, no network. Run: node --test 'tools/token-report/**/*.test.mjs'
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { spPrice } from "../dashboard.mjs";
import { corridor, cusum, forecastCalibration, limitRate, limitWeeks, renderDashboardB, tokenShares } from "../dashboard-b.mjs";
import { main } from "../lib.mjs";

const T = (n) => ({ input: n, cacheWrite: 0, cacheRead: 0, output: 0 });
const snap = (date, resetAt, pct, tokens) => ({ schema: 1, date, at: `${date}T09:00:00Z`, weeklyUsedPct: pct, resetAt, projectTokens: tokens, otherTokens: null });
const WEEK1 = "2026-12-06T10:00:00Z";
const WEEK2 = "2026-12-13T10:00:00Z";
const pr = (n, work, days, o = {}) => ({ schema: 2, kind: "pr", pr: n, at: `${days[0].date}T10:00:00Z`, work, process: "1", plan: null, sp: null, diff: null, items: [], tokens: [{ role: "author", model: "m", ...T(days.reduce((a, d) => a + d.input, 0)) }], days, ...o });
const lead = (date, n) => ({ schema: 2, kind: "lead-day", date, tokens: [{ model: "m", ...T(n) }] });
const day = (date, n) => ({ date, ...T(n) });

describe("PRC-02 дашборд «В» б): частки токенів за тиждень ліміту", () => {
  const weeks = limitWeeks([snap("2026-12-03", WEEK1, 10, 1), snap("2026-12-10", WEEK2, 10, 1)]);
  it("weeks are the distinct resets, seven UTC dates each", () => {
    assert.deepEqual(weeks.map((w) => [w.start, w.end]), [["2026-11-30", "2026-12-06"], ["2026-12-07", "2026-12-13"]]);
  });
  it("shares of work / overhead / scope change per week; the lead's own day is overhead and lead", () => {
    const s = tokenShares([pr(1, "робота", [day("2026-12-01", 600)]), pr(2, "накладні", [day("2026-12-02", 100)]), pr(3, "зміна обсягу", [day("2026-12-03", 100)]), lead("2026-12-04", 200)], weeks);
    const w = s.weeks[0];
    assert.equal(w.total, 1000);
    assert.equal(w.workShare, 0.6);
    assert.equal(w.overheadShare, 0.3);
    assert.equal(w.scopeShare, 0.1);
    assert.equal(w.leadShare, 0.2);
    assert.equal(s.leadShare, 0.2);
  });
  it("empty journal: weeks with no tokens have null shares, never NaN or a division by zero", () => {
    const s = tokenShares([], weeks);
    assert.equal(s.weeks[0].workShare, null);
    assert.equal(s.leadShare, null);
    assert.deepEqual(s.unplaced, { tokens: 0, days: [] });
  });
  it("single point: one PR, one day gives 100 % work and no lead", () => {
    const s = tokenShares([pr(1, "робота", [day("2026-12-08", 50)])], weeks);
    assert.equal(s.weeks[1].workShare, 1);
    assert.equal(s.weeks[1].leadShare, 0);
    assert.equal(s.weeks[0].workShare, null);
  });
  it("tokens outside the known weeks or without a day are named, not spread", () => {
    const s = tokenShares([pr(1, "робота", [day("2026-11-01", 70)], { tokens: [{ role: "author", model: "m", ...T(100) }] })], weeks);
    assert.equal(s.unplaced.tokens, 100);
    assert.deepEqual(s.unplaced.days, ["2026-11-01", "—"]);
    assert.equal(s.weeks[0].total, 0);
  });
  it("no limit snapshots: no weeks and the report says «немає даних»", () => {
    assert.deepEqual(limitWeeks([]), []);
    assert.deepEqual(limitWeeks(undefined), []);
    const text = renderDashboardB({ shares: null, rate: null, forecast: null, corridor: [], cusum: cusum([]) }).join("\n");
    assert.match(text, /знімків ліміту \(`--limits`\) не задано/);
    assert.match(text, /курс не обчислено/);
  });
});

describe("PRC-02 дашборд «В» б): курс «токени за 1 % ліміту»", () => {
  it("project tokens ÷ used % of the last snapshot of the week", () => {
    const r = limitRate([snap("2026-12-01", WEEK1, 10, 1000), snap("2026-12-05", WEEK1, 50, 10000), snap("2026-12-10", WEEK2, 20, 4000)]);
    assert.deepEqual(r.map((x) => x.perPct), [200, 200]);
    assert.equal(r[0].date, "2026-12-05");
  });
  it("0 % used gives null, not a division by zero", () => {
    assert.equal(limitRate([snap("2026-12-01", WEEK1, 0, 500)])[0].perPct, null);
  });
  it("empty source gives an empty list", () => {
    assert.deepEqual(limitRate([]), []);
    assert.deepEqual(limitRate(undefined), []);
  });
});

describe("PRC-02 дашборд «В» б): частка ведучого", () => {
  it("the lead's share is the lead's days ÷ all tokens, unplaced ones included in the total", () => {
    const weeks = limitWeeks([snap("2026-12-03", WEEK1, 1, 1)]);
    const s = tokenShares([lead("2026-12-02", 100), pr(1, "робота", [day("2026-12-02", 100)]), pr(2, "робота", [day("2026-10-01", 200)])], weeks);
    assert.equal(s.leadShare, 0.25);
  });
});

describe("PRC-02 дашборд «В» б): калібрування прогнозів P50/P80", () => {
  const fc = (i, week, pr20) => ({ schema: 1, date: `2026-11-${String(i).padStart(2, "0")}`, at: `2026-11-${String(i).padStart(2, "0")}T08:00:00Z`, weekEnd: "2026-11-30", forecast: { week, pr20, wave: { p50: "2026-12-20", p80: "2026-12-25" } } });
  // covered grows by 10 per day in November; every fact is positive
  const history = { points: Array.from({ length: 30 }, (_, i) => ["s", `2026-11-${String(i + 1).padStart(2, "0")}T00:00:00Z`, 0, 0, 10 * i, 999]) };
  it("counts the hits of the last 20 resolved forecasts and judges them against 13–19 (P80) and 7–13 (P50)", () => {
    const fcs = Array.from({ length: 20 }, (_, i) => fc(i + 1, { p50: i < 10 ? 0 : 9999, p80: i < 15 ? 0 : 9999 }, { p50: 1, p80: 1 }));
    const c = forecastCalibration(fcs, { history, records: [], asOf: "2026-12-02T00:00:00Z" });
    assert.equal(c.week.n, 20);
    assert.equal(c.week.hit50, 10);
    assert.equal(c.week.hit80, 15);
    assert.equal(c.week.verdict50, "P50: у межах");
    assert.equal(c.week.verdict80, "P80: у межах");
  });
  it("a forecast above every fact is «надто оптимістичний»", () => {
    const fcs = Array.from({ length: 20 }, (_, i) => fc(i + 1, { p50: 9999, p80: 9999 }, { p50: 1, p80: 1 }));
    const c = forecastCalibration(fcs, { history, records: [], asOf: "2026-12-02T00:00:00Z" });
    assert.equal(c.week.hit80, 0);
    assert.equal(c.week.verdict80, "P80: надто оптимістичний");
    assert.equal(c.week.verdict50, "P50: надто оптимістичний");
  });
  it("empty journal: nothing resolved and no verdict", () => {
    const c = forecastCalibration([], { history, records: [], asOf: "2026-12-02T00:00:00Z" });
    assert.equal(c.week.n, 0);
    assert.equal(c.week.verdict80, null);
    assert.equal(c.pr20.n, 0);
  });
  it("single point: fewer than 20 resolved give counts but no verdict", () => {
    const c = forecastCalibration([fc(1, { p50: 5, p80: 3 }, { p50: 1, p80: 1 })], { history, records: [], asOf: "2026-12-02T00:00:00Z" });
    assert.equal(c.week.n, 1);
    assert.equal(c.week.hit80, 1);
    assert.equal(c.week.verdict80, null);
  });
  it("a week not over (or no history point) stays open with the reason, never scored as 0", () => {
    const c = forecastCalibration([fc(1, { p50: 5, p80: 3 }, { p50: 1, p80: 1 })], { history, records: [], asOf: "2026-11-29T00:00:00Z" });
    assert.equal(c.week.n, 0);
    assert.match(c.week.open[0].reason, /not over/);
    const d = forecastCalibration([fc(1, { p50: 5, p80: 3 }, { p50: 1, p80: 1 })], { history: { points: [] }, records: [], asOf: "2026-12-02T00:00:00Z" });
    assert.match(d.week.open[0].reason, /no history point/);
  });
  it("pr20: the fact is the items of the next 20 PRs after the forecast; fewer PRs leave it open", () => {
    const recs = Array.from({ length: 20 }, (_, i) => ({ kind: "pr", pr: i + 1, at: `2026-11-${String(10 + (i % 15)).padStart(2, "0")}T12:00:00Z`, items: ["a b"] }));
    const c = forecastCalibration([fc(1, { p50: 1, p80: 1 }, { p50: 20, p80: 25 })], { history, records: recs, asOf: "2026-12-02T00:00:00Z" });
    assert.equal(c.pr20.n, 1);
    assert.equal(c.pr20.hit50, true === c.pr20.rows[0].hit50 ? 1 : 0);
    assert.equal(c.pr20.rows[0].fact, 20);
    assert.equal(c.pr20.rows[0].hit80, false);
    const few = forecastCalibration([fc(1, { p50: 1, p80: 1 }, { p50: 1, p80: 1 })], { history, records: recs.slice(0, 5), asOf: "2026-12-02T00:00:00Z" });
    assert.match(few.pr20.open[0].reason, /only 5 of 20/);
  });
});

describe("PRC-02 дашборд «В» б): коридор після зміни процесу", () => {
  const mk = (n, process, tokens, at) => ({ schema: 2, kind: "pr", pr: n, at, type: "код", work: "робота", process, plan: null, sp: { sp: 1, p10: 1, p50: 1, p90: 1 }, tokens: [{ role: "author", model: "m", ...T(tokens) }], days: [] });
  const prices = { version: "t", models: { m: { input: 1, cacheWrite: 1, cacheRead: 1, output: 1 } } };
  const groups = (rs) => spPrice(rs, { classOf: () => "К", prices }).groups;
  it("the first 10 PRs of the new version get ±50 %, the next 10 ±30 % of the previous version's price", () => {
    const old = Array.from({ length: 5 }, (_, i) => mk(i + 1, "0", 1000, `2026-11-0${i + 1}T10:00:00Z`));
    const neu = Array.from({ length: 12 }, (_, i) => mk(100 + i, "1", i === 0 ? 1600 : i === 10 ? 1400 : 1100, `2026-12-${String(i + 1).padStart(2, "0")}T10:00:00Z`));
    const [c] = corridor(groups([...old, ...neu]));
    assert.equal(c.reference, 1000);
    assert.equal(c.prevProcess, "0");
    assert.equal(c.rows.length, 12);
    assert.deepEqual([c.rows[0].band, c.rows[0].inside, c.rows[10].band, c.rows[10].inside], [0.5, false, 0.3, false]);
    assert.equal(c.outside, 2);
  });
  it("empty and single-process data give no corridor, never a guess", () => {
    assert.deepEqual(corridor([]), []);
    assert.deepEqual(corridor(groups([mk(1, "1", 100, "2026-12-01T10:00:00Z")])), []);
  });
  it("a single PR of the new version is scored; zero-SP safe (SP is always ≥ 1 in records)", () => {
    const [c] = corridor(groups([mk(1, "0", 1000, "2026-11-01T10:00:00Z"), mk(2, "1", 1200, "2026-12-01T10:00:00Z")]));
    assert.equal(c.rows.length, 1);
    assert.equal(c.rows[0].inside, true);
    assert.ok(Math.abs(c.rows[0].dev - 0.2) < 1e-9);
  });
});

describe("PRC-02 дашборд «В» б): CUSUM лише як підказка", () => {
  const row = (n, ratio) => ({ pr: n, at: `2026-11-${String(n).padStart(2, "0")}T10:00:00Z`, p50: 100, actual: Math.round(100 * ratio) });
  const base = [1, 1.1, 0.9, 1, 1.1, 0.9, 1, 1.1, 0.9, 1].map((r, i) => row(i + 1, r));
  it("a persistent shift after the baseline raises a hint that names the PR and says it is not a conclusion", () => {
    const rows = [...base, ...Array.from({ length: 8 }, (_, i) => row(11 + i, 2.5))];
    const c = cusum(rows);
    assert.equal(c.signal.direction, "вгору");
    assert.ok(c.signal.pr >= 11);
    const text = renderDashboardB({ shares: null, rate: null, forecast: null, corridor: [], cusum: c }).join("\n");
    assert.match(text, /а не висновок/);
  });
  it("a stable series gives no signal", () => {
    assert.equal(cusum([...base, row(11, 1), row(12, 1.05)]).signal, null);
  });
  it("empty and single-point input: no value and the reason, no division by zero", () => {
    assert.equal(cusum([]).reason.includes("needs more"), true);
    assert.equal(cusum([row(1, 1)]).signal, null);
    assert.equal(cusum([row(1, 1)]).mu, null);
  });
  it("a baseline without spread gives no signal and says so", () => {
    const flat = Array.from({ length: 12 }, (_, i) => row(i + 1, 1));
    assert.match(cusum(flat).reason, /σ = 0/);
  });
  it("PRs with a zero diff or no P50 are skipped, not turned into ln(0)", () => {
    const c = cusum([...base, { pr: 99, at: "2026-11-30T00:00:00Z", p50: 100, actual: 0 }]);
    assert.equal(c.skipped, 1);
    assert.equal(c.n, 10);
  });
  it("the output is deterministic: the same input twice gives the same lines", () => {
    const rows = [...base, ...Array.from({ length: 8 }, (_, i) => row(11 + i, 2.5))];
    assert.deepEqual(cusum(rows), cusum([...rows].reverse()));
  });
});

describe("PRC-02 дашборд «В» б): команда dashboard", () => {
  const PRICES = { version: "t", models: { m: { input: 1, cacheWrite: 1, cacheRead: 1, output: 1 } } };
  const run = (files, extra = []) => {
    const out = [];
    const code = main(["dashboard", "--jsonl", "j.jsonl", "--prices", "p.json", "--events", "e.json", ...extra], {
      stdout: (s) => out.push(s), stderr: () => {}, readFile: (p) => { if (p in files) return files[p]; throw Object.assign(new Error("x"), { code: "ENOENT" }); },
    });
    return { code, out: out.join("\n") };
  };
  const base = { "p.json": JSON.stringify(PRICES), "e.json": JSON.stringify({ events: [] }) };
  it("without the limit and forecast journals every part of б) says «немає даних»", () => {
    const r = run({ ...base, "j.jsonl": "" });
    assert.equal(r.code, 0);
    assert.match(r.out, /## Частки токенів за тиждень ліміту\n\nНемає даних/);
    assert.match(r.out, /журналу прогнозів \(`--forecasts`\) не задано/);
  });
  it("with the journals it prints the shares, the rate and the forecast table", () => {
    const rec = JSON.stringify(pr(1, "робота", [day("2026-12-02", 400)]));
    const files = { ...base, "j.jsonl": `${rec}\n${JSON.stringify(lead("2026-12-02", 100))}`, "l.jsonl": JSON.stringify(snap("2026-12-03", WEEK1, 10, 5000)), "f.jsonl": "" };
    const r = run(files, ["--limits", "l.jsonl", "--forecasts", "f.jsonl"]);
    assert.equal(r.code, 0);
    assert.match(r.out, /\| 2026-12-06 \| 0,5 \| 80,0 % \| 20,0 % \| 0,0 % \| 20,0 % \|/);
    assert.match(r.out, /\| 10,0 \| 5,0 \| 0,5 \|/);
    assert.match(r.out, /немає розв'язаних прогнозів/);
  });
  it("an unreadable --limits file exits 1", () => {
    assert.equal(run({ ...base, "j.jsonl": "" }, ["--limits", "nope.jsonl"]).code, 1);
  });
});
