// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { BRAND_NAME, CATALOGUES } from "@willowsum/i18n";
import { layout, space } from "../tokens/index.ts";
import { MARK_COLORS } from "../tokens/mark.generated.ts";
import { MARK } from "./mark.generated.ts";

const { uk, en } = CATALOGUES;

/**
 * DS-02@poc items 1, 3, 5, 6, 8, 10, 11, 13 and criteria 1, 2, 6, checked on the brand files and the
 * stylesheets (the tab title of item 12 and criterion 7 live in `apps/web`; the slogan of item 2 has no
 * text in the interface yet; the domain of item 14 is outside the interface; item 4, the one source, is in
 * `apps/web/src/brand-tool.test.mjs`). The name, the shapes and the colours are compared with the brand
 * source in `brand/`, never with values written here.
 */
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const tokens = read("../styles/tokens.css");
const components = read("../styles/components.css").replace(/\/\*[\s\S]*?\*\//g, "");
const lightBlock = tokens.slice(
  tokens.indexOf('[data-theme="light"]'),
  tokens.indexOf('[data-theme="dark"]'),
);
const varOf = (block: string, name: string) => new RegExp(`--ws-${name}:\\s*([^;]+);`).exec(block)?.[1];
const lightSource = read("../../../../brand/mark-light.svg");
const darkSource = read("../../../../brand/mark-dark.svg");
const { icon } = JSON.parse(read("../../../../brand/brand.json")) as {
  icon: { background: string; radius: number; markScale: number };
};
const lightMark = read("./assets/mark-light.svg");
const appIcon = read("./assets/app-icon.svg");
const mark = read("./Mark.tsx");
const fills = (svg: string) => [...svg.matchAll(/fill="(#[0-9A-Fa-f]{6})"/g)].map((m) => m[1]);
const pathsOf = (svg: string) => [...svg.matchAll(/<path[^>]*\sd="([^"]+)"/g)].map((m) => m[1]!);

describe("DS-02@poc the brand: name, mark and logo", () => {
  it("DS-02@poc FR 1: the name is one word of the brand source, capital first, not translated or transliterated in any interface language", () => {
    expect(uk["brand.name"]).toBe(BRAND_NAME);
    expect(en["brand.name"]).toBe(BRAND_NAME);
    expect(BRAND_NAME).toMatch(/^[A-Z][a-z]+$/);
  });

  it("DS-02@poc FR 3: the light and dark mark files hold the same shapes on a square canvas, and the application draws those", () => {
    expect(pathsOf(lightSource)).toEqual(MARK.shapes.map((s) => s.d));
    expect(pathsOf(darkSource)).toEqual(pathsOf(lightSource));
    const [, , width, height] = MARK.viewBox.split(" ").map(Number);
    expect(width).toBe(height);
  });

  it("DS-02@poc FR 5: the light-theme mark file has the product name as its accessible name and the shapes and colours of the source", () => {
    expect(lightMark).toContain(`aria-label="${BRAND_NAME}"`);
    expect(lightMark).toContain('role="img"');
    expect(pathsOf(lightMark)).toEqual(pathsOf(lightSource));
    expect(fills(lightMark)).toEqual(fills(lightSource));
    expect(MARK_COLORS.light).toEqual(fills(lightSource));
    expect(MARK_COLORS.dark).toEqual(fills(darkSource));
  });

  it("DS-02@poc FR 5: the app icon is a 64 × 64 square with the corner radius and ground of the source and the dark mark at its scale in the centre", () => {
    expect(appIcon).toContain('viewBox="0 0 64 64"');
    expect(appIcon).toContain(`<rect width="64" height="64" rx="${icon.radius}" fill="${icon.background}"/>`);
    expect(fills(appIcon)).toEqual([icon.background, ...fills(darkSource)]);
    const [, tx, ty, scale] = /translate\(([-\d.]+) ([-\d.]+)\) scale\(([\d.]+)\)/
      .exec(appIcon)!
      .map(Number) as number[];
    const [x, y, size] = MARK.viewBox.split(" ").map(Number) as [number, number, number];
    expect(scale! * size).toBeCloseTo(64 * icon.markScale, 1);
    // The scaled canvas sits in the middle of the square.
    expect(tx! + scale! * (x + size / 2)).toBeCloseTo(32, 0);
    expect(ty! + scale! * (y + size / 2)).toBeCloseTo(32, 0);
  });

  it("DS-02@poc FR 6: the horizontal logo has the mark first and the name beside it; the mark stands alone as well", () => {
    const wordmark = /export function Wordmark[\s\S]*$/.exec(mark)![0];
    expect(wordmark.indexOf("<BrandMark")).toBeGreaterThan(-1);
    expect(wordmark.indexOf("<BrandMark")).toBeLessThan(wordmark.indexOf("ws-wordmark-name"));
    expect(components).toMatch(/\.ws-wordmark\s*\{[^}]*display:\s*inline-flex;/);
    expect(mark).toMatch(/export function BrandMark/);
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
    const rules = [...(components + tokens).matchAll(/(\.ws-(?:mark|wordmark)[\w-]*)[^{,]*\{([^}]*)\}/g)];
    expect(rules.length).toBeGreaterThanOrEqual(5);
    for (const [, name, body] of rules) {
      expect(body, `${name}`).not.toMatch(
        /transform|rotate|filter|box-shadow|text-shadow|stroke|outline|preserveAspectRatio|animation/,
      );
    }
    // The only transforms are the ones of the source shapes.
    expect(mark).not.toMatch(/preserveAspectRatio|transform="|stroke=|filter/);
    expect(mark).toContain("viewBox={MARK.viewBox}");
    // Square at every size: width and height are one value.
    expect(mark).toMatch(/width=\{Math\.max\(size, 16\)\}\s*height=\{Math\.max\(size, 16\)\}/);
  });

  it("DS-02@poc FR 11: on the light theme the mark takes the colours of the light file", () => {
    expect(MARK_COLORS.light.map((_, i) => varOf(lightBlock, `mark-${i + 1}`))).toEqual(fills(lightSource));
  });

  it("DS-02@poc FR 13: amber appears in the interface only as the small leaf of the mark and as goal icons — never as a bar, text, number or button", () => {
    const sheets = ["components.css", "shell.css", "base.css"].map((f) => read(`../styles/${f}`));
    const used = sheets.flatMap((css) => [...css.matchAll(/([^{}]+)\{([^}]*var\(--ws-accent\)[^}]*)\}/g)]);
    for (const [, selector, body] of used) {
      expect(selector, `${selector!.trim()} uses amber`).toMatch(/goal|mark/i);
      expect(body).not.toMatch(/^\s*(?:color|width|height)\s*:\s*var\(--ws-accent\)/m);
    }
  });

  it("DS-02@poc AC1: with the light theme the sidebar and sign-in mark has the colours of the light file", () => {
    for (const [i, colour] of fills(lightSource).entries()) {
      expect(tokens).toMatch(new RegExp(`\\.ws-mark-${i + 1}\\s*\\{\\s*fill: var\\(--ws-mark-${i + 1}\\);`));
      expect(varOf(lightBlock, `mark-${i + 1}`)).toBe(colour);
    }
    expect(mark).toContain("className={`ws-mark-${i + 1}`}");
  });

  it("DS-02@accounts AC1: the mark in the application header is the same themed mark, so it takes the light colours", () => {
    const shell = read("../shell/AppShell.tsx");
    expect(shell).toMatch(/className="ws-header"[\s\S]*?<BrandMark/);
    // No colours of its own in the shell: the shapes stay the ones pinned above.
    expect(read("../styles/shell.css")).not.toMatch(/ws-mark-\d/);
  });

  it("DS-02@poc AC2: the space around the mark and the logo in the header is at least a third of the mark width", () => {
    const third = layout["shell-mark"] / 3;
    expect(space["space-2"] + space["space-1"] / 2).toBeGreaterThanOrEqual(third);
    expect(
      Math.min((layout["shell-header-height"] - layout["shell-mark"]) / 2, layout["shell-inset"]),
    ).toBeGreaterThanOrEqual(third);
  });

  it("DS-02@poc AC6: a screen reader reaching the mark hears the product name", () => {
    expect(uk["brand.markLabel"]).toBe(BRAND_NAME);
    expect(en["brand.markLabel"]).toBe(BRAND_NAME);
    expect(mark).toContain('role: "img", "aria-label": t("brand.markLabel")');
  });
});
