import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { RegisterError, loadRegister, readLogRequirements, remarkNumbers, renderRegisterMarkdown } from "../batch-register-lib.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const tool = path.resolve(here, "../batch-register.mjs");
const BATCH = "2026-12-07";

const BOARDS = {
  "Main.dc.html": "Огляд: теми і зауваження",
  "RuleType.dc.html": "П-2 Типографіка · № 5, 11",
  "RuleNav.dc.html": "П-4 Навігація · № 15–17, 32",
  "ScreenBudget.dc.html": "Е-1 Бюджет · № 3",
  "ScreenOld.dc.html": "Е-9 Бюджет · Пропозиція · № 99",
};

/** A temporary repository: the batch boards, an optional state, requirement files and an optional manifest. */
function repo({ boards = BOARDS, state, reqs = ["CMP-53", "DS-24"], manifest } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), "ws-register-"));
  const dir = path.join(root, "design/canvas-proposals", BATCH);
  mkdirSync(dir, { recursive: true });
  const b = Object.fromEntries(Object.entries(boards).map(([f, title]) => [f, { title, x: 0, y: 0, w: 1280, h: 800 }]));
  writeFileSync(path.join(dir, "canvas.json"), JSON.stringify({ v: 3, boards: b }));
  if (state !== undefined) writeFileSync(path.join(dir, "register.json"), typeof state === "string" ? state : JSON.stringify(state));
  for (const id of reqs) {
    mkdirSync(path.join(root, "docs/requirements/x"), { recursive: true });
    writeFileSync(path.join(root, "docs/requirements/x", `${id}.md`), "# x");
    writeFileSync(path.join(root, "docs/requirements/x", `${id}.poc.md`), "# x");
  }
  let manifestPath;
  if (manifest) {
    manifestPath = path.join(root, "manifest.json");
    writeFileSync(manifestPath, JSON.stringify(manifest));
  }
  return { root, manifestPath };
}
const load = (r, batch = BATCH) => loadRegister({ root: r.root, batch, manifestPath: r.manifestPath });
const done = (r) => rmSync(r.root, { recursive: true });
const run = (args) => spawnSync("node", [tool, ...args], { encoding: "utf8" });

test("B1 AC1: every approved board of the batch is a register item with an ID <batch>-NN; the overview and proposals are not", () => {
  const r = repo();
  const reg = load(r);
  assert.deepEqual(reg.items.map((x) => x.id), [`${BATCH}-01`, `${BATCH}-02`, `${BATCH}-03`]);
  assert.deepEqual(reg.items.map((x) => x.kind), ["правило/компонент", "правило/компонент", "компоновка екрана"]);
  assert.equal(reg.counts.skippedProposals, 1);
  assert.ok(reg.items.every((x) => x.status === "не почато" && x.open));
  done(r);
});

test("B1 AC2: every rule of every board is listed, a range of remarks is expanded, with the column «вимогу оновлено: так/ні»", () => {
  assert.deepEqual(remarkNumbers("П-4 Навігація · № 2, 15–20, 32"), [2, 15, 16, 17, 18, 19, 20, 32]);
  assert.deepEqual(remarkNumbers("Е-9 без номерів"), []);
  const r = repo();
  const reg = load(r);
  assert.deepEqual(reg.rules.map((x) => x.key), ["П-4#15", "П-4#16", "П-4#17", "П-4#32", "П-2#5", "П-2#11", "Е-1#3"]);
  const md = renderRegisterMarkdown(reg);
  assert.match(md, /\| Правило \| Пункт \| Вимогу оновлено: так\/ні \| Вимоги \|/);
  assert.match(md, /\| П-2#5 \| 2026-12-07-02 \| ні \| — \|/);
  done(r);
});

test("B1 AC3: a rule is «так» only when the state names an existing requirement; the rest are listed as not carried into the requirements (12б)", () => {
  const r = repo({ state: { batch: BATCH, rules: { "П-2#5": { requirements: ["CMP-53"] }, "П-4#32": { requirements: ["DS-24", "CMP-53"] } } } });
  const reg = load(r);
  const upd = Object.fromEntries(reg.rules.map((x) => [x.key, x.updated]));
  assert.equal(upd["П-2#5"], true);
  assert.equal(upd["П-4#32"], true);
  assert.equal(upd["П-2#11"], false);
  assert.deepEqual(reg.rules.find((x) => x.key === "П-4#32").requirements, ["CMP-53", "DS-24"]);
  assert.deepEqual(reg.missing.rulesNotInRequirements, ["П-4#15", "П-4#16", "П-4#17", "П-2#11", "Е-1#3"]);
  assert.equal(reg.counts.rulesUpdated, 2);
  assert.match(renderRegisterMarkdown(reg), /\| П-2#5 \| 2026-12-07-02 \| так \| CMP-53 \|/);
  assert.match(renderRegisterMarkdown(reg), /### Правила, ще не перенесені у вимоги, 12б \(5\)\n\n- П-4#15/);
  done(r);
});

test("B1 AC4: the status, the PR and the items without a board come from the state; the items not yet merged are listed open", () => {
  const r = repo({
    state: {
      batch: BATCH,
      items: { "RuleType.dc.html": { status: "злито", link: "#1500" }, "RuleNav.dc.html": { status: "у PR", link: "#1501" } },
      extra: [{ id: `${BATCH}-90`, kind: "дефект #1502", link: "#1503", status: "перевірено на знімку" }, { id: `${BATCH}-91`, kind: "дрібна зміна (12а)", link: "#1504" }],
    },
  });
  const reg = load(r);
  assert.deepEqual(reg.missing.openItems, [`${BATCH}-01`, `${BATCH}-03`, `${BATCH}-91`]);
  assert.equal(reg.items.find((x) => x.id === `${BATCH}-02`).open, false);
  assert.equal(reg.items.find((x) => x.id === `${BATCH}-90`).board, null);
  assert.equal(reg.counts.items, 5);
  done(r);
});

test("B1 AC5: a library component of an item is checked against the S1л sheet of the manifest", () => {
  const manifest = { library: { entries: [{ id: "g-button", components: ["CMP-07", "CMP-08"] }] } };
  const r = repo({ state: { batch: BATCH, items: { "RuleType.dc.html": { components: ["CMP-08", "CMP-99"] } } }, manifest });
  const reg = load(r);
  assert.deepEqual(reg.items[1].components, [{ component: "CMP-08", sheet: true }, { component: "CMP-99", sheet: false }]);
  assert.deepEqual(reg.missing.componentsNotOnLibrarySheet, [`${BATCH}-02: CMP-99`]);
  done(r);
});

test("B1 AC6: the item IDs, the rules and the markdown are the same whatever the order of the boards and of the state keys", () => {
  const a = repo({ state: { batch: BATCH, rules: { "П-2#5": { requirements: ["DS-24", "CMP-53"] }, "Е-1#3": { requirements: ["CMP-53"] } } } });
  const b = repo({
    boards: Object.fromEntries(Object.entries(BOARDS).reverse()),
    state: { batch: BATCH, rules: { "Е-1#3": { requirements: ["CMP-53"] }, "П-2#5": { requirements: ["CMP-53", "DS-24"] } } },
  });
  const [x, y] = [load(a), load(b)];
  assert.deepEqual(x.items.map((i) => [i.id, i.board]), y.items.map((i) => [i.id, i.board]));
  assert.deepEqual(x.rules.map((r) => r.key), y.rules.map((r) => r.key));
  assert.deepEqual(x.rules.find((r) => r.key === "П-2#5").requirements, ["CMP-53", "DS-24"]);
  assert.equal(renderRegisterMarkdown(x), renderRegisterMarkdown(y));
  done(a);
  done(b);
});

test("B1 AC7: bad input is an error that names the problem: unknown batch, bad date, unknown status, unknown requirement, stray rule, broken JSON", () => {
  const r = repo({
    state: {
      batch: BATCH,
      items: { "RuleType.dc.html": { status: "готово" }, "Nope.dc.html": {} },
      rules: { "П-2#5": { requirements: ["CMP-404"] }, "П-9#1": {} },
      extra: [{ id: "other-1", kind: "дефект #1" }],
    },
  });
  assert.throws(() => load(r), (e) => {
    assert.ok(e instanceof RegisterError);
    const m = e.problems.join("\n");
    for (const part of ['unknown status "готово"', 'item "Nope.dc.html" is not a board', 'requirement "CMP-404" has no file', 'rule "П-9#1" is on no board', 'id must start with "2026-12-07-"', "kind and link"]) assert.match(m, new RegExp(part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "u"));
    return true;
  });
  assert.throws(() => load(r, "2030-01-01"), /no batch "2030-01-01".*batches: 2026-12-07/u);
  assert.throws(() => load(r, "yesterday"), /YYYY-MM-DD/u);
  done(r);
  const broken = repo({ state: "{not json" });
  assert.throws(() => load(broken), RegisterError);
  done(broken);
});

test("B1 AC8: the CLI prints and writes the register, exits 0, and leaves the sources as they were", () => {
  const r = repo({ state: { batch: BATCH } });
  const stateFile = path.join(r.root, "design/canvas-proposals", BATCH, "register.json");
  const before = readFileSync(stateFile, "utf8");
  const out = path.join(r.root, "out");
  const res = run(["--root", r.root, "--batch", BATCH, "--out", out]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /# Реєстр партії 2026-12-07/);
  assert.equal(readFileSync(path.join(out, "register.md"), "utf8"), res.stdout);
  assert.equal(JSON.parse(readFileSync(path.join(out, "register.json"), "utf8")).counts.rules, 7);
  assert.equal(readFileSync(stateFile, "utf8"), before);
  done(r);
});

test("B1 AC9: the CLI exits 2 with a message on bad input and 1 under --strict while a rule or an item is open", () => {
  const r = repo();
  const bad = run(["--root", r.root, "--batch", "2031-01-01", "--out", path.join(r.root, "o")]);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /^batch-register: no batch "2031-01-01"/u);
  assert.equal(run(["--root", r.root, "--out", path.join(r.root, "o")]).status, 2, "no --batch");
  const strict = run(["--root", r.root, "--batch", BATCH, "--out", path.join(r.root, "o"), "--strict"]);
  assert.equal(strict.status, 1);
  assert.match(strict.stderr, /strict: 7 rule\(s\) not in the requirements, 3 open item\(s\)/);
  done(r);
});

test("B1 AC10: the committed batch 2026-12-07 builds against the real repository: 12 items, 56 rules", () => {
  const root = path.resolve(here, "../../..");
  const reg = loadRegister({ root, batch: BATCH });
  assert.equal(reg.counts.items, 12);
  assert.equal(reg.counts.rules, 56);
  assert.equal(reg.counts.rulesUpdated + reg.counts.rulesNotUpdated, reg.counts.rules);
  // the log of Z2 names a requirement for every board П-1…П-6, Е-1…Е-6 (board level: it names no remark number)
  assert.equal(reg.counts.rulesUpdated, 56);
  assert.ok(reg.rules.every((r) => r.updated && r.requirements.length > 0));
});

const LOG = `<!-- x -->
# Партія
Джерела: [дошки](../../../design/canvas-proposals/${BATCH}/).

## Що змінено в вимогах (правило → вимоги)

- П-2 «Типографіка»: DS-24, CMP-53 (копійки),
  NOPE-99, STANDARD.md.
- Е-1 «Бюджет»: CMP-53.

Таблицю див. у PR.

## Інше

- П-4 «Навігація»: CMP-53.
`;
function withLog(r, text = LOG) {
  mkdirSync(path.join(r.root, "docs/decisions/log"), { recursive: true });
  writeFileSync(path.join(r.root, "docs/decisions/log/2026-12-10-z.md"), text);
}

test("B1 status: the decision log of the batch carries a board's rules into the requirements; unknown IDs are dropped", () => {
  const r = repo();
  withLog(r);
  assert.deepEqual(readLogRequirements(r.root, BATCH), { "П-2": ["DS-24", "CMP-53", "NOPE-99"], "Е-1": ["CMP-53"] });
  assert.deepEqual(readLogRequirements(r.root, "2026-01-01"), {});
  const reg = load(r);
  const byKey = Object.fromEntries(reg.rules.map((x) => [x.key, x]));
  assert.deepEqual(byKey["П-2#5"].requirements, ["CMP-53", "DS-24"]);
  assert.equal(byKey["П-2#5"].updated, true);
  assert.equal(byKey["Е-1#3"].updated, true);
  assert.equal(byKey["П-4#32"].updated, false, "a board outside the section stays «ні»");
  assert.deepEqual(reg.missing.rulesNotInRequirements.filter((k) => k.startsWith("П-4")).length, 4);
  done(r);
});

test("B1 status: the log merges with register.json rules and a log without the batch link is ignored", () => {
  const r = repo({ state: { batch: BATCH, rules: { "П-4#32": { requirements: ["DS-24"] } } } });
  withLog(r);
  const reg = load(r);
  assert.equal(reg.rules.find((x) => x.key === "П-4#32").updated, true);
  assert.equal(reg.counts.rulesNotUpdated, 3);
  withLog(r, LOG.replace(BATCH, "2020-01-01"));
  assert.equal(load(r).counts.rulesUpdated, 1);
  done(r);
});

test("B1 status: the committed register.json of 2026-12-07 marks merged boards «злито» with their PRs and the rules updated", () => {
  const root = path.resolve(here, "../../..");
  const reg = loadRegister({ root, batch: BATCH });
  const item = (f) => reg.items.find((x) => x.board.endsWith(f));
  assert.equal(item("RuleButtons.dc.html").status, "злито");
  assert.equal(item("RuleButtons.dc.html").link, "#1468");
  assert.equal(item("ScreenReview.dc.html").status, "злито", "merged PRs, follow-ups #1498, #1499 closed");
  assert.ok(item("ScreenReview.dc.html").link.startsWith("#1494, #1508, #1503, #1515"));
  assert.equal(item("RuleNav.dc.html").status, "злито", "part 1 (#1473) and part 2 (#1541) merged");
  assert.equal(item("ScreenGoals.dc.html").status, "злито", "rule 2 merged in #2015, #1488 closed");
  assert.equal(item("ScreenTxDetail.dc.html").status, "злито", "Е-4 built in #1542, e2e fixed in #1588");
  assert.equal(reg.items.length, 12);
  assert.equal(reg.counts.openItems, 0);
  assert.equal(reg.counts.rulesNotUpdated, 0);
});

test("B1 status: the committed register.json of 2026-12-11 marks every main-flows board «злито» with its plan row", () => {
  const root = path.resolve(here, "../../..");
  const reg = loadRegister({ root, batch: "2026-12-11" });
  const item = (f) => reg.items.find((x) => x.board.endsWith(f));
  assert.equal(reg.items.length, 20);
  assert.equal(reg.counts.openItems, 0);
  assert.ok(item("Files.dc.html").link.startsWith("G13: #1613"));
  assert.ok(item("RulesStep1.dc.html").link.startsWith("G18: #1768"));
  assert.ok(
    item("RuleGaps.dc.html").link.startsWith("G0а: #1558; G11: #1592"),
    "CMP/SCR rule gaps: G0а requirements, G11/G12/G15 builds",
  );
  assert.equal(reg.counts.rulesNotUpdated, 0);
});
