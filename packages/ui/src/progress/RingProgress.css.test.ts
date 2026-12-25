// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { colors, contrastRatio, cssDeclarations, DESIGNS, designTokens, THEMES } from "../tokens/index.ts";

/** CMP-49@ds FR 1–2, AC 5 on the stylesheet: the ring, read as roles. */
const all = cssDeclarations(
  readFileSync(fileURLToPath(new URL("../styles/components.css", import.meta.url)), "utf8"),
);
const rule = (selector: string, atRule?: string) => {
  const out: Record<string, string> = {};
  for (const d of all)
    if (d.selector === selector && (atRule ? d.atRules.includes(atRule) : d.atRules.length === 0))
      out[d.property] = d.value;
  return out;
};

describe("CMP-49@ds: the ring (stylesheet)", () => {
  it("CMP-49@ds AC5: track and arc are 8 px (`space-2`), the track `surface-300` without a border, the arc with round caps", () => {
    const both = rule(".ws-ring-track, .ws-ring-arc");
    expect(both["fill"]).toBe("none");
    expect(both["stroke-width"]).toBe("var(--ws-space-2)");
    expect(rule(".ws-ring-track")["stroke"]).toBe("var(--ws-surface-300)");
    expect(rule(".ws-ring-graphic")["border"]).toBeUndefined();
    const arc = rule(".ws-ring-arc");
    expect(arc["stroke"]).toBe("var(--ws-ring-arc)");
    expect(arc["stroke-linecap"]).toBe("round");
    expect(arc["transition"]).toBeUndefined();
  });

  it("CMP-49@ds AC5: the centre is 22/28 px, weight 600, in the amount font with tabular digits", () => {
    const value = rule(".ws-ring-value");
    expect(value["font-family"]).toBe("var(--ws-text-ring-value-family)");
    expect(value["font-size"]).toBe("var(--ws-text-ring-value-size)");
    expect(value["line-height"]).toBe("var(--ws-text-ring-value-line)");
    expect(value["font-weight"]).toBe("var(--ws-text-ring-value-weight)");
    expect(value["font-variant-numeric"]).toBe("tabular-nums");
    for (const design of DESIGNS) {
      const token = designTokens(design).typeStyles["ring-value"]!;
      expect(token).toMatchObject({ family: "display", size: 22, lineHeight: 28, weight: 600 });
    }
  });

  it("CMP-49@ds FR 1: the label is 14/20 in 500, centred, 8 px under the ring", () => {
    expect(rule(".ws-ring")["gap"]).toBe("var(--ws-space-2)");
    const label = rule(".ws-ring-label");
    expect(label["font-size"]).toBe("var(--ws-text-body-sm-size)");
    expect(label["line-height"]).toBe("var(--ws-text-body-sm-line)");
    expect(label["font-weight"]).toBe("500");
    expect(label["text-align"]).toBe("center");
  });

  it("CMP-49@ds FR 2: a link ring has the 3 px `focus` ring", () => {
    const focus = rule("a.ws-ring:focus-visible");
    expect(focus["outline"]).toBe("var(--ws-focus-ring-width) solid var(--ws-focus-ring-color)");
    expect(focus["outline-offset"]).toBe("var(--ws-focus-ring-offset)");
  });

  it("CMP-49@ds AC3: a `brand` arc keeps 3 : 1 against its track in both themes", () => {
    for (const theme of THEMES)
      expect(contrastRatio(colors.brand[theme], colors["surface-300"][theme])).toBeGreaterThanOrEqual(3);
  });

  it("CMP-49@ds AC3: forced colours keep the arc and the track apart", () => {
    const at = "@media (forced-colors: active)";
    expect(rule(".ws-ring-track", at)["stroke"]).toBe("GrayText");
    expect(rule(".ws-ring-arc", at)["stroke"]).toBe("Highlight");
    expect(rule(".ws-ring-track", at)["stroke-width"]).toBe("calc(var(--ws-space-1) / 2)");
  });
});
