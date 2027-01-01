// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cssDeclarations } from "../tokens/index.ts";

/** #2736: the divider under design v2 tabs ends where the content ends, not at the edge of the focus room. */
const all = cssDeclarations(
  readFileSync(fileURLToPath(new URL("../styles/components.css", import.meta.url)), "utf8"),
);

describe("CMP-11@ds: the divider under the tabs", () => {
  it("is painted inset by the focus room on both sides, for card tabs and page tabs", () => {
    const image = all
      .filter(
        (d) =>
          d.selector === '[data-design="v2"] :is(.ws-tabs, .ws-page-tabs)' && d.property === "border-image",
      )
      .at(-1)
      ?.value.replace(/\s+/g, " ");
    expect(image).toContain("transparent var(--ws-space-1)");
    expect(image).toContain("var(--ws-line) var(--ws-space-1) calc(100% - var(--ws-space-1))");
    const padding = all.find(
      (d) => d.selector === '[data-design="v2"] .ws-tabs' && d.property === "padding",
    )?.value;
    expect(padding).toBe("var(--ws-space-1)");
  });
});
