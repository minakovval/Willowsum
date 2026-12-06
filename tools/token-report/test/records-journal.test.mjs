// Створено: 2026-12-03
// PRC-02, А2 (owner, 2026-12-03, SP standard and full tracking): the JSONL record of a PR and of the lead's day, the
// #180 extra columns, the Markdown view, the forecast and weekly-limit journals with `journal-check`.
// Synthetic fixtures only (built in a temp dir); no network (`gh` and `git` are fakes).
// Run: node --test 'tools/token-report/**/*.test.mjs'
import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { appendOnlyErrors, closedBeforeWorkErrors, forecastErrors, journalErrors, JOURNALS, limitErrors, recordsErrors } from "../journal.mjs";
import { main } from "../lib.mjs";
import { closedItems, diffLines, fileKind, costOf, FAMILIES, leadDayRecord, modelFamily, processVersion, prRecord, readPlanRow, readSp, readWorkKind, renderView, splitTokens, spOfLines } from "../records.mjs";
import { FABLE, FAMILY_OF, HAIKU, OPUS, SONNET } from "./ids.mjs";

const fx = (name) => fileURLToPath(new URL(`fixtures/${name}`, import.meta.url));
const j = (o) => JSON.stringify(o);
const tmp = () => fs.mkdtempSync(`${process.env.TMPDIR ?? "/tmp"}/a2-`);

function run(argv, io = {}) {
  const out = [];
  const err = [];
  const code = main(argv, { stdout: (s) => out.push(s), stderr: (s) => err.push(s), gh: () => assert.fail("gh must not be called"), ...io });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

const usage = (cacheRead, output = 100) => ({ input_tokens: 1, cache_creation_input_tokens: 10, cache_read_input_tokens: cacheRead, output_tokens: output });
const msg = (id, model, ts, cacheRead, output) => j({ type: "assistant", timestamp: ts, message: { id, model, usage: usage(cacheRead, output) } });
const BODY = [
  "## Що змінено",
  "- **SP:** 5 (P10 600 · P50 1 000 · P90 1 800 рядків)",
  "- Рядок плану: poc-wave-2.md №14",
  "- Вид роботи: робота",
].join("\n");
const FILES = [
  { filename: "apps/api/src/budget.ts", additions: 300, deletions: 20 },
  { filename: "apps/api/test/budget.test.ts", additions: 200, deletions: 0, patch: "@@\n+test('BUD-03@PoC AC2: limit', () => {});\n+// BUD-03@PoC FR1-2\n-test('BUD-01 AC9 old')" },
  { filename: "docs/requirements/budget/BUD-03.poc.md", additions: 400, deletions: 400 },
  { filename: "docs/requirements/budget/BUD-03.md", additions: 30, deletions: 5 },
  { filename: "pnpm-lock.yaml", additions: 1000, deletions: 900 },
];

describe("А2: the PR record (owner, 2026-12-03, «рядок PR»)", () => {
  it("criterion «actual diff test/src/doc without generated files»: one list of generated paths", () => {
    assert.deepEqual(diffLines(FILES), { test: 200, src: 320, doc: 35, generated: 2700 });
    assert.equal(fileKind("packages/api-contract/src/schema.ts"), "generated");
    assert.equal(fileKind("packages/ui/src/__snapshots__/Button.test.tsx.snap"), "generated");
    assert.equal(fileKind("docs/requirements/budget/BUD-03.fingerprints.json"), "generated");
    assert.equal(fileKind("packages/ui/src/Button.spec.tsx"), "test");
    assert.equal(fileKind("README.md"), "doc");
  });

  it("criterion «closed item IDs»: the mentions in the added lines of the test files only", () => {
    assert.deepEqual(closedItems(FILES), ["BUD-03@PoC AC2", "BUD-03@PoC FR1", "BUD-03@PoC FR2"]);
    assert.deepEqual(closedItems([{ filename: "apps/api/test/big.test.ts", additions: 5000, deletions: 0 }]), [], "no patch: nothing");
  });

  it("criterion «SP and P10/P50/P90 from the PR body»: the line format; a missing line is a warning", () => {
    assert.deepEqual(readSp(BODY), { value: { sp: 5, p10: 600, p50: 1000, p90: 1800 } });
    assert.deepEqual(readSp("SP: 3 (P10 200; P50 400; P90 700)").value, { sp: 3, p10: 200, p50: 400, p90: 700 });
    assert.equal(readSp("no line").value, null);
    assert.match(readSp("no line").warning, /no line «SP:/);
    assert.match(readSp("SP: 4 (P10 1 · P50 2 · P90 3 рядків)").warning, /not SP ∈/);
    const off = readSp("SP: 8 (P10 600 · P50 1 000 · P90 1 800 рядків)");
    assert.equal(off.value.sp, 8, "kept as written");
    assert.match(off.warning, /differs from the standard .* \(5\)/);
    assert.deepEqual([100, 1000, 3500].map(spOfLines), [1, 5, 13]);
  });

  it("criterion «plan row, work kind, process version»", () => {
    assert.equal(readPlanRow(BODY), "poc-wave-2.md №14");
    assert.equal(readWorkKind("Вид роботи: зміна обсягу"), "зміна обсягу");
    assert.equal(readWorkKind("Вид роботи: інше"), null);
    const events = [{ at: "2026-12-03T14:03Z" }, { at: "2026-12-03T14:03Z", process: "1" }, { at: "2026-12-10T09:00Z", process: "2" }];
    assert.equal(processVersion(events, "2026-12-01T00:00:00Z"), "0");
    assert.equal(processVersion(events, "2026-12-05T00:00:00Z"), "1");
    assert.equal(processVersion(events, "2026-12-10T09:00:00Z"), "2");
  });

  it("criterion «tokens by role × model, split by working day (UTC)»; advisor calls under their own model", () => {
    const calls = [
      { role: "a", model: SONNET, at: Date.parse("2026-12-03T23:50:00Z"), usage: usage(1000) },
      { role: "a", model: SONNET, at: Date.parse("2026-12-04T00:10:00Z"), usage: usage(2000), advisors: [{ model: OPUS, usage: usage(500) }] },
      { role: "r", model: OPUS, at: NaN, usage: usage(7) },
    ];
    const { tokens, days } = splitTokens(calls);
    assert.deepEqual(tokens.map((t) => [t.role, t.model, t.cacheRead]), [["a", "opus", 500], ["a", "sonnet", 3000], ["r", "opus", 7]]);
    assert.deepEqual(days.map((d) => [d.date, d.cacheRead]), [["2026-12-03", 1000], ["2026-12-04", 2500], ["—", 7]]);
  });

  it("a record without the PR from GitHub keeps nulls and warns; the work kind falls back on the PR type", () => {
    const { record, warnings } = prRecord({ pr: "#7", type: "процес", rounds: 1, ci: 3.14, at: NaN, calls: [], events: [] });
    assert.deepEqual([record.sp, record.diff, record.items, record.work, record.process, record.ci], [null, null, [], "накладні", null, 3.1]);
    assert.match(warnings.join(), /could not be read/);
    const noPlan = prRecord({ pr: "#8", type: "вимоги", rounds: 1, ci: 0, at: 0, calls: [], events: [], meta: { body: "", files: [] } });
    assert.equal(noPlan.record.work, "зміна обсягу");
    assert.match(noPlan.warnings.join("\n"), /no line «SP:[\s\S]*no line «Рядок плану/);
  });
});

/** A session with one author (#301, two UTC days) and a #180 body with the three А2 columns after «Примітка». */
function session({ extraColumns = true } = {}) {
  const dir = tmp();
  const sub = `${dir}/lead/subagents`;
  fs.mkdirSync(sub, { recursive: true });
  fs.writeFileSync(`${sub}/agent-a1.meta.json`, j({ agentType: "pr-author", description: "Author PR #301", model: "sonnet", finished: true }));
  fs.writeFileSync(
    `${sub}/agent-a1.jsonl`,
    [
      j({ type: "user", timestamp: "2026-12-03T23:00:00Z", message: { role: "user", content: "implement" } }),
      msg("m1", SONNET, "2026-12-03T23:30:00Z", 1_000_000, 1000),
      msg("m2", SONNET, "2026-12-04T00:30:00Z", 2_000_000, 1000),
    ].join("\n"),
  );
  let body = fs.readFileSync(fx("body180.md"), "utf8");
  if (extraColumns) {
    body = body
      .replace("| CI, хв | Примітка |\n", "| CI, хв | Примітка | SP | Рядки test/src/doc | Вид роботи |\n")
      .replace("| ---: | --- |\n| #101", "| ---: | --- | --- | --- | --- |\n| #101");
  }
  fs.writeFileSync(`${dir}/body.md`, body);
  fs.writeFileSync(`${dir}/events.json`, j({ schema: 2, events: [{ at: "2026-12-03T14:03Z", pr: 945, process: "1" }] }));
  return { dir, sub };
}

const runsJson = fs.readFileSync(fx("runs.json"), "utf8");
const gh = (calls = []) => (args) => {
  const path = args.at(-1);
  calls.push(path);
  if (path.includes("/pulls?state=all")) return j([{ number: 301, head: { ref: "b301" } }]);
  if (path.endsWith("/pulls/301")) return j({ number: 301, body: BODY, head: { ref: "b301" } });
  if (path.includes("/pulls/301/files")) return j([FILES.slice(0, 3), FILES.slice(3)]);
  return runsJson;
};

describe("А2: batch --jsonl and the #180 extra columns (migration: old rows stay)", () => {
  it("appends the schema-2 record and fills the columns the header names after «Примітка»", () => {
    const { dir, sub } = session();
    const calls = [];
    const args = ["batch", "--subagents", sub, "--body", `${dir}/body.md`, "--since", "2026-12-03T00:00:00Z", "--events", `${dir}/events.json`, "--jsonl", `${dir}/t.jsonl`];
    const r = run(args, { gh: gh(calls) });
    assert.equal(r.code, 0, r.err);
    assert.ok(calls.some((c) => c.includes("pulls/301/files")), "the files come from GitHub");
    const body = fs.readFileSync(`${dir}/body.md`, "utf8");
    assert.match(body, /\n\| #101 \| код \| 1 \|.* автор 100; `a \\\| b` у примітці \|\n/, "an old row is unchanged");
    assert.match(body, /\n\| #301 \| код \| 1 \| 3,0 \|.*\| 5 \(600–1800\) \| 200\/320\/35 \| робота \|\n/);
    const [rec] = fs.readFileSync(`${dir}/t.jsonl`, "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(rec.schema, 2);
    assert.equal(rec.process, "1");
    assert.equal(rec.plan, "poc-wave-2.md №14");
    assert.deepEqual(rec.items, ["BUD-03@PoC AC2", "BUD-03@PoC FR1", "BUD-03@PoC FR2"]);
    assert.deepEqual(rec.tokens.map((t) => [t.role, t.model, t.cacheRead]), [["a", "sonnet", 3_000_000]]);
    assert.deepEqual(rec.days.map((d) => [d.date, d.cacheRead]), [["2026-12-03", 1_000_000], ["2026-12-04", 2_000_000]]);
    const again = run(args, { gh: gh() });
    assert.equal(again.code, 0, again.err);
    assert.equal(fs.readFileSync(`${dir}/t.jsonl`, "utf8").trim().split("\n").length, 1, "one record per PR");
  });

  it("an 11-column header (before the migration) gets no extra cells and no GitHub reads without --jsonl", () => {
    const { dir, sub } = session({ extraColumns: false });
    const calls = [];
    const r = run(["batch", "--subagents", sub, "--body", `${dir}/body.md`, "--since", "2026-12-03T00:00:00Z", "--dry-run"], { gh: gh(calls) });
    assert.equal(r.code, 0, r.err);
    assert.ok(!calls.some((c) => c.includes("/files")));
    assert.match(r.out, /\| #301 \| код \|[^\n]*\| [^|\n]+ \|$/m);
    assert.equal(r.out.split("\n").find((l) => l.startsWith("| #301")).split(" | ").length, 11);
  });

  it("--work overrides the body; an unknown kind is an error", () => {
    const { dir, sub } = session();
    const ok = run(["batch", "--subagents", sub, "--body", `${dir}/body.md`, "--since", "2026-12-03T00:00:00Z", "--events", `${dir}/events.json`, "--work", "#301=накладні", "--dry-run"], { gh: gh() });
    assert.equal(ok.code, 0, ok.err);
    assert.match(ok.out, /"work":"накладні"/);
    const bad = run(["batch", "--subagents", sub, "--body", `${dir}/body.md`, "--since", "2026-12-03T00:00:00Z", "--work", "#301=інше", "--dry-run"], { gh: gh() });
    assert.notEqual(bad.code, 0);
    assert.match(bad.err, /must be one of робота, накладні, зміна обсягу/);
  });
});

describe("А2: lead-day and view", () => {
  it("criterion «daily сам ведучий»: the lead's own calls of one UTC day by model; sidechain records skipped", () => {
    const dir = tmp();
    fs.writeFileSync(
      `${dir}/lead.jsonl`,
      [
        msg("l1", OPUS, "2026-12-02T23:59:00Z", 9, 1),
        msg("l2", OPUS, "2026-12-03T08:00:00Z", 400_000, 10),
        msg("l3", SONNET, "2026-12-03T09:00:00Z", 100_000, 10),
        j({ type: "assistant", isSidechain: true, timestamp: "2026-12-03T09:30:00Z", message: { id: "x", model: OPUS, usage: usage(5) } }),
      ].join("\n"),
    );
    const r = run(["lead-day", `${dir}/lead.jsonl`, "--date", "2026-12-03", "--jsonl", `${dir}/t.jsonl`]);
    assert.equal(r.code, 0, r.err);
    const rec = JSON.parse(fs.readFileSync(`${dir}/t.jsonl`, "utf8"));
    assert.deepEqual(rec.tokens.map((t) => t.model), ["opus", "sonnet"], "the lead-day record stores the family");
    assert.deepEqual(rec, leadDayRecord("2026-12-03", [
      { model: OPUS, at: 0, usage: usage(400_000, 10) },
      { model: SONNET, at: 0, usage: usage(100_000, 10) },
    ]));
    assert.notEqual(run(["lead-day", `${dir}/lead.jsonl`]).code, 0, "--date is required");
  });

  it("view: Markdown only from the records, USD by the versioned price table; an unknown model is «—»", () => {
    const dir = tmp();
    const pr = prRecord({ pr: "#301", type: "код", rounds: 1, ci: 10, at: Date.parse("2026-12-03T23:30:00Z"), events: [], meta: { body: BODY, files: FILES }, calls: [{ role: "a", model: SONNET, at: Date.parse("2026-12-03T23:30:00Z"), usage: usage(1_000_000, 0) }] }).record;
    pr.plan = "a | b";
    const lead = leadDayRecord("2026-12-03", [{ model: HAIKU, at: 0, usage: usage(1) }]);
    fs.writeFileSync(`${dir}/t.jsonl`, `${j(pr)}\n${j(lead)}\n`);
    const r = run(["view", "--jsonl", `${dir}/t.jsonl`]);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /^Ціни: версія 2026-12-04\./);
    // sonnet: 1 input × 2 + 10 cache write × 2,5 + 1 M cache read × 0,1 → 0,10 USD
    assert.match(r.out, /\| #301 \| робота \| 0 \| a \\\| b \| 5 \(600–1800\) \| 200\/320\/35 \| 3 \| 1,0 \| 0,10 \| 12-03 1,0 \|/);
    assert.match(r.out, /\| сам ведучий 2026-12-03 \| накладні \|.*\| — \| 2026-12-03 \|/);
    assert.deepEqual(renderView([], { version: "v" }).length, 4);
    fs.writeFileSync(`${dir}/bad.jsonl`, `${j({ schema: 1, kind: "pr" })}\n`);
    assert.match(run(["view", "--jsonl", `${dir}/bad.jsonl`]).err, /bad\.jsonl:1: not a schema-2 record/);
  });
});

const fLine = (date, over = {}) => ({
  schema: 1,
  date,
  at: `${date}T08:00:00Z`,
  process: "1",
  wave: "poc-wave-2",
  weekEnd: "2026-12-06",
  forecast: { pr20: { p50: 20, p80: 18 }, week: { p50: 30, p80: 25 }, wave: { p50: "2026-12-12", p80: "2026-12-16" } },
  dashboard: { pr20: 19, week: null, wave: "2026-12-14" },
  baseline: { pace5d: 6.5, week: 28, wave: null },
  ...over,
});
const lLine = (date, over = {}) => ({ schema: 1, date, at: `${date}T21:00:00Z`, weeklyUsedPct: 41.5, resetAt: "2026-12-06T10:00:00Z", projectTokens: 52_000_000, otherTokens: null, ...over });

describe("А2: the forecast and weekly-limit journals (append-only)", () => {
  it("schemas: a valid line has no errors; P80 is the cautious value; unknown fields are errors", () => {
    assert.deepEqual(forecastErrors(fLine("2026-12-03")), []);
    assert.deepEqual(limitErrors(lLine("2026-12-03")), []);
    assert.match(forecastErrors(fLine("2026-12-03", { forecast: { ...fLine("x").forecast, pr20: { p50: 20, p80: 22 } } })).join(), /P80 is the cautious count/);
    assert.match(forecastErrors(fLine("2026-12-03", { forecast: { ...fLine("x").forecast, wave: { p50: "2026-12-12", p80: "2026-12-10" } } })).join(), /cautious date/);
    assert.match(forecastErrors(fLine("2026-12-03", { at: "2026-12-04T01:00:00Z" })).join(), /same date/);
    assert.match(forecastErrors(fLine("2026-12-03", { actual: 3 })).join(), /unknown fields: actual/);
    assert.match(limitErrors(lLine("2026-12-03", { weeklyUsedPct: 101 })).join(), /0…100/);
    assert.match(limitErrors(lLine("2026-12-03", { resetAt: "2026-12-01T00:00:00Z" })).join(), /not before at/);
  });

  it("a journal: one line a day, in order, no blank lines", () => {
    const text = [fLine("2026-12-03"), fLine("2026-12-03"), fLine("2026-12-02")].map(j).join("\n") + "\n";
    const errs = journalErrors("forecast", text);
    assert.equal(errs.filter((e) => /one line a day/.test(e)).length, 2);
    assert.match(journalErrors("limits", `${j(lLine("2026-12-03"))}\n\n${j(lLine("2026-12-04"))}\n`).join(), /:2: not a JSON line/);
    assert.deepEqual(journalErrors("limits", ""), [], "an empty journal is valid");
  });

  it("token records: one per PR and per lead day", () => {
    const rec = j(leadDayRecord("2026-12-03", []));
    assert.match(recordsErrors(`${rec}\n${rec}\n`).join(), /a second record lead-day 2026-12-03/);
  });

  it("PRC-02 (#1028): token records take a family name only; an exact id or any other model is an error", () => {
    const day = (date, model) => j({ ...leadDayRecord(date, []), tokens: [{ role: "lead", model, input: 1, cacheWrite: 0, cacheRead: 0, output: 0 }] });
    const ok = FAMILIES.map((f, i) => day(`2026-12-0${i + 1}`, f)).join("\n") + "\n";
    assert.deepEqual(recordsErrors(ok), [], "every family name passes");
    assert.deepEqual(recordsErrors(`${day("2026-12-05", "unknown")}\n`), [], "a call with no model stays visible as «unknown»");
    for (const bad of [OPUS, "<synthetic>", "Opus", "gpt", "", null]) {
      const errs = recordsErrors(`${day("2026-12-05", bad)}\n`);
      assert.equal(errs.length, 1, String(bad));
      assert.match(errs[0], /lead-day 2026-12-05: model .* is not a family name \(opus, sonnet, fable, haiku\) or "unknown"/);
    }
    // the journal in the repository passes
    assert.deepEqual(recordsErrors(fs.readFileSync(new URL("../../../docs/metrics/token-report.jsonl", import.meta.url), "utf8")), []);
  });

  it("PRC-02 (#1302 review): what batch writes passes journal-check — a call with no model is «unknown», a zero-usage <synthetic> call adds no row", () => {
    const zero = { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 };
    const rec = leadDayRecord("2026-12-05", [
      { model: OPUS, at: 0, usage: usage(400_000, 10) },
      { model: "unknown", at: 0, usage: usage(1000, 5) },
      { model: "<synthetic>", at: 0, usage: zero },
    ]);
    assert.deepEqual(rec.tokens.map((t) => t.model), ["opus", "unknown"]);
    assert.equal(rec.tokens[1].output, 5, "only the unknown call's tokens, the synthetic one adds none");
    assert.deepEqual(recordsErrors(`${j(rec)}\n`), []);
    assert.deepEqual(leadDayRecord("2026-12-06", [{ model: "<synthetic>", at: 0, usage: zero }]).tokens, [], "a zero-usage <synthetic> call is no row");
    // a <synthetic> call with tokens keeps them, under «unknown»
    const odd = leadDayRecord("2026-12-06", [{ model: "<synthetic>", at: 0, usage: { ...zero, output_tokens: 7 } }]);
    assert.deepEqual(odd.tokens.map((t) => [t.model, t.output]), [["unknown", 7]]);
    assert.deepEqual(recordsErrors(`${j(odd)}\n`), []);
  });

  it("PRC-02 (#1028): test/ids.mjs lists the same families as the code, and each exact id maps to its family", () => {
    assert.deepEqual(Object.values(FAMILY_OF).sort(), [...FAMILIES].sort());
    for (const [id, fam] of Object.entries(FAMILY_OF)) assert.equal(modelFamily(id), fam, id);
    assert.deepEqual([FABLE, HAIKU, OPUS, SONNET].map((id) => FAMILY_OF[id]), ["fable", "haiku", "opus", "sonnet"]);
  });

  it("append-only: a base line changed or removed is an error; appended lines are fine", () => {
    const a = `${j(lLine("2026-12-03"))}\n`;
    const b = `${a}${j(lLine("2026-12-04"))}\n`;
    assert.deepEqual(appendOnlyErrors(a, b, "x"), []);
    assert.deepEqual(appendOnlyErrors(undefined, b, "x"), []);
    assert.match(appendOnlyErrors(b, a, "x").join(), /x:2: .* append-only/);
    assert.match(appendOnlyErrors(a, `${j(lLine("2026-12-03", { note: "fixed" }))}\n`, "x").join(), /x:1:/);
  });

  it("journal-check: the repository files are valid; --base proves append-only through git; exit 1 on errors", () => {
    const repo = run(["journal-check"], { gh: () => { throw new Error("offline"); } });
    assert.equal(repo.code, 0, repo.err);
    assert.match(repo.err, /GitHub API not available/);
    assert.match(repo.out, /journal-check: 3 files, 0 errors/);
    const root = tmp();
    fs.mkdirSync(`${root}/docs/metrics`, { recursive: true });
    const base = { [JOURNALS.forecast]: `${j(fLine("2026-12-03"))}\n`, [JOURNALS.limits]: `${j(lLine("2026-12-03"))}\n` };
    fs.writeFileSync(`${root}/${JOURNALS.forecast}`, `${base[JOURNALS.forecast]}${j(fLine("2026-12-04"))}\n`);
    fs.writeFileSync(`${root}/${JOURNALS.limits}`, `${j(lLine("2026-12-03", { weeklyUsedPct: 10 }))}\n`);
    fs.writeFileSync(`${root}/${JOURNALS.tokens}`, "");
    const git = (args, cwd) => {
      assert.equal(cwd, root);
      const [ref, path] = args[1].split(":");
      assert.equal(ref, "origin/main");
      if (!(path in base)) throw new Error("not on the base");
      return base[path];
    };
    const r = run(["journal-check", "--root", root, "--base", "origin/main"], { git });
    assert.equal(r.code, 1);
    assert.match(r.out, /3 files, 1 errors/);
    assert.match(r.err, /limit-snapshots\.jsonl:1: .* append-only/);
    fs.rmSync(`${root}/${JOURNALS.tokens}`);
    assert.match(run(["journal-check", "--root", root]).err, /token-report\.jsonl: missing/);
  });
});

describe("#1182: journal-check rejects a pr record whose PR was closed before its first day", () => {
  const rec = (pr, dates) => `${j({ schema: 2, kind: "pr", pr, at: "2026-12-03T10:00:00.000Z", days: dates.map((date) => ({ date })) })}\n`;
  const closed = { 3: "2026-11-20T09:00:00Z", 4: "2026-12-03T09:00:00Z", 5: null };
  it("closed 11-20, first day 12-03 → error; closed the same day, open, or unknown → none", () => {
    const text = rec(3, ["2026-12-04", "2026-12-03"]) + rec(4, ["2026-12-03"]) + rec(5, ["2026-12-03"]) + rec(6, ["2026-12-03"]);
    const errs = closedBeforeWorkErrors(text, (n) => closed[n]);
    assert.equal(errs.length, 1);
    assert.match(errs[0], /#3: the PR was closed 2026-11-20, before its first day 2026-12-03/);
  });
  it("CLI: gh unavailable → one warning, exit 0; gh answering → exit 1", () => {
    const root = tmp();
    fs.mkdirSync(`${root}/docs/metrics`, { recursive: true });
    fs.writeFileSync(`${root}/${JOURNALS.forecast}`, `${j(fLine("2026-12-03"))}\n`);
    fs.writeFileSync(`${root}/${JOURNALS.limits}`, `${j(lLine("2026-12-03"))}\n`);
    fs.writeFileSync(`${root}/${JOURNALS.tokens}`, rec(3, ["2026-12-03"]) + rec(4, ["2026-12-03"]));
    const off = run(["journal-check", "--root", root], { gh: () => { throw new Error("offline"); } });
    assert.equal(off.code, 0, off.err);
    assert.equal(off.err.match(/GitHub API not available/g).length, 1);
    const on = run(["journal-check", "--root", root], { gh: (a) => JSON.stringify({ closed_at: a[1].endsWith("/3") ? "2026-11-20T09:00:00Z" : null }) });
    assert.equal(on.code, 1);
    assert.match(on.err, /#3: the PR was closed 2026-11-20/);
  });
});

describe("PRC-02: the journal stores the model family, never an exact identifier", () => {
  const text = (rec) => JSON.stringify(rec);
  it("splitTokens, prRecord and leadDayRecord write the family; two ids of one family merge", () => {
    const other = ["claude", "opus", "5", "6"].join("-");
    const { tokens } = splitTokens([
      { role: "a", model: OPUS, at: 0, usage: usage(10) },
      { role: "a", model: other, at: 0, usage: usage(5), advisors: [{ model: HAIKU, usage: usage(1) }] },
    ]);
    assert.deepEqual(tokens.map((t) => [t.model, t.cacheRead]), [["haiku", 1], ["opus", 15]]);
    const pr = prRecord({ pr: "#9", type: "код", rounds: 1, ci: 1, at: 0, events: [], calls: [{ role: "a", model: SONNET, at: 0, usage: usage(1) }] }).record;
    assert.ok(!/claude-/.test(text(pr)));
    assert.ok(!/claude-/.test(text(leadDayRecord("2026-12-03", [{ model: FABLE, at: 0, usage: usage(1) }]))));
  });

  it("costOf prices by family; an old row with an exact id still finds its family", () => {
    const prices = JSON.parse(fs.readFileSync(new URL("../prices.json", import.meta.url), "utf8"));
    assert.deepEqual(Object.keys(prices.models), ["opus", "sonnet", "fable"]);
    assert.ok(prices.version > "2026-11-03");
    const t = (model) => ({ model, input: 0, cacheWrite: 0, cacheRead: 1_000_000, output: 0 });
    assert.equal(costOf(t("sonnet"), prices), 0.1);
    assert.equal(costOf(t(SONNET), prices), 0.1);
    assert.equal(costOf(t("haiku"), prices), null);
  });

  it("batch --jsonl writes the record of a PR that already has a #180 row, leaves the body, and skips a PR the JSONL has", () => {
    const { dir, sub } = session();
    const args = ["batch", "--subagents", sub, "--body", `${dir}/body.md`, "--since", "2026-12-03T00:00:00Z", "--events", `${dir}/events.json`];
    assert.equal(run(args, { gh: gh() }).code, 0);
    const body = fs.readFileSync(`${dir}/body.md`, "utf8");
    assert.match(body, /\n\| #301 \|/);
    const r = run([...args, "--jsonl", `${dir}/t.jsonl`], { gh: gh() });
    assert.equal(r.code, 0, r.err);
    assert.equal(fs.readFileSync(`${dir}/body.md`, "utf8"), body, "the body is not changed");
    const lines = fs.readFileSync(`${dir}/t.jsonl`, "utf8").trim().split("\n");
    assert.equal(lines.length, 1);
    assert.ok(!/claude-/.test(lines[0]));
    assert.match(r.err, /appended 1 records/);
    const again = run([...args, "--jsonl", `${dir}/t.jsonl`], { gh: gh() });
    assert.equal(again.code, 0, again.err);
    assert.match(again.err, /skipped #301/);
    assert.equal(fs.readFileSync(`${dir}/t.jsonl`, "utf8").trim().split("\n").length, 1);
  });
});
