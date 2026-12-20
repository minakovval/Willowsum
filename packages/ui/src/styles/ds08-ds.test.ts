// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { cssDeclarations, designTokens, ONEST_STACK } from "../tokens/index.ts";

/**
 * DS-08@ds — typography of design v2 (release ds, row C1 part 2): Onest for all interface text, the wordmark in Inter
 * Tight, `label` 12/16 and `amount-s` 400. Checked on the version source (`design.ts`), the generated `tokens.css`
 * (the `[data-design="v2"]` rule over the root values) and the font package itself. The scale is copied from the
 * DS-08@ds table, row for row (a test must not read docs/). The computed font of every element of every route in a
 * browser: apps/web/e2e/ds08-onest.spec.ts.
 */
const here = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
const read = (name: string) => readFileSync(here(`./${name}`), "utf8");
const tokensCss = cssDeclarations(read("tokens.css"));
const fontsCss = read("fonts.css");
const components = cssDeclarations(read("components.css"));
const base = cssDeclarations(read("base.css"));
const onest = (file: string) => here(`../../node_modules/@fontsource/onest/${file}`);

const rule = (all: ReturnType<typeof cssDeclarations>, selector: string) =>
  Object.fromEntries(
    all.filter((d) => d.selector === selector && d.atRules.length === 0).map((d) => [d.property, d.value]),
  );
/** A custom property as an element in design v2 gets it: the v2 rule over the root rule. */
const v2 = (name: string): string | undefined =>
  rule(tokensCss, '[data-design="v2"]')[`--ws-${name}`] ?? rule(tokensCss, ":root")[`--ws-${name}`];
const v2Family = (style: string) => {
  const family = /^var\(--ws-(font-[\w-]+)\)$/.exec(v2(`text-${style}-family`) ?? "")?.[1];
  return family ? v2(family) : undefined;
};

const ONEST = '"Onest", system-ui, sans-serif';
const WORDMARK = '"Inter Tight", system-ui, sans-serif';
/** DS-08@ds item 3: name, size, line, weight, tracking (em). Every style is Onest. */
const SCALE: readonly (readonly [string, number, number, number, string])[] = [
  ["display-xl", 56, 60, 600, "-0.03em"],
  ["display-l", 40, 44, 600, "-0.025em"],
  ["heading-1", 28, 34, 600, "-0.02em"],
  ["heading-2", 22, 28, 600, "-0.015em"],
  ["heading-3", 18, 24, 600, "-0.01em"],
  ["body", 16, 24, 400, "0em"],
  ["body-sm", 14, 20, 400, "0em"],
  ["label", 12, 16, 500, "0.08em"],
  ["action", 15, 20, 500, "0em"],
  ["amount-xl", 32, 40, 600, "-0.02em"],
  ["amount-l", 24, 30, 600, "-0.01em"],
  ["amount-m", 18, 24, 600, "-0.01em"],
  ["amount-s", 14, 20, 400, "0em"],
];
const rem = (px: number) => `${+(px / 16).toFixed(4)}rem`;

/** The OpenType feature tags of a WOFF 1.0 font's GSUB table (tables are zlib-compressed one by one). */
function gsubFeatures(file: string): string[] {
  const woff = readFileSync(file);
  expect(woff.toString("latin1", 0, 4)).toBe("wOFF");
  const tables = woff.readUInt16BE(12);
  for (let i = 0; i < tables; i++) {
    const entry = 44 + i * 20;
    if (woff.toString("latin1", entry, entry + 4) !== "GSUB") continue;
    const offset = woff.readUInt32BE(entry + 4);
    const length = woff.readUInt32BE(entry + 8);
    const raw = woff.subarray(offset, offset + length);
    const gsub = length < woff.readUInt32BE(entry + 12) ? inflateSync(raw) : raw;
    const list = gsub.readUInt16BE(6);
    const count = gsub.readUInt16BE(list);
    return Array.from({ length: count }, (_, k) =>
      gsub.toString("latin1", list + 2 + k * 6, list + 6 + k * 6),
    );
  }
  return [];
}

describe("DS-08@ds typography of design v2", () => {
  it("DS-08@ds FR 1: Onest (400, 500, 600) for every style, headings and large numbers 600 with tracking −1 % to −3 %; the wordmark stays Inter Tight 600; no other font", () => {
    const tokens = designTokens("v2");
    expect(tokens.fontFamilies).toEqual({ display: ONEST, sans: ONEST, wordmark: WORDMARK });
    for (const [name, style] of Object.entries(tokens.typeStyles)) {
      expect(v2Family(name), name).toBe(ONEST);
      expect([400, 500, 600], name).toContain(style.weight);
    }
    for (const name of [
      "display-xl",
      "display-l",
      "heading-1",
      "heading-2",
      "heading-3",
      "amount-xl",
      "amount-l",
      "amount-m",
    ]) {
      expect(v2(`text-${name}-weight`), name).toBe("600");
      const pct = parseFloat(v2(`text-${name}-tracking`)!) * 100;
      expect(pct, name).toBeGreaterThanOrEqual(-3);
      expect(pct, name).toBeLessThanOrEqual(-1);
    }
    // The wordmark has its own font token, which no version changes.
    expect(v2("font-wordmark")).toBe(WORDMARK);
    expect(rule(components, ".ws-wordmark-name")).toMatchObject({
      "font-family": "var(--ws-font-wordmark)",
      "font-weight": "600",
    });
    // The faces the app loads: Inter and Inter Tight for v1, Onest 400/500/600 for v2, nothing else.
    expect([...fontsCss.matchAll(/@import "([^"]+)";/g)].map((m) => m[1])).toEqual([
      "@fontsource/inter/400.css",
      "@fontsource/inter/500.css",
      "@fontsource/inter/600.css",
      "@fontsource/inter-tight/600.css",
      "@fontsource/onest/400.css",
      "@fontsource/onest/500.css",
      "@fontsource/onest/600.css",
    ]);
  });

  it("DS-08@ds FR 2: the stack is «Onest, system-ui, sans-serif» for interface text and «Inter Tight, system-ui, sans-serif» for the wordmark, from the product's own server", () => {
    expect(ONEST_STACK).toBe(ONEST);
    expect(v2("font-display")).toBe(ONEST);
    expect(v2("font-sans")).toBe(ONEST);
    expect(v2("font-wordmark")).toBe(WORDMARK);
    expect(fontsCss).not.toMatch(/https?:\/\//);
    for (const weight of [400, 500, 600]) {
      const css = readFileSync(onest(`${weight}.css`), "utf8");
      const urls = [...css.matchAll(/url\(([^)]+)\)/g)].map((m) => m[1]!);
      expect(urls.length).toBeGreaterThan(0);
      for (const url of urls) expect(url, url).toMatch(/^\.\/files\/onest-[\w-]+\.woff2?$/);
    }
  });

  it("DS-08@ds FR 3: every style of the scale has Onest and its size / line height, weight and tracking in v2", () => {
    const tokens = designTokens("v2");
    for (const [name, size, line, weight, tracking] of SCALE) {
      expect(tokens.typeStyles[name], name).toMatchObject({ size, lineHeight: line, weight });
      expect(`${tokens.typeStyles[name]!.tracking}em`, name).toBe(tracking);
      expect(v2Family(name), name).toBe(ONEST);
      expect(v2(`text-${name}-size`), name).toBe(rem(size));
      expect(v2(`text-${name}-line`), name).toBe(rem(line));
      expect(v2(`text-${name}-weight`), name).toBe(String(weight));
      expect(v2(`text-${name}-tracking`), name).toBe(tracking);
    }
    // v1 keeps its own values (DS-08@poc): `label` 13 px, `amount-s` 600.
    expect(designTokens("v1").typeStyles["label"]).toMatchObject({ size: 13 });
    expect(designTokens("v1").typeStyles["amount-s"]).toMatchObject({ weight: 600 });
    expect(rule(tokensCss, '[data-design="v1"]')).toMatchObject({
      "--ws-text-label-size": rem(13),
      "--ws-text-amount-s-weight": "600",
    });
  });

  it("DS-08@ds FR 5: the Onest faces that draw digits have tabular figures (OpenType `tnum`), and every amount style turns them on", () => {
    for (const weight of [400, 500, 600]) {
      // The digits 0–9 come only from the Latin subset: no other face's unicode-range covers U+0030–U+0039.
      const faces = readFileSync(onest(`${weight}.css`), "utf8").match(/@font-face \{[^}]*\}/g) ?? [];
      const withDigits = faces
        .filter((face) =>
          (/unicode-range: ([^;]+);/.exec(face)?.[1] ?? "").split(",").some((range) => {
            const [from, to = from] = range
              .trim()
              .replace(/^U\+/, "")
              .split("-")
              .map((h) => parseInt(h, 16));
            return from! <= 0x30 && to! >= 0x39;
          }),
        )
        .map((face) => /files\/(onest-[\w-]+)\.woff2/.exec(face)?.[1]);
      expect(withDigits).toEqual([`onest-latin-${weight}-normal`]);
      expect(gsubFeatures(onest(`files/onest-latin-${weight}-normal.woff`)), String(weight)).toContain(
        "tnum",
      );
    }
    for (const name of ["amount-xl", "amount-l", "amount-m", "amount-s"])
      expect(rule(tokensCss, `.ws-text-${name}`)["font-variant-numeric"], name).toBe("tabular-nums");
    expect(rule(components, ".ws-amount")["font-variant-numeric"]).toBe("tabular-nums");
  });

  it("DS-08@ds AC1: in v2 the page heading is Onest 600 with tracking −0.02 em", () => {
    expect(rule(base, "h1")).toMatchObject({
      "font-family": "var(--ws-text-heading-1-family)",
      "font-weight": "var(--ws-text-heading-1-weight)",
      "letter-spacing": "var(--ws-text-heading-1-tracking)",
    });
    expect(v2Family("heading-1")).toBe(ONEST);
    expect(v2("text-heading-1-weight")).toBe("600");
    expect(v2("text-heading-1-tracking")).toBe("-0.02em");
  });

  it("DS-08@ds AC4: a field label is `label` 12/16 px, weight 500, in sentence case; capitals only for table column headings and group labels", () => {
    expect(v2("text-label-size")).toBe(rem(12));
    expect(v2("text-label-line")).toBe(rem(16));
    expect(v2("text-label-weight")).toBe("500");
    expect(rule(components, ".ws-field-label")).toMatchObject({
      "font-size": "var(--ws-text-label-size)",
      "line-height": "var(--ws-text-label-line)",
      "font-weight": "500",
      "text-transform": "none",
    });
    expect(rule(components, ".ws-select-label")).toMatchObject({
      "font-size": "var(--ws-text-label-size)",
      "font-weight": "var(--ws-text-label-weight)",
      "text-transform": "none",
    });
    expect(rule(components, ".ws-table th")).toMatchObject({
      "font-size": "var(--ws-text-label-size)",
      "text-transform": "uppercase",
    });
    expect(rule(base, ".ws-label")["text-transform"]).toBe("uppercase");
  });

  it("DS-08@ds AC6: if Onest does not load, the text shows at once in the system font of the stack (font-display: swap)", () => {
    expect(ONEST_STACK.split(", ").slice(1)).toEqual(["system-ui", "sans-serif"]);
    for (const weight of [400, 500, 600]) {
      const faces = readFileSync(onest(`${weight}.css`), "utf8").match(/@font-face \{[^}]*\}/g) ?? [];
      expect(faces.length).toBeGreaterThan(0);
      for (const face of faces) {
        expect(face).toContain("font-family: 'Onest';");
        expect(face).toContain("font-display: swap;");
      }
    }
  });
});
