// @vitest-environment node
// The brand tool (tools/brand): one source in brand/, everything else generated from it.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { EXCEPTIONS, PENDING_API } from "../../../tools/brand/lib/exceptions.mjs";
import { generate } from "../../../tools/brand/lib/generate.mjs";
import { handwritten } from "../../../tools/brand/lib/handwritten.mjs";
import { DERIVED_STEPS, run } from "../../../tools/brand/lib/run.mjs";
import { TEXT_TARGETS } from "../../../tools/brand/lib/targets.mjs";
import { parseMark, stripMetadata } from "../../../tools/brand/lib/svg.mjs";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const render = () => {
  throw new Error("a check never draws");
};

const four = (colours) =>
  `<?xml version="1.0"?>
<svg xmlns="http://www.w3.org/2000/svg" xmlns:c2pa="http://c2pa.org/manifest" viewBox="0 0 100 100">
  <metadata><c2pa:manifest>AAAA</c2pa:manifest></metadata>
  <g>${colours
    .map((c, i) => `<path d="M50 50C60 20 40 20 50 50Z" transform="rotate(${i * 90} 50 50)" fill="${c}"/>`)
    .join("")}</g>
</svg>
`;
/* eslint-disable no-restricted-syntax -- the made-up colours of another brand, to test the tool */
const LIGHT = ["#101010", "#202020", "#303030", "#404040"];
const DARK = ["#A0A0A0", "#B0B0B0", "#C0C0C0", "#D0D0D0"];
/* eslint-enable no-restricted-syntax */

const made = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** A repository with another brand: a new name and a four-shape mark with transforms in a 100 × 100 box. */
function otherBrand() {
  const dir = mkdtempSync(path.join(tmpdir(), "brand-"));
  made.push(dir);
  const write = (file, text) => {
    mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    writeFileSync(path.join(dir, file), text);
  };
  const brand = JSON.parse(readFileSync(path.join(root, "brand/brand.json"), "utf8"));
  write("brand/brand.json", JSON.stringify({ ...brand, name: "Quince", appHost: "quince.example.org" }));
  write("brand/mark-light.svg", four(LIGHT));
  write("brand/mark-dark.svg", four(DARK));
  cpSync(path.join(root, "apps/web/index.html"), path.join(dir, "apps/web/index.html"), { recursive: true });
  const read = (file) => readFileSync(path.join(dir, file), "utf8");
  return { dir, write, read };
}

describe("DS-02@poc the brand comes from one source", () => {
  it("DS-02@poc FR 4: no committed file generated from brand/ is stale", async () => {
    // The canvas copies are left to `node tools/brand/index.mjs --check`: these tests read nothing of the canvas.
    const copies = new Set(TEXT_TARGETS.filter((t) => t.canvasCopy).map((t) => t.path));
    const stale = await generate(root, { check: true, skip: (f) => copies.has(f), render });
    expect(stale, "run node tools/brand/index.mjs").toEqual([]);
  });

  it("DS-02@poc FR 4: the name, the app address and the mark outline are written by hand nowhere in the code", () => {
    expect(handwritten(root)).toEqual([]);
  });

  it("DS-02@poc FR 4: every file of the exception lists still needs its entry", () => {
    const found = new Set(handwritten(root, { exceptions: {}, pendingApi: [] }).map((o) => o.file));
    expect([...Object.keys(EXCEPTIONS), ...PENDING_API].filter((f) => !found.has(f))).toEqual([]);
  });

  it("DS-02@poc FR 4: a hand-written name, address or outline is found outside comments and test titles", () => {
    const { dir, write } = otherBrand();
    write(
      "apps/web/src/a.tsx",
      [
        "// Quince in a comment",
        'it("Quince in a title", () => {});',
        'export const a = "Welcome to Quince";',
        "export const b = <p>Quince</p>;",
        "export const c = /quince\\.example\\.org/;",
        'export const d = <path d="M50 50C60 20 40 20 50 50Z" />;',
        'export const e = "@willowsum/ui and willowsum.theme";',
      ].join("\n"),
    );
    expect(handwritten(dir).map((o) => [o.line, o.what])).toEqual([
      [3, "the product name"],
      [4, "the product name"],
      [5, "the app address"],
      [6, "a path of the mark"],
    ]);
  });

  it("DS-02@poc FR 4: another name and a four-shape mark with transforms are generated everywhere, then are up to date", async () => {
    const { dir, read } = otherBrand();
    const png = (drawing, size) => Buffer.from(`${size} ${drawing}`);
    await generate(dir, { render: png });
    expect(read("packages/i18n/src/brand.generated.ts")).toContain('BRAND_NAME = "Quince"');
    const mark = read("packages/ui/src/brand/mark.generated.ts");
    expect(mark).toContain("0 0 100 100");
    expect(mark).toContain("rotate(270 50 50)");
    const colours = read("packages/ui/src/tokens/mark.generated.ts");
    for (const colour of [...LIGHT, ...DARK]) expect(colours).toContain(colour);
    const favicon = read("apps/web/public/favicon.svg");
    expect(favicon).toContain('class="m4"');
    expect(favicon).not.toMatch(/metadata|c2pa/);
    expect(read("apps/web/index.html")).toContain("<title>Quince</title>");
    expect(await generate(dir, { check: true, render })).toEqual([]);

    // A file edited by hand is stale.
    writeFileSync(path.join(dir, "apps/web/public/favicon.svg"), `${favicon}<!-- edited -->`);
    expect(await generate(dir, { check: true, render })).toEqual(["apps/web/public/favicon.svg"]);
  });

  it("DS-02@poc FR 4: the one command also rebuilds tokens.css and tokens.json, and the check covers them", async () => {
    const { dir, write, read } = otherBrand();
    for (const file of [
      "packages/ui/package.json",
      "packages/ui/src/tokens",
      "packages/ui/scripts",
      "tools/tokens-json",
    ])
      cpSync(path.join(root, file), path.join(dir, file), { recursive: true });
    const derived = DERIVED_STEPS.map((s) => s.path);
    for (const file of derived) write(file, "old");
    // Made-up descriptions: a web test reads nothing of the canvas (tools/pr-rules/test/ci-paths.test.mjs).
    write(path.join(path.dirname(derived[1]), "tokens.notes.json"), "{}");
    const png = (drawing, size) => Buffer.from(`${size} ${drawing}`);
    expect(await run(dir, { render: png })).toEqual(expect.arrayContaining(derived));
    for (const file of derived)
      for (const colour of [...LIGHT, ...DARK]) expect(read(file).toUpperCase(), file).toContain(colour);
    expect(await run(dir, { check: true, render })).toEqual([]);
    for (const file of derived) write(file, "old");
    expect(await run(dir, { check: true, render })).toEqual(derived);
  }, 30_000);

  it("DS-02@poc FR 3: a long malformed transform is refused quickly", () => {
    const long = four(LIGHT).replace("rotate(0 50 50)", `${"rotate(1)  ".repeat(5000)}x`);
    const started = performance.now();
    expect(() => parseMark(long)).toThrow(/transform/);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it("DS-02@poc FR 3: editor metadata is dropped; scripts and other shapes in the dark file are refused", async () => {
    expect(stripMetadata(four(LIGHT))).not.toMatch(/metadata|c2pa/);
    expect(parseMark(four(LIGHT)).shapes).toHaveLength(4);
    const script = four(LIGHT).replace("<g>", "<script>alert(1)</script><g>");
    expect(() => parseMark(script)).toThrow(/not allowed/);
    const handler = four(LIGHT).replace("<g>", '<g onload="x()">');
    expect(() => parseMark(handler)).toThrow(/not allowed/);
    const { dir, write } = otherBrand();
    write("brand/mark-dark.svg", four(DARK).replace("rotate(90 ", "rotate(91 "));
    await expect(generate(dir, { check: true, render })).rejects.toThrow(/shapes differ/);
  });
});
