// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ASSET_CATEGORIES } from "./assets.ts";
import { colors, CONTRAST_MINIMUM, CONTRAST_PAIRS, THEMES, type ColorTokenName } from "./color.ts";
import { contrastRatio } from "./contrast.ts";
import { buildTokensCss } from "./css.ts";
import {
  colorValue,
  DEFAULT_DESIGN,
  DESIGN_ATTRIBUTE,
  DESIGN_QUERY_PARAM,
  designDifferences,
  designOf,
  designOverrides,
  DESIGNS,
  designTokens,
  isDesignName,
  type DesignSource,
} from "./design.ts";
import { shadows } from "./elevation.ts";
import { motion } from "./motion.ts";
import { cssDeclarations } from "./roles.ts";
import { radii } from "./spacing.ts";
import { componentTypeScale, fontFamilies, typeScale } from "./typography.ts";

/**
 * Release ds, row B2 (docs/plans/release-ds.md, wave-15 row 4): «токени за версією дизайну (v1, v2) з одного джерела,
 * перемикач `data-design`, `tokens.css` для обох». The cascade itself is checked in a browser:
 * apps/web/e2e/ds-design-switch.spec.ts.
 */

/** A made-up v2 for the mechanics only: every value is another token's value, so no design value is invented here. */
const SAMPLE: DesignSource = {
  v1: {},
  v2: {
    colors: { brand: colors.accent },
    shadows: { "shadow-raised": shadows["shadow-popover"] },
    radii: { "radius-md": radii["radius-lg"] },
    fontFamilies: { sans: fontFamilies.display },
  },
};

/** Value of `--ws-<name>` in the rule with exactly this selector (and at-rule, if given). */
function valueIn(css: string, selector: string, name: string, atRule?: string): string | undefined {
  return cssDeclarations(css).find(
    (d) =>
      d.selector === selector &&
      d.property === `--ws-${name}` &&
      (atRule ? d.atRules.includes(atRule) : d.atRules.length === 0),
  )?.value;
}

const attr = (d: string) => `[${DESIGN_ATTRIBUTE}="${d}"]`;

describe("B2 criterion «з одного джерела»", () => {
  it("B2: two versions v1 and v2; the default is v2 since the switch of row B2 part 4", () => {
    expect(DESIGNS).toEqual(["v1", "v2"]);
    expect(DEFAULT_DESIGN).toBe("v2");
    expect(DESIGN_ATTRIBUTE).toBe("data-design");
  });

  it("B2: v1 is the token files themselves — colour, shadow, radius and font roles", () => {
    expect(designTokens("v1")).toEqual({
      colors,
      addedColors: {},
      shadows,
      addedShadows: {},
      motion,
      radii,
      addedRadii: {},
      fontFamilies,
      typeStyles: { ...typeScale, ...componentTypeScale },
    });
  });

  it("B2: a version is v1 with its overrides on top; every other token keeps the v1 value", () => {
    const v2 = designTokens("v2", SAMPLE);
    expect(v2.colors.brand.light).toBe(colors.accent.light);
    expect(v2.colors.brand.dark).toBe(colors.accent.dark);
    expect(v2.colors.brand.usage).toBe(colors.brand.usage);
    expect(v2.colors.ink).toBe(colors.ink);
    expect(v2.shadows["shadow-raised"]).toEqual(shadows["shadow-popover"]);
    expect(v2.radii["radius-md"]).toBe(radii["radius-lg"]);
    expect(v2.radii["radius-sm"]).toBe(radii["radius-sm"]);
    expect(v2.fontFamilies.sans).toBe(fontFamilies.display);
    expect(designDifferences(SAMPLE)).toEqual({
      colors: ["brand"],
      addedColors: [],
      shadows: ["shadow-raised"],
      addedShadows: [],
      motion: [],
      radii: ["radius-md"],
      addedRadii: [],
      fontFamilies: ["sans"],
      typeStyles: [],
    });
  });

  it("C1, C3a, C5a: v2 differs from v1 only in the @ds tokens of rows C1, C3a and C5a (dark-panel roles, the toast shadow, two durations) — the disabled field, the asset colours, the danger button fills, three new radii, the Onest font and the text styles of DS-08@ds, the card and popover shadows of DS-09@ds and the table-head colours; the dialog shadow, the wordmark font and every other token keep v1 (values: tokens.test.ts, ds08-ds.test.ts, button/Button.ds.test.ts)", () => {
    expect(designOverrides.v1).toEqual({});
    expect(designDifferences()).toEqual({
      colors: ["disabled-bg", "disabled-ink", "chart-cat-1", "chart-cat-5", "chart-cat-6"],
      addedColors: [
        ...ASSET_CATEGORIES.flatMap((c) => [`asset-${c}`, `asset-${c}-tint`]),
        "danger-hover",
        "danger-pressed",
        "inverse-gain",
        "inverse-loss",
        "inverse-link",
        "skeleton-highlight",
        "table-head-ink",
        "table-head-bg",
      ],
      shadows: ["shadow-raised", "shadow-popover"],
      addedShadows: ["shadow-toast"],
      motion: ["duration-skeleton-delay", "duration-toast"],
      radii: [],
      addedRadii: ["radius-control", "radius-card", "radius-banner"],
      fontFamilies: ["display", "sans"],
      typeStyles: [
        "heading-1",
        "heading-2",
        "heading-3",
        "body",
        "label",
        "action",
        "amount-xl",
        "amount-l",
        "amount-m",
        "amount-s",
        "caption",
        "table-head",
        "page-tab",
        "kpi-value",
        "subline",
      ],
    });
    expect(designTokens("v1").addedColors).toEqual({});
    expect(designTokens("v1").addedRadii).toEqual({});
  });

  it("C1: colorValue reads a base or an added colour of a version; a version without the token has none", () => {
    const v1 = designTokens("v1");
    const v2 = designTokens("v2");
    expect(colorValue(v2, "ink", "dark")).toBe(colors.ink.dark);
    expect(colorValue(v2, "asset-cash", "light")).toBe(v2.addedColors["asset-cash"]!.light);
    expect(colorValue(v1, "asset-cash", "light")).toBeUndefined();
  });

  it("B2 / DS-06@ds FR 4: every contrast pair holds in every version and theme", () => {
    for (const design of DESIGNS) {
      const c = designTokens(design).colors;
      for (const theme of THEMES)
        for (const p of CONTRAST_PAIRS)
          expect(
            contrastRatio(c[p.fg][theme], c[p.bg][theme]),
            `${design} ${theme}: ${p.fg} on ${p.bg}`,
          ).toBeGreaterThanOrEqual(CONTRAST_MINIMUM[p.kind]);
    }
  });
});

describe("B2 criterion «tokens.css для обох»", () => {
  it("B2: with no token differing between versions there is no data-design rule", () => {
    const css = buildTokensCss({ v1: {}, v2: {} });
    expect(cssDeclarations(css).filter((d) => d.selector.includes(DESIGN_ATTRIBUTE))).toEqual([]);
    expect(css).toContain("no token differs between them yet");
  });

  it("C1: the committed tokens.css writes again under data-design exactly the tokens that differ", () => {
    const css = readFileSync(fileURLToPath(new URL("../styles/tokens.css", import.meta.url)), "utf8");
    const diff = designDifferences();
    const names = new Set(
      cssDeclarations(css)
        .filter((d) => d.selector.includes(DESIGN_ATTRIBUTE))
        .map((d) => d.property),
    );
    const styles = Object.keys({ ...typeScale, ...componentTypeScale });
    expect([...names].sort()).toEqual(
      [
        ...[
          ...diff.colors,
          ...diff.addedColors,
          ...diff.addedRadii,
          ...diff.addedShadows,
          ...diff.shadows,
          ...diff.motion,
        ].map((n) => `--ws-${n}`),
        ...diff.fontFamilies.map((f) => `--ws-font-${f}`),
        // Both families changed, so every style's family is written again (a var() is computed where it is declared).
        ...styles.map((n) => `--ws-text-${n}-family`),
        ...diff.typeStyles.flatMap((n) =>
          ["size", "line", "weight", "tracking"].map((p) => `--ws-text-${n}-${p}`),
        ),
      ].sort(),
    );
  });

  it("B2: the default version fills :root; only differing tokens are written again, for every version", () => {
    const css = buildTokensCss(SAMPLE);
    expect(valueIn(css, ":root", "radius-md")).toBe(`${radii["radius-lg"]}px`);
    const designed = cssDeclarations(css).filter((d) => d.selector.includes(DESIGN_ATTRIBUTE));
    const names = new Set(designed.map((d) => d.property));
    expect([...names].sort()).toEqual(
      [
        "--ws-brand",
        "--ws-shadow-raised",
        "--ws-radius-md",
        "--ws-font-sans",
        // A type style follows the font it uses (a var() is computed where it is declared).
        ...Object.entries({ ...typeScale, ...componentTypeScale })
          .filter(([, t]) => t.family === "sans")
          .map(([n]) => `--ws-text-${n}-family`),
      ].sort(),
    );
    for (const d of DESIGNS) expect(designed.some((x) => x.selector.includes(attr(d)))).toBe(true);
  });

  it("B2: :root holds the default version's type metrics and durations too", () => {
    const css = buildTokensCss({
      v1: {},
      v2: { typeStyles: { body: { weight: 500 } }, motion: { "duration-toast": 7000 } },
    });
    expect(valueIn(css, ":root", "text-body-weight")).toBe("500");
    expect(valueIn(css, ":root", "duration-toast")).toBe("7000ms");
    expect(valueIn(css, attr("v1"), "text-body-weight")).toBe("400");
    expect(valueIn(css, attr("v1"), "duration-toast")).toBe(`${motion["duration-toast"]}ms`);
  });

  it("C1: a type style a version changes is written again with all its metrics for every version", () => {
    const css = buildTokensCss({ v1: {}, v2: { typeStyles: { body: { weight: 500 } } } });
    for (const [d, weight] of [
      ["v1", "400"],
      ["v2", "500"],
    ] as const) {
      expect(valueIn(css, attr(d), "text-body-weight")).toBe(weight);
      expect(valueIn(css, attr(d), "text-body-size")).toBe("1rem");
      expect(valueIn(css, attr(d), "text-body-family")).toBeUndefined();
    }
  });

  it("B2: theme-independent tokens of a version are set on the element with the attribute", () => {
    const css = buildTokensCss(SAMPLE);
    expect(valueIn(css, attr("v2"), "radius-md")).toBe(`${radii["radius-lg"]}px`);
    expect(valueIn(css, attr("v1"), "radius-md")).toBe(`${radii["radius-md"]}px`);
    expect(valueIn(css, attr("v2"), "font-sans")).toBe(fontFamilies.display);
    expect(valueIn(css, attr("v2"), "text-body-family")).toBe("var(--ws-font-sans)");
  });
});

describe("B2 criterion «перемикач data-design»", () => {
  const css = buildTokensCss(SAMPLE);
  const brand = (design: "v1" | "v2"): ColorTokenName => (design === "v2" ? "accent" : "brand");

  it.each(DESIGNS)("B2: %s on the root element — chosen light and dark themes and themed subtrees", (d) => {
    const a = attr(d);
    expect(valueIn(css, `:root${a}:not([data-theme="dark"]), :root${a} [data-theme="light"]`, "brand")).toBe(
      colors[brand(d)].light,
    );
    expect(valueIn(css, `:root${a}[data-theme="dark"], :root${a} [data-theme="dark"]`, "brand")).toBe(
      colors[brand(d)].dark,
    );
  });

  it.each(DESIGNS)(
    "B2 / DS-11@ds FR 2: %s on the root element with «Як у системі» follows the system dark scheme",
    (d) => {
      const a = attr(d);
      expect(
        valueIn(css, `:root${a}:not([data-theme="light"])`, "brand", "@media (prefers-color-scheme: dark)"),
      ).toBe(colors[brand(d)].dark);
    },
  );

  it.each(DESIGNS)(
    "DS-14@ds FR 5 / DS-11@ds FR 2: %s with «Як у системі» and a dark system sets every token its light rule sets to the dark value",
    (d) => {
      // The light root rule also matches a root without `data-theme`; whatever it sets, the system rule must reset.
      const real = buildTokensCss();
      const a = attr(d);
      const light = `:root${a}:not([data-theme="dark"]), :root${a} [data-theme="light"]`;
      const chosen = `:root${a}[data-theme="dark"], :root${a} [data-theme="dark"]`;
      const set = cssDeclarations(real)
        .filter((x) => x.selector === light && x.atRules.length === 0)
        .map((x) => x.property.replace("--ws-", ""));
      expect(set).toContain("disabled-bg");
      for (const name of set)
        expect(
          valueIn(real, `:root${a}:not([data-theme="light"])`, name, "@media (prefers-color-scheme: dark)"),
          name,
        ).toBe(valueIn(real, chosen, name) ?? valueIn(real, '[data-theme="dark"]', name));
    },
  );

  it.each(DESIGNS)("B2: %s on a gallery frame that carries its own theme", (d) => {
    const a = attr(d);
    expect(valueIn(css, `${a}[data-theme="light"]:not(:root)`, "brand")).toBe(colors[brand(d)].light);
    expect(valueIn(css, `${a}[data-theme="dark"]:not(:root)`, "brand")).toBe(colors[brand(d)].dark);
    expect(valueIn(css, `${a}[data-theme="dark"]:not(:root)`, "shadow-raised")).toBe(
      (d === "v2" ? shadows["shadow-popover"] : shadows["shadow-raised"]).dark,
    );
  });

  it.each(DESIGNS)("B2 / DS-11@ds edge case «Друк»: %s prints in its light theme", (d) => {
    const a = attr(d);
    expect(
      valueIn(css, `:root${a}:not([data-theme="light"]), :root${a} [data-theme]`, "brand", "@media print"),
    ).toBe(colors[brand(d)].light);
    expect(valueIn(css, `${a}[data-theme]:not(:root)`, "brand", "@media print")).toBe(colors[brand(d)].light);
  });
});

describe("C1: tokens only one version has", () => {
  /** Made-up added tokens: values of other tokens, so no design value is invented here. */
  const ADDED: DesignSource = {
    v1: {},
    v2: {
      addedColors: { "sample-added": colors.brand },
      addedRadii: { "radius-sample": radii["radius-lg"] },
    },
  };
  const css = buildTokensCss(ADDED);

  it("C1: the version that has an added token sets it on its element and in every theme rule", () => {
    expect(valueIn(css, attr("v2"), "radius-sample")).toBe(`${radii["radius-lg"]}px`);
    expect(valueIn(css, `${attr("v2")}[data-theme="dark"]:not(:root)`, "sample-added")).toBe(
      colors.brand.dark,
    );
    expect(
      valueIn(
        css,
        `:root${attr("v2")}:not([data-theme="light"])`,
        "sample-added",
        "@media (prefers-color-scheme: dark)",
      ),
    ).toBe(colors.brand.dark);
  });

  it("C1: a frame of a version without the token resets it to initial (no inheritance from another version's root, a var() fallback applies); its root rules do not write it", () => {
    expect(valueIn(css, attr("v1"), "radius-sample")).toBe("initial");
    expect(valueIn(css, `${attr("v1")}[data-theme="light"]:not(:root)`, "sample-added")).toBe("initial");
    expect(valueIn(css, `${attr("v1")}[data-theme]:not(:root)`, "sample-added", "@media print")).toBe(
      "initial",
    );
    expect(
      cssDeclarations(css).some(
        (d) => d.selector.startsWith(`:root${attr("v1")}`) && d.property === "--ws-sample-added",
      ),
    ).toBe(false);
  });

  it("C1: a token equal in one theme across versions is not written for that theme", () => {
    const one: DesignSource = {
      v1: {},
      v2: { colors: { brand: { light: colors.accent.light, dark: colors.brand.dark } } },
    };
    const out = buildTokensCss(one);
    expect(valueIn(out, `${attr("v2")}[data-theme="light"]:not(:root)`, "brand")).toBe(colors.accent.light);
    const values = cssDeclarations(out)
      .filter(
        (d) =>
          d.selector.includes(DESIGN_ATTRIBUTE) &&
          d.property === "--ws-brand" &&
          !d.atRules.includes("@media (prefers-color-scheme: dark)"),
      )
      .map((d) => d.value);
    expect(new Set(values)).toEqual(new Set([colors.brand.light, colors.accent.light]));
    // Except the system theme: its light root rule matches too, so the dark value is set back (DS-14@ds FR 5).
    for (const d of DESIGNS)
      expect(
        valueIn(
          out,
          `:root${attr(d)}:not([data-theme="light"])`,
          "brand",
          "@media (prefers-color-scheme: dark)",
        ),
      ).toBe(colors.brand.dark);
  });
});

describe("B2 criterion «галерея і знімки для обох»", () => {
  const element = (value: string | null) => ({ getAttribute: () => value }) as unknown as Element;

  it("B2: `?design=` names a known version; anything else is not a version", () => {
    expect(DESIGN_QUERY_PARAM).toBe("design");
    for (const design of DESIGNS) expect(isDesignName(design)).toBe(true);
    for (const other of ["", "v3", "V2", 'v2" onload="x', null, 2]) expect(isDesignName(other)).toBe(false);
  });

  it("B2: an element draws in its own data-design; without it or with an unknown value — in the default version", () => {
    expect(designOf(element("v2"))).toBe("v2");
    expect(designOf(element("v1"))).toBe("v1");
    expect(designOf(element(null))).toBe(DEFAULT_DESIGN);
    expect(designOf(element("v9"))).toBe(DEFAULT_DESIGN);
  });
});
