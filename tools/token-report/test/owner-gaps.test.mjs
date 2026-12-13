// Створено: 2026-12-12
// Gap warning for the owner's sessions (owner, 2026-12-12, docs/decisions/log/2026-12-12-owner-sessions-automation.md).
// Synthetic data only; no network. Run: node --test 'tools/token-report/**/*.test.mjs'
import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import { main } from "../lib.mjs";
import { dayBefore, ownerGaps } from "../owner.mjs";
import { renderDashboardB } from "../dashboard-b.mjs";

const rec = (date) => ({ kind: "owner-session", date });
const line = (date) => JSON.stringify({ schema: 2, kind: "owner-session", date, source: "cloud", session: `s-${date}`, title: null, purpose: "", tokens: [{ model: "opus", input: 1, cacheWrite: 0, cacheRead: 10, output: 1 }], output: 1, usd: 1 });

describe("ownerGaps", () => {
  it("lists the days without an owner-session record, from the accounting start", () => {
    assert.deepEqual(ownerGaps([rec("2026-12-11"), rec("2026-12-13"), { kind: "lead-day", date: "2026-12-12" }], { to: "2026-12-14" }), ["2026-12-12", "2026-12-14"]);
  });
  it("is empty when every day has a record; empty range when to is before from", () => {
    assert.deepEqual(ownerGaps([rec("2026-12-11"), rec("2026-12-12")], { to: "2026-12-12" }), []);
    assert.deepEqual(ownerGaps([], { to: "2026-12-10" }), []);
  });
  it("crosses a month end and rejects a bad date", () => {
    assert.deepEqual(ownerGaps([], { from: "2026-12-30", to: "2027-01-01" }), ["2026-12-30", "2026-12-31", "2027-01-01"]);
    assert.throws(() => ownerGaps([], { to: "tomorrow" }), /YYYY-MM-DD/);
  });
  it("dayBefore is the previous UTC day", () => {
    assert.equal(dayBefore("2026-12-12T00:30:00Z"), "2026-12-11");
    assert.equal(dayBefore("2027-01-01"), "2026-12-31");
  });
});

describe("owner-gaps command", () => {
  const run = (argv, text) => {
    const out = [];
    const code = main(argv, { stdout: (s) => out.push(s), stderr: () => {}, readFile: () => text, now: () => new Date("2026-12-13T10:00:00Z"), gh: () => assert.fail("no gh") });
    return { code, out: out.join("\n") };
  };
  it("exit 1 and names the missing days; today is not counted", () => {
    const r = run(["owner-gaps", "--jsonl", "x"], `${line("2026-12-11")}\n`);
    assert.equal(r.code, 1);
    assert.match(r.out, /1 дн\.: 2026-12-12\./);
    assert.doesNotMatch(r.out, /2026-12-13/);
  });
  it("exit 0 when no gaps", () => {
    const r = run(["owner-gaps", "--jsonl", "x"], `${line("2026-12-11")}\n${line("2026-12-12")}\n`);
    assert.equal(r.code, 0);
    assert.match(r.out, /кожен день/);
  });
  it("--from and --to are honoured; without --jsonl it is a usage error", () => {
    assert.equal(run(["owner-gaps", "--jsonl", "x", "--from", "2026-12-12", "--to", "2026-12-12"], `${line("2026-12-12")}\n`).code, 0);
    assert.equal(run(["owner-gaps"], "").code, 1);
  });
});

describe("dashboard block", () => {
  const base = { shares: null, rate: null, forecast: null, corridor: [], cusum: { reason: "x" } };
  it("shows the gaps; says so when none; omitted when the field is absent", () => {
    assert.ok(renderDashboardB({ ...base, ownerGaps: ["2026-12-12"] }).join("\n").includes("за 1 дн.: 2026-12-12"));
    assert.ok(renderDashboardB({ ...base, ownerGaps: [] }).join("\n").includes("Кожен день від 2026-12-11"));
    assert.ok(!renderDashboardB(base).join("\n").includes("Облік сесій власника"));
  });
});

// Real `get_session` shape (lead brief 2026-12-12): the repo is in sources[].git_repository.url and
// outcomes[].git_repository.git_info.repo, deeper than the old depth limit.
describe("cloudInScope: the real get_session shape", () => {
  const real = (url, repo, title = "Переробка дашборду розробки") => ({ ccr: { id: "session_01Real", title, updated_at: "2026-12-12T10:00:00Z", session_context: { sources: [{ git_repository: { url } }], outcomes: [{ git_repository: { git_info: { repo, branches: ["claude/x"] } } }] } } });
  it("a Willowsum session without «willowsum» in the title counts", async () => {
    const { cloudInScope } = await import("../owner.mjs");
    assert.equal(cloudInScope(real("https://github.com/minakovval/Willowsum", "minakovval/Willowsum")), true);
    assert.equal(cloudInScope({ ccr: { title: "Інше", session_context: { outcomes: [{ git_repository: { git_info: { repo: "minakovval/Willowsum" } } }] } } }), true);
  });
  it("a foreign repository is still skipped", async () => {
    const { cloudInScope } = await import("../owner.mjs");
    assert.equal(cloudInScope(real("https://github.com/someone/other", "someone/other")), false);
  });
});

describe("cloud snapshot is cumulative: only the growth is counted on a later day", () => {
  const snap = (cr, out, usd, at) => JSON.stringify({ id: "session_01Long", ccr: { title: "Willowsum x", updated_at: at, external_metadata: { usage: { cache_read_tokens: cr, output_tokens: out, cost_usd: usd } } } });
  const run = (argv, files) => {
    const out = [];
    const err = [];
    const code = main(argv, { stdout: (s) => out.push(s), stderr: (s) => err.push(s), readFile: (p) => files[p] ?? fs.readFileSync(p, "utf8"), exists: (p) => p in files, writeFile: () => {}, gh: () => assert.fail("no gh") });
    return { code, out: out.join("\n"), err: err.join("\n"), lines: out };
  };
  const day1 = JSON.stringify({ schema: 2, kind: "owner-session", date: "2026-12-11", source: "cloud", session: "session_01Long", title: null, purpose: "", tokens: [{ model: "unknown", input: 0, cacheWrite: 0, cacheRead: 1000, output: 100 }], output: 100, usd: 1 });
  it("day 2 record = snapshot minus the earlier record; no growth → skipped", () => {
    const files = { j: `${day1}\n`, a: snap(1500, 160, 1.75, "2026-12-12T08:00:00Z"), b: snap(1000, 100, 1, "2026-12-12T08:00:00Z") };
    const r = run(["owner-day", "--date", "2026-12-12", "--cloud", "a", "--jsonl", "j", "--dry-run"], files);
    const rec = JSON.parse(r.lines[0]);
    assert.equal(rec.tokens[0].cacheRead, 500);
    assert.equal(rec.output, 60);
    assert.equal(rec.usd, 0.75);
    const r2 = run(["owner-day", "--date", "2026-12-12", "--cloud", "b", "--jsonl", "j", "--dry-run"], files);
    assert.match(r2.err, /no growth/);
  });
});
