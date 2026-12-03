// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { cssDeclarations } from "../tokens/index.ts";

const css = readFileSync(fileURLToPath(new URL("./components.css", import.meta.url)), "utf8");
const decls = cssDeclarations(css);

describe("CMP-53@PoC Card styles", () => {
  it("CMP-53@PoC AC3: a card has no coloured stripe on any edge — a line border on all sides only, no side border, no pseudo-element, no inset side shadow", () => {
    const card = decls.filter((d) => /^\.ws-card(-raised)?(\s|$|:|\[)/.test(d.selector));
    expect(card.length).toBeGreaterThan(4);
    for (const d of card) {
      expect(d.selector, d.selector).not.toMatch(/::(before|after)/);
      expect(d.property, d.selector).not.toMatch(/^border-(left|right|top|bottom|inline|block)/);
      if (d.property === "box-shadow") expect(d.value, d.selector).not.toMatch(/inset/);
    }
    expect(card.find((d) => d.selector === ".ws-card" && d.property === "border")?.value).toBe(
      "1px solid var(--ws-line)",
    );
  });
});
