// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/** CMP-61@PoC «Будова» (board Е-1, rule 4, redesign note 7): even spacing of the menu of a row. */
const css = readFileSync(fileURLToPath(new URL("../styles/shell.css", import.meta.url)), "utf8");
const rule = (selector: string) =>
  css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";

describe("CMP-61@PoC menu spacing (Е-1, note 7)", () => {
  it("CMP-61@PoC FR Будова: the panel has 6 px of padding from its edge to the items", () => {
    expect(rule(".ws-menu")).toMatch(/padding:\s*calc\(var\(--ws-space-1\) \* 1\.5\)/);
  });
  it("CMP-61@PoC FR Будова: an item is 36 px high (space-6 + space-1), 44 px only on touch screens", () => {
    expect(rule(".ws-menu-item")).toMatch(/min-height:\s*calc\(var\(--ws-space-6\) \+ var\(--ws-space-1\)\)/);
    expect(css).toMatch(/\(pointer: coarse\) \{\s*\.ws-menu-item \{\s*min-height: var\(--ws-touch-target\);/);
  });
  it("CMP-61@PoC FR Будова: the separator spans the full menu width with 4 px above and below", () => {
    const sep = rule(".ws-menu-separator");
    expect(sep).toMatch(/margin:\s*var\(--ws-space-1\) calc\(var\(--ws-space-1\) \* -1\.5\)/);
  });
  it("CMP-61@PoC FR Будова: the focus ring of an item is drawn inside the item", () => {
    expect(rule(".ws-menu-item:focus-visible")).toMatch(
      /outline-offset:\s*calc\(var\(--ws-focus-ring-width\) \* -1\)/,
    );
  });
});
