// PRC-02 (owner, 2026-12-26): the leading of a thread (`thread-lead`), research without SP (`research`), 1-hour cache
// writes and Haiku prices, the review-model check. Synthetic transcripts only.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { test } from "node:test";
import { main } from "../lib.mjs";
import { checkCompleteness, RULE_IDS } from "../completeness.mjs";
import { recordsErrors } from "../journal.mjs";
import { applyCorrections, costOf, leadView, parseRecords, recordKey, renderView } from "../records.mjs";
import { OPUS, SONNET } from "./ids.mjs";

const ROOT = new URL("../../../", import.meta.url).pathname;
const PRICES = JSON.parse(fs.readFileSync(`${ROOT}tools/token-report/prices.json`, "utf8"));

const msg = (id, at, { model = OPUS, input = 1, write = 0, write1h = 0, read = 0, output = 1, sidechain = false } = {}) =>
  JSON.stringify({
    timestamp: at,
    isSidechain: sidechain,
    message: { id, model, usage: { input_tokens: input, cache_creation_input_tokens: write, cache_read_input_tokens: read, output_tokens: output, cache_creation: { ephemeral_1h_input_tokens: write1h, ephemeral_5m_input_tokens: write - write1h } }, content: "secret words" },
  });

function run(lines, args) {
  const out = [];
  const err = [];
  const files = { "/x/abc.jsonl": `${lines.join("\n")}\n` };
  const code = main(["thread-lead", "/x/abc.jsonl", ...args], {
    stdout: (s) => out.push(s),
    stderr: (s) => err.push(s),
    readFile: (p) => files[p] ?? (() => { throw Object.assign(new Error("no file"), { code: "ENOENT" }); })(),
    writeFile: (p, t) => (files[p] = t),
    exists: (p) => p in files,
  });
  return { code, out: out.join("\n"), err: err.join("\n"), files };
}

const UNTIL = "2026-12-27T12:00:00.000Z";
const LOG = [
  msg("m1", "2026-12-27T09:00:00.000Z", { write: 1000, write1h: 1000, output: 3 }),
  msg("m1", "2026-12-27T09:00:01.000Z", { write: 1000, write1h: 1000, output: 10 }), // one message, two lines
  msg("s1", "2026-12-27T09:30:00.000Z", { write: 999999, sidechain: true }),
  msg("m2", "2026-12-27T10:00:00.000Z", { read: 1000, write: 200, output: 5 }),
  msg("m3", "2026-12-27T11:00:00.000Z", { read: 400, write: 900, output: 5 }), // read fell by 800: 800 of 900 are repeats
  msg("m4", "2026-12-27T13:00:00.000Z", { write: 50 }), // after --until
];

test("thread-lead: main thread only, one message once, numbers by family, 1h writes and the rewrite share", () => {
  const r = run(LOG, ["--pr", "7", "--until", UNTIL]);
  assert.equal(r.code, 0, r.err);
  assert.deepEqual(JSON.parse(r.out), {
    schema: 2,
    kind: "thread-lead",
    pr: 7,
    at: UNTIL,
    since: null,
    tokens: [{ model: "opus", input: 3, cacheWrite: 2100, cacheRead: 1400, output: 20, cacheWrite1h: 1000 }],
    rewriteShare: 0.381, // 800 of 2100
  });
  assert.doesNotMatch(r.out, /secret|abc|\/x\//);
});

test("thread-lead: --since counts only later messages, the earlier ones still set the cached total", () => {
  const rec = JSON.parse(run(LOG, ["--pr", "8", "--since", "2026-12-27T10:30:00.000Z", "--until", UNTIL]).out);
  assert.equal(rec.since, "2026-12-27T10:30:00.000Z");
  assert.deepEqual(rec.tokens, [{ model: "opus", input: 1, cacheWrite: 900, cacheRead: 400, output: 5, cacheWrite1h: 0 }]);
  assert.equal(rec.rewriteShare, 0.889);
});

test("thread-lead: no messages in the window or no usage at all gives no record, never a zero one", () => {
  const empty = run(LOG, ["--pr", "8", "--since", "2026-12-27T13:30:00.000Z", "--until", "2026-12-27T14:00:00.000Z"]);
  assert.equal(empty.code, 0);
  assert.equal(empty.out, "");
  assert.match(empty.err, /no record/);
  assert.equal(run([JSON.stringify({ type: "x" })], ["--pr", "8"]).out, "");
  assert.equal(run(LOG, []).code, 1, "--pr is required");
});

const tl = (pr, at, tokens = [{ model: "opus", input: 0, cacheWrite: 1_000_000, cacheRead: 0, output: 0, cacheWrite1h: 1_000_000 }]) => ({ schema: 2, kind: "thread-lead", pr, at, since: null, tokens, rewriteShare: null });
const research = (title, usd = 29, extra = {}) => ({ schema: 2, kind: "research", date: "2026-12-26", from: "2026-12-19", to: "2026-12-26", title, question: null, capUsd: null, usd, estimated: "after", ...extra });
const jl = (...rs) => `${rs.map((r) => JSON.stringify(r)).join("\n")}\n`;

test("prices: 1-hour writes cost more, old records keep their price, Haiku has a price", () => {
  const t = { model: "opus", input: 0, cacheWrite: 1_000_000, cacheRead: 0, output: 0 };
  assert.equal(costOf(t, PRICES), PRICES.models.opus.cacheWrite);
  assert.equal(costOf({ ...t, cacheWrite1h: 500_000 }, PRICES), (PRICES.models.opus.cacheWrite + 8) / 2);
  assert.deepEqual([PRICES.models.sonnet.cacheWrite1h, PRICES.models.fable.cacheWrite1h], [4, 16]);
  assert.deepEqual(PRICES.models.haiku, { input: 0.1, cacheWrite: 0.125, cacheWrite1h: 0.2, cacheRead: 0.01, output: 0.5 });
  assert.equal(PRICES.checked, "2026-12-26");
});

test("journal: thread-lead and research pass, with their own keys; a second one of a key does not", () => {
  const good = jl(tl(7, "2026-12-27T10:00:00.000Z"), research("Набори виписок", 432), research("Дослідження рушія", 552));
  assert.deepEqual(recordsErrors(good), []);
  assert.equal(recordKey(tl(7, "2026-12-27T10:00:00.000Z")), "thread-lead pr#7");
  assert.equal(recordKey(research("Набори виписок")), "research 2026-12-26 Набори виписок");
  assert.match(recordsErrors(jl(research("А"), research("А"))).join(), /a second record/);
});

test("journal: a wrong field, a title with a link or a session id, and an unknown kind are errors", () => {
  const bad = [
    { ...tl(7, "2026-12-27T10:00:00.000Z"), session: "abc" },
    { ...tl(7, "2026-12-27T10:00:00.000Z"), rewriteShare: 1.5 },
    { ...tl(7, "2026-12-27T10:00:00.000Z"), since: "2026-12-28T00:00:00.000Z" },
    tl(7, "2026-12-27T10:00:00.000Z", [{ model: "opus", input: 0, cacheWrite: 1, cacheRead: 0, output: 0, cacheWrite1h: 2 }]),
    tl(7, "2026-12-27T10:00:00.000Z", []),
    research("див. https://example.com"),
    research("session_01abc"),
    research("Тема", -1),
    research("Тема", 1, { estimated: "later" }),
    research("Тема", 1, { from: "2026-12-27" }),
    research("Тема", 1, { note: "x" }),
    { schema: 2, kind: "mystery", date: "2026-12-26", tokens: [] },
  ];
  for (const r of bad) assert.notDeepEqual(recordsErrors(jl(r)), [], JSON.stringify(r));
  assert.notDeepEqual(recordsErrors(jl({ schema: 2, kind: "mystery" }), undefined, { newFrom: 0 }), []);
});

test("journal: a correction may replace a thread-lead or a research record", () => {
  const next = research("Тема", 31);
  const text = jl(research("Тема", 29), { schema: 2, kind: "correction", target: recordKey(next), rev: 1, reason: "latest-totals", record: next });
  assert.deepEqual(recordsErrors(text), []);
  assert.equal(parseRecords(text)[0].usd, 31);
  const t = tl(7, "2026-12-27T10:00:00.000Z");
  assert.equal(applyCorrections([t, { schema: 2, kind: "correction", target: "thread-lead pr#7", rev: 1, reason: "latest-totals", record: { ...t, rewriteShare: 0.5 } }])[0].rewriteShare, 0.5);
});

test("leadView: research is in no sum; thread-lead becomes the day's lead, except on a day that has a lead-day record", () => {
  const lead = { schema: 2, kind: "lead-day", date: "2026-12-19", tokens: [] };
  const view = leadView([lead, tl(1, "2026-12-19T10:00:00.000Z"), tl(2, "2026-12-27T10:00:00.000Z"), tl(3, "2026-12-27T11:00:00.000Z"), research("Тема")]);
  assert.deepEqual(view.map((r) => [r.kind, r.date, r.tokens.length]), [["lead-day", "2026-12-19", 0], ["lead-day", "2026-12-27", 2]]);
});

test("view: the Markdown view prints both new kinds", () => {
  const text = renderView([tl(7, "2026-12-27T10:00:00.000Z"), research("Набори виписок", 432)], PRICES).join("\n");
  assert.match(text, /ведення треду #7 .*8,00/);
  assert.match(text, /дослідження «Набори виписок».*оцінено після роботи.*432,00/);
});

test("АН-8 review-model: a review-pr on Opus is a violation from the rule start; security, confirmation and Sonnet are not", () => {
  assert.ok(RULE_IDS.includes("review-model"));
  assert.equal(JSON.parse(fs.readFileSync(`${ROOT}tools/token-report/completeness.config.json`, "utf8")).rules["review-model"].pr, 2596);
  const epoch = (d) => Date.parse(`${d}T12:00:00Z`) / 1000;
  const rec = (n, role, model) => ({ schema: 2, kind: "pr", pr: n, tokens: [{ role, model, input: 1, cacheWrite: 0, cacheRead: 0, output: 0 }] });
  const r = checkCompleteness({
    today: "2026-12-30",
    config: { rules: { "review-model": { pr: 2596 } }, lagDays: 2 },
    merged: [{ number: 2000, epoch: epoch("2026-12-25"), title: "a" }, { number: 2596, epoch: epoch("2026-12-27"), title: "b" }, ...[1, 2, 3, 4].map((n) => ({ number: n, epoch: epoch("2026-12-28"), title: "c" }))],
    records: [rec(2000, "r", "opus"), rec(1, "r", "opus"), rec(2, "r", "sonnet"), rec(3, "s", "opus"), rec(4, "c", "opus")],
    registerText: "",
    prices: PRICES,
    rulesChars: 0,
  });
  assert.deepEqual(r.violations.filter((v) => v.check === "review-model").map((v) => v.subject), ["#1"]);
});

test("pr-tokens.sh posts the thread-lead record even without PR records, and remembers the window only after posting", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ws-tl-"));
  const session = path.join(dir, "projects", "p", "11111111-test");
  fs.mkdirSync(path.join(session, "subagents"), { recursive: true });
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "gh"), `#!/bin/bash
case "$*" in
  *"issues/180 "*) echo "body" ;;
  *"pulls/"*"merged_at"*) echo "2026-12-27T00:00:00Z" ;;
  *"comments?per_page"*) ;;
  *"comments -F"*) [ -e "${dir}/fail" ] && exit 1; for a; do case "$a" in body=@*) cat "\${a#body=@}" >> "${dir}/posted";; esac; done ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
  // the real tool for thread-lead, nothing for gh-facts and batch (no PR records)
  fs.writeFileSync(path.join(bin, "node"), `#!/bin/bash\n[ "$2" = thread-lead ] && exec ${process.execPath} "$@"\nexit 0\n`, { mode: 0o755 });
  const sh = () => execFileSync("bash", [`${ROOT}tools/lead/pr-tokens.sh`, "7"], { env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, WS_SUBAGENTS_DIR: path.join(session, "subagents"), GH_REPO: "o/r" }, encoding: "utf8" });
  assert.match(sh(), /no thread transcript/);
  assert.ok(!fs.existsSync(path.join(dir, "posted")), "no transcript: nothing posted, no zero record");
  fs.writeFileSync(`${session}.jsonl`, `${msg("m1", "2026-12-20T09:00:00.000Z", { model: SONNET, write: 10 })}\n`);
  fs.writeFileSync(path.join(dir, "fail"), "");
  sh();
  assert.ok(!fs.existsSync(`${session}.thread-lead`), "a failed post does not move the window");
  fs.rmSync(path.join(dir, "fail"));
  sh();
  const posted = fs.readFileSync(path.join(dir, "posted"), "utf8");
  assert.match(posted, /^Облік токенів PR #7\n\n```jsonl\n\{"schema":2,"kind":"thread-lead","pr":7,/);
  assert.doesNotMatch(posted, /11111111|secret/);
  assert.match(fs.readFileSync(`${session}.thread-lead`, "utf8"), /^2\d{3}-\d\d-\d\dT[\d:.]+Z\n$/);
  assert.match(sh(), /no record/);
  fs.rmSync(dir, { recursive: true, force: true });
});
