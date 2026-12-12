import { test } from "node:test";
import assert from "node:assert/strict";
import { compose, marker, parseSessions, pendingTexts, plan, recordsCost, sessionsOfDay, isDate } from "../lib.mjs";
import { collect, main, publish } from "../index.mjs";

const D = "2026-12-10";
const prices = { version: "t", models: { opus: { input: 10, cacheWrite: 10, cacheRead: 1, output: 50 }, sonnet: { input: 1, cacheWrite: 1, cacheRead: 1, output: 1 } } };
const body180 = ["## Сесії", "| Сесія | Період | ≈ USD | Примітка |", "| --- | --- | ---: | --- |", "| ведучий 9 | 2026-12-10 07:50 → 11:10 UTC | 1 110,5 | x |", "| ведучий 8 | 2026-12-09 → 2026-12-10 | 70 | y |", "", "## PR", "| a |"].join("\n");
const prA = { number: 7, title: "Web screen", html_url: "https://example.test/7", merged_at: `${D}T10:00:00Z`, updated_at: `${D}T10:00:00Z` };
const prB = { number: 8, title: "Docs", html_url: "https://example.test/8", merged_at: `${D}T11:00:00Z`, updated_at: `${D}T11:00:00Z` };
const records = [
  { schema: 2, kind: "lead-day", date: D, tokens: [{ model: "opus", input: 0, cacheWrite: 0, cacheRead: 1_000_000, output: 100_000 }] },
  { schema: 2, kind: "pr", pr: 7, days: [{ date: D, input: 0, cacheWrite: 0, cacheRead: 100, output: 0 }, { date: "2026-12-11", input: 0, cacheWrite: 0, cacheRead: 100, output: 0 }], tokens: [{ model: "sonnet", input: 0, cacheWrite: 0, cacheRead: 2_000_000, output: 0 }] },
];
const full = (over = {}) => ({ prs: { value: [prA, prB] }, web: { value: new Map([[7, true], [8, false]]) }, sessions: { value: parseSessions(body180) }, records: { value: records }, prices, pending: { value: [] }, ...over });

test("sessions table: rows and ≈ USD with a space and a decimal comma", () => {
  const rows = parseSessions(body180);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].usd, 1110.5);
  assert.deepEqual(sessionsOfDay(rows, D).map((r) => r.session), ["ведучий 9"]);
  assert.equal(parseSessions("no table"), null);
});

test("records cost: lead day in full, a PR record by the day's share of tokens", () => {
  const c = recordsCost(records, prices, D);
  assert.equal(c.records, 2);
  assert.ok(Math.abs(c.usd - (1 + 5 + 1)) < 1e-9); // 1M cacheRead*1 + 100k out*50 = 6; PR 2 USD * half = 1
  assert.equal(recordsCost(records, prices, "2026-01-01"), null);
});

test("full summary: merged PRs, apps/web list, cost, marker", () => {
  const t = compose(D, full());
  assert.ok(t.startsWith(marker(D)));
  assert.match(t, /Злито PR: 2/);
  assert.match(t, /\[#7\]\(https:\/\/example\.test\/7\) Web screen/);
  assert.match(t, /Надійного розділу «що натиснути»/);
  assert.match(t, /≈ 1 110,5 USD|≈ 1110,5 USD/);
  assert.doesNotMatch(t, /немає даних/);
  const click = t.split("### Що власник")[1].split("###")[0];
  assert.match(click, /#7/);
  assert.doesNotMatch(click, /#8/);
});

test("every missing source is an explicit «немає даних» line", () => {
  const t = compose("2026-01-01", full({ prs: { error: "HTTP 502" }, sessions: { value: null }, records: { error: "not JSON" }, pending: { error: "немає файла" } }));
  for (const part of ["злиті PR: HTTP 502", "без переліку злитих PR", "немає таблиці «Сесії»", "token-report.jsonl: not JSON", "ARTIFACTS.md: немає файла"]) assert.match(t, new RegExp(`немає даних: [^\\n]*${part}`));
  const none = compose("2026-01-01", full({ prs: { value: [] }, web: { value: new Map() } }));
  assert.match(none, /немає даних: у «Сесіях» #180 немає рядка за 2026-01-01/);
  assert.match(none, /немає даних: у docs\/metrics\/token-report.jsonl немає записів/);
  assert.match(none, /Злитих PR за добу: 0/);
});

test("pending UI texts: resolved history lines are not counted", () => {
  const md = ["> Рішення: позначку «варіант від агента, потребує погодження» знято", "- Назва — варіант від агента, потребує погодження", "ok"].join("\n");
  assert.deepEqual(pendingTexts(md).map((p) => p.line), [2]);
  assert.match(compose(D, full({ pending: { value: pendingTexts(md) } })), /рядок 2: Назва/);
});

test("idempotent: a comment of the date is updated, another date adds a new one", async () => {
  assert.deepEqual(plan([{ id: 1, body: "x" }, { id: 2, body: `${marker(D)}\nold` }], D), { action: "update", id: 2 });
  assert.deepEqual(plan([{ id: 2, body: marker(D) }], "2026-12-11"), { action: "create" });
  const calls = [];
  const api = async (path, o = {}) => {
    calls.push(`${o.method ?? "GET"} ${path.split("?")[0]}`);
    if ((o.method ?? "GET") === "GET") return [{ id: 55, body: marker(D) }];
    return { id: 99 };
  };
  assert.match(await publish(api, "o/r", D, "new"), /оновлено коментар 55/);
  assert.ok(calls.includes("PATCH /repos/o/r/issues/comments/55"));
  assert.ok(!calls.some((c) => c.startsWith("POST")));
  const api2 = async (path, o = {}) => ((o.method ?? "GET") === "GET" ? [] : (calls.push(`${o.method} ${path}`), { id: 99 }));
  assert.match(await publish(api2, "o/r", D, "new"), /додано коментар 99/);
});

test("collect and main --dry-run on a fixture API without network", async () => {
  const readText = (p) => (p.endsWith("token-report.jsonl") ? records.map((r) => JSON.stringify(r)).join("\n") : p.endsWith("prices.json") ? JSON.stringify(prices) : "> знято: варіант від агента, потребує погодження\n");
  const api = async (path) => {
    if (path.includes("/pulls?")) return [prA, prB];
    if (path.includes("/pulls/7/files")) return [{ filename: "apps/web/src/a.tsx" }];
    if (path.includes("/pulls/8/files")) return [{ filename: "docs/a.md" }];
    if (path.includes("/issues/180")) return { body: body180 };
    throw new Error(`HTTP 404 ${path}`);
  };
  const lines = [];
  assert.equal(await main(["--dry-run", "--date", D], { api, out: (s) => lines.push(s), readText }), 0);
  assert.match(lines.join("\n"), /Злито PR: 2/);
  const data = await collect(async () => { throw new Error("HTTP 500"); }, "o/r", D, { readText });
  assert.match(data.prs.error, /HTTP 500/);
  assert.equal(await main(["--date", "bad"], { api, out: () => {}, readText }), 2);
  assert.ok(isDate(D) && !isDate("2026-13-40"));
});
