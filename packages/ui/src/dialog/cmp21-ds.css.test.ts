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
} from "../tokens/index.ts";

/** Release ds, CMP-21@ds on the stylesheet: what design v2 sets for the dialog, v1 rules untouched. */
const all = cssDeclarations(
  readFileSync(fileURLToPath(new URL("../styles/components.css", import.meta.url)), "utf8"),
);
const v2 = designTokens("v2");
const V2 = '[data-design="v2"]';

function rule(selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of all) if (d.selector === selector && d.atRules.length === 0) out[d.property] = d.value;
  return out;
}

const DANGER = `${V2} .ws-dialog-action[data-variant="danger"], ${V2} .ws-dialog-actions .ws-button-danger`;

describe("CMP-21@ds dialog in design v2", () => {
  it("CMP-21@ds AC1: title, explanation and content stand space-3 apart", () => {
    expect(rule(`${V2} .ws-dialog-body`).gap).toBe("var(--ws-space-3)");
  });

  it.each(THEMES)(
    "CMP-21@ds AC2 (%s): the danger button is touch-target tall (CMP-01@ds `lg`), weight 500, solid loss, no border, surface-200 text at 4.5 : 1",
    (theme) => {
      expect(rule(DANGER)).toMatchObject({
        background: "var(--ws-loss)",
        color: "var(--ws-surface-200)",
        border: `${1}px solid transparent`,
      });
      expect(rule(`${V2} .ws-button-lg, ${V2} .ws-dialog-actions > .ws-button`)["min-height"]).toBe(
        "var(--ws-touch-target)",
      );
      expect(rule(".ws-button")["font-weight"]).toContain("var(--ws-button-weight,");
      expect([layout["touch-target"], v2.typeStyles.action?.weight]).toEqual([44, 500]);
      const tone = (name: string) => colorValue(v2, name, theme)!;
      expect(contrastRatio(tone("surface-200"), tone("loss"))).toBeGreaterThanOrEqual(CONTRAST_MINIMUM.text);
    },
  );

  it("CMP-21@ds AC6: «✕» is space-6 × space-6 with a pill radius and a 44 × 44 px target", () => {
    expect(rule(`${V2} .ws-dialog-close.ws-icon-button`)).toMatchObject({
      "min-width": "var(--ws-space-6)",
      "min-height": "var(--ws-space-6)",
    });
    expect(rule(".ws-dialog-close.ws-icon-button")["border-radius"]).toBe("var(--ws-radius-pill)");
    expect(rule(`${V2} .ws-dialog-close.ws-icon-button::after`).inset).toBe(
      "calc((var(--ws-space-6) - var(--ws-touch-target)) / 2)",
    );
    expect(layout["touch-target"]).toBe(44);
    // The button's own 44 px extension is not clipped.
    expect(rule(`${V2} .ws-dialog-action`).overflow).toBe("visible");
  });

  it("CMP-21@ds AC10: the third action is quiet (no fill, no border, link text) and stands at the left", () => {
    expect(rule(`${V2} .ws-dialog-action[data-place="aside"]`)).toMatchObject({
      "margin-inline-end": "auto",
      "border-color": "transparent",
      background: "transparent",
      color: "var(--ws-link)",
    });
    expect(rule(`${V2} .ws-dialog-actions:not([data-layout="column"])`)).toMatchObject({
      display: "flex",
      "justify-content": "flex-end",
    });
  });

  it("CMP-21@ds AC13: with two actions «Скасувати» is bordered next to the main action", () => {
    expect(rule(`${V2} .ws-dialog-actions > .ws-dialog-action[data-place="paired"]`)).toMatchObject({
      "margin-inline-end": "0",
      "border-color": "var(--ws-border-control)",
      background: "var(--ws-surface-200)",
      color: "var(--ws-ink)",
    });
  });

  it("CMP-21@ds FR 4: a confirmation marked `data-wide` leaves the confirmation width", () => {
    const narrow = all.filter((d) => d.property === "width" && d.value.includes("dialog-width-confirm"));
    expect(narrow.length).toBeGreaterThan(0);
    for (const d of narrow) expect(d.selector).toContain("[data-wide]");
  });

  it("CMP-21@ds FR 1: a bare `.ws-input` is drawn as a field of the kit, not as the browser's own", () => {
    expect(rule('[data-design="v2"] input.ws-input')).toMatchObject({
      border: expect.stringContaining("solid var(--ws-border-control)"),
      "border-radius": "var(--ws-radius-control, var(--ws-radius-md))",
      background: "var(--ws-surface-200)",
      color: "var(--ws-ink)",
    });
  });
});
