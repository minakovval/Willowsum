// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  colorValue,
  CONTRAST_MINIMUM,
  contrastRatio,
  cssDeclarations,
  designTokens,
  layout,
  THEMES,
  type ThemeName,
} from "../tokens/index.ts";

/**
 * Release ds, row C5b: the design v2 look of dialogs, empty, error and no-access states, steps, the wizard bar and
 * the decision list (boards DS13, DS14, DSP02) on the stylesheets, and that the rules of design v1 stay as they were.
 * The real rendering at 1280 px: the gallery screenshot (PR body).
 */
const read = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../styles/${name}`, import.meta.url)), "utf8");
const all = cssDeclarations(read("components.css"));
const v2 = designTokens("v2");

/** The declarations of the rules whose selector is exactly `selector` (no at-rule). */
function rule(selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of all) if (d.selector === selector && d.atRules.length === 0) out[d.property] = d.value;
  return out;
}

const tone = (name: string, theme: ThemeName) => colorValue(v2, name, theme)!;
const ratio = (fg: string, bg: string, theme: ThemeName) => contrastRatio(tone(fg, theme), tone(bg, theme));
const HAIRLINE = `${1}px solid var(--ws-line)`;
const V2 = '[data-design="v2"]';

describe("design v2 windows and states (CMP-21, CMP-23, CMP-24, CMP-14)", () => {
  it("DS-09@ds AC6: a v2 dialog keeps radius-xl, shadow-dialog, the scrim of the levels table and the 2 px blur", () => {
    expect(rule(".ws-dialog")).toMatchObject({
      "border-radius": "var(--ws-radius-xl)",
      "box-shadow": "var(--ws-shadow-dialog)",
    });
    expect(rule(".ws-dialog::backdrop")).toMatchObject({
      background: "var(--ws-scrim)",
      "backdrop-filter": "blur(var(--ws-scrim-blur))",
    });
    expect(
      all.filter((d) => d.selector.startsWith(V2) && /\.ws-dialog(::backdrop)?$/.test(d.selector)),
    ).toEqual([]);
    expect(v2.radii["radius-xl"]).toBe(16);
    // The value of the scrim is pinned in tokens/tokens.test.ts; v2 does not change it.
    expect(tone("scrim", "light")).toBe(colorValue(designTokens("v1"), "scrim", "light"));
  });

  it("dialog: one surface without an action bar line, title 18/24 and ink text on one left edge, buttons at the end at their own width; v1 keeps its bar and centred confirmation", () => {
    expect(rule(`${V2} .ws-dialog-foot`)).toMatchObject({
      "border-block-start": "0",
      background: "var(--ws-surface-200)",
    });
    expect(rule(`${V2} .ws-dialog-title`)["font-size"]).toBe("var(--ws-text-heading-3-size)");
    expect(rule(`${V2} .ws-dialog-text`).color).toBe("var(--ws-ink)");
    expect(rule(`${V2} .ws-dialog[data-align] .ws-dialog-head`)["text-align"]).toBe("start");
    expect(
      rule(`${V2} .ws-dialog-actions:not([data-layout="column"], [data-bar="form"])`)["justify-content"],
    ).toBe("end");
    expect(rule(".ws-dialog-title")["font-size"]).toBe("var(--ws-text-heading-2-size)");
    expect(rule('.ws-dialog[data-align="center"] .ws-dialog-head')["text-align"]).toBe("center");
  });

  it("dialog v2 (board DS14): a confirmation with one or two buttons is 440 px wide, one with three buttons or fields 560 px, and no icon tile; v1 keeps 560 px and the tile", () => {
    const narrow = all.filter((d) => d.property === "width" && d.value.includes("--ws-dialog-width-confirm"));
    expect(narrow).toHaveLength(1);
    expect(narrow[0]!.selector.startsWith(V2)).toBe(true);
    expect(narrow[0]!.selector).toContain('[data-align="center"]');
    expect(narrow[0]!.selector).toContain(":has(.ws-dialog-action:nth-child(3))");
    expect(narrow[0]!.value).toBe("min(var(--ws-dialog-width-confirm), calc(100% - 2 * var(--ws-space-4)))");
    expect([layout["dialog-width-confirm"], layout["dialog-width"]]).toEqual([440, 560]);
    expect(rule(".ws-dialog").width).toContain("var(--ws-dialog-width),");
    expect(rule(`${V2} .ws-dialog-icon`).display).toBe("none");
    expect(rule(".ws-dialog-icon").display).toBe("grid");
  });

  it("states, steps, wizard bar and decision list take the board's look in v2 only", () => {
    expect(rule(`${V2} .ws-state-tile`).background).toBe("var(--ws-brand-tint)");
    expect(rule(`${V2} .ws-state[data-state="error"] .ws-state-title`).color).toBe("var(--ws-ink)");
    expect(rule(`${V2} .ws-stepper-step[data-state="current"]`).background).toBe("var(--ws-surface-300)");
    expect(rule(`${V2} .ws-wizard-bar > .ws-button`).background).toBe("transparent");
    expect(rule('.ws-state[data-state="error"] .ws-state-title').color).toBe("var(--ws-loss)");
    expect(rule('.ws-stepper-step[data-state="current"]').background).not.toBe("var(--ws-surface-300)");
  });

  it("CMP-14 «Доступний»: the name of an available step stays ink in v2, only unavailable and locked steps are muted", () => {
    const muted = all.filter(
      (d) =>
        d.selector.startsWith(V2) &&
        d.selector.includes(".ws-stepper-step") &&
        d.property === "color" &&
        d.value === "var(--ws-ink-muted)",
    );
    expect(muted.length).toBeGreaterThan(0);
    for (const d of muted) expect(d.selector).toContain('[data-state="available"]');
  });

  it("v2: the title clears the close button, a scrolling body has a line above the buttons, «Назад» keeps its pressed state, decision rows are square", () => {
    expect(rule(`${V2} .ws-dialog[data-align] .ws-dialog-head`)["padding-inline"]).toBe(
      "0 var(--ws-space-6)",
    );
    expect(rule(`${V2} .ws-dialog-body[tabindex="0"] + .ws-dialog-foot`)["border-block-start"]).toBe(
      HAIRLINE,
    );
    expect(rule(`${V2} .ws-wizard-bar > .ws-button:active`).background).toBe("var(--ws-line)");
    const selectors = all.map((d) => d.selector);
    expect(selectors.lastIndexOf(`${V2} .ws-wizard-bar > .ws-button:active`)).toBeGreaterThan(
      selectors.lastIndexOf(`${V2} .ws-wizard-bar > .ws-button:hover`),
    );
    expect(rule(`${V2} .ws-decision-row`)["border-radius"]).toBe("var(--ws-radius-none)");
    expect(rule(`${V2} .ws-decision-rows`)["border-block-start"]).toBe(HAIRLINE);
  });

  it.each(THEMES)("%s: the text and marks of the v2 states keep their contrast", (theme) => {
    for (const [fg, bg] of [
      ["ink", "surface-200"],
      ["ink-muted", "surface-200"],
      ["ink", "surface-300"],
      ["ink-muted", "surface-100"],
    ] as const)
      expect(ratio(fg, bg, theme), `${fg} on ${bg}`).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
    // The error «✕» is a mark next to the word «Помилка».
    for (const bg of ["surface-200", "tint-negative"])
      expect(ratio("loss", bg, theme), `loss on ${bg}`).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.ui);
    // The focus ring on the grounds of these components.
    for (const bg of ["surface-100", "surface-200", "surface-300"])
      expect(ratio("focus", bg, theme), `focus on ${bg}`).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.ui);
  });
});
