// @vitest-environment node
// The brand tool (tools/brand): one source in brand/, everything else generated from it.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { EXCEPTIONS } from "../../../tools/brand/lib/exceptions.mjs";
import { generate } from "../../../tools/brand/lib/generate.mjs";
import { handwritten } from "../../../tools/brand/lib/handwritten.mjs";
import { DERIVED_STEPS, run } from "../../../tools/brand/lib/run.mjs";
import { loadSource } from "../../../tools/brand/lib/source.mjs";
import { iconSvg, TEXT_TARGETS } from "../../../tools/brand/lib/targets.mjs";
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

/** The app address the copied files hold today. */
const HOST = JSON.parse(readFileSync(path.join(root, "brand/brand.json"), "utf8")).appHost;

/** The server files of which one place (two in the page) is written by the tool; the rest is theirs. */
const SERVER_FILES = [
  "infra/edge/env/production.tfvars",
  "infra/server/Caddyfile",
  "infra/server/deploy",
  "infra/server/setup.sh",
  "infra/server/placeholder/index.html",
  "infra/start-owner/outputs.tf",
];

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
  for (const file of ["apps/web/index.html", ...SERVER_FILES])
    cpSync(path.join(root, file), path.join(dir, file), { recursive: true });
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
    const found = new Set(handwritten(root, { exceptions: {} }).map((o) => o.file));
    expect(Object.keys(EXCEPTIONS).filter((f) => !found.has(f))).toEqual([]);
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
    // The tab icon is the rounded app icon (DS-02 FR 12): the ground and the four shapes in the dark colours.
    expect(favicon).toBe(read("packages/ui/src/brand/assets/app-icon.svg"));
    expect(favicon).toContain('rx="');
    for (const colour of DARK) expect(favicon).toContain(colour);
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

  it("DS-02@poc FR 4: the server files get the app address and the name, nothing else changes, modes stay", async () => {
    const { dir, read } = otherBrand();
    const mode = (file) => statSync(path.join(dir, file)).mode;
    const modes = SERVER_FILES.map(mode);
    const png = (drawing, size) => Buffer.from(`${size} ${drawing}`);
    await generate(dir, { render: png });
    const { appHost, name } = JSON.parse(readFileSync(path.join(root, "brand/brand.json"), "utf8"));
    for (const file of SERVER_FILES) {
      const before = readFileSync(path.join(root, file), "utf8");
      const expected = file.endsWith(".html")
        ? before.replaceAll(`>${name}<`, ">Quince<")
        : before.replace(appHost, "quince.example.org");
      expect(expected, file).not.toBe(before);
      expect(read(file), file).toBe(expected);
    }
    expect(SERVER_FILES.map(mode)).toEqual(modes);
    expect(read("packages/domain-kernel/src/brand.generated.ts")).toContain('BRAND_NAME = "Quince"');
  });

  it("DS-02@poc FR 4: a server file with no place for the value, or with two, is refused", async () => {
    for (const file of SERVER_FILES) {
      const { dir, write, read } = otherBrand();
      const text = read(file);
      // The copy still holds the values of this repository: the first line with the address, or the title.
      const place = text.split("\n").find((line) => line.includes(HOST) || line.includes("<title>"));
      for (const broken of [text.replace(place, ""), text.replace(place, `${place}\n${place}`)]) {
        write(file, broken);
        await expect(generate(dir, { check: true, render }), file).rejects.toThrow(`${file}: `);
      }
    }
  });

  it("DS-02@poc FR 4: an app address that is not a plain host name is refused", async () => {
    const { dir, write, read } = otherBrand();
    const brand = JSON.parse(read("brand/brand.json"));
    const bad = [
      "localhost",
      "https://a.example",
      "a.example/",
      "a.example:443",
      "*.example",
      "-a.example",
      "a..b",
      "A.example",
    ];
    for (const appHost of [...bad, "a.example b", "a.example;id", "$(id).example", "a.example\n"]) {
      write("brand/brand.json", JSON.stringify({ ...brand, appHost }));
      await expect(generate(dir, { check: true, render }), appHost).rejects.toThrow(/appHost/);
    }
  });

  it("DS-02@poc FR 5: the full-bleed icon takes its own scale; a scale outside 0–1 is refused", async () => {
    const { dir, write, read } = otherBrand();
    const brand = JSON.parse(read("brand/brand.json"));
    const { markScale, fullBleedScale } = brand.icon;
    const source = loadSource(dir);
    for (const [rounded, share] of [
      [true, markScale],
      [false, fullBleedScale],
    ])
      expect(iconSvg(source, { rounded })).toContain(`scale(${Number(((share * 64) / 100).toFixed(4))})`);
    expect(iconSvg(source, { rounded: false })).not.toContain("rx=");
    for (const key of ["markScale", "fullBleedScale"])
      for (const value of [0, 1.1, undefined]) {
        write("brand/brand.json", JSON.stringify({ ...brand, icon: { ...brand.icon, [key]: value } }));
        await expect(generate(dir, { check: true, render }), `${key} ${value}`).rejects.toThrow(key);
      }
  });

  it("DS-02@poc FR 4: a name or sender unsafe for a shell, HTML or a mail header is refused", async () => {
    const { dir, write, read } = otherBrand();
    const brand = JSON.parse(read("brand/brand.json"));
    for (const key of ["name", "senderName"])
      for (const character of [
        '"',
        "'",
        "`",
        "$",
        "<",
        ">",
        "&",
        "(",
        ")",
        ";",
        "|",
        "\u202e",
        "\u200b",
        "\u3164",
        "\n",
        "\r",
        "\t",
        "\u0000",
        "\u007f",
        "\u2028",
      ]) {
        write("brand/brand.json", JSON.stringify({ ...brand, [key]: `Qui${character}nce` }));
        await expect(generate(dir, { check: true, render }), `${key} ${character}`).rejects.toThrow(key);
      }
  });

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
