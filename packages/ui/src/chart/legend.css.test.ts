// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/** DS-07: a legend key has the look of what it names — a solid column is not keyed by a dot pattern. */
const css = readFileSync(fileURLToPath(new URL("../styles/components.css", import.meta.url)), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({
  selectors: m[1]!.split(",").map((s) => s.trim()),
  body: m[2]!,
}));
const declaring = (body: RegExp) => rules.filter((r) => body.test(r.body)).flatMap((r) => r.selectors);

describe("CHT-00@poc: the legend keys (NFR-08 FR 4)", () => {
  it("CHT-00@poc: the dot pattern is given to the dotted key only", () => {
    const dotted = declaring(/radial-gradient\(circle at 50% 50%, var\(--ws-chart-tone\)/);
    expect(dotted).toContain(".ws-chart-swatch.ws-chart-swatch--dotted");
    expect(dotted.filter((s) => /swatch|legend/.test(s) && !s.includes("swatch--dotted"))).toEqual([]);
  });

  it("BUD-06@poc FR 7: the key of the columns against a plan is filled like the columns", () => {
    const fill = "color-mix(in srgb, var(--ws-chart-tone) 82%, var(--ws-ink))";
    const filled = rules.filter((r) => r.body.includes(fill)).flatMap((r) => r.selectors);
    expect(filled).toContain(".ws-chart-target-fill");
    expect(filled).toContain(".ws-chart-swatch.ws-chart-swatch--target");
  });
});
