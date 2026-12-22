// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cssDeclarations } from "@willowsum/ui/tokens";

/**
 * Release ds, CMP-21@ds FR 1–4: the step-up, password and clear-data dialogs (`.step-up`) take the one dialog
 * template in design v2; their v1 rules stay.
 */
const all = cssDeclarations(readFileSync(fileURLToPath(new URL("./settings.css", import.meta.url)), "utf8"));
const V2 = '[data-design="v2"]';

function rule(selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of all) if (d.selector === selector && d.atRules.length === 0) out[d.property] = d.value;
  return out;
}

describe("CMP-21@ds the password dialogs in design v2", () => {
  it("CMP-21@ds FR 1, FR 4: one surface without an action bar, buttons at the right at their own width", () => {
    expect(rule(`${V2} .step-up-actions`)).toMatchObject({
      display: "flex",
      "justify-content": "flex-end",
      gap: "var(--ws-space-3)",
      "border-block-start": "0",
      background: "var(--ws-surface-200)",
    });
    expect(rule(".step-up-actions").background).toBe("var(--ws-surface-inset)");
  });

  it("CMP-21@ds FR 2: space-5 around, space-3 between, heading-3 title, body-sm ink text, «✕» space-6", () => {
    expect(rule(`${V2} .step-up-body`)).toMatchObject({
      gap: "var(--ws-space-3)",
      padding: "var(--ws-space-5) var(--ws-space-5) var(--ws-space-3)",
    });
    expect(rule(`${V2} .step-up-title`)["font-size"]).toBe("var(--ws-text-heading-3-size)");
    expect(rule(`${V2} .step-up-text`)).toMatchObject({
      color: "var(--ws-ink)",
      "font-size": "var(--ws-text-body-sm-size)",
    });
    expect(rule(`${V2} .step-up-close`)).toMatchObject({
      "min-width": "var(--ws-space-6)",
      "min-height": "var(--ws-space-6)",
      "border-radius": "var(--ws-radius-pill)",
    });
    expect(rule(".step-up-title")["font-size"]).toBe("var(--ws-text-heading-2-size)");
  });
});
