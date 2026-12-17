// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cssDeclarations } from "../tokens/index.ts";

/** CMP-76@ui-base Disclosure on the stylesheet (jsdom does not resolve `var(--ws-…)`): look and focus ring. */
const css = readFileSync(fileURLToPath(new URL("../styles/components.css", import.meta.url)), "utf8").replace(
  /\/\*[\s\S]*?\*\//g,
  "",
);
function rule(selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const d of cssDeclarations(css)) if (d.selector === selector) out[d.property] = d.value;
  return out;
}

describe("CMP-76@ui-base Disclosure styles", () => {
  it("CMP-76@ui-base FR 3: no frame, no fill, inherited font; the base has zero specificity so the page's layout class wins", () => {
    expect(rule(":where(.ws-disclosure:not(.ws-disclosure-toggle))")).toMatchObject({
      padding: "0",
      border: "0",
      background: "transparent",
      color: "inherit",
      font: "inherit",
      cursor: "pointer",
    });
  });

  it("CMP-76@ui-base FR 1: the row is full width with a touch-target height and no overlap (44 px is the box itself, not an overhang)", () => {
    expect(rule(":where(.ws-disclosure-row)")).toMatchObject({
      "inline-size": "100%",
      "min-block-size": "var(--ws-touch-target)",
    });
    // The inline kind sits in running content (a table cell); its page sets the height it has now.
    expect(rule(":where(.ws-disclosure-inline)")).toEqual({});
    expect(css).not.toMatch(/\.ws-disclosure[^{]*::after/);
  });

  it("CMP-76@ui-base FR 1: focus is a 3 px ring with a 2 px offset (DS-14), inside with -3 px on the full-width row", () => {
    const focus = rule('.ws-disclosure:focus-visible, .ws-disclosure[data-state="focus"]');
    expect(focus).toMatchObject({
      outline: "var(--ws-focus-ring-width) solid var(--ws-focus-ring-color)",
      "outline-offset": "var(--ws-focus-ring-offset)",
    });
    expect(
      rule('.ws-disclosure-row:focus-visible, .ws-disclosure-row[data-state="focus"]')["outline-offset"],
    ).toBe("calc(var(--ws-focus-ring-width) * -1)");
  });

  it("CMP-76@ui-base EC1: a disabled disclosure uses disabled-ink", () => {
    expect(rule(".ws-disclosure:disabled")).toMatchObject({ color: "var(--ws-disabled-ink)" });
  });
});
