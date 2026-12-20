// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  colors,
  CONTRAST_MINIMUM,
  contrastRatio,
  cssDeclarations,
  layout,
  radii,
  space,
} from "../tokens/index.ts";

/** CMP-04@poc Checkbox on the stylesheet (jsdom does not resolve `var(--ws-…)`): sizes, colours, states, forced colours. */
const components = readFileSync(
  fileURLToPath(new URL("../styles/components.css", import.meta.url)),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//g, "");
/** The first rule with exactly this selector (the one outside `@media (forced-colors)`). */
function rule(selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of cssDeclarations(components))
    if (d.selector === selector && !(d.property in out)) out[d.property] = d.value;
  return out;
}
const light = (n: keyof typeof colors) => colors[n].light;

describe("CMP-04@poc Checkbox styles", () => {
  it("CMP-04@poc AC1: checked fills the square with brand 0B2545 and draws on-brand over it", () => {
    const checked = rule(
      '.ws-checkbox[data-state="checked"] .ws-checkbox-box, .ws-checkbox[data-state="mixed"] .ws-checkbox-box',
    );
    expect(checked["background"]).toBe("var(--ws-brand)");
    expect(checked["border-color"]).toBe("var(--ws-brand)");
    // The token values are pinned in tokens/tokens.test.ts (DS-06 table).
    expect(rule(".ws-checkbox-box")["color"]).toBe("var(--ws-on-brand)");
    expect(contrastRatio(light("on-brand"), light("brand"))).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
  });

  it("CMP-04@poc AC2: the «частково» dash is 8 × 2 px of on-brand on the brand fill", () => {
    const dash = rule(".ws-checkbox-dash");
    expect(dash["inline-size"]).toBe("var(--ws-space-2)");
    expect(space["space-2"]).toBe(8);
    expect(dash["block-size"]).toBe("2px");
    expect(dash["background"]).toBe("currentColor");
    expect(
      rule(
        '.ws-checkbox[data-state="checked"] .ws-checkbox-tick, .ws-checkbox[data-state="mixed"] .ws-checkbox-dash',
      )["display"],
    ).toBe("block");
  });

  it("CMP-04@poc AC3: the focus ring is 3 px with a 2 px offset around the square, also in forced colours", () => {
    const ring = rule(".ws-checkbox-input:focus-visible + .ws-checkbox-box");
    expect(ring["outline"]).toBe("var(--ws-focus-ring-width) solid var(--ws-focus-ring-color)");
    expect(ring["outline-offset"]).toBe("var(--ws-focus-ring-offset)");
    // The token values are pinned in tokens/tokens.test.ts (DS-06 table).
    // Forced colours: the ring is a real outline, which the system keeps (DS-14 EC2); no forced-colours rule
    // touches it, and the square keeps a border and a system-colour fill so it stays visible without its colours.
    const forced = cssDeclarations(components).filter(
      (d) => d.atRules.some((a) => a.includes("forced-colors")) && d.selector.includes("ws-checkbox"),
    );
    expect(forced.length).toBeGreaterThan(0);
    expect(forced.filter((d) => d.property.startsWith("outline"))).toEqual([]);
    expect(
      forced.find((d) => d.selector === ".ws-checkbox-box" && d.property === "border-color")?.value,
    ).toBe("ButtonText");
    // The input is hidden by opacity, never display:none, so it keeps the focus.
    expect(rule(".ws-checkbox-input")["opacity"]).toBe("0");
    expect(rule(".ws-checkbox-input")["display"]).toBeUndefined();
  });

  it("CMP-04@poc AC4: disabled — disabled-bg E7E1D3 with no border, disabled-ink 8A8F99 for the mark and the label", () => {
    const box = rule(
      '.ws-checkbox[data-disabled="true"] .ws-checkbox-box, .ws-checkbox[data-disabled="true"] .ws-checkbox-row:hover .ws-checkbox-box',
    );
    expect(box["background"]).toBe("var(--ws-disabled-bg)");
    expect(box["border-width"]).toBe("0");
    expect(box["border-color"]).toBe("transparent");
    expect(box["color"]).toBe("var(--ws-disabled-ink)");
    expect(rule('.ws-checkbox[data-disabled="true"] .ws-checkbox-row')["color"]).toBe(
      "var(--ws-disabled-ink)",
    );
    // The token values are pinned in tokens/tokens.test.ts (DS-06 table).
  });

  it("CMP-04@poc AC5: the label does not wrap — the truncation rule (one line, ellipsis) is the shared one", () => {
    expect(rule(".ws-truncate")).toMatchObject({
      overflow: "hidden",
      "text-overflow": "ellipsis",
      "white-space": "nowrap",
    });
    expect(rule(".ws-checkbox-row")["display"]).toBe("flex");
  });

  it("CMP-04@poc AC6: 16 × 16 px square, 4 px radius, 1.5 px border-control 7B8494 (at least 3 : 1), row at least 44 px", () => {
    expect(rule(".ws-checkbox-control")).toMatchObject({
      "inline-size": "var(--ws-checkbox-size, var(--ws-space-4))",
      "block-size": "var(--ws-checkbox-size, var(--ws-space-4))",
    });
    expect(space["space-4"]).toBe(16);
    const sq = rule(".ws-checkbox-box");
    expect(sq["border"]).toBe("1.5px solid var(--ws-border-control)");
    expect(sq["border-radius"]).toBe("var(--ws-radius-sm)");
    expect(sq["box-sizing"]).toBe("border-box");
    expect(radii["radius-sm"]).toBe(4);
    expect(sq["background"]).toBe("var(--ws-surface-200)");
    // The token values are pinned in tokens/tokens.test.ts (DS-06 table).
    expect(contrastRatio(light("border-control"), light("surface-200"))).toBeGreaterThanOrEqual(
      CONTRAST_MINIMUM.ui,
    );
    const row = rule(".ws-checkbox-row");
    expect(row["min-block-size"]).toBe("var(--ws-touch-target)");
    expect(layout["touch-target"]).toBeGreaterThanOrEqual(44);
    expect(row["gap"]).toBe("var(--ws-space-3)");
    expect(space["space-3"]).toBe(12);
  });

  it("CMP-04@poc FR «Наведення»: hover turns the square border to ink", () => {
    expect(rule(".ws-checkbox-row:hover .ws-checkbox-box")["border-color"]).toBe("var(--ws-ink)");
  });

  it("CMP-04@poc FR «Підказка»: the hint is indented 28 px (16 + 12) and the error text is loss", () => {
    expect(rule(".ws-checkbox-hint")["padding-inline-start"]).toBe(
      "calc(var(--ws-checkbox-size, var(--ws-space-4)) + var(--ws-space-3))",
    );
    expect(space["space-4"] + space["space-3"]).toBe(28);
    expect(rule(".ws-checkbox-error")["color"]).toBe("var(--ws-loss)");
    expect(rule(".ws-checkbox-hint")["color"]).toBe("var(--ws-ink-muted)");
    expect(contrastRatio(light("loss"), light("surface-100"))).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
    expect(contrastRatio(light("ink-muted"), light("surface-100"))).toBeGreaterThanOrEqual(
      CONTRAST_MINIMUM.text,
    );
  });
});
