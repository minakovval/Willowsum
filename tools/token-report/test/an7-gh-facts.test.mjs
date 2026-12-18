// Створено: 2026-12-18
// Мікрореліз dev-analytics, A6 (АН-7): факти GitHub скриптом. Один тест на критерій «готово». Відповіді GitHub — записані
// фікстури (test/fixtures/gh-facts/answers.json), мережі немає. Run: node --test 'tools/token-report/test/*.test.mjs'
import assert from "node:assert/strict";
import fs from "node:fs";
import { describe, it } from "node:test";
import { CACHE_FILE, FACTS_FILE, collectPr, factsOf, factsErrors, hotFiles, main, remarkKind, render } from "../gh-facts.mjs";

const ANSWERS = JSON.parse(fs.readFileSync(new URL("./fixtures/gh-facts/answers.json", import.meta.url), "utf8"));

/** Fake `gh api` over the recorded answers: counts the calls and keeps every argument list. */
function fakeGh() {
  const calls = [];
  const gh = (args) => {
    calls.push(args);
    const url = args[args.length - 1];
    const key = url.replace(/\?per_page=100$/, "");
    if (!Object.hasOwn(ANSWERS, key)) throw new Error(`no recorded answer for ${url}`);
    return JSON.stringify(ANSWERS[key]);
  };
  return { gh, calls };
}
function fakeIo() {
  const files = new Map();
  const t = fakeGh();
  const io = { ...t, files, outLines: [], errLines: [], readFile: (p) => files.get(p) ?? null, writeFile: (p, s) => files.set(p, s), stdout: (s) => io.outLines.push(s), stderr: (s) => io.errLines.push(s) };
  return io;
}

describe("АН-7: факти, що є лише в GitHub", () => {
  it("час створення, першого рев'ю й злиття; рев'ю й кола; синхронізації; хвилини CI; мітки", () => {
    const f = collectPr(fakeGh().gh, 900);
    assert.equal(f.createdAt, "2026-12-10T09:00:00Z");
    assert.equal(f.firstReviewAt, "2026-12-10T10:00:00Z");
    assert.equal(f.mergedAt, "2026-12-10T12:00:00Z");
    assert.equal(f.reviews, 3, "two verdict comments and one submitted review (a security verdict is counted in remarks only)");
    assert.equal(f.rounds, 2, "a «Changes requested» comment and a CHANGES_REQUESTED review: fixes only");
    assert.equal(f.syncs, 2);
    assert.equal(f.ciRuns, 2);
    assert.equal(f.ciMin, 25.5);
    assert.deepEqual(f.labels, ["process", "sensitive"]);
    assert.equal(collectPr(fakeGh().gh, 901).firstReviewAt, "2026-12-11T09:40:00Z");
  });

  it("повторний запуск дає той самий файл байт у байт і не питає GitHub про PR, що вже в кеші", () => {
    const io = fakeIo();
    assert.equal(main(["--prs", "900,901"], io), 0);
    const first = io.files.get(FACTS_FILE);
    const callsAfterFirst = io.calls.length;
    assert.equal(main(["--prs", "900,901"], io), 0);
    assert.equal(io.files.get(FACTS_FILE), first);
    assert.equal(io.calls.length, callsAfterFirst, "the second run fetched nothing");
    // incremental: only the PR that is not cached is fetched
    const io2 = fakeIo();
    io2.files.set(CACHE_FILE, io.files.get(CACHE_FILE));
    io2.files.delete(FACTS_FILE);
    assert.equal(main(["--since", "2026-12-10T00:00:00Z"], io2), 0);
    assert.equal(io2.files.get(FACTS_FILE), first);
    assert.equal(io2.calls.filter((c) => c[c.length - 1].includes("/pulls/90")).length, 0, "no PR page of a cached PR");
  });

  it("лише читає GitHub: усі виклики — GET `gh api` без -X, -f, -F і --input (Q-088)", () => {
    const io = fakeIo();
    main(["--prs", "900"], io);
    main(["--since", "2026-12-10T00:00:00Z"], io);
    assert.ok(io.calls.length > 5);
    for (const c of io.calls) {
      assert.equal(c[0], "api");
      assert.ok(!c.some((a) => /^(-X|--method|-f|-F|--field|--raw-field|--input)$/.test(a)), c.join(" "));
    }
    const src = fs.readFileSync(new URL("../gh-facts.mjs", import.meta.url), "utf8");
    assert.ok(!/["']-X["']|PATCH|POST|\bPUT\b|\bDELETE\b|graphql/.test(src.replace(/\/\/.*$/gm, "")));
  });

  it("картки «про запас»: зауваження за видами (Б19), конфлікти (Д6), гарячі файли (Д6), тривалість завдань CI (Д7)", () => {
    const f = collectPr(fakeGh().gh, 900);
    assert.deepEqual(f.remarks, { ready: 1, changes: 1, security: 1, inline: 2 });
    assert.equal(f.conflicts, 1);
    assert.deepEqual(f.jobSec, { lint: 60, test: 450 });
    const cache = { prs: { 1: { files: ["a", "b", "pnpm-lock.yaml"] }, 2: { files: ["a", "b", "pnpm-lock.yaml"] }, 3: { files: ["a", "pnpm-lock.yaml"] } } };
    assert.deepEqual(hotFiles(cache), [{ file: "a", prs: 3 }], "b is touched by two PRs, the lock file is generated");
    assert.equal(remarkKind("Verdict: Ready"), "ready");
    assert.equal(remarkKind("no verdict here"), null);
  });

  it("у файл не потрапляє текст рев'ю й коментарів: лише числа, мітки, назви завдань і шляхи; кожен рядок проходить перевірку", () => {
    const io = fakeIo();
    main(["--prs", "900,901"], io);
    const text = io.files.get(FACTS_FILE);
    assert.ok(!/SECRET/.test(text));
    const rows = text.trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(rows.length, 3);
    for (const r of rows) assert.deepEqual(factsErrors(r), []);
    assert.ok(factsErrors({ ...rows[0], reviews: -1, remarks: { ready: 1 } }).length >= 2);
    assert.ok(!("files" in rows[0]), "the file list stays in the local cache");
  });

  it("запускається в автоматичному процесі: automerge викликає `gh-facts --prs N` після злиття (тести — tools/pr-rules/test/automerge.test.mjs)", () => {
    const cli = fs.readFileSync(new URL("../../pr-rules/automerge.mjs", import.meta.url), "utf8");
    assert.match(cli, /'gh-facts', '--prs'/);
    assert.match(cli, /facts \}\)/);
  });

  it("помилки: PR не злитий, невідома опція, порожній кеш без --since — не 0", () => {
    const io = fakeIo();
    ANSWERS["repos/{owner}/{repo}/pulls/777"] = { number: 777, merged_at: null };
    assert.equal(main(["--prs", "777"], io), 2);
    assert.equal(main(["--bogus"], io), 2);
    assert.equal(main([], io), 2);
    assert.equal(render({ prs: {} }).trim().split("\n").length, 1);
    delete ANSWERS["repos/{owner}/{repo}/pulls/777"];
  });

  it("вердикт у тілі рев'ю (так процес їх і подає: event COMMENT) рахується як рев'ю, коло і вид зауваження", () => {
    const base = { pr: { number: 1, created_at: "2026-12-10T09:00:00Z", merged_at: "2026-12-10T12:00:00Z", labels: [] }, inline: [], comments: [], commits: [], files: [], checks: [], ci: { runs: 0, minutes: 0 } };
    const r = (body, at, state = "COMMENTED") => ({ body, submitted_at: at, state });
    const f = factsOf({
      ...base,
      reviews: [r("x\nVerdict: Changes requested\nModel: sonnet", "2026-12-10T10:00:00Z"), r("Verdict: Ready", "2026-12-10T11:00:00Z"), r("Security verdict: Ready", "2026-12-10T11:30:00Z")],
    });
    assert.deepEqual(f.remarks, { ready: 1, changes: 1, security: 1, inline: 0 });
    assert.equal(f.reviews, 2);
    assert.equal(f.rounds, 1);
    assert.equal(f.firstReviewAt, "2026-12-10T10:00:00Z");
  });
});

describe("АН-7: security review (PR #1923)", () => {
  it("a facts row has only the closed set of fields and no comment, review or inline text of the PR", () => {
    const io = fakeIo();
    assert.equal(main(["--prs", "900,901"], io), 0);
    const text = io.files.get(FACTS_FILE);
    const bodies = [Object.values(ANSWERS)].flat(Infinity).map((x) => x?.body).filter((b) => typeof b === "string" && b.trim());
    assert.ok(bodies.length >= 5);
    for (const b of bodies) assert.ok(!text.includes(JSON.stringify(b).slice(1, -1)), `body text in the facts file: ${b}`);
    const keys = ["schema", "kind", "pr", "createdAt", "firstReviewAt", "mergedAt", "reviews", "rounds", "syncs", "conflicts", "ciRuns", "ciMin", "labels", "remarks", "jobSec"];
    for (const r of text.trim().split("\n").map((l) => JSON.parse(l)).filter((r) => r.kind === "gh-facts")) assert.deepEqual(Object.keys(r), keys);
  });

  it("a closed-PR list that never ends stops after MAX_PAGES pages with exit 1", () => {
    const io = fakeIo();
    let pages = 0;
    io.gh = () => (pages++, JSON.stringify(Array.from({ length: 100 }, (_, i) => ({ number: i + 1, merged_at: null }))));
    assert.equal(main(["--since", "2026-12-10T00:00:00Z"], io), 1);
    assert.ok(pages <= 50, `${pages} pages`);
  });

  it("a CI job named like an Object.prototype member keeps its seconds", () => {
    const t = { started_at: "2026-12-10T10:00:00Z", completed_at: "2026-12-10T10:01:00Z" };
    const io = fakeIo();
    const answers = { ...ANSWERS[`repos/{owner}/{repo}/commits/${ANSWERS["repos/{owner}/{repo}/pulls/900"].head.sha}/check-runs`] };
    assert.ok(answers.check_runs);
    const gh = (args) => (args[args.length - 1].includes("/check-runs") ? JSON.stringify({ check_runs: [{ name: "constructor", ...t }, { name: "toString", ...t }] }) : io.gh(args));
    assert.deepEqual(collectPr(gh, 900).jobSec, { constructor: 60, toString: 60 });
  });

  it("automerge runs the facts script with a time limit", () => {
    const cli = fs.readFileSync(new URL("../../pr-rules/automerge.mjs", import.meta.url), "utf8");
    assert.match(cli, /execFileSync\('node', \['tools\/token-report\/index\.mjs', 'gh-facts'[^\n]*timeout: \d/);
  });
});
