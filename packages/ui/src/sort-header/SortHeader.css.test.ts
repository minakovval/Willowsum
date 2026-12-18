// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { colors, contrastRatio, cssDeclarations } from "../tokens/index.ts";

/** CMP-77@ui-base SortHeader on the stylesheet (jsdom does not resolve `var(--ws-…)`): look, touch target, focus. */
const css = readFileSync(fileURLToPath(new URL("../styles/components.css", import.meta.url)), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);
function rule(selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of cssDeclarations(css)) if (d.selector === selector) out[d.property] = d.value;
  return out;
}

describe("CMP-77@ui-base SortHeader styles", () => {
  it("CMP-77@ui-base FR 3: no frame and no fill, the text style of the heading row is inherited, the touch target is kept without a taller row", () => {
    expect(rule(".ws-sort-header")).toMatchObject({
      padding: "0",
      border: "0",
      background: "transparent",
      color: "inherit",
      font: "inherit",
      "letter-spacing": "inherit",
      "text-transform": "inherit",
      "min-block-size": "var(--ws-touch-target)",
      "margin-block": "calc(var(--ws-space-3) * -1 - var(--ws-space-1) / 2)",
    });
  });

  it("CMP-77@ui-base FR 1: the active column is ink, the indicator of an inactive one is ink-muted", () => {
    const active = cssDeclarations(css).find(
      (d) =>
        d.property === "color" &&
        d.selector.includes('.ws-sort-header[data-sort="asc"]') &&
        d.selector.includes('.ws-sort-header[data-sort="desc"]'),
    );
    expect(active?.value).toBe("var(--ws-ink)");
    expect(rule('.ws-sort-header[data-sort="none"] .ws-sort-header-arrow').color).toBe("var(--ws-ink-muted)");
    expect(contrastRatio(colors["ink-muted"].light, colors["surface-300"].light)).toBeGreaterThanOrEqual(3);
  });

  it("CMP-77@ui-base FR 1: focus is the 3 px ring of the tokens, also fixed with data-state in the gallery", () => {
    const ring = cssDeclarations(css).filter(
      (d) =>
        d.property === "outline" &&
        d.selector.replace(/\s+/g, " ").includes('.ws-sort-header[data-state="focus"]') &&
        d.selector.includes(".ws-sort-header:focus-visible"),
    );
    expect(ring).toHaveLength(1);
    expect(ring[0]!.value).toBe("var(--ws-focus-ring-width) solid var(--ws-focus-ring-color)");
  });
});
