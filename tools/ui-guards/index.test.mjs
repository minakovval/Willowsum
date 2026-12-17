import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { compare, countKeys, growth, scan, selectorsByLine, shrink } from "./lib.mjs";

const REPO = join(fileURLToPath(import.meta.url), "../../..");

/** A throwaway `src` with the given files; returns its violations (paths relative to the throwaway root). */
async function violationsOf(files) {
  const root = mkdtempSync(join(tmpdir(), "ui-guards-"));
  const src = join(root, "src");
  mkdirSync(src);
  for (const [name, text] of Object.entries(files)) writeFileSync(join(src, name), text);
  return scan(src, root, REPO);
}
const base = (v) => Object.fromEntries(countKeys(v));
const BUTTON = `export const A = () => <button type="button" className="my-link">x</button>;\n`;

test("DS-24@ui-base AC1: a raw <button> fails the guard and the message names the file, the line and the rule «кнопка — лише компонент»", async () => {
  const none = await violationsOf({ "A.tsx": "export const A = () => <p>x</p>;\n" });
  const v = await violationsOf({ "A.tsx": `\n${BUTTON}` });
  const { grew } = compare(v, base(none));
  assert.equal(grew.length, 1);
  assert.match(grew[0], /^src\/A\.tsx:2 \[button\] кнопка — лише компонент/);
});

test("DS-24@ui-base AC2: a number in px instead of a token fails and names the file and the line", async () => {
  const v = await violationsOf({ "a.css": ".a {\n  margin: 3px;\n}\n" });
  const { grew } = compare(v, {});
  assert.equal(grew.length, 1);
  assert.match(grew[0], /^src\/a\.css:2 \[css-size\] розмір у px/);
  assert.match(grew[0], /margin: 3px/);
});

test("DS-24@ui-base AC2: a size that has an exact token is a violation too, with the same rule", async () => {
  const v = await violationsOf({ "a.css": ".a {\n  padding: 16px;\n}\n" });
  assert.equal(compare(v, {}).grew.length, 1);
  assert.equal(v[0].rule, "css-size");
});

test("DS-24@ui-base AC3: a border, a shadow or a fixed height outside the layout fails", async () => {
  const v = await violationsOf({ "a.css": ".a { border: 1px solid red; box-shadow: 0 0 2px #000; }\n.b { block-size: 40px; }\n" });
  const { grew } = compare(v, {});
  assert.equal(grew.length, 3);
  assert.ok(grew.every((g) => g.includes("[css-layout]")));
});

test("DS-24@ui-base AC3: tokens and layout (grid, flex, gap by token) pass", async () => {
  const v = await violationsOf({
    "a.css": ".a { display: grid; grid-template-columns: 1fr 2fr; gap: var(--ws-space-4); margin: 0; }\n",
  });
  assert.deepEqual(v, []);
});

test("DS-24@ui-base AC4: a browser date or month input fails and names DateField as the replacement", async () => {
  const v = await violationsOf({
    "A.tsx": `export const A = () => (\n  <>\n    <input type="date" />\n    <input type="month" value="2026-03" />\n  </>\n);\n`,
  });
  const { grew } = compare(v, {});
  assert.equal(grew.length, 2);
  assert.match(grew[0], /^src\/A\.tsx:3 \[date-field\] .*DateField/);
  assert.match(grew[1], /^src\/A\.tsx:4 /);
});

test("DS-24@ui-base AC4: a text input and a DateField pass", async () => {
  const v = await violationsOf({
    "A.tsx": `export const A = () => (\n  <>\n    <input type="text" />\n    <DateField label="x" />\n  </>\n);\n`,
  });
  assert.deepEqual(v, []);
});

test("DS-24@ui-base AC5: one more violation than the baseline fails (a new key and a higher count)", async () => {
  const one = await violationsOf({ "A.tsx": BUTTON });
  const two = await violationsOf({ "A.tsx": BUTTON + BUTTON.replace("A =", "B =") });
  assert.equal(compare(two, base(one)).grew.length, 1, "same selector twice: the count grew");
  const other = await violationsOf({ "A.tsx": BUTTON, "B.tsx": BUTTON });
  assert.equal(compare(other, base(one)).grew.length, 1, "a new file");
  assert.equal(compare(one, base(one)).grew.length, 0);
});

test("DS-24@ui-base AC5: a removed violation fails until the baseline is shrunk, then it passes", async () => {
  const two = await violationsOf({ "A.tsx": BUTTON, "B.tsx": BUTTON });
  const one = await violationsOf({ "A.tsx": BUTTON });
  const cmp = compare(one, base(two));
  assert.equal(cmp.grew.length, 0);
  assert.equal(cmp.shrunk.length, 1);
  assert.match(cmp.shrunk[0].key, /B\.tsx/);
  const shrunk = shrink(one, base(two));
  assert.deepEqual(compare(one, shrunk), { grew: [], shrunk: [] });
});

test("DS-24@ui-base FR 5: the baseline is never allowed to grow — shrinking refuses a new violation and a baseline above the base branch is reported", async () => {
  const one = await violationsOf({ "A.tsx": BUTTON });
  const two = await violationsOf({ "A.tsx": BUTTON, "B.tsx": BUTTON });
  assert.throws(() => shrink(two, base(one)), /never grows/);
  assert.deepEqual(growth(base(two), base(one)).length, 1);
  assert.deepEqual(growth(base(one), base(two)), []);
  const repeated = { ...base(one) };
  for (const k of Object.keys(repeated)) repeated[k] += 1;
  assert.equal(growth(repeated, base(one)).length, 1, "a higher count of the same key");
});

test("DS-24@ui-base FR 5: baseline keys are file and selector, not line numbers — moving code does not change them", async () => {
  const a = await violationsOf({ "A.tsx": BUTTON, "a.css": ".a {\n  border: 1px solid red;\n}\n" });
  const b = await violationsOf({ "A.tsx": `\n\n\n${BUTTON}`, "a.css": "\n\n\n.a {\n  border: 1px solid red;\n}\n" });
  assert.deepEqual([...countKeys(a).keys()].sort(), [...countKeys(b).keys()].sort());
  assert.ok([...countKeys(a).keys()].every((k) => !/:\d+/.test(k.replace(/\{.*\}/, ""))));
  assert.deepEqual(compare(b, base(a)), { grew: [], shrunk: [] });
});

test("DS-24@ui-base FR 5: the CSS selector path includes the enclosing at-rule and ignores comments", () => {
  const sel = selectorsByLine("/* .no { */\n@media (min-width: 600px) {\n  .a,\n  .b > i {\n    width: 1px;\n  }\n}\n");
  assert.equal(sel[5], "@media (min-width: 600px) .a, .b > i");
});

test("DS-24@ui-base FR 4: the guard passes on the repository with its baseline", () => {
  const r = spawnSync("node", ["tools/ui-guards/index.mjs"], { cwd: REPO, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
});

test("DS-24@ui-base FR 5: --against fails when baseline.json is bigger than the one of the base branch", () => {
  const grown = join(mkdtempSync(join(tmpdir(), "ui-guards-")), "base.json");
  writeFileSync(grown, JSON.stringify({ violations: {} }));
  const r = spawnSync("node", ["tools/ui-guards/index.mjs", "--against", grown], { cwd: REPO, encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /baseline\.json grew \(never allowed\)/);
});
