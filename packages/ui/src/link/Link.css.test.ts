// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { colors, contrastRatio, cssDeclarations, layout } from "../tokens/index.ts";

/** CMP-75@ui-base Link on the stylesheet (jsdom does not resolve `var(--ws-…)`): states, hit area, contrast. */
const css = readFileSync(fileURLToPath(new URL("../styles/components.css", import.meta.url)), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);
function rule(selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of cssDeclarations(css)) if (d.selector === selector) out[d.property] = d.value;
  return out;
}

describe("CMP-75@ui-base Link styles", () => {
  it("CMP-75@ui-base FR 1: rest has no frame or fill, an underline with a 0.15 em offset, the link colour", () => {
    expect(rule(".ws-text-link")).toMatchObject({
      padding: "0",
      border: "0",
      background: "transparent",
      color: "var(--ws-link)",
      font: "inherit",
      "text-decoration": "underline",
      "text-underline-offset": "0.15em",
    });
  });

  it("CMP-75@ui-base FR 1: hover thickens the underline, the muted kind goes ink-muted to ink, full width fills the container", () => {
    expect(rule('.ws-text-link:not(:disabled):hover, .ws-text-link[data-state="hover"]')).toMatchObject({
      "text-decoration-thickness": "2px",
    });
    expect(rule(".ws-text-link-muted").color).toBe("var(--ws-ink-muted)");
    expect(
      rule('.ws-text-link-muted:not(:disabled):hover, .ws-text-link-muted[data-state="hover"]').color,
    ).toBe("var(--ws-ink)");
    expect(rule(".ws-text-link-full")).toMatchObject({ "inline-size": "100%" });
  });

  it("CMP-75@ui-base AC5: focus-visible is a 3 px ring with a 2 px offset", () => {
    expect(rule('.ws-text-link:focus-visible, .ws-text-link[data-state="focus"]')).toMatchObject({
      outline: "var(--ws-focus-ring-width) solid var(--ws-focus)",
      "outline-offset": "var(--ws-focus-ring-offset)",
    });
  });

  it("CMP-75@ui-base AC4: disabled is disabled-ink with the not-allowed cursor", () => {
    expect(rule(".ws-text-link:disabled")).toMatchObject({
      color: "var(--ws-disabled-ink)",
      cursor: "not-allowed",
    });
  });

  it("CMP-75@ui-base AC5: a standalone link has a centred ::after hit area of at least the touch target, out of the layout; a running-text link has none", () => {
    expect(layout["touch-target"]).toBe(44);
    expect(rule(".ws-text-link:not(.ws-text-link-inline)::after")).toMatchObject({
      position: "absolute",
      top: "50%",
      left: "50%",
      transform: "translate(-50%, -50%)",
      width: "max(100%, var(--ws-touch-target))",
      height: "max(100%, var(--ws-touch-target))",
    });
    expect(rule(".ws-text-link")).not.toHaveProperty("overflow");
  });

  it("CMP-75@ui-base FR 5: link and ink-muted text on the page surface reach 4.5 : 1 in the light theme", () => {
    for (const fg of ["link", "ink-muted"] as const)
      expect(contrastRatio(colors[fg].light, colors["surface-200"].light)).toBeGreaterThanOrEqual(4.5);
  });

  it("CMP-75@ui-base EC2: a very long text wraps and keeps its underline: no nowrap, ellipsis or clipping on the link rules", () => {
    const own = cssDeclarations(css).filter((d) => d.selector.includes("ws-text-link"));
    expect(rule(".ws-text-link")["text-decoration"]).toBe("underline");
    expect(
      own.map((d) => d.property).filter((p) => /white-space|text-overflow|overflow|line-clamp/.test(p)),
    ).toEqual([]);
  });
});
