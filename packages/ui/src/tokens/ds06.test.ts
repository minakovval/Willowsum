// @vitest-environment node
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  accentTextViolations,
  accentUsageViolations,
  buildTokensCss,
  colors,
  COLOR_TOKEN_NAMES,
  CONTRAST_MINIMUM,
  CONTRAST_PAIRS,
  contrastRatio,
  controlBorderViolations,
  cssDeclarations,
  surface300TextViolations,
  warningMeaningViolations,
  type ColorTokenName,
} from "./index.ts";
import { MARK_COLORS } from "./mark.generated.ts";

/**
 * DS-06@poc — colour tokens and colour roles, light theme (PoC is light only, П-25). Criteria checked on
 * the token sources and on the stylesheets of this package; `apps/web/src/designSystem.test.tsx` runs
 * the same role checks over the app's stylesheets. AC2 (contrast of every route in a browser) is the
 * Playwright check of NFR-07 (`apps/web/e2e/contrast.spec.ts`).
 */
const here = (rel: string) => fileURLToPath(new URL(rel, import.meta.url));
const stylesDir = here("../styles/");

function cssFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) return cssFiles(full);
    return name.endsWith(".css") && name !== "tokens.css" ? [full] : [];
  });
}
const sheets = cssFiles(here("../")).map((f) => [f.slice(here("../").length), readFileSync(f, "utf8")]);

/** The block of the generated CSS with this selector, `{ … }` excluded. */
const blockOf = (selector: string) => {
  const css = buildTokensCss();
  const start = css.indexOf(`${selector} {`);
  return css.slice(start, css.indexOf("}", start));
};
/** The light block: `:root, [data-theme="light"]` holds the default version. */
const lightBlock = blockOf(':root,\n[data-theme="light"]');
/** What a design v1 root writes over it in the light theme. */
const v1LightBlock = blockOf(
  ':root[data-design="v1"]:not([data-theme="dark"]),\n:root[data-design="v1"] [data-theme="light"]',
);

const ratio = (fg: ColorTokenName, bg: ColorTokenName) => contrastRatio(colors[fg].light, colors[bg].light);

describe("DS-06@poc colour tokens", () => {
  it("DS-06@poc AC1: every colour token is on the root as `--ws-<name>` with its token value (the table values: tokens.test.ts)", () => {
    // The PoC table is design v1: its value is what a v1 root writes, else the shared light block.
    for (const name of COLOR_TOKEN_NAMES) {
      const block = v1LightBlock.includes(`--ws-${name}:`) ? v1LightBlock : lightBlock;
      expect(block, name).toContain(`--ws-${name}: ${colors[name].light};`);
    }
  });

  it("DS-06@poc AC1 (#51): gain-soft #387F5A, loss-soft #C34A48 and warning-line #A15C07 exist", () => {
    // The values are pinned by the DS-06 table in tokens.test.ts.
    expect(COLOR_TOKEN_NAMES).toEqual(expect.arrayContaining(["gain-soft", "loss-soft", "warning-line"]));
    // Light step: a change up to 10 %, always with an arrow; text contrast on both surfaces.
    for (const fg of ["gain-soft", "loss-soft"] as const)
      for (const bg of ["surface-100", "surface-200"] as const)
        expect(ratio(fg, bg)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
  });

  it("DS-06@poc AC3: stylesheets hold no hex or rgb colour outside the token file", () => {
    expect(sheets.length).toBeGreaterThan(2);
    for (const [name, css] of sheets) {
      const code = css!.replace(/\/\*[\s\S]*?\*\//g, "");
      expect(code, name).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(code, name).not.toMatch(/\b(rgb|rgba|hsl|hsla)\(/);
    }
  });

  it("DS-06@poc AC4: the accent is for goals and the mark; goal progress uses goal-0 … goal-100", () => {
    for (const [name, css] of sheets) expect(accentUsageViolations(css!), name).toEqual([]);
    // The third shape of the mark has the amber of the light mark file; the goal gradient stops are their own tokens,
    // never amber.
    expect(buildTokensCss()).toContain(`--ws-mark-3: ${MARK_COLORS.light[2]};`);
    for (const stop of ["goal-0", "goal-25", "goal-55", "goal-80", "goal-100"] as const)
      expect(colors[stop].light).not.toBe(colors.accent.light);
  });

  it("DS-06@poc AC4: the check rejects the accent on a border, an outline or a progress bar", () => {
    expect(accentUsageViolations(".x { border: thin solid var(--ws-accent); }")).toHaveLength(1);
    expect(accentUsageViolations(".x:focus { outline-color: var(--ws-accent); }")).toHaveLength(1);
    expect(accentUsageViolations(".ws-goal-bar { background: var(--ws-accent); }")).toHaveLength(1);
    expect(accentUsageViolations(".ws-mark-3 { fill: var(--ws-mark-3); }")).toEqual([]);
  });

  it("DS-06@poc AC5: no text has the accent colour", () => {
    for (const [name, css] of sheets) expect(accentTextViolations(css!), name).toEqual([]);
    expect(accentTextViolations(".x { color: var(--ws-accent); }")).toHaveLength(1);
    expect(accentTextViolations("@media (min-width: 600px) { .x { color: var(--ws-mark-3) } }")).toHaveLength(
      1,
    );
    expect(CONTRAST_PAIRS.some((p) => p.fg === "accent" && p.kind === "text")).toBe(false);
  });

  it("DS-06@poc AC6: text on surface-300 is ink (brand on the current tab and navigation item)", () => {
    for (const [name, css] of sheets) expect(surface300TextViolations(css!), name).toEqual([]);
    expect(
      surface300TextViolations(".x { background: var(--ws-surface-300); color: var(--ws-ink-muted); }"),
    ).toHaveLength(1);
    expect(
      surface300TextViolations(
        ".ws-badge-neutral { background: var(--ws-surface-300); color: var(--ws-ink-muted); }",
      ),
    ).toEqual([]);
    expect(ratio("ink", "surface-300")).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
  });

  it("DS-06@poc AC7: a disabled button is the same button at 35 % opacity; the reason style (a form row, a dialog note) is ordinary text", () => {
    const css = readFileSync(join(stylesDir, "components.css"), "utf8");
    const decls = cssDeclarations(css).filter((d) => d.selector.includes('.ws-button[aria-disabled="true"]'));
    const value = (p: string) => decls.find((d) => d.property === p)?.value;
    expect(value("opacity")).toBe("0.35");
    expect(value("background")).toBeUndefined();
    expect(value("color")).toBeUndefined();
    expect(value("cursor")).toBe("not-allowed");
    expect(decls[0]!.selector).toContain(".ws-button:disabled");
    // The reason is ordinary readable text, not the exempt disabled-ink.
    const reason = cssDeclarations(css).find(
      (d) => d.selector === ".ws-disabled-reason" && d.property === "color",
    );
    expect(reason?.value).toBe("var(--ws-ink-muted)");
  });

  it("DS-06@poc AC8: on-warning on tint-warning is at least 4.5:1 (7.12:1) and warning-line at least 3:1 (4.71:1)", () => {
    expect(ratio("on-warning", "tint-warning")).toBeCloseTo(7.12, 2);
    expect(ratio("warning-line", "tint-warning")).toBeCloseTo(4.71, 2);
    expect(ratio("warning-line", "surface-200")).toBeCloseTo(5.19, 2);
    expect(CONTRAST_PAIRS).toContainEqual(
      expect.objectContaining({ fg: "warning-line", bg: "tint-warning", kind: "ui" }),
    );
    expect(CONTRAST_PAIRS).toContainEqual(
      expect.objectContaining({ fg: "warning-line", bg: "surface-200", kind: "ui" }),
    );
  });

  it("DS-06@poc AC9: the warning colours never mark a goal or a money loss, and mark an input error (the Stepper «!»)", () => {
    for (const [name, css] of sheets) expect(warningMeaningViolations(css!), name).toEqual([]);
    expect(warningMeaningViolations(".ws-goal-late { color: var(--ws-on-warning); }")).toHaveLength(1);
    expect(warningMeaningViolations(".x-loss { background: var(--ws-tint-warning); }")).toHaveLength(1);
    expect(
      warningMeaningViolations(
        '.ws-stepper-step[data-state="error"] .ws-stepper-mark { background: var(--ws-tint-warning); color: var(--ws-on-warning); }',
      ),
    ).toEqual([]);
    expect(warningMeaningViolations(".ws-chart-warning { stroke: var(--ws-warning-line); }")).toEqual([]);
  });

  it("DS-06@poc AC10: badge texts of the four tones are at least 4.5:1 on their grounds", () => {
    const pairs: [ColorTokenName, ColorTokenName, number][] = [
      ["gain", "tint-positive", 5.28],
      ["on-warning", "tint-warning", 7.12],
      ["loss", "tint-negative", 5.11],
      ["link", "tint-info", 7.46],
    ];
    for (const [fg, bg, documented] of pairs) {
      expect(ratio(fg, bg)).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
      expect(ratio(fg, bg)).toBeCloseTo(documented, 1);
    }
  });

  it("DS-06@poc AC11: buttons, fields, switches and checkboxes are bordered in border-control #7B8494 (≥ 3:1 on surface-200)", () => {
    expect(ratio("border-control", "surface-200")).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.ui);
    const css = readFileSync(join(stylesDir, "components.css"), "utf8");
    const border = (sel: string) =>
      cssDeclarations(css).find((d) => d.selector === sel && d.property === "border")?.value;
    expect(border(".ws-button")).toBe("1px solid var(--ws-border-control)");
    expect(border(".ws-switch-track")).toBe("1px solid var(--ws-border-control)");
    const controls = [/\.ws-(button|switch|input|field|checkbox|select|search|chip)/];
    for (const [name, sheet] of sheets) expect(controlBorderViolations(sheet!, controls), name).toEqual([]);
    expect(
      controlBorderViolations(".ws-input { border: thin solid var(--ws-line); }", controls),
    ).toHaveLength(1);
  });

  it("DS-06@poc FR 7: one shared rule gives the focus ring `focus` on ordinary surfaces and `on-brand` on `brand`, in both themes, at least 3 : 1 to its surface", () => {
    const base = readFileSync(join(stylesDir, "base.css"), "utf8");
    const decl = cssDeclarations(base);
    const val = (selector: string, property: string) =>
      decl.find((d) => d.selector === selector && d.property === property)?.value;
    expect(val(":root", "--ws-focus-ring-color")).toBe("var(--ws-focus)");
    expect(val(".ws-surface-brand", "--ws-focus-ring-color")).toBe("var(--ws-on-brand)");
    // A subtree in the other theme recomputes the default; popups on surface-200 in a brand panel get `focus` back.
    expect(val("[data-theme]", "--ws-focus-ring-color")).toBe("var(--ws-focus)");
    expect(
      val(".ws-surface-brand :is(.ws-menu, .ws-dropdown-panel, .ws-filter-panel)", "--ws-focus-ring-color"),
    ).toBe("var(--ws-focus)");
    expect(val(":focus-visible", "outline")).toBe(
      "var(--ws-focus-ring-width) solid var(--ws-focus-ring-color)",
    );
    for (const theme of ["light", "dark"] as const) {
      expect(contrastRatio(colors["on-brand"][theme], colors.brand[theme])).toBeGreaterThanOrEqual(3);
      for (const surface of ["surface-100", "surface-200", "surface-300"] as const)
        expect(
          contrastRatio(colors.focus[theme], colors[surface][theme]),
          `${theme} ${surface}`,
        ).toBeGreaterThanOrEqual(3);
    }
    // A component never sets its own ring colour on a brand surface.
    const components = readFileSync(join(stylesDir, "components.css"), "utf8");
    expect(
      cssDeclarations(components).filter(
        (d) =>
          /\.ws-selection-bar/.test(d.selector) &&
          /focus/.test(d.selector) &&
          d.property.startsWith("outline"),
      ),
    ).toEqual([]);
  });

  it("DS-06@poc AC12: an element in focus on `brand` gets the `on-brand` ring (3 : 1 to brand), on surface-100, -200 and -300 the `focus` ring", () => {
    const base = readFileSync(join(stylesDir, "base.css"), "utf8");
    const ringColour = (surface: "brand" | "surface-100" | "surface-200" | "surface-300") => {
      const decl = cssDeclarations(base);
      const own = decl.find(
        (d) => d.selector === ".ws-surface-brand" && d.property === "--ws-focus-ring-color",
      )!.value;
      const dflt = decl.find((d) => d.selector === ":root" && d.property === "--ws-focus-ring-color")!.value;
      return surface === "brand" ? own : dflt;
    };
    expect(ringColour("brand")).toBe("var(--ws-on-brand)");
    for (const s of ["surface-100", "surface-200", "surface-300"] as const)
      expect(ringColour(s)).toBe("var(--ws-focus)");
    for (const theme of ["light", "dark"] as const)
      expect(contrastRatio(colors["on-brand"][theme], colors.brand[theme])).toBeGreaterThanOrEqual(3);
  });

  it("DS-06@poc EC1: in forced colours the focus ring is an outline and controls keep a border", () => {
    const base = readFileSync(join(stylesDir, "base.css"), "utf8");
    const focus = cssDeclarations(base).filter((d) => d.selector === ":focus-visible");
    expect(focus.map((d) => d.property)).toContain("outline");
    expect(focus.some((d) => d.property === "box-shadow")).toBe(false);
    const components = readFileSync(join(stylesDir, "components.css"), "utf8");
    expect(
      cssDeclarations(components).some(
        (d) =>
          d.atRules.includes("@media (forced-colors: active)") &&
          d.selector.includes(".ws-switch-track::after"),
      ),
    ).toBe(true);
  });

  it("DS-06@poc EC2: every colour token has both theme values and every new text or graphic token a contrast check", () => {
    for (const name of COLOR_TOKEN_NAMES) {
      expect(colors[name].light, name).toMatch(/^(#[0-9A-F]{6}|rgba\(.+\))$/);
      expect(colors[name].dark, name).toMatch(/^(#[0-9A-F]{6}|rgba\(.+\))$/);
    }
    const checked = new Set(CONTRAST_PAIRS.map((p) => p.fg));
    for (const name of ["gain-soft", "loss-soft", "warning-line"] as const) expect(checked).toContain(name);
  });
});
