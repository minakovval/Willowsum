// Створено: 2026-11-14 · Оновлено: 2026-11-16 (облік без утрат, огляд процесу 15)
// Token and time accounting for the issue «Облік токенів» (#180): owner, 2026-11-14, #178 comments 6873950124 (5),
// 6873807074 and 6866721229. Synthetic fixtures only; no network (`--branch` is tested with a fake `gh`).
// Run: node --test tools/token-report
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { addUpByModel, appendRow, archivePrRows, ARCHIVE_LINE, MAX_BODY, collectUsage, ciMinutes, fetchRuns, formatRow, main, MAX_SESSION_NOTE, modelLines, modelNote, parseLedger, parseRun, PR_TYPES, ROUND_REASONS, readSnapshot, sessionRow, sumUsage, UsageError } from "../lib.mjs";
import { OPUS, SONNET, FABLE } from "./ids.mjs";

const fx = (name) => fileURLToPath(new URL(`fixtures/${name}`, import.meta.url));
const read = (name) => fs.readFileSync(fx(name), "utf8");
const INDEX = fileURLToPath(new URL("../index.mjs", import.meta.url));

/** Runs `main` with captured output; `gh` is a fake that returns the given JSON text. */
function run(argv, gh) {
  const out = [];
  const err = [];
  const code = main(argv, {
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
    gh: gh ?? (() => assert.fail("gh must not be called")),
  });
  return { code, out: out.join("\n"), err: err.join("\n") };
}

describe("sumUsage: real spend from an agent log (#178, comment 6873807074)", () => {
  it("sums input, cache creation, cache read and output; each model message.id once (its last record)", () => {
    const u = sumUsage(read("author.jsonl"), { path: "author.jsonl" });
    assert.deepEqual(u, {
      messages: 2,
      input: 3,
      cacheCreation: 200,
      cacheRead: 3_500_000,
      output: 2000,
      sidechainSkipped: 0,
    });
  });

  it("fails on a log with no `usage` fields at all instead of counting zero", () => {
    assert.throws(
      () => sumUsage(read("no-usage.jsonl"), { path: "no-usage.jsonl" }),
      (e) => e instanceof UsageError && /no-usage\.jsonl/.test(e.message) && /no `usage`/.test(e.message),
    );
  });

  it("fails on a line that is not JSON, naming the file and line", () => {
    assert.throws(
      () => sumUsage(read("broken.jsonl"), { path: "broken.jsonl" }),
      (e) => e instanceof UsageError && /broken\.jsonl:1/.test(e.message),
    );
  });

  it("session mode: skips sidechain records and filters by --since / --until", () => {
    const all = sumUsage(read("lead-session.jsonl"), { path: "s", skipSidechain: true });
    assert.equal(all.cacheRead, 600_000);
    assert.equal(all.output, 1100);
    assert.equal(all.sidechainSkipped, 1);
    const window = sumUsage(read("lead-session.jsonl"), {
      path: "s",
      skipSidechain: true,
      since: "2026-01-01T08:15:00Z",
      until: "2026-01-01T10:00:00Z",
    });
    assert.equal(window.messages, 1);
    assert.equal(window.cacheRead, 200_000);
  });
});

describe("ciMinutes: GitHub Actions runs of the PR branch (#178, comment 6866721229)", () => {
  it("sums run_started_at → updated_at of every run, in minutes", () => {
    assert.deepEqual(ciMinutes(JSON.parse(read("runs.json"))), { runs: 3, minutes: 10, unfinished: 0 });
  });

  it("accepts the pages of `gh api --paginate --slurp` (an array of responses)", () => {
    const page = JSON.parse(read("runs.json"));
    const pages = [
      { total_count: 3, workflow_runs: page.workflow_runs.slice(0, 2) },
      { total_count: 3, workflow_runs: page.workflow_runs.slice(2) },
    ];
    assert.equal(ciMinutes(pages).minutes, 10);
  });

  it("fails when the response holds fewer runs than total_count", () => {
    assert.throws(() => ciMinutes(JSON.parse(read("runs-truncated.json"))), /1 of 150 runs/);
  });

  it("fails on a run without run_started_at", () => {
    assert.throws(
      () => ciMinutes({ total_count: 1, workflow_runs: [{ id: 9, updated_at: "2026-01-01T10:00:00Z" }] }),
      /run 9/,
    );
  });
});

describe("fetchRuns: a branch with more than 100 runs (#1443)", () => {
  const mk = (from, n) =>
    Array.from({ length: n }, (_, i) => ({ id: from + i, run_started_at: "2026-01-01T10:00:00Z", updated_at: "2026-01-01T10:01:00Z" }));
  const book = (total, pages) => {
    const asked = [];
    const gh = (args) => {
      asked.push(args[1]);
      const page = Number(/&page=(\d+)/.exec(args[1])[1]);
      const p = pages[page - 1];
      if (p instanceof Error) throw p;
      return JSON.stringify({ total_count: total, workflow_runs: p ?? [] });
    };
    return { gh, asked };
  };

  it("reads page 2 of 107 runs (100 + 7) and counts all of them", () => {
    const { gh, asked } = book(107, [mk(1, 100), mk(101, 7)]);
    const ci = ciMinutes(fetchRuns(gh, "claude/x"));
    assert.equal(ci.runs, 107);
    assert.deepEqual(asked, [
      "repos/{owner}/{repo}/actions/runs?branch=claude%2Fx&per_page=100&page=1",
      "repos/{owner}/{repo}/actions/runs?branch=claude%2Fx&per_page=100&page=2",
    ]);
  });

  it("stops at total_count: exactly 100 runs is one request", () => {
    const { gh, asked } = book(100, [mk(1, 100)]);
    assert.equal(ciMinutes(fetchRuns(gh, "b")).runs, 100);
    assert.equal(asked.length, 1);
  });

  it("stops when a page comes back empty, and the shortfall is still an error", () => {
    const { gh, asked } = book(207, [mk(1, 100), mk(101, 100), []]);
    assert.throws(() => ciMinutes(fetchRuns(gh, "b")), /200 of 207 runs/);
    assert.equal(asked.length, 3);
  });

  it("stops at a short page ahead of total_count, and the shortfall is still an error", () => {
    const { gh, asked } = book(107, [mk(1, 60)]);
    assert.throws(() => ciMinutes(fetchRuns(gh, "b")), /60 of 107 runs/);
    assert.equal(asked.length, 1);
  });

  it("a page error is an error, not a partial count", () => {
    const { gh } = book(107, [mk(1, 100), new Error("gh: HTTP 502")]);
    assert.throws(() => fetchRuns(gh, "b"), /HTTP 502/);
  });

  it("pr --branch reads every page through the CLI", () => {
    const { gh } = book(107, [mk(1, 100), mk(101, 7)]);
    const r = run(
      ["pr", "--pr", "7", "--type", "процес", "--rounds", "1", "--run", `role=author,log=${fx("author.jsonl")},ms=60000`, "--branch", "claude/x"],
      (args) => gh(args),
    );
    assert.equal(r.code, 0, r.err);
    assert.match(r.out.split("\n")[0], /\| 107 \|/);
  });
});

describe("parseRun: one agent run per --run", () => {
  it("reads role, log and duration_ms; a legacy tokens= is ignored (subagent_tokens is dropped, 2026-11-28)", () => {
    const want = { role: "review", log: "/x/tasks/a.output", ms: 180000 };
    assert.deepEqual(parseRun("role=review,log=/x/tasks/a.output,ms=180000"), want);
    assert.deepEqual(parseRun("role=review,log=/x/tasks/a.output,ms=180000,tokens=154132"), want);
  });

  it("rejects an unknown role and a missing ms", () => {
    assert.throws(() => parseRun("role=lead,log=a,ms=1"), /role/);
    assert.throws(() => parseRun("role=author,log=a,tokens=1"), /ms/);
  });
});

describe("formatRow: the row of the table «PR» in #180", () => {
  it("columns PR | Тип | Раунди | cache read, млн | cache write, млн | input, тис. | output, тис. | автор, хв | рецензії, хв | CI, хв | Примітка", () => {
    const row = formatRow({
      pr: "195",
      type: "процес",
      rounds: "1",
      runs: [
        { role: "author", ms: 600000 },
        { role: "fix", ms: 120000 },
        { role: "review", ms: 180000 },
      ],
      usage: { cacheRead: 8_000_000, cacheCreation: 1_500_000, input: 12_000, output: 5000 },
      ci: 10,
      note: "",
    });
    assert.equal(
      row,
      "| #195 | процес | 1 | 8,0 | 1,5 | 12,0 | 5 | 12,0 | 3,0 | 10 | — |",
    );
  });
});

describe("CLI", () => {
  const pr = [
    "pr",
    "--pr",
    "195",
    "--type",
    "процес",
    "--rounds",
    "1",
    "--run",
    `role=author,log=${fx("author.jsonl")},ms=600000`,
    "--run",
    `role=fix,log=${fx("fix.jsonl")},ms=120000`,
    "--run",
    `role=review,log=${fx("review.jsonl")},ms=180000`,
  ];
  // The existing columns are unchanged; the note gains the per-model split (the fixtures carry no model).
  const row =
    "| #195 | процес | 1 | 8,0 | 0,0 | 0,0 | 5 | 12,0 | 3,0 | 10 | моделі: unknown 8,0 млн cache read |";

  it("pr: prints the ready row from agent logs and a runs file", () => {
    const r = run([...pr, "--ci-runs", fx("runs.json")]);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out.split("\n")[0], row);
  });

  it("pr: a message.id that appears in two logs (a resumed agent's log passed twice) counts once", () => {
    const r = run([
      ...pr,
      "--run",
      `role=author,log=${fx("author.jsonl")},ms=0`,
      "--ci-runs",
      fx("runs.json"),
    ]);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /\| 8,0 \| 0,0 \| 0,0 \| 5 \|/);
  });

  it("pr --branch: reads the runs through `gh api` (fake here)", () => {
    let asked;
    const r = run([...pr, "--branch", "claude/x"], (args) => {
      asked = args;
      return read("runs.json");
    });
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(asked, ["api", "repos/{owner}/{repo}/actions/runs?branch=claude%2Fx&per_page=100&page=1"]);
    assert.equal(r.out.split("\n")[0], row);
  });

  it("pr: exits non-zero with a clear message, and prints no row, when a log has no usage", () => {
    const res = spawnSync(
      process.execPath,
      [
        INDEX,
        ...pr,
        "--run",
        `role=review,log=${fx("no-usage.jsonl")},ms=1`,
        "--ci-runs",
        fx("runs.json"),
      ],
      { encoding: "utf8" },
    );
    assert.equal(res.status, 1);
    assert.equal(res.stdout, "");
    assert.match(res.stderr, /no-usage\.jsonl: no `usage` fields/);
  });

  it("pr: when no --run has log=, it fails with a clear message and prints no row (silent zero, #196)", () => {
    const r = run(["pr", "--pr", "195", "--type", "процес", "--rounds", "1", "--run", "role=author,ms=1", "--ci-runs", fx("runs.json")]);
    assert.equal(r.code, 1);
    assert.equal(r.out, "");
    assert.match(r.err, /no --run has log=/);
  });

  it("pr: a --run without log= among others is named in the note «журнал втрачено» (#196)", () => {
    const r = run([...pr, "--run", "role=confirm,ms=1000", "--ci-runs", fx("runs.json")]);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /журнал втрачено: підтвердження/);
  });

  it("pr: a missing log file fails with its path, not a stack trace (#196)", () => {
    const res = spawnSync(
      process.execPath,
      [INDEX, "pr", "--pr", "195", "--type", "процес", "--rounds", "1", "--run", "role=author,log=/nonexistent/a.jsonl,ms=1", "--ci-runs", fx("runs.json")],
      { encoding: "utf8" },
    );
    assert.equal(res.status, 1);
    assert.equal(res.stdout, "");
    assert.match(res.stderr, /error: .*\/nonexistent\/a\.jsonl/);
    assert.doesNotMatch(res.stderr, /\n\s+at /);
  });

  it("session: an empty --since/--until window warns on stderr (#196)", () => {
    const r = run(["session", fx("lead-session.jsonl"), "--since", "2030-01-01T00:00:00Z"]);
    assert.equal(r.code, 0, r.err);
    assert.match(r.err, /warning: no messages in the window/);
  });

  it("pr: without --ci-runs or --branch it fails", () => {
    const r = run(pr);
    assert.equal(r.code, 1);
    assert.match(r.err, /--ci-runs|--branch/);
  });

  it("session: sums the lead's own transcript (get_session no longer returns usage)", () => {
    const out = execFileSync(process.execPath, [INDEX, "session", fx("lead-session.jsonl")], {
      encoding: "utf8",
    });
    assert.match(out, /cache read 0,6 млн/);
    assert.match(out, /output 1 100/);
    assert.match(out, /1 sidechain/);
  });
});

describe("per-model split (owner, 2026-11-15, #178, comment 6894721169)", () => {
  const rec = (id, model, cacheRead, output, extra = {}) =>
    JSON.stringify({
      type: "assistant",
      message: {
        id,
        ...(model ? { model } : {}),
        usage: { input_tokens: 1, cache_creation_input_tokens: 10, cache_read_input_tokens: cacheRead, output_tokens: output },
      },
      ...extra,
    });
  const byModel = (text) => {
    const seen = new Map();
    collectUsage(text, { path: "x", seen });
    return addUpByModel(seen);
  };

  it("two models in one log are summed separately, largest cache read first", () => {
    const m = byModel(
      [
        rec("a", OPUS, 4_000_000, 100),
        rec("b", FABLE, 1_200_000, 50),
        rec("c", OPUS, 100_000, 7),
      ].join("\n"),
    );
    assert.deepEqual([...m.keys()], [OPUS, FABLE]);
    assert.deepEqual(m.get(OPUS), { messages: 2, input: 2, cacheCreation: 20, cacheRead: 4_100_000, output: 107 });
    assert.equal(m.get(FABLE).cacheRead, 1_200_000);
  });

  it("a record without message.model counts as `unknown`", () => {
    const m = byModel([rec("a", OPUS, 10, 1), rec("b", undefined, 20, 2)].join("\n"));
    assert.deepEqual(m.get("unknown"), { messages: 1, input: 1, cacheCreation: 10, cacheRead: 20, output: 2 });
  });

  it("a duplicate message.id counts once, with the model of the record (a later record without model keeps it)", () => {
    const m = byModel(
      [rec("a", FABLE, 100, 1), rec("a", undefined, 100, 9), rec("a", FABLE, 100, 9)].join("\n"),
    );
    assert.equal(m.size, 1);
    assert.deepEqual(m.get(FABLE), { messages: 1, input: 1, cacheCreation: 10, cacheRead: 100, output: 9 });
  });

  it("modelNote skips models with no cache read (<synthetic>) but byModel keeps them", () => {
    const m = byModel([rec("a", OPUS, 2_000_000, 1), rec("b", "<synthetic>", 0, 0)].join("\n"));
    assert.ok(m.has("<synthetic>"));
    assert.equal(modelNote(m), "моделі: opus 2,0 млн cache read");
  });

  it("pr: prints the row, then one line per model; the note names the families; the row columns stay the same", () => {
    const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? "/tmp"}/tr-`);
    const log = `${dir}/a.output`;
    fs.writeFileSync(
      log,
      [rec("a", OPUS, 4_100_000, 100), rec("b", FABLE, 1_200_000, 50), rec("b", FABLE, 1_200_000, 60)].join("\n"),
    );
    const r = run(
      ["pr", "--pr", "7", "--type", "код", "--rounds", "1", "--run", `role=author,log=${log},ms=60000`, "--ci-runs", fx("runs.json")],
    );
    assert.equal(r.code, 0, r.err);
    const [row, ...lines] = r.out.split("\n");
    assert.equal(row, "| #7 | код | 1 | 5,3 | 0,0 | 0,0 | 0 | 1,0 | 0,0 | 10 | моделі: opus 4,1 млн / fable 1,2 млн cache read |");
    assert.equal(lines.length, 2);
    assert.match(lines[0], new RegExp(`^ {2}модель ${OPUS}: 1 model calls, cache read 4 100 000, cache creation 10, input 1, output 100$`));
    assert.match(lines[1], new RegExp(`модель ${FABLE}: 1 model calls, cache read 1 200 000, .*output 60$`));
  });

  // Advisor tool: the API reports advisor sub-inferences only in `usage.iterations[]` (`type: "advisor_message"`,
  // with their own `model`); the top-level usage is the executor's alone, so without these lines an advisor's spend
  // would be missing from the PR rows and the lead's share.
  const withAdvisor = (id, model, advisors, repeat = 1) => {
    const iterations = [
      { type: "message", input_tokens: 1, cache_creation_input_tokens: 10, cache_read_input_tokens: 500, output_tokens: 5 },
      ...advisors.map(([m, input, out]) => ({
        type: "advisor_message",
        model: m,
        input_tokens: input,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
        output_tokens: out,
      })),
    ];
    const line = JSON.stringify({
      type: "assistant",
      message: {
        id,
        model,
        usage: { input_tokens: 1, cache_creation_input_tokens: 10, cache_read_input_tokens: 500, output_tokens: 5, iterations },
      },
    });
    return Array(repeat).fill(line).join("\n");
  };

  it("advisor iterations count under the advisor's model, as model calls, on top of the executor's usage", () => {
    const m = byModel(withAdvisor("a", SONNET, [[OPUS, 42_133, 564]]));
    assert.deepEqual(m.get(SONNET), { messages: 1, input: 1, cacheCreation: 10, cacheRead: 500, output: 5 });
    assert.deepEqual(m.get(OPUS), { messages: 1, input: 42_133, cacheCreation: 0, cacheRead: 0, output: 564, advisorCalls: 1, advisorInput: 42_133 });
  });

  it("a record repeated per content block counts its advisor calls once; two calls in one message count twice", () => {
    const seen = new Map();
    collectUsage(
      [
        withAdvisor("a", SONNET, [[OPUS, 42_181, 995]], 3),
        withAdvisor("b", SONNET, [[OPUS, 42_887, 610], [OPUS, 100, 1]]),
      ].join("\n"),
      { path: "x", seen },
    );
    const opus = addUpByModel(seen).get(OPUS);
    assert.equal(opus.advisorCalls, 3);
    assert.equal(opus.input, 42_181 + 42_887 + 100);
    const total = sumUsage(withAdvisor("a", SONNET, [[OPUS, 42_133, 564]], 3), { path: "x" });
    assert.equal(total.input, 1 + 42_133);
    assert.equal(total.output, 5 + 564);
  });

  it("an advisor iteration without a model counts as `unknown`; a non-number field is refused", () => {
    const m = byModel(withAdvisor("a", SONNET, [[undefined, 7, 1]]));
    assert.equal(m.get("unknown").advisorCalls, 1);
    const bad = withAdvisor("a", SONNET, [[OPUS, "many", 1]]);
    assert.throws(() => byModel(bad), UsageError);
  });

  it("the note and the model lines name the advisor even though it has no cache read", () => {
    const m = byModel(
      [rec("x", SONNET, 2_000_000, 1), withAdvisor("a", SONNET, [[OPUS, 84_000, 1_600]])].join("\n"),
    );
    assert.equal(modelNote(m), "моделі: sonnet 2,0 млн cache read; порадник: opus 84 тис. input");
    const lines = modelLines(m);
    assert.ok(lines.some((l) => new RegExp(`модель ${OPUS}: 1 model calls \\(порадник 1\\), cache read 0, .*input 84 000, output 1 600$`).test(l)));
  });

  it("session: the total, then one line per model; a log with no usage still fails", () => {
    const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? "/tmp"}/tr-`);
    const file = `${dir}/s.jsonl`;
    fs.writeFileSync(file, [rec("a", OPUS, 10, 1), rec("b", FABLE, 20, 2)].join("\n"));
    const r = run(["session", file]);
    assert.equal(r.code, 0, r.err);
    const lines = r.out.split("\n");
    assert.match(lines[0], /^messages 2 /);
    assert.equal(lines.length, 3);
    assert.match(lines[1], new RegExp(`модель ${FABLE}`));
    const bad = run(["session", fx("no-usage.jsonl")]);
    assert.equal(bad.code, 1);
    assert.equal(bad.out, "");
  });
});

describe("append: a row into the body of #180 (owner, 2026-11-15, #178, comment 6899108018)", () => {
  const body = read("body180.md");
  const prRow = "| #195 | процес | 1 | 8,0 | 1,5 | 12,0 | 5 | 12,0 | 3,0 | 10 | автор 204 431 |";
  const sessionRow = "| ведучий 2 | 2026-11-14 | 2,0 млн | 1,0 млн | 1,0 млн | 0,2 млн | 2,0 | 2,0 | 2,0 | 0,2 | — |";
  const without = (text, line) => text.replace(`${line}\n`, "");

  it("adds the row after the last row of the table «PR»; every other byte stays the same", () => {
    const out = appendRow(body, prRow);
    const lines = out.split("\n");
    assert.equal(lines[lines.indexOf(prRow) - 1].slice(0, 7), "| #102 ");
    assert.equal(without(out, prRow), body);
  });

  it("--sessions: adds the row to the table «Сесії» instead", () => {
    const out = appendRow(body, sessionRow, { table: "sessions" });
    const lines = out.split("\n");
    assert.match(lines[lines.indexOf(sessionRow) - 1], /^\| ведучий 1 /);
    assert.equal(lines[lines.indexOf(sessionRow) + 1], "");
    assert.equal(without(out, sessionRow), body);
  });

  it("refuses a row with the wrong number of cells, more than one line, or not a table line", () => {
    assert.throws(() => appendRow(body, "| #195 | процес |"), /2 cells, the table «PR» has 11/);
    assert.throws(() => appendRow(body, `${prRow}\n${prRow}`), /one table line/);
    assert.throws(() => appendRow(body, "#195 процес"), /one table line/);
    assert.throws(() => appendRow(body, "| ведучий 3 | x |", { table: "sessions" }), /2 cells, the table «Сесії» has 11/);
  });

  it("refuses a row whose PR or segment is already in the table", () => {
    assert.throws(() => appendRow(body, prRow.replace("#195", "#101")), /already has a row «#101»/);
  });

  it("treats a linked first cell «[#101](url)» as the same row as «#101»", () => {
    assert.throws(() => appendRow(body, prRow.replace("#195", "[#101](https://example.com/pull/101)")), /already has a row/);
  });

  it("appends to a CRLF body and keeps an escaped \\| in a note", () => {
    const crlf = body.replace(/\n/g, "\r\n");
    const row = prRow.replace("#195", "#196").replace(/ \|$/, "") + " \\| x |";
    const out = appendRow(crlf, row);
    assert.ok(out.includes(`${row}\r\n`));
    assert.equal(out.split("\n").length, crlf.split("\n").length + 1);
  });

  it("refuses a body without the table", () => {
    assert.throws(() => appendRow("## Сесії\n\nтекст\n", sessionRow, { table: "sessions" }), /no header and separator/);
    assert.throws(() => appendRow("текст\n", prRow), /no section of the table «PR»/);
  });

  it("CLI: writes the file in place and names the PATCH command; on an error it writes nothing", () => {
    const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? "/tmp"}/tr-`);
    const file = `${dir}/body.md`;
    fs.writeFileSync(file, body);
    const res = spawnSync(process.execPath, [INDEX, "append", "--body", file, "--row", prRow], { encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(fs.readFileSync(file, "utf8"), appendRow(body, prRow));
    assert.match(res.stderr, /-F body=@/);
    const again = run(["append", "--body", file, "--sessions", "--row", "| ведучий 1 | x | x | x | x | x | x | x | x | x | x |"]);
    assert.equal(again.code, 1);
    assert.equal(fs.readFileSync(file, "utf8"), appendRow(body, prRow));
    assert.match(run(["append", "--body", file]).err, /--body and --row are required/);
  });
});

describe("note cap, body cap and archive (owner, 2026-11-16, #178, comment 6904503474)", () => {
  const body = read("body180.md");
  const prRow = (note) => `| #195 | процес | 1 | 8,0 | 1,5 | 12,0 | 5 | 12,0 | 3,0 | 10 | ${note} |`;

  it("append accepts a note of 120 characters and refuses one of 121 (exit 1, file untouched)", () => {
    assert.doesNotThrow(() => appendRow(body, prRow("н".repeat(120))));
    assert.throws(() => appendRow(body, prRow("н".repeat(121))), /121 characters, the limit is 120/);
    const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? "/tmp"}/tr-`);
    const file = `${dir}/body.md`;
    fs.writeFileSync(file, body);
    const r = run(["append", "--body", file, "--row", prRow("н".repeat(121))]);
    assert.equal(r.code, 1);
    assert.match(r.err, /«Примітка» cell is 121/);
    assert.equal(fs.readFileSync(file, "utf8"), body);
  });

  it("the «Сесії» table has its own cap: 250 characters pass, 251 fail (process review 15, proposal 4)", () => {
    const row = (n) => `| ведучий 2 | 2026-11-14 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | 1 | ${"x".repeat(n)} |`;
    assert.doesNotThrow(() => appendRow(body, row(250), { table: "sessions" }));
    assert.throws(() => appendRow(body, row(251), { table: "sessions" }), /251 characters, the limit is 250/);
  });

  it("pr: a typical row (three agent runs, two models, long --note within reason) passes the cap; the per-agent list is gone", () => {
    const r = run([
      "pr", "--pr", "195", "--type", "процес", "--rounds", "1",
      "--run", `role=author,log=${fx("author.jsonl")},ms=600000`,
      "--run", `role=fix,log=${fx("fix.jsonl")},ms=120000`,
      "--run", `role=review,log=${fx("review.jsonl")},ms=180000`,
      "--ci-runs", fx("runs.json"), "--note", "1 синхронізація",
    ]);
    assert.equal(r.code, 0, r.err);
    const row = r.out.split("\n")[0];
    assert.doesNotMatch(row, /автор 204 431|рецензія 154 132/);
    assert.match(row, /\| 1 синхронізація; моделі: unknown 8,0 млн cache read \|$/);
    assert.doesNotThrow(() => appendRow(body, row));
  });

  it("--note text counts: a long --note makes the row from `pr` fail on append", () => {
    const r = run([
      "pr", "--pr", "7", "--type", "код", "--rounds", "1", "--run", `role=author,log=${fx("author.jsonl")},ms=60000`,
      "--ci-runs", fx("runs.json"), "--note", "д".repeat(100),
    ]);
    assert.equal(r.code, 0, r.err);
    assert.throws(() => appendRow(body, r.out.split("\n")[0]), /limit is 120/);
  });

  it("append refuses when the body would exceed 55 000 characters, naming `archive`; exactly 55 000 passes", () => {
    const row = prRow("x");
    const base = appendRow(body, row).length - body.length; // growth of one append
    const pad = (n) => body + "я".repeat(n);
    const fits = pad(MAX_BODY - body.length - base);
    assert.equal(appendRow(fits, row).length, MAX_BODY);
    const over = pad(MAX_BODY - body.length - base + 1);
    assert.throws(() => appendRow(over, row), (e) => e instanceof UsageError && /archive --body/.test(e.message) && /55000/.test(e.message));
    const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? "/tmp"}/tr-`);
    const file = `${dir}/body.md`;
    fs.writeFileSync(file, over);
    const r = run(["append", "--body", file, "--row", row]);
    assert.equal(r.code, 1);
    assert.match(r.err, /archive issue/);
    assert.equal(fs.readFileSync(file, "utf8"), over);
  });

  it("archivePrRows: moves the rows, keeps header, separator, placeholder line and every other byte", () => {
    const { body: out, archive, rows } = archivePrRows(body);
    assert.equal(rows, 2);
    assert.ok(archive.includes("| #101 | код |") && archive.includes("| #102 | процес |"));
    assert.match(archive, /^# Архів/);
    assert.ok(archive.includes("| PR | Тип |") && archive.includes("| --- | --- | ---: |"));
    assert.ok(!out.includes("| #101 |") && !out.includes("| #102 |"));
    assert.ok(out.includes(`\n\n${ARCHIVE_LINE}\n`));
    // putting the rows back reproduces the original body byte for byte
    const rowsText = body.split("\n").filter((l) => /^\| #10[12] /.test(l)).join("\n");
    const restored = out.replace(`\n\n${ARCHIVE_LINE}\n`, `\n${rowsText}\n`);
    assert.equal(restored, body);
    // the table «Сесії» and the text after the tables are untouched
    assert.ok(out.startsWith(body.slice(0, body.indexOf("| #101 |"))));
    assert.ok(out.endsWith(body.slice(body.indexOf("\n\n\n**Токени агентів."))));
  });

  it("archivePrRows: refuses a table with no rows; a later append lands right after the separator", () => {
    const { body: out } = archivePrRows(body);
    assert.throws(() => archivePrRows(out), /no rows to archive/);
    const again = appendRow(out, prRow("x"));
    assert.ok(again.includes(`--- |\n${prRow("x")}\n\n${ARCHIVE_LINE}`));
    assert.throws(() => archivePrRows("текст\n"), /no section of the table «PR»/);
  });

  it("archivePrRows (#319): a second run keeps one archive line — the placeholder stays one, a filled link is kept", () => {
    const first = archivePrRows(body).body;
    const second = archivePrRows(appendRow(first, prRow("y"))).body;
    assert.equal(second.split("\n").filter((l) => l.startsWith("Архів рядків PR:")).length, 1);
    assert.ok(second.includes(`\n\n${ARCHIVE_LINE}\n`));
    const filled = first.replace(ARCHIVE_LINE, "Архів рядків PR: https://example.test/1");
    const third = archivePrRows(appendRow(filled, prRow("z"))).body;
    const lines = third.split("\n").filter((l) => l.startsWith("Архів рядків PR:"));
    assert.deepEqual(lines, [`${ARCHIVE_LINE}; раніше: https://example.test/1`]);
  });

  it("CLI archive: writes --out and the body; without --out it fails and writes nothing", () => {
    const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? "/tmp"}/tr-`);
    const file = `${dir}/body.md`;
    const out = `${dir}/archive.md`;
    fs.writeFileSync(file, body);
    const bad = spawnSync(process.execPath, [INDEX, "archive", "--body", file], { encoding: "utf8" });
    assert.equal(bad.status, 1);
    assert.equal(fs.readFileSync(file, "utf8"), body);
    const res = spawnSync(process.execPath, [INDEX, "archive", "--body", file, "--out", out], { encoding: "utf8" });
    assert.equal(res.status, 0, res.stderr);
    assert.equal(fs.readFileSync(file, "utf8"), archivePrRows(body).body);
    assert.equal(fs.readFileSync(out, "utf8"), archivePrRows(body).archive);
    assert.match(res.stderr, /Архів рядків PR: <посилання>/);
  });
});

describe("accounting without gaps (owner, 2026-11-16, process review 15, proposal 4)", () => {
  const body = read("body180.md");
  const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? "/tmp"}/tr-`);
  const json = (name, value) => {
    const file = `${dir}/${name}`;
    fs.writeFileSync(file, JSON.stringify(value));
    return file;
  };
  // The saved `get_session` result (only the fields the script reads) and the short form.
  const start = json("start.json", {
    ccr: { updated_at: "2026-11-16T13:20:00Z", external_metadata: { usage: { cache_read_tokens: 1_000_000_000, output_tokens: 4_000_000, cost_usd: 400.25 } } },
  });
  const end = json("end.json", {
    at: "2026-11-16T15:26:00Z",
    usage: { cache_read_tokens: 1_346_500_000, output_tokens: 5_120_000, cost_usd: 555.75 },
  });
  const row =
    "| ведучий 14 | 2026-11-16 13:20 → 15:26 UTC | 346,5 млн | 3,0 млн | — | 1,12 млн | 155,5 | 2,1 | 0,1 | 0,1 | 2 PR (#101, #102); ретро — коментар 1 |";

  it("readSnapshot: the get_session result and the short form; a missing field or time fails", () => {
    assert.deepEqual(readSnapshot(JSON.parse(fs.readFileSync(start, "utf8")), "s"), {
      at: new Date("2026-11-16T13:20:00Z"),
      cacheRead: 1_000_000_000,
      output: 4_000_000,
      usd: 400.25,
    });
    assert.throws(() => readSnapshot({ at: "2026-11-16T13:20:00Z", usage: { cache_read_tokens: 1 } }, "s"), /usage.output_tokens/);
    assert.throws(() => readSnapshot({ usage: { cache_read_tokens: 1, output_tokens: 1, cost_usd: 1 } }, "s"), /no time/);
  });

  it("sessionRow: differences of the snapshots; agent time and CI summed from the segment's PR rows", () => {
    const s = readSnapshot(JSON.parse(fs.readFileSync(start, "utf8")), "s");
    const e = readSnapshot(JSON.parse(fs.readFileSync(end, "utf8")), "e");
    assert.equal(sessionRow(body, { segment: "ведучий 14", start: s, end: e, prs: ["#101", "#102"], note: "ретро — коментар 1" }), row);
    // #101: 1,0 + 1,0 min, CI 1; #102: 2,0 + 2,0 min, CI 2 → 6 min = 0,1 h; CI 3 min = 0,1 h.
    const none = sessionRow(body, { segment: "ведучий 15", start: s, end: e, prs: [] });
    assert.match(none, /\| 0,0 \| 0,0 \| 0 PR \|$/);
    assert.throws(() => sessionRow(body, { segment: "x", start: s, end: e, prs: ["#999"] }), /#999 has no row/);
    assert.throws(() => sessionRow(body, { segment: "x", start: e, end: s, prs: [] }), /not later/);
    // Many PRs: the full list would take the «Сесії» cell over 250 characters → only the count (and --note) stays.
    const many = Array.from({ length: 60 }, (_, i) => `#${300 + i}`);
    const manyBody = body.replace(/^(\| #102 \|.*)$/m, (l) => [l, ...many.map((n) => l.replace("#102", n))].join("\n"));
    const long = sessionRow(manyBody, { segment: "ведучий 16", start: s, end: e, prs: many, note: "ретро" });
    const cell = long.slice(1, -1).split(" | ").at(-1).trim();
    assert.equal(cell, "60 PR (перелік — у таблиці «PR»); ретро");
    assert.ok([...cell].length <= MAX_SESSION_NOTE);
    // Few PRs: the list stays (the first assertion of this test); a note that is too long alone keeps the old error.
    assert.throws(() => appendRow(body, sessionRow(body, { segment: "x", start: s, end: e, prs: ["#101"], note: "я".repeat(260) }), { table: "sessions" }), /limit is 250/);
    const lost = body.replace("| #102 | процес | 2 | 2,0 | 0,2 | 2,0 | 2 | 2,0 | 2,0 | 2 |", "| #102 | процес | 2 | 2,0 | 0,2 | 2 | 2 | 2,0 | 2,0 | — |");
    assert.throws(() => sessionRow(lost, { segment: "x", start: s, end: e, prs: ["#102"] }), /not a number/);
  });

  it("CLI append --sessions: builds the row, prints it and appends it to «Сесії»; a missing flag fails, file untouched", () => {
    const file = `${dir}/body.md`;
    fs.writeFileSync(file, body);
    const lead = `${dir}/lead-empty.jsonl`;
    fs.writeFileSync(lead, JSON.stringify({ type: "assistant", timestamp: "2020-01-01T00:00:00Z", message: { id: "x", model: OPUS, usage: { input_tokens: 1, cache_creation_input_tokens: 0, cache_read_input_tokens: 5, output_tokens: 1 } } }));
    const args = ["append", "--body", file, "--sessions", "--segment", "ведучий 14", "--start", start, "--end", end, "--lead", lead];
    const r = run([...args, "--prs", "101, #102", "--note", "ретро — коментар 1"]);
    assert.equal(r.code, 0, r.err);
    assert.equal(r.out, row.replace("| 3,0 млн | — |", "| 3,0 млн | 0,0 млн |"));
    assert.equal(fs.readFileSync(file, "utf8"), appendRow(body, row.replace("| 3,0 млн | — |", "| 3,0 млн | 0,0 млн |"), { table: "sessions" }));
    fs.writeFileSync(file, body);
    const noLead = run(["append", "--body", file, "--sessions", "--segment", "x", "--start", start, "--end", end, "--prs", "none"]);
    assert.equal(noLead.code, 1);
    assert.match(noLead.err, /needs --lead/);
    assert.equal(fs.readFileSync(file, "utf8"), body);
    const missing = run(args);
    assert.equal(missing.code, 1);
    assert.match(missing.err, /--sessions needs --prs/);
    assert.equal(fs.readFileSync(file, "utf8"), body);
    assert.equal(run([...args, "--prs", "none"]).code, 0);
  });

  it("append --sessions: thread and coordinator rows from snapshots only; a duplicate thread row is refused; no --start counts from zero", () => {
    const file = `${dir}/thread.md`;
    fs.writeFileSync(file, body);
    const base = ["append", "--body", file, "--sessions", "--end", end, "--prs", "101, #102"];
    // A thread row: the same differences as «ведучий», the «сам ведучий» cell is «—» (no transcript is read).
    const t = run([...base, "--segment", "гілка move-tokens", "--start", start, "--note", "потік"]);
    assert.equal(t.code, 0, t.err);
    assert.equal(t.out, row.replace("ведучий 14", "гілка move-tokens").replace("ретро — коментар 1", "потік"));
    // The coordinator row of the same day is a different segment.
    const c = run([...base, "--segment", "координатор", "--start", start]);
    assert.equal(c.code, 0, c.err);
    assert.match(c.out, /^\| координатор \| 2026-11-16 13:20 → 15:26 UTC \| 346,5 млн \| 3,0 млн \| — \|/);
    // The same segment on the same day is refused, the file stays.
    const before = fs.readFileSync(file, "utf8");
    const dup = run([...base, "--segment", "гілка move-tokens", "--start", start]);
    assert.equal(dup.code, 1);
    assert.match(dup.err, /already has a row «гілка move-tokens» for 2026-11-16/);
    assert.equal(fs.readFileSync(file, "utf8"), before);
    // The same thread on another day is a new row; a «ведучий N» key stays the first cell alone.
    const other = json("start-next.json", { at: "2026-11-17T08:00:00Z", usage: { cache_read_tokens: 0, output_tokens: 0, cost_usd: 0 } });
    const next = json("end-next.json", { at: "2026-11-17T09:00:00Z", usage: { cache_read_tokens: 10_000_000, output_tokens: 100_000, cost_usd: 5 } });
    const again = run(["append", "--body", file, "--sessions", "--segment", "гілка move-tokens", "--start", other, "--end", next, "--prs", "none"]);
    assert.equal(again.code, 0, again.err);
    assert.equal(run([...base, "--segment", "ведучий 14", "--start", start, "--lead", `${dir}/none.jsonl`]).code, 1);
    // No --start: counts from zero at --started (or at created_at of the end snapshot); neither → refused.
    fs.writeFileSync(file, body);
    const z = run(["append", "--body", file, "--sessions", "--segment", "гілка a", "--end", end, "--prs", "none", "--started", "2026-11-16T14:26:00Z"]);
    assert.equal(z.code, 0, z.err);
    assert.match(z.out, /^\| гілка a \| 2026-11-16 14:26 → 15:26 UTC \| 1 346,5 млн \| 0,0 млн \| — \| 5,12 млн \| 555,8 \| 1,0 \|/);
    const born = json("end-born.json", { ccr: { created_at: "2026-11-16T15:00:00Z", updated_at: "2026-11-16T15:30:00Z", external_metadata: { usage: { cache_read_tokens: 5_000_000, output_tokens: 10_000, cost_usd: 2 } } } });
    const b = run(["append", "--body", file, "--sessions", "--segment", "гілка b", "--end", born, "--prs", "none"]);
    assert.equal(b.code, 0, b.err);
    assert.match(b.out, /^\| гілка b \| 2026-11-16 15:00 → 15:30 UTC \| 5,0 млн \|/);
    const none = run(["append", "--body", file, "--sessions", "--segment", "гілка c", "--end", end, "--prs", "none"]);
    assert.equal(none.code, 1);
    assert.match(none.err, /counts from zero: give --started/);
    // A thread never reads a transcript: --lead is refused, not read.
    const lead = run([...base, "--segment", "гілка d", "--start", start, "--lead", `${dir}/missing.jsonl`]);
    assert.equal(lead.code, 1);
    assert.match(lead.err, /does not read a transcript/);
  });

  it("append --sessions --row refuses an empty «Час агентів» or CI cell", () => {
    const hand = "| ведучий 13 | 2026-11-16 | — | — | — | — | 103,6 | 3,1 | — | — | 9 PR |";
    assert.throws(() => appendRow(body, hand, { table: "sessions" }), /«Час агентів, год» cell is empty/);
    assert.throws(() => appendRow(body, hand.replace("| — | — | 9 PR", "| 1,0 | — | 9 PR"), { table: "sessions" }), /«CI, год» cell is empty/);
  });

  const pr = (type, runs) => [
    "pr", "--pr", "7", "--type", type, "--rounds", "1",
    "--run", `role=author,log=${fx("author.jsonl")},ms=60000`, "--ci-runs", runs,
  ];

  it("pr: refuses a type outside the list (e.g. «code/docs»)", () => {
    for (const t of PR_TYPES) assert.equal(run(pr(t, fx("runs.json"))).code, 0, t);
    const r = run(pr("code/docs", fx("runs.json")));
    assert.equal(r.code, 1);
    assert.match(r.err, /must be one of код, UI, вимоги, процес, виправлення/);
    assert.equal(r.out, "");
  });

  it("pr: refuses CI = 0 for код, UI and виправлення; вимоги and процес may have CI = 0", () => {
    const empty = json("runs-empty.json", { total_count: 0, workflow_runs: [] });
    for (const t of ["код", "UI", "виправлення"]) {
      const r = run(pr(t, empty));
      assert.equal(r.code, 1, t);
      assert.match(r.err, /CI = 0/);
      assert.equal(r.out, "");
    }
    for (const t of ["вимоги", "процес"]) assert.equal(run(pr(t, empty)).code, 0, t);
  });
});

describe("batch: PR rows from the ledger and the agent logs (owner, 2026-11-27, decisions review item 5)", () => {
  const msg = (id, model, ts, cacheRead, output) =>
    JSON.stringify({
      type: "assistant",
      timestamp: ts,
      message: {
        id,
        model,
        usage: { input_tokens: 1, cache_creation_input_tokens: 10, cache_read_input_tokens: cacheRead, output_tokens: output },
      },
    });
  const setup = () => {
    const dir = fs.mkdtempSync(`${process.env.TMPDIR ?? "/tmp"}/tr-`);
    fs.mkdirSync(`${dir}/tasks`);
    // author: Sonnet; the same message.id twice (streamed) counts once; 10 minutes
    fs.writeFileSync(
      `${dir}/tasks/aaa.output`,
      [
        msg("m1", SONNET, "2026-01-01T10:00:00Z", 1_000_000, 10),
        msg("m1", SONNET, "2026-01-01T10:01:00Z", 1_000_000, 2000),
        msg("m2", SONNET, "2026-01-01T10:10:00Z", 2_000_000, 1000),
      ].join("\n"),
    );
    // reviewer: two models, 5 minutes
    fs.writeFileSync(
      `${dir}/tasks/rrr.output`,
      [
        msg("m3", OPUS, "2026-01-01T11:00:00Z", 1_000_000, 3000),
        msg("m4", FABLE, "2026-01-01T11:05:00Z", 500_000, 1000),
      ].join("\n"),
    );
    fs.writeFileSync(
      `${dir}/ledger.tsv`,
      ["# PR\trole\tmodel\tagentId", "#201\ta\tS\taaa", "201\tr\tO\trrr", "201\tr\tO\tgone", "#202\ta\tS\tnone2", ""].join("\n"),
    );
    fs.writeFileSync(`${dir}/body.md`, read("body180.md"));
    return dir;
  };
  const ci = () => fs.readFileSync(fx("runs.json"), "utf8");
  const args = (dir, ...more) => [
    "batch", "--ledger", `${dir}/ledger.tsv`, "--tasks", `${dir}/tasks`, "--body", `${dir}/body.md`,
    "--branches", "#201=b1,#202=b2", "--types", "#201=код,#202=процес", ...more,
  ];

  it("sums each message.id once per model, takes durations from the log timestamps, writes the model codes", () => {
    const dir = setup();
    const r = run(args(dir, "--prs", "#201", "--dry-run"), ci);
    assert.equal(r.code, 0, r.err);
    const [row, ...lines] = r.out.split("\n");
    // cache read 3,0 (sonnet) + 1,0 (opus) + 0,5 (fable) = 4,5; output 2000+1000+3000+1000 = 7 тис.; author 10,0 min; review 5,0 min; CI 10
    assert.match(row, /^\| #201 \| код \| 1 \| /);
    assert.match(row, / \| 4,5 \| 0,0 \| 0,0 \| 7 \| 10,0 \| 5,0 \| 10 \| журнал втрачено: r:gone; ролі: a 3,0 \/ r 1,5 млн; моделі: sonnet 3,0 млн/);
    assert.equal(lines.length, 3);
    assert.match(r.err, /warning: #201: log .*gone\.output is missing/);
    assert.match(r.err, /dry run/);
    assert.equal(fs.readFileSync(`${dir}/body.md`, "utf8"), read("body180.md"));
  });

  it("a missing log still gives the row, with a warning and «журнал втрачено»; the body is written", () => {
    const dir = setup();
    const r = run(args(dir, "--prs", "#202"), ci);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /^\| #202 \| процес \| 1 \| 0,0 \| 0,0 \| 0,0 \| 0 \| 0,0 \| 0,0 \| 10 \| a:S; журнал втрачено: a:none2 \|/);
    assert.match(r.err, /warning: #202: log .*none2\.output is missing/);
    assert.match(fs.readFileSync(`${dir}/body.md`, "utf8"), /\n\| #202 \| процес /);
  });

  it("skips a PR that already has a row; --prs not in the ledger fails and writes nothing", () => {
    const dir = setup();
    fs.appendFileSync(`${dir}/ledger.tsv`, "#201\tf\tS\tnone3\n#202\tf\tS\tnone4\n");
    assert.equal(run(args(dir, "--prs", "#202"), ci).code, 0);
    const again = run(args(dir, "--prs", "#202"), ci);
    assert.equal(again.code, 0);
    assert.match(again.err, /skipped #202: already has a row/);
    const before = fs.readFileSync(`${dir}/body.md`, "utf8");
    const bad = run(args(dir, "--prs", "#999"), ci);
    assert.equal(bad.code, 1);
    assert.match(bad.err, /#999: not in the ledger/);
    assert.equal(fs.readFileSync(`${dir}/body.md`, "utf8"), before);
  });

  it("adds the «Сесії» row from two snapshots; CI = 0 for a код PR fails without writing", () => {
    const dir = setup();
    const snap = (n, at, cr, out, usd) =>
      fs.writeFileSync(`${dir}/${n}.json`, JSON.stringify({ at, usage: { cache_read_tokens: cr, output_tokens: out, cost_usd: usd } }));
    snap("s", "2026-01-01T09:00:00Z", 0, 0, 0);
    snap("e", "2026-01-01T12:00:00Z", 9_000_000, 400_000, 12);
    fs.writeFileSync(`${dir}/lead0.jsonl`, msg("l0", OPUS, "2020-01-01T00:00:00Z", 5, 1));
    const sess = ["--prs", "#201", "--start", `${dir}/s.json`, "--end", `${dir}/e.json`, "--segment", "ведучий 9"];
    const noLead = run(args(dir, ...sess), ci);
    assert.equal(noLead.code, 1);
    assert.match(noLead.err, /needs --lead/);
    assert.equal(fs.readFileSync(`${dir}/body.md`, "utf8"), read("body180.md"));
    const ok = run(args(dir, ...sess, "--lead", `${dir}/lead0.jsonl`), ci);
    assert.equal(ok.code, 0, ok.err);
    assert.match(ok.out, /\| ведучий 9 \| 2026-01-01 09:00 → 12:00 UTC \| 9,0 млн \| 4,5 млн \| 0,0 млн \| 0,40 млн \| 12,0 \| 3,0 \| /);
    const dir2 = setup();
    const zero = run(args(dir2, "--prs", "#201"), () => JSON.stringify({ total_count: 0, workflow_runs: [] }));
    assert.equal(zero.code, 1);
    assert.match(zero.err, /CI = 0/);
    assert.equal(fs.readFileSync(`${dir2}/body.md`, "utf8"), read("body180.md"));
  });

  it("cache write and input of the agents are columns of the row (usage of the logs, each message.id once)", () => {
    const dir = setup();
    const r = run(args(dir, "--prs", "#201", "--dry-run"), ci);
    // cache creation 20 + 10 + 10 = 40, input 2 + 1 + 1 = 4 (before rounding to млн and тис.)
    assert.match(r.out.split("\n")[0], / \| 4,5 \| 0,0 \| 0,0 \| 7 \| /);
    const big = fs.readFileSync(`${dir}/tasks/aaa.output`, "utf8").replace(/"cache_creation_input_tokens":10/g, '"cache_creation_input_tokens":1500000').replace(/"input_tokens":1,/g, '"input_tokens":2500,');
    fs.writeFileSync(`${dir}/tasks/aaa.output`, big);
    const r2 = run(args(dir, "--prs", "#201", "--dry-run"), ci);
    // m1 and m2 count once: cache write 3,0 млн, input 5,0 тис.
    assert.match(r2.out.split("\n")[0], / \| 4,5 \| 3,0 \| 5,0 \| /);
  });

  it("rounds come from f/c rows, not from the number of r rows; r2 reason from the 5th ledger column goes into the note", () => {
    const dir = setup();
    fs.writeFileSync(
      `${dir}/ledger.tsv`,
      ["#201\ta\tS\taaa", "#201\tr\tO\trrr", "#201\tr\tO\trrr2", "#201\tf\tS\tfff\tтест", "#201\tc\tO\tccc", "#202\ta\tS\tx", "#202\tc\tO\ty\t", ""].join("\n"),
    );
    const r = run(args(dir, "--dry-run"), ci);
    assert.equal(r.code, 0, r.err);
    const rows = r.out.split("\n").filter((l) => l.startsWith("| #"));
    assert.match(rows[0], /^\| #201 \| код \| 2 \| /);
    assert.match(rows[0], / a:S r:O f:S c:O r2: тест/);
    assert.match(rows[1], /^\| #202 \| процес \| 2 \| /);
    assert.ok(!rows[1].includes("r2:"), "no reason in the ledger → no r2 in the note");
  });

  it("an invalid reason fails; a missing one is allowed; a 4-column ledger still parses", () => {
    assert.throws(() => parseLedger("#1\tf\tS\tx\tтест2\n"), /reason «тест2»/);
    assert.deepEqual(parseLedger("#1\tf\tS\tx\n#1\tf\tS\ty\t\n#1\tc\tS\tz\tбезпека\n").map((e) => e.reason), [undefined, undefined, "безпека"]);
    assert.throws(() => parseLedger("#1\tf\tS\tx\tтест\textra\n"), /need PR/);
    for (const reason of ROUND_REASONS) assert.doesNotThrow(() => parseLedger(`#1\tf\tS\tx\t${reason}\n`));
  });

  it("the three cache-read columns of «Сесії»: total, agents (from the PR rows), the lead alone (--lead transcript in the snapshot window)", () => {
    const dir = setup();
    const t = (id, ts, cr) => msg(id, OPUS, ts, cr, 1);
    fs.writeFileSync(
      `${dir}/lead.jsonl`,
      [t("l1", "2026-01-01T08:00:00Z", 900_000_000), t("l2", "2026-01-01T10:00:00Z", 2_000_000), t("l3", "2026-01-01T11:00:00Z", 1_500_000), t("l4", "2026-01-01T13:00:00Z", 700_000_000)].join("\n"),
    );
    const snap = (n, at, cr) => fs.writeFileSync(`${dir}/${n}.json`, JSON.stringify({ at, usage: { cache_read_tokens: cr, output_tokens: 0, cost_usd: 0 } }));
    snap("s", "2026-01-01T09:00:00Z", 0);
    snap("e", "2026-01-01T12:00:00Z", 9_000_000);
    const r = run(args(dir, "--prs", "#201", "--start", `${dir}/s.json`, "--end", `${dir}/e.json`, "--segment", "ведучий 9", "--lead", `${dir}/lead.jsonl`), ci);
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /\| ведучий 9 \| 2026-01-01 09:00 → 12:00 UTC \| 9,0 млн \| 4,5 млн \| 3,5 млн \| /);
    assert.match(fs.readFileSync(`${dir}/body.md`, "utf8"), /\| ведучий 9 \|.*\| 3,5 млн \|/);
  });

  it("the note lists cache read per role next to «моделі: …» (the model codes give way when the 120 characters run out)", () => {
    const dir = setup();
    const r = run(args(dir, "--prs", "#201", "--dry-run"), ci);
    // a: 3,0 (m1, m2 of aaa); r: 1,5 (opus 1,0 + fable 0,5)
    assert.match(r.out.split("\n")[0], /журнал втрачено: r:gone; ролі: a 3,0 \/ r 1,5 млн; моделі: sonnet 3,0 млн/);
  });

  it("a branch-name ledger key is resolved to the PR number by `pulls?head=…` (no network in tests)", () => {
    const dir = setup();
    fs.writeFileSync(`${dir}/ledger.tsv`, "feat/x\ta\tS\taaa\nfeat/x\tr\tO\trrr\n");
    const calls = [];
    const r = run(
      ["batch", "--ledger", `${dir}/ledger.tsv`, "--tasks", `${dir}/tasks`, "--body", `${dir}/body.md`, "--dry-run"],
      (a) => {
        calls.push(a[1]);
        return a[1].startsWith("repos/{owner}/{repo}/pulls?") ? JSON.stringify([{ number: 777 }]) : ci();
      },
    );
    assert.equal(r.code, 0, r.err);
    assert.match(r.out, /^\| #777 \| код \| 1 \| /);
    assert.equal(calls[0], "repos/{owner}/{repo}/pulls?head={owner}:feat%2Fx&state=all");
    assert.ok(calls.some((c) => c.includes("actions/runs?branch=feat%2Fx")));
    const none = run(["batch", "--ledger", `${dir}/ledger.tsv`, "--tasks", `${dir}/tasks`, "--body", `${dir}/body.md`], () => "[]");
    assert.equal(none.code, 1);
    assert.match(none.err, /no pull request has this head branch/);
  });

  it("a lead-confirm row (c, L) needs no agent log: no warning, no «журнал втрачено», second round", () => {
    const dir = setup();
    fs.writeFileSync(`${dir}/ledger.tsv`, "#201\ta\tS\taaa\n#201\tc\tL\t-\n#202\tc\tL\n");
    const r = run(args(dir, "--prs", "#201,#202", "--dry-run"), ci);
    assert.equal(r.code, 0, r.err);
    assert.doesNotMatch(r.err, /missing/);
    assert.doesNotMatch(r.out, /журнал втрачено/);
    assert.match(r.out.split("\n")[0], /^\| #201 \| код \| 2 \| .* a:S c:L;/);
    assert.equal(parseLedger("#1\tc\tL\n")[0].agentId, "-");
  });

  it("a malformed ledger line fails", () => {
    const dir = setup();
    fs.writeFileSync(`${dir}/ledger.tsv`, "#201\tx\tS\taaa\n");
    const r = run(args(dir), ci);
    assert.equal(r.code, 1);
    assert.match(r.err, /role «x»/);
  });
});

describe("ciMinutes: a window attributes runs of a shared branch to one PR (#1443)", () => {
  const run = (id, at) => ({ id, run_started_at: at, updated_at: new Date(Date.parse(at) + 60000).toISOString() });
  const json = { total_count: 3, workflow_runs: [run(1, "2026-12-06T09:00:00Z"), run(2, "2026-12-06T15:00:00Z"), run(3, "2026-12-07T09:00:00Z")] };
  it("counts only runs started inside the window; the shortfall check still uses every run", () => {
    assert.equal(ciMinutes(json, { from: "2026-12-06T14:00:00Z", to: "2026-12-06T16:00:00Z" }).runs, 1);
    assert.equal(ciMinutes(json).runs, 3);
    assert.throws(() => ciMinutes({ ...json, total_count: 4 }, { from: "2026-12-06T00:00:00Z", to: null }), /3 of 4 runs/);
  });
});
