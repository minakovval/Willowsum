import { describe, expect, it } from "vitest";
import { parseSvg, svgFromNode, type GlyphNode } from "./registry.ts";

describe("icon registry: attribute values cannot break out of their attribute (security review #2111)", () => {
  it("a quote, «<» or «&» in a geometry value round-trips as data and adds no attribute", () => {
    const node: GlyphNode = [
      ["path", { d: 'M1 1" onload="alert(1)' }],
      ["circle", { cx: "1<2&", cy: "3", r: "1" }],
    ];
    const text = svgFromNode(node);
    expect(text).not.toMatch(/onload="/);
    expect(parseSvg("x", text)).toEqual(node);
  });
});
