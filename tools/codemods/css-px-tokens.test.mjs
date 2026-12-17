import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { classOf, loadTokens, run, transform } from "./css-px-tokens.mjs";

const tokens = await loadTokens();

test("DS-24@ui-base FR 3: an exact space token replaces px in spacing properties, every part of a shorthand", () => {
  const r = transform(".a { margin: 4px 0 16px; gap: 8px; padding-inline: 12px 24px; }", tokens);
  assert.equal(
    r.output,
    ".a { margin: var(--ws-space-1) 0 var(--ws-space-4); gap: var(--ws-space-2); padding-inline: var(--ws-space-3) var(--ws-space-5); }",
  );
  assert.equal(r.replaced.length, 3);
  assert.equal(r.remains.length, 0);
});

test("DS-24@ui-base FR 3: the same px is a space token in a margin and a radius token in a border-radius", () => {
  const r = transform(".a { margin: 4px; border-radius: 4px; border-radius: 8px; }", tokens);
  assert.equal(r.output, ".a { margin: var(--ws-space-1); border-radius: var(--ws-radius-sm); border-radius: var(--ws-radius-md); }");
});

test("DS-24@ui-base FR 3: 44px minimum is the touch target; a dialog width keeps its token", () => {
  const r = transform(".a { min-height: 44px; max-inline-size: 560px; max-width: 1200px; }", tokens);
  assert.equal(r.output, ".a { min-height: var(--ws-touch-target); max-inline-size: var(--ws-dialog-width); max-width: var(--ws-content-max); }");
});

test("DS-24@ui-base FR 3: a value with no exact token stays and is listed with its line and reason", () => {
  const css = ".a {\n  padding: 6px;\n  margin: 4px 7px;\n  max-width: 820px;\n}\n";
  const r = transform(css, tokens);
  assert.equal(r.output, ".a {\n  padding: 6px;\n  margin: var(--ws-space-1) 7px;\n  max-width: 820px;\n}\n");
  assert.deepEqual(
    r.remains.map((x) => [x.line, x.prop, x.reason]),
    [
      [2, "padding", "no exact token"],
      [3, "margin", "no exact token"],
      [4, "max-width", "no exact token"],
    ],
  );
});

test("DS-24@ui-base FR 3: negative values, calc(), custom properties, borders, at-rules and comments are never changed", () => {
  const css = [
    "/* margin: 4px; */",
    ".a { margin: -4px; padding: calc(8px + 1px); --gap: 8px; border: 1px solid var(--ws-line); width: min(640px, 100%); }",
    "@media (min-width: 600px) { .b { color: red; } }",
  ].join("\n");
  const r = transform(css, tokens);
  assert.equal(r.output, css);
  assert.equal(r.replaced.length, 0);
  assert.deepEqual(
    r.remains.map((x) => x.reason).sort(),
    ["at-rule cannot use a variable", "custom property", "inside calc() or clamp()", "inside calc() or clamp()", "no exact token", "property has no token class"].sort(),
  );
});

test("DS-24@ui-base FR 3: a selector with a pseudo-class is not read as a declaration; zero stays zero", () => {
  const css = "a:hover { margin: 0; padding: 0px; }\n.x:not(.y) > b:focus { gap: 16px }";
  const r = transform(css, tokens);
  assert.equal(r.output, "a:hover { margin: 0; padding: 0px; }\n.x:not(.y) > b:focus { gap: var(--ws-space-4) }");
});

test("DS-24@ui-base FR 3: only a token that one value maps to is used (no ambiguous guess)", () => {
  assert.equal(tokens.minSize.get(44), "touch-target");
  assert.equal(tokens.minSize.get(56), undefined);
  assert.equal(classOf("color", tokens), null);
  assert.equal(classOf("padding-block-start", tokens), tokens.space);
});

test("DS-24@ui-base FR 3: dry run changes no file and reports; --write changes it, and a second run finds nothing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "px-"));
  const file = join(dir, "a.css");
  const css = ".a { gap: 8px; margin: 5px; }\n";
  writeFileSync(file, css);
  const dry = await run([dir]);
  assert.equal(readFileSync(file, "utf8"), css);
  assert.equal(dry[0].replaced.length, 1);
  assert.equal(dry[0].remains.length, 1);
  await run([dir], { write: true });
  assert.equal(readFileSync(file, "utf8"), ".a { gap: var(--ws-space-2); margin: 5px; }\n");
  const again = await run([dir]);
  assert.equal(again[0].replaced.length, 0);
});
