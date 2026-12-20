// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cssDeclarations } from "../tokens/index.ts";

/** CMP-78@ui-base ChoiceCard on the stylesheet (jsdom does not resolve `var(--ws-…)`): look, states, marks that are not colour. */
const css = readFileSync(fileURLToPath(new URL("../styles/components.css", import.meta.url)), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);
function rule(selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of cssDeclarations(css)) if (d.selector === selector) out[d.property] = d.value;
  return out;
}

describe("CMP-78@ui-base ChoiceCard styles", () => {
  it("CMP-78@ui-base FR 3: the card is the goal template tile: space-3 padding, 1 px border-control (DS-06 AC2: 3 : 1), hover brand", () => {
    expect(rule(".ws-choice-card")).toMatchObject({
      padding: "var(--ws-space-3)",
      border: "1px solid var(--ws-border-control)",
      "border-radius": "var(--ws-radius-card, var(--ws-radius-lg))",
      background: "var(--ws-surface-200)",
    });
    expect(
      rule(
        '.ws-choice-card:not(:disabled):not([aria-disabled="true"]):hover, .ws-choice-card[data-state="hover"]',
      ),
    ).toMatchObject({ "border-color": "var(--ws-brand)" });
  });

  it("CMP-78@ui-base FR 5: the chosen card has a 2 px brand frame (1 px border + inset ring) and a ✓, the chosen number an underline", () => {
    expect(rule('.ws-choice-card:not(.ws-choice-card-number)[aria-checked="true"]')).toMatchObject({
      "border-color": "var(--ws-brand)",
    });
    expect(rule('.ws-choice-card:not(.ws-choice-card-number)[aria-checked="true"]::after').content).toBe(
      '"✓"',
    );
    expect(rule('.ws-choice-card-number[aria-checked="true"]')["text-decoration"]).toBe("underline");
  });

  it("CMP-78@ui-base FR 3: the number is frameless, 44 px, with the surface-300 fill on hover and chosen, the 2 px focus ring inside", () => {
    expect(rule(".ws-choice-card-number")).toMatchObject({
      border: "0",
      background: "transparent",
      "min-inline-size": "var(--ws-touch-target)",
      "min-block-size": "var(--ws-touch-target)",
    });
    expect(
      rule(
        '.ws-choice-card-number:not(:disabled):not([aria-disabled="true"]):hover, .ws-choice-card-number[data-state="hover"], .ws-choice-card-number[aria-checked="true"]',
      ).background,
    ).toBe("var(--ws-surface-300)");
    expect(
      rule('.ws-choice-card-number:focus-visible, .ws-choice-card-number[data-state="focus"]'),
    ).toMatchObject({
      "outline-offset": "-2px",
    });
  });

  it("CMP-78@ui-base FR 1: the focus ring is 3 px with a 2 px offset, disabled uses disabled-bg and disabled-ink", () => {
    expect(rule('.ws-choice-card:focus-visible, .ws-choice-card[data-state="focus"]')).toMatchObject({
      outline: "var(--ws-focus-ring-width) solid var(--ws-focus-ring-color)",
      "outline-offset": "var(--ws-focus-ring-offset)",
    });
    expect(rule('.ws-choice-card:disabled, .ws-choice-card[aria-disabled="true"]')).toMatchObject({
      background: "var(--ws-disabled-bg)",
      color: "var(--ws-disabled-ink)",
      cursor: "not-allowed",
    });
  });
});
