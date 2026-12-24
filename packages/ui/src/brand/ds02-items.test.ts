// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CATALOGUES } from "@willowsum/i18n";
import { brandColors, colors, layout, space } from "../tokens/index.ts";

const { uk, en } = CATALOGUES;

/**
 * DS-02@poc items 1, 3, 5, 6, 8, 10, 11, 13 and criteria 1, 2, 6, checked on the brand files and the
 * stylesheets (the tab title of item 12 and criterion 7 live in `apps/web`; the slogan of item 2 has no
 * text in the interface yet; the domain of item 14 is outside the interface). The colours are checked by
 * role — the named brand colours and the theme tokens, whose values are pinned in tokens/tokens.test.ts
 * (DS-06@poc FR 6 and the DS-06 table; release ds, row B1).
 */
const { navy, blue, amber, steel, sand } = brandColors;
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const tokens = read("../styles/tokens.css");
const components = read("../styles/components.css").replace(/\/\*[\s\S]*?\*\//g, "");
const lightBlock = tokens.slice(
  tokens.indexOf('[data-theme="light"]'),
  tokens.indexOf('[data-theme="dark"]'),
);
const varOf = (block: string, name: string) => new RegExp(`--ws-${name}:\\s*([^;]+);`).exec(block)?.[1];
const lightMark = read("./assets/mark-light.svg");
const appIcon = read("./assets/app-icon.svg");
const mark = read("./Mark.tsx");
const fills = (svg: string) => [...svg.matchAll(/fill="(#[0-9A-Fa-f]{6})"/g)].map((m) => m[1]);
const pathsOf = (svg: string) => [...svg.matchAll(/<path[^>]*\sd="([^"]+)"/g)].map((m) => m[1]!);

/** Every point the path reaches, with arc radii; enough for the quarter-circle leaves (absolute H/V/M/A only). */
function geometry(d: string) {
  const xs: number[] = [];
  const ys: number[] = [];
  const radii: number[] = [];
  let x = 0;
  let y = 0;
  for (const m of d.matchAll(/([MHVAZ])\s*([^MHVAZ]*)/g)) {
    const n = (m[2] ?? "")
      .trim()
      .split(/[\s,]+/)
      .filter(Boolean)
      .map(Number);
    if (m[1] === "M") [x, y] = [n[0]!, n[1]!];
    if (m[1] === "H") x = n[0]!;
    if (m[1] === "V") y = n[0]!;
    if (m[1] === "A") {
      radii.push(n[0]!);
      [x, y] = [n[5]!, n[6]!];
    }
    xs.push(x);
    ys.push(y);
  }
  return {
    minX: Math.min(...xs),
    maxX: Math.max(...xs),
    minY: Math.min(...ys),
    maxY: Math.max(...ys),
    radii,
  };
}

describe("DS-02@poc the brand: name, mark and logo", () => {
  it("DS-02@poc FR 1: the name is «Willowsum» — one word, capital W, not translated or transliterated in any interface language", () => {
    expect(uk["brand.name"]).toBe("Willowsum");
    expect(en["brand.name"]).toBe("Willowsum");
    expect(uk["brand.name"]).toMatch(/^W[a-z]+$/);
  });

  it("DS-02@poc FR 3: the mark is three nested quarter-circle leaves with radii 24, 16 and 8 on the 8-unit grid, sharing the lower-left corner, in a 64 × 64 canvas with the mark 48 × 48 and a margin of 8", () => {
    expect(lightMark).toContain('viewBox="0 0 64 64"');
    const leaves = pathsOf(lightMark).map(geometry);
    expect(leaves.map((l) => l.radii)).toEqual([
      [24, 24],
      [16, 16],
      [8, 8],
    ]);
    // Small amber leaf in the centre, then the blue one, then the navy one: each next leaf grows from the corner.
    const [large, middle, small] = leaves as [
      (typeof leaves)[number],
      (typeof leaves)[number],
      (typeof leaves)[number],
    ];
    for (const leaf of leaves) {
      expect([leaf.minX, leaf.maxY]).toEqual([8, 56]);
      for (const v of [leaf.minX, leaf.maxX, leaf.minY, leaf.maxY]) expect(v % 8).toBe(0);
    }
    expect([large.maxX - large.minX, large.maxY - large.minY]).toEqual([48, 48]);
    expect(large.maxX).toBe(56);
    expect(large.minY).toBe(8);
    expect(middle.maxX - middle.minX).toBe(32);
    expect(small.maxX - small.minX).toBe(16);
    expect(small.maxX - small.minX).toBe((large.maxX - large.minX) / 3);
  });

  it("DS-02@poc FR 5: the light-theme mark file has the accessible name «Willowsum» and navy #0B2545, blue #1D4E89 and amber #E3A33B leaves, large to small", () => {
    expect(lightMark).toContain('aria-label="Willowsum"');
    expect(lightMark).toContain('role="img"');
    expect(fills(lightMark)).toEqual([navy, blue, amber]);
  });

  it("DS-02@poc FR 5: the app icon is a 64 × 64 square with corner radius 14 (22 %), navy #0B2545 ground and the mark in #EBDFC6, #9DB2C8 and #E3A33B at 64 % in the centre", () => {
    expect(appIcon).toContain('viewBox="0 0 64 64"');
    expect(appIcon).toContain(`<rect width="64" height="64" rx="14" fill="${navy}"/>`);
    expect(14 / 64).toBeCloseTo(0.22, 2);
    expect(fills(appIcon)).toEqual([navy, sand, steel, amber]);
    const [, tx, ty, scale] = /translate\(([\d.]+) ([\d.]+)\) scale\(([\d.]+)\)/
      .exec(appIcon)!
      .map(Number) as number[];
    expect(scale).toBe(0.64);
    // The 64-unit mark canvas scaled to 64 % sits in the middle of the square: (64 − 64 · 0.64) / 2 = 11.52.
    expect(tx).toBeCloseTo((64 - 64 * 0.64) / 2, 1);
    expect(ty).toBeCloseTo(tx!, 5);
  });

  it("DS-02@poc FR 6: the horizontal logo has the mark first and the name beside it; the mark stands alone as well", () => {
    const wordmark = /export function Wordmark[\s\S]*$/.exec(mark)![0];
    expect(wordmark.indexOf("<WillowsumMark")).toBeGreaterThan(-1);
    expect(wordmark.indexOf("<WillowsumMark")).toBeLessThan(wordmark.indexOf("ws-wordmark-name"));
    expect(components).toMatch(/\.ws-wordmark\s*\{[^}]*display:\s*inline-flex;/);
    expect(mark).toMatch(/export function WillowsumMark/);
  });

  it("DS-02@ds FR 8: the header shows the 26 px mark and the name in 20 px; a third of the mark stays clear around the logo (the gap of 10 px)", () => {
    const shell = read("../styles/shell.css");
    expect(
      /\.ws-header-brand \.ws-wordmark-name\s*\{[^}]*font-size: var\(--ws-shell-name\);/.test(shell),
    ).toBe(true);
    expect(tokens).toContain(`--ws-shell-name: ${layout["shell-name"]}px;`);
    expect(tokens).toContain(`--ws-shell-mark: ${layout["shell-mark"]}px;`);
    expect(read("../shell/AppShell.tsx")).toContain(`const MARK_SIZE = ${layout["shell-mark"]};`);
    expect(shell).toContain("gap: calc(var(--ws-space-2) + var(--ws-space-1) / 2);");
    const gap = space["space-2"] + space["space-1"] / 2;
    expect(gap).toBeGreaterThanOrEqual(layout["shell-mark"] / 3);
    // The header leaves more than that above, below and beside the logo.
    const around = Math.min(
      (layout["shell-header-height"] - layout["shell-mark"]) / 2,
      layout["shell-inset"],
    );
    expect(around).toBeGreaterThanOrEqual(layout["shell-mark"] / 3);
  });

  it("DS-02@poc FR 10: the mark and the name are never stretched, recoloured, rotated, shadowed or outlined by the stylesheets", () => {
    const rules = [...components.matchAll(/(\.ws-(?:mark|wordmark)[\w-]*)[^{,]*\{([^}]*)\}/g)];
    expect(rules.length).toBeGreaterThanOrEqual(5);
    for (const [, name, body] of rules) {
      expect(body, `${name}`).not.toMatch(
        /transform|rotate|filter|box-shadow|text-shadow|stroke|outline|preserveAspectRatio|animation/,
      );
    }
    expect(mark).not.toMatch(/preserveAspectRatio|transform=|stroke=|filter/);
    expect(mark).toContain('viewBox="0 0 64 64"');
    // Square at every size: width and height are one value.
    expect(mark).toMatch(/width=\{Math\.max\(size, 16\)\}\s*height=\{Math\.max\(size, 16\)\}/);
  });

  it("DS-02@poc FR 11: on the light theme the mark leaves take navy, blue and amber from the theme tokens", () => {
    expect(varOf(lightBlock, "mark-large")).toBe("var(--ws-brand)");
    expect(varOf(lightBlock, "mark-middle")).toBe("var(--ws-brand-2)");
    expect(varOf(lightBlock, "mark-small")).toBe("var(--ws-accent)");
    // That the tokens are the named navy, blue and amber is pinned in tokens/ds06-items.test.ts (DS-06@poc FR 6).
    expect(varOf(lightBlock, "brand")).toBe(colors.brand.light);
    expect(varOf(lightBlock, "brand-2")).toBe(colors["brand-2"].light);
    expect(varOf(lightBlock, "accent")).toBe(colors.accent.light);
  });

  it("DS-02@poc FR 13: amber appears in the interface only as the small leaf of the mark and as goal icons — never as a bar, text, number or button", () => {
    const sheets = ["components.css", "shell.css", "base.css"].map((f) => read(`../styles/${f}`));
    const used = sheets.flatMap((css) => [...css.matchAll(/([^{}]+)\{([^}]*var\(--ws-accent\)[^}]*)\}/g)]);
    for (const [, selector, body] of used) {
      expect(selector, `${selector!.trim()} uses amber`).toMatch(/goal|mark/i);
      expect(body).not.toMatch(/^\s*(?:color|width|height)\s*:\s*var\(--ws-accent\)/m);
    }
  });

  it("DS-02@poc AC1: with the light theme the sidebar and sign-in mark has leaves #0B2545, #1D4E89 and #E3A33B", () => {
    expect(components).toMatch(/\.ws-mark-large\s*\{\s*fill: var\(--ws-mark-large\);/);
    expect(components).toMatch(/\.ws-mark-middle\s*\{\s*fill: var\(--ws-mark-middle\);/);
    expect(components).toMatch(/\.ws-mark-small\s*\{\s*fill: var\(--ws-mark-small\);/);
    // Leaf → theme token; the token values (#0B2545, #1D4E89, #E3A33B) are pinned in tokens/ds06-items.test.ts.
    expect([
      varOf(lightBlock, "mark-large"),
      varOf(lightBlock, "mark-middle"),
      varOf(lightBlock, "mark-small"),
    ]).toEqual(["var(--ws-brand)", "var(--ws-brand-2)", "var(--ws-accent)"]);
  });

  it("DS-02@accounts AC1: the mark in the application header is the same themed mark, so it takes the light leaves", () => {
    const shell = read("../shell/AppShell.tsx");
    expect(shell).toMatch(/className="ws-header"[\s\S]*?<WillowsumMark/);
    // No colours of its own in the shell: the leaves stay the ones pinned above.
    expect(read("../styles/shell.css")).not.toMatch(/ws-mark-(?:large|middle|small)/);
  });

  it("DS-02@poc AC2: the space around the mark and the logo is at least a third of the mark width (the small leaf, 16 of 48 units)", () => {
    const [, , small] = pathsOf(lightMark).map(geometry);
    const largeWidth = 56 - 8;
    expect((small!.maxX - small!.minX) * 3).toBe(largeWidth);
    // Inside the file the mark keeps a margin of 8 of 64 units on every side — the canvas never touches the leaves.
    const large = geometry(pathsOf(lightMark)[0]!);
    expect([large.minX, 64 - large.maxX, large.minY, 64 - large.maxY]).toEqual([8, 8, 8, 8]);
  });

  it("DS-02@poc AC6: a screen reader reaching the mark hears «Willowsum»", () => {
    expect(uk["brand.markLabel"]).toBe("Willowsum");
    expect(en["brand.markLabel"]).toBe("Willowsum");
    expect(mark).toContain('role: "img", "aria-label": t("brand.markLabel")');
  });
});
