#!/usr/bin/env node
// Створено: 2026-11-14 · Оновлено: 2026-12-19
//
// Token and time accounting for the issue «Облік токенів» (#180) — owner, 2026-11-14 (#178, comment 6873950124).
//
//   node tools/token-report/index.mjs pr --pr <n> --type <код|UI|вимоги|процес|виправлення> --rounds <text>
//        --run role=…,log=…,ms=… … (--ci-runs <runs.json> | --branch <PR branch>) [--note <text>]
//        → the ready row of the table «PR» + one line per model; the note gets «моделі: …» (no per-agent list).
//        Another type, or CI = 0 for a код, UI or виправлення PR, fails (exit 1).
//   node tools/token-report/index.mjs batch --body <file> (--lead <transcript> | --subagents <dir>)
//        (--start <snap> --end <snap> --segment "ведучий N" | --since <ISO> [--until <ISO>] | --prs …) [--types …]
//        [--branches …] [--ledger <tsv> [--tasks <dir>]] [--dry-run]   → PR rows (and the «Сесії» row) of every PR whose
//        agents started in the window, from the session's meta files and workflow journals; the ledger is an optional
//        override (PRC-02, owner, 2026-12-03); README.md, «Агенти з мета-файлів і batch».
//   node tools/token-report/index.mjs gh-facts [--prs 12,13 | --since <ISO>] [--out <jsonl>] [--cache <json>]   → АН-7: the GitHub-only
//        facts of merged PRs, read-only, incremental (A6); README.md, «Факти GitHub (gh-facts)».
//   node tools/token-report/index.mjs completeness [--today D] [--report F] [--journal-out F] | rules-growth --base <ref>   → АН-8: the daily
//        completeness check and the PR check of the rules volume (A7); README.md, «Щоденна перевірка повноти».
//   node tools/token-report/index.mjs wakes <transcript.jsonl> [--since <ISO>] [--until <ISO>]   → lead turns per PR
//        and per cause, and the average lead context per turn (PRC-02 b); README.md, «wakes».
//   А2 (owner, 2026-12-03, SP standard and full tracking): `batch --jsonl <file>` also appends the schema-2 record of
//        each PR (tokens by role × model and by day, diff test/src/doc, closed items, SP from the PR body, work kind,
//        process version, plan row); `lead-day` — the lead's own day; `view` — the Markdown view of the records;
//        `journal-check` — docs/metrics/*.jsonl schemas and append-only. README.md, «JSONL-записи».
//   node tools/token-report/index.mjs owner-day --date YYYY-MM-DD [--local <dir>] [--cloud <get_session.json …>] [--jsonl <file>] [--post]
//        / owner-import --comments <file> …   → the owner's own sessions (#180); README.md, «Сесії власника».
//   node tools/token-report/index.mjs session <transcript.jsonl> [--since <ISO>] [--until <ISO>]   → the lead's sums
//   node tools/token-report/index.mjs append --body <file> --row "<| … |>" [--sessions]   → the #180 body saved in
//        <file> (`gh api repos/{owner}/{repo}/issues/180 --jq .body > <file>`) gets the row after the last row of the
//        table «PR» (with --sessions: «Сесії»); every other byte stays; the file is written in place for
//        `gh api -X PATCH repos/{owner}/{repo}/issues/180 -F body=@<file>`. A row of the wrong width, of several lines
//        or already in the table (same PR or segment) fails (exit 1) and the file is not written. So does a row whose
//        «Примітка» cell is longer than 120 characters («Сесії»: 250), and an append that would take the body over 55 000
//        characters (GitHub's limit is 65 536): then the lead archives the «PR» table (owner, 2026-11-16, #178,
//        comment 6904503474).
//   node tools/token-report/index.mjs append --body <file> --sessions --segment "ведучий N" --start <snap.json>
//        --end <snap.json> --prs <#a,#b | none> [--note <text>]   → builds the «Сесії» row (process review 15,
//        proposal 4): cache read, output and USD from the two saved `get_session` results, «Час агентів» and CI
//        summed from the PR rows of --prs; prints it and appends it. Details: README.md.
//   node tools/token-report/index.mjs append --body <file> --sessions --segment "гілка <назва>" | "координатор"
//        [--start <snap.json> | --started <ISO>] --end <snap.json> --prs <#a,#b | none> [--note <text>]   → the same row for a
//        thread session or the coordinator (PRC-02, owner, 2026-12-19): from `get_session` snapshots and PR rows only, no
//        transcript is read (--lead is refused, «сам ведучий» is «—»). Without --start the session counts from zero at
//        --started (or at `created_at` of the end snapshot). Duplicate key: segment + UTC day the period starts on.
//        `session <transcript>` stays for the lead flow; threads do not use it.
//   node tools/token-report/index.mjs archive --body <file> --out <file>   → moves all rows of the table «PR» to the
//        markdown <out> (for a new archive issue) and leaves in <body> the header, a blank line and the line
//        «Архів рядків PR: <посилання>» that the lead fills; every other byte of the body stays.
//
// Run it right after the merge: agent logs (`tasks/<id>.output`) vanish with the container. A log without any
// `usage` field fails the run (exit 1) instead of counting zero. Rules: .claude/skills/pr-pipeline/references/
// token-economy.md, «Token accounting». Tests: node --test 'tools/token-report/**/*.test.mjs'
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { main as completeness } from "./completeness.mjs";
import { main as ghFacts } from "./gh-facts.mjs";
import { main } from "./lib.mjs";

const gh = (args) => execFileSync("gh", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const out = (s) => process.stdout.write(`${s}\n`);
const err = (s) => process.stderr.write(`${s}\n`);
// АН-7 (A6): `gh-facts` reads GitHub (GET only) and writes the local files; README.md, «Факти GitHub (gh-facts)».
if (process.argv[2] === "gh-facts") {
  process.exitCode = ghFacts(process.argv.slice(3), {
    gh,
    stdout: out,
    stderr: err,
    readFile: (p) => (fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null),
    writeFile: (p, text) => (fs.mkdirSync(path.dirname(path.resolve(p)), { recursive: true }), fs.writeFileSync(p, text)),
  });
} else if (process.argv[2] === "completeness") {
  // АН-8 (A7): the daily completeness check and the PR check of the rules volume; README.md, «Щоденна перевірка повноти».
  process.exitCode = completeness(process.argv.slice(3), {
    stdout: out,
    stderr: err,
    // `git show <base>:<file>` of a file absent in the base (a new or renamed counted file) counts as empty, not a crash.
    git: (args) => {
      try {
        return execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", args[0] === "show" ? "ignore" : "inherit"] });
      } catch (e) {
        if (args[0] === "show") return "";
        throw e;
      }
    },
    readFile: (p) => (fs.existsSync(p) ? fs.readFileSync(p, "utf8") : null),
    writeFile: (p, text) => (fs.mkdirSync(path.dirname(path.resolve(p)), { recursive: true }), fs.writeFileSync(p, text)),
    output: (line) => process.env.GITHUB_OUTPUT && fs.appendFileSync(process.env.GITHUB_OUTPUT, `${line}\n`),
  });
} else process.exitCode = main(process.argv.slice(2), {
  stdout: out,
  stderr: err,
  gh,
  git: (args, cwd) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 }),
});
