import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { transform, walk } from "./icon-sizes.mjs";

const wrap = (body) => `import { Icon } from "@willowsum/ui";\nexport const X = () => (\n  <div>\n    ${body}\n  </div>\n);\n`;

test("DS-12@PoC FR 3: a 20 px or 24 px icon inside a button becomes 16 px", () => {
  for (const tag of ["button", "Button", "IconButton", "MenuButton"]) {
    for (const from of ["20", "24"]) {
      const r = transform(wrap(`<${tag} onClick={f}><Icon name="plus" size={${from}} /></${tag}>`));
      assert.match(r.output, /<Icon name="plus" size=\{16\} \/>/, `${tag} ${from}`);
      assert.deepEqual(r.changed.map((c) => c.from), [from]);
    }
  }
});

test("DS-12@PoC FR 3: an icon marked inButton is 16 px wherever its parent is", () => {
  const r = transform(wrap(`<span><Icon name="more" size={20} inButton /></span>`));
  assert.match(r.output, /size=\{16\} inButton/);
});

test("DS-12@PoC FR 3: navigation, empty-state and other icons stay and are reported with the reason", () => {
  const r = transform(
    wrap(
      `<a href="/x"><Icon name="home" size={20} /></a><span><Icon name="info" size={24} /></span><Icon name="debts" size={40} />`,
    ),
  );
  assert.equal(r.output, wrap(`<a href="/x"><Icon name="home" size={20} /></a><span><Icon name="info" size={24} /></span><Icon name="debts" size={40} />`));
  assert.equal(r.changed.length, 0);
  assert.equal(r.skipped.length, 2);
  assert.match(r.skipped[0].reason, /link or navigation/);
  assert.match(r.skipped[1].reason, /inside <span>/);
});

test("DS-12@PoC FR 3: sizes that are already 16, computed sizes and other components are not touched", () => {
  const src = wrap(
    `<button><Icon name="a" size={16} /><Icon name="b" size={inline ? 16 : 20} /><Icon name="c" size={size} /><Icon name="d" /><Other size={20} /></button>`,
  );
  const r = transform(src);
  assert.equal(r.output, src);
  assert.equal(r.skipped.length, 0);
});

test("DS-12@PoC FR 3: the codemod is idempotent — a second run changes nothing", () => {
  const once = transform(wrap(`<button><Icon name="plus" size={20} /></button><button><Icon name="x" size={24} inButton /></button>`));
  assert.equal(once.changed.length, 2);
  const twice = transform(once.output);
  assert.equal(twice.output, once.output);
  assert.equal(twice.changed.length, 0);
});

test("DS-12@PoC FR 3: the report names the line of every change", () => {
  const r = transform(wrap(`<button><Icon name="plus" size={20} /></button>`));
  assert.equal(r.changed[0].line, 4);
});

test("DS-12@PoC FR 3: the walk skips symlinks, so --write never reaches files outside the scanned tree", () => {
  const base = mkdtempSync(join(tmpdir(), "icon-sizes-"));
  try {
    const outside = join(base, "outside");
    const root = join(base, "root");
    mkdirSync(outside);
    mkdirSync(root);
    writeFileSync(join(outside, "Out.tsx"), wrap(`<button><Icon name="plus" size={20} /></button>`));
    writeFileSync(join(root, "In.tsx"), wrap(`<button><Icon name="plus" size={20} /></button>`));
    symlinkSync(outside, join(root, "linked-dir"));
    symlinkSync(join(outside, "Out.tsx"), join(root, "linked-file.tsx"));
    assert.deepEqual([...walk(root)], [join(root, "In.tsx")]);
    assert.match(readFileSync(join(outside, "Out.tsx"), "utf8"), /size=\{20\}/);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
