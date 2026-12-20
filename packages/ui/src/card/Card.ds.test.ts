// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cssDeclarations } from "../tokens/index.ts";

/** DS-09@ds FR 4 on the card (release ds, row C4a part 2): `radius-card` in design v2, the card's own radius in design v1. */
const all = cssDeclarations(
  readFileSync(fileURLToPath(new URL("../styles/components.css", import.meta.url)), "utf8"),
);
const value = (selector: string, property: string) =>
  all.find((d) => d.selector === selector && d.property === property && d.atRules.length === 0)?.value;

describe("DS-09@ds FR 4: the card radius", () => {
  it("DS-09@ds FR 4: every card, the state card too, takes `radius-card` in design v2 and keeps its v1 radius (`radius-md`, 12 px for a state card) in design v1", () => {
    expect(value(`[data-design="v2"]`, "--ws-card-radius")).toBe("var(--ws-radius-card)");
    expect(value(`[data-design="v1"]`, "--ws-card-radius")).toBe("initial");
    expect(value(".ws-card", "border-radius")).toBe("var(--ws-card-radius, var(--ws-radius-md))");
    expect(value('.ws-card[data-kind="state"]', "border-radius")).toBe(
      "var(--ws-card-radius, var(--ws-space-3))",
    );
  });
});
