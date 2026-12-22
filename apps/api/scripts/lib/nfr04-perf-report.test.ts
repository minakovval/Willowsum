import pg from "pg";
import { describe, expect, it } from "vitest";
import {
  compare,
  normaliseSql,
  optimisationPlan,
  percentile,
  renderMarkdown,
  summarise,
  type Report,
  type Sample,
} from "./perf-report.ts";
import { installProbe } from "./query-probe.ts";

const THRESHOLDS = { read: 300, "list-page": 500, write: 500 };
const scenario = { name: "list-page-first", kind: "list-page" as const, request: "GET /v1/transactions" };
const samples = (times: readonly number[], status = 200): Sample[] =>
  times.map((ms) => ({ ms, status, statements: [{ sql: "SELECT ?", ms: ms / 2 }], items: 50 }));
const report = (scenarios: Report["scenarios"]): Report => ({
  label: "test",
  startedAt: "2026-12-22T00:00:00.000Z",
  commit: "abc",
  environment: { CPU: "4" },
  differencesFromProduction: ["different"],
  dataSet: { транзакцій: 100000 },
  scenarios,
});

describe("NFR-04@accounts FR 4: the arithmetic of the speed report", () => {
  it("NFR-04@accounts FR 4: p50, p95 and p99 are the nearest-rank percentiles of the samples", () => {
    const times = Array.from({ length: 100 }, (_, i) => 100 - i);
    expect([50, 95, 99].map((p) => percentile(times, p))).toEqual([50, 95, 99]);
    expect(percentile([7], 99)).toBe(7);
    expect(percentile([1, 2, 3], 50)).toBe(2);
    expect(() => percentile([], 50)).toThrow();
  });

  it("NFR-04@accounts FR 4: a p95 above the threshold or one failed request is not a pass", () => {
    expect(summarise(scenario, samples([500, 500]), THRESHOLDS)).toMatchObject({ p95: 500, pass: true });
    expect(summarise(scenario, samples([500, 501]), THRESHOLDS).pass).toBe(false);
    expect(summarise(scenario, samples([500, 500.04]), THRESHOLDS).pass).toBe(false);
    expect(summarise(scenario, samples([1, 1], 401), THRESHOLDS)).toMatchObject({
      errors: 2,
      errorStatuses: [401],
      pass: false,
    });
  });

  it("NFR-04@accounts FR 4: the probe counts each statement and keeps its text without literals or parameters", async () => {
    const prototype = pg.Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
    const original = prototype.query;
    prototype.query = (...args: unknown[]) => {
      const last = args.at(-1);
      if (typeof last === "function") return void (last as () => void)();
      return Promise.resolve();
    };
    const seen: string[] = [];
    const remove = installProbe((s) => seen.push(s.sql));
    try {
      const sql = "SELECT * FROM t2 WHERE name = 'Секрет ''1''' AND n > 42.5 AND id = $1 -- 'x@example.com'";
      await prototype.query(sql, ["x@example.com"]);
      prototype.query({ text: "SELECT $$person@example.com$$, E'a\\'b'" }, () => undefined);
      await new Promise((r) => setImmediate(r));
    } finally {
      remove();
      prototype.query = original;
    }
    expect(seen.sort()).toEqual(["SELECT * FROM t2 WHERE name = ? AND n > ? AND id = $1", "SELECT ?, ?"]);
    expect(normaliseSql("SELECT 1")).toBe("SELECT ?");
    // A standard string ends at its quote even after a backslash; only E'…' has backslash escapes.
    expect(normaliseSql("a ILIKE $1 ESCAPE '\\' AND b = 'secret' AND c = 'x'")).toBe(
      "a ILIKE $1 ESCAPE ? AND b = ? AND c = ?",
    );
  });

  it("NFR-04@accounts AC2: the report names p95, statement counts, slowest statements, a plan and the change since the previous run", () => {
    const before = report([summarise(scenario, samples([100]), THRESHOLDS)]);
    const now = report([
      summarise(scenario, samples([900]), THRESHOLDS),
      summarise({ name: "accounts", kind: "read", request: "GET /v1/accounts" }, samples([10]), THRESHOLDS),
    ]);
    expect(compare(now, before)).toEqual([
      { name: "list-page-first", before: 100, after: 900, queriesBefore: 1, queriesAfter: 1 },
      { name: "accounts", before: null, after: 10, queriesBefore: null, queriesAfter: 1 },
    ]);
    expect(optimisationPlan(now)).toEqual([expect.stringContaining("list-page-first: p95 900 мс")]);
    expect(optimisationPlan(before)).toEqual([expect.stringContaining("Жоден сценарій")]);
    const text = renderMarkdown(now, before);
    for (const part of [
      "| list-page-first | 900 | 900 | 900 | 1/1 | 500 | понад поріг |",
      "450 мс: `SELECT ?`",
    ])
      expect(text).toContain(part);
    expect(text).toContain("| list-page-first | 100 | 900 | 1 | 1 |");
    expect(text).toContain("## План оптимізації");
    expect(renderMarkdown(now)).toContain("Попереднього звіту немає");
  });
});
