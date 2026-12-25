// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  asDesignV1,
  brandColors,
  colors,
  CONTRAST_PAIRS,
  contrastRatio,
  CONTRAST_MINIMUM,
  layout,
  radii,
  SCRIM_BLUR,
  space,
} from "../tokens/index.ts";

/**
 * CMP-21@poc Dialog: sizes, colours and motion on the stylesheet (jsdom does not resolve `var(--ws-…)`), and the
 * token values those rules name. The real 1280 px rendering is checked in the gallery (screenshot, e2e contrast).
 */
const sheet = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../styles/${name}`, import.meta.url)), "utf8").replace(
    /\/\*[\s\S]*?\*\//g,
    "",
  );
/** Design v1 (asked for by name; the default is v2); the danger action of design v2: button/Button.ds.css.test.ts. */
const components = asDesignV1(sheet("components.css"), sheet("tokens.css"));

/** The declarations of the first rule whose selector is exactly `selector`. */
function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[}{])\\s*${escaped}\\s*\\{([^}]*)\\}`).exec(components)?.[1] ?? "";
}

const light = (name: keyof typeof colors) => colors[name].light;

describe("CMP-21@poc Dialog styles", () => {
  it("CMP-21@poc AC7: radius 16 px, `shadow-dialog`, white surface; the scrim rgba(11, 37, 69, 0.36) blurs the page 2 px", () => {
    const dialog = rule(".ws-dialog");
    expect(dialog).toContain("border-radius: var(--ws-radius-xl);");
    expect(dialog).toContain("box-shadow: var(--ws-shadow-dialog);");
    expect(dialog).toContain("background: var(--ws-surface-200);");
    expect(radii["radius-xl"]).toBe(16);
    // The surface-200 and shadow-dialog values are pinned in tokens/tokens.test.ts.
    const backdrop = rule(".ws-dialog::backdrop");
    expect(backdrop).toContain("background: var(--ws-scrim);");
    expect(backdrop).toContain("backdrop-filter: blur(var(--ws-scrim-blur));");
    // The scrim is navy at some opacity; 0.36 is pinned in tokens/tokens.test.ts.
    const navy = [1, 3, 5].map((i) => parseInt(brandColors.navy.slice(i, i + 2), 16)).join(", ");
    expect(light("scrim")).toMatch(new RegExp(`^rgba\\(${navy}, 0\\.\\d+\\)$`));
    expect(SCRIM_BLUR).toBe(2);
  });

  it("CMP-21@poc AC7: the icon tile is 56 × 56 px with radius 16 px in the tone's tint, the icon in the tone's colour", () => {
    const tile = rule(".ws-dialog-icon");
    expect(tile).toContain("width: calc(var(--ws-space-7) + var(--ws-space-2));");
    expect(tile).toContain("height: calc(var(--ws-space-7) + var(--ws-space-2));");
    expect(space["space-7"] + space["space-2"]).toBe(56);
    expect(tile).toContain("border-radius: var(--ws-radius-xl);");
    expect(tile).toContain("background: var(--ws-tint-info);");
    expect(tile).toContain("color: var(--ws-link);");
    expect(rule('.ws-dialog-icon[data-tone="warning"]')).toContain("color: var(--ws-on-warning);");
    expect(rule('.ws-dialog-icon[data-tone="danger"]')).toContain("background: var(--ws-tint-negative);");
    expect(rule('.ws-dialog-icon[data-tone="danger"]')).toContain("color: var(--ws-loss);");
  });

  it("CMP-21@poc AC7: the action bar on FAFAF8 with a 1 px line, 20 × 32 px; «Видалити рахунок» as `danger` — white, 1.5 px B23A3A", () => {
    const foot = rule(".ws-dialog-foot");
    expect(foot).toContain("background: var(--ws-surface-inset);");
    expect(foot).toContain("border-block-start: 1px solid var(--ws-surface-300);");
    expect(foot).toContain("padding: calc(var(--ws-space-4) + var(--ws-space-1)) var(--ws-space-6);");
    // The token values are pinned in tokens/tokens.test.ts (DS-06 table).
    const danger = rule('.ws-dialog-action[data-variant="danger"]:not([aria-disabled="true"])');
    expect(danger).toContain("border: 1.5px solid var(--ws-loss);");
    expect(danger).toContain("color: var(--ws-loss);");
    // The token values are pinned in tokens/tokens.test.ts (DS-06 table).
  });

  it("CMP-21@poc AC7: the top part has 32 px padding and 12 px gaps; title Inter Tight 600 22/28, text 15/22 `ink-muted`", () => {
    expect(rule(".ws-dialog-body")).toContain("padding: var(--ws-space-6);");
    expect(rule(".ws-dialog-head")).toContain("gap: var(--ws-space-3);");
    const title = rule(".ws-dialog-title");
    expect(title).toContain("font-size: var(--ws-text-heading-2-size);");
    expect(title).toContain("letter-spacing: var(--ws-text-heading-2-tracking);");
    const text = rule(".ws-dialog-text");
    expect(text).toContain("color: var(--ws-ink-muted);");
    expect(text).toContain("font-size: var(--ws-text-action-size);");
    expect(text).toContain("line-height: calc(var(--ws-space-5) - var(--ws-space-1) / 2);");
  });

  it("CMP-21@poc AC8: «Зберегти зміни?» — three equal buttons in one row; «Не зберігати» text B23A3A, «Зберегти» filled 0B2545, no «Скасувати»", () => {
    const row = rule(".ws-dialog-actions");
    expect(row).toContain("grid-auto-flow: column;");
    expect(row).toContain("grid-auto-columns: minmax(0, 1fr);");
    expect(rule(".ws-dialog-action")).toContain("white-space: nowrap;");
    expect(rule('.ws-dialog-action[data-variant="danger"]:not([aria-disabled="true"])')).toContain(
      "color: var(--ws-loss);",
    );
    // The token values are pinned in tokens/tokens.test.ts (DS-06 table).
    const primary = components.match(/\.ws-button-primary\s*\{([^}]*)\}/)?.[1] ?? "";
    expect(primary).toContain("background: var(--ws-brand);");
    // The token values are pinned in tokens/tokens.test.ts (DS-06 table).
  });

  it("CMP-21@poc AC9: a centred dialog centres the icon, the title and the text", () => {
    const head = rule('.ws-dialog[data-align="center"] .ws-dialog-head');
    expect(head).toContain("align-items: center;");
    expect(head).toContain("text-align: center;");
  });

  it("CMP-21@poc AC10: a left-aligned dialog keeps the icon, title, text and content on the 32 px left edge", () => {
    const head = rule('.ws-dialog[data-align="start"] .ws-dialog-head');
    expect(head).toContain("align-items: flex-start;");
    expect(head).toContain("text-align: start;");
    expect(rule(".ws-dialog-content")).toContain("text-align: start;");
    expect(space["space-6"]).toBe(32);
  });

  it("CMP-21@poc AC11: stacked buttons take the full width; no label wraps onto a second line", () => {
    const column = rule('.ws-dialog-actions[data-layout="column"]');
    expect(column).toContain("grid-auto-flow: row;");
    expect(column).toContain("grid-template-columns: minmax(0, 1fr);");
    expect(rule(".ws-dialog-action")).toContain("white-space: nowrap;");
  });

  it("CMP-21@poc AC12: at most 560 px wide; equal buttons share one row 12 px apart", () => {
    expect(rule(".ws-dialog")).toContain(
      "width: min(var(--ws-dialog-width), calc(100% - 2 * var(--ws-space-4)));",
    );
    expect(layout["dialog-width"]).toBe(560);
    const row = rule(".ws-dialog-actions");
    expect(row).toContain("grid-auto-flow: column;");
    expect(row).toContain("grid-auto-columns: minmax(0, 1fr);");
    expect(row).toContain("gap: var(--ws-space-3);");
  });

  it("CMP-21@poc AC23: dialog buttons are 36 px high with radius 8 px and a 44 × 44 px target; «✕» a 36 px circle", () => {
    const button = rule(".ws-button");
    expect(button).toContain("min-height: calc(var(--ws-touch-target) - var(--ws-space-2));");
    expect(button).toContain("border-radius: var(--ws-radius-md);");
    expect(layout["touch-target"] - space["space-2"]).toBe(36);
    expect(radii["radius-md"]).toBe(8);
    // The 44 px target (CMP-01: the hit area is at least the touch target, centred on the button).
    const hit = rule(".ws-button::after");
    expect(hit).toContain("width: max(100%, var(--ws-touch-target));");
    expect(hit).toContain("height: max(100%, var(--ws-touch-target));");
    const close = rule(".ws-dialog-close.ws-icon-button");
    expect(close).toContain("min-width: calc(var(--ws-space-6) + var(--ws-space-1));");
    expect(close).toContain("border-radius: var(--ws-radius-pill);");
    expect(rule(".ws-dialog-close.ws-icon-button::after")).toContain(
      "inset: calc((var(--ws-space-6) + var(--ws-space-1) - var(--ws-touch-target)) / 2);",
    );
  });

  it("CMP-21@poc: «✕» has the ground of the dialog, so scrolled content does not show through it; hover keeps its own", () => {
    expect(rule(".ws-dialog-close.ws-icon-button:where(:not(:hover))")).toContain(
      "background: var(--ws-surface-200);",
    );
    expect(rule(".ws-dialog")).toContain("background: var(--ws-surface-200);");
  });

  it("CMP-21@poc AC25: 640 px for `split` and 900 px for `wide`", () => {
    expect(rule('.ws-dialog[data-size="split"]')).toContain("var(--ws-dialog-width-split)");
    expect(rule('.ws-dialog[data-size="wide"]')).toContain("var(--ws-dialog-width-wide)");
    expect([layout["dialog-width-split"], layout["dialog-width-wide"]]).toEqual([640, 900]);
  });

  it("CMP-21@poc: the dialog is never taller than the window minus 2 × 48 px; only the body scrolls, the bar stays", () => {
    const dialog = rule(".ws-dialog");
    expect(dialog).toContain("max-height: calc(100% - 2 * var(--ws-space-7));");
    expect(dialog).toContain("overflow: hidden;");
    const body = rule(".ws-dialog-body");
    expect(body).toContain("overflow-y: auto;");
    expect(body).toContain("min-height: 0;");
    expect(rule(".ws-dialog-foot")).toContain("flex: 0 0 auto;");
  });

  it("CMP-21@poc «Зменшений рух»: the dialog appears without sliding or scaling", () => {
    const all = [".ws-dialog", ".ws-dialog[open]", ".ws-dialog::backdrop", ".ws-dialog-box"]
      .map(rule)
      .join("\n");
    expect(all).not.toMatch(/transform|animation|transition/);
  });

  it("CMP-21@poc: text and control colours of the dialog meet 4.5 : 1 and 3 : 1 in the light theme", () => {
    const text: [keyof typeof colors, keyof typeof colors][] = [
      ["ink", "surface-200"],
      ["ink-muted", "surface-200"],
      ["loss", "surface-200"],
      ["ink", "surface-inset"],
      ["ink-muted", "surface-inset"],
      ["ink", "tint-negative"],
      ["on-brand", "brand"],
    ];
    for (const [fg, bg] of text)
      expect(contrastRatio(light(fg), light(bg))).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
    const ui: [keyof typeof colors, keyof typeof colors][] = [
      ["border-control", "surface-200"],
      ["loss", "surface-inset"],
      ["link", "tint-info"],
      ["on-warning", "tint-warning"],
      ["loss", "tint-negative"],
    ];
    for (const [fg, bg] of ui)
      expect(contrastRatio(light(fg), light(bg))).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.ui);
  });
});

describe("CMP-21@poc form dialog and step indicator styles", () => {
  it("CMP-21@poc AC21: every step sits in one grid cell, so the dialog keeps the tallest step's height; hidden steps keep their room", () => {
    expect(rule(".ws-form-steps")).toContain("display: grid;");
    expect(rule(".ws-form-step")).toContain("grid-area: 1 / 1;");
    expect(rule(".ws-form-step[inert]")).toContain("visibility: hidden;");
    expect(rule(".ws-form-step[inert]")).not.toContain("display: none");
  });

  it("CMP-21@poc AC24: the form bar puts «Скасувати» at the start and the rest at the end", () => {
    expect(rule('.ws-dialog-actions[data-bar="form"]')).toContain("justify-content: flex-end;");
    expect(rule('.ws-dialog-actions[data-bar="form"] > .ws-dialog-action:first-child')).toContain(
      "margin-inline-end: auto;",
    );
  });

  it("CMP-21@poc AC15: step indicator `dialog` — 44 px pills, 20 px circle, 10 × 1 px `border-control` dashes; current on `tint-info` with `brand`, done `gain`, unavailable `disabled-*`, error `on-warning` on `tint-warning` (DS-06 AC9)", () => {
    const step = rule(".ws-stepper-step");
    expect(step).toContain("min-height: var(--ws-touch-target);");
    expect(step).toContain("border-radius: var(--ws-radius-pill);");
    expect(step).toContain("padding: 0 calc(var(--ws-space-2) + var(--ws-space-1) / 2) 0 var(--ws-space-2);");
    expect(step).toContain("font-size: var(--ws-text-caption-size);");
    expect(step).toContain("line-height: calc(var(--ws-space-4) + var(--ws-space-1) / 2);");
    expect(space["space-2"] + space["space-1"] / 2).toBe(10);
    expect(space["space-4"] + space["space-1"] / 2).toBe(18);
    const mark = rule(".ws-stepper-mark");
    expect(mark).toContain("width: calc(var(--ws-space-4) + var(--ws-space-1));");
    expect(mark).toContain("font-weight: 700;");
    expect(space["space-4"] + space["space-1"]).toBe(20);
    const dash = rule(".ws-stepper-dash");
    expect(dash).toContain("width: calc(var(--ws-space-2) + var(--ws-space-1) / 2);");
    expect(dash).toContain("height: 1px;");
    expect(dash).toContain("background: var(--ws-border-control);");
    expect(rule('.ws-stepper-step[data-state="current"]')).toContain("background: var(--ws-tint-info);");
    expect(rule('.ws-stepper-step[data-state="current"] .ws-stepper-mark')).toContain(
      "background: var(--ws-brand);",
    );
    expect(rule('.ws-stepper-step[data-state="done"] .ws-stepper-mark')).toContain(
      "background: var(--ws-gain);",
    );
    expect(rule('.ws-stepper-step[data-state="unavailable"] .ws-stepper-mark')).toContain(
      "background: var(--ws-disabled-bg);",
    );
    const error = rule('.ws-stepper-step[data-state="error"] .ws-stepper-mark');
    expect(error).toContain("background: var(--ws-tint-warning);");
    expect(error).toContain("color: var(--ws-on-warning);");
    expect(error).not.toMatch(/negative|loss/);
    // The token values are pinned in tokens/tokens.test.ts (DS-06 table).
  });

  it("CMP-21@poc AC15: the step indicator and the form hint meet 4.5 : 1 for text and 3 : 1 for markers in the light theme", () => {
    const text: [keyof typeof colors, keyof typeof colors][] = [
      ["ink", "tint-info"],
      ["ink", "surface-200"],
      ["on-brand", "brand"],
      ["ink", "surface-300"],
      ["on-warning", "tint-warning"],
      ["ink-muted", "surface-200"],
    ];
    for (const [fg, bg] of text) {
      expect(contrastRatio(light(fg), light(bg))).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
      expect(CONTRAST_PAIRS.some((p) => p.fg === fg && p.bg === bg)).toBe(true);
    }
    expect(contrastRatio(light("surface-200"), light("gain"))).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.ui);
    expect(contrastRatio(light("border-control"), light("surface-200"))).toBeGreaterThanOrEqual(
      CONTRAST_MINIMUM.ui,
    );
  });

  it("CMP-21@poc «Зменшений рух»: changing steps and opening «Додатково» do not animate", () => {
    const all = [".ws-form-steps", ".ws-form-step", ".ws-form-more", ".ws-form-more-body", ".ws-stepper-step"]
      .map(rule)
      .join("\n");
    expect(all).not.toMatch(/transform|animation|transition/);
  });
});

describe("CMP-21@poc form bar reason line", () => {
  it("CMP-21@poc AC21: in a form the reason line keeps one line of room even when empty, so the bar stays in place", () => {
    const note = rule('.ws-dialog-foot:has(> .ws-dialog-actions[data-bar="form"]) > .ws-dialog-note');
    expect(note).toContain("min-height: var(--ws-text-body-sm-line);");
    expect(note).toContain("justify-content: flex-end;");
  });
});
