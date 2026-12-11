// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(fileURLToPath(new URL("../styles/shell.css", import.meta.url)), "utf8");

describe("DS-12@PoC FR 6: the «…» of a row — styles", () => {
  it("DS-12@PoC FR 6: the «…» is hidden until the row is hovered or focused — through opacity, so its place stays reserved", () => {
    expect(css).toMatch(/\.ws-row-actions--reveal \.ws-icon-button \{[^}]*opacity:\s*0;/);
    expect(css).not.toMatch(/\.ws-row-actions--reveal \.ws-icon-button \{[^}]*display:\s*none/);
    expect(css).not.toMatch(/\.ws-row-actions--reveal \.ws-icon-button \{[^}]*visibility:\s*hidden/);
  });

  it("DS-12@PoC FR 6: hover on the list row or the table row, focus inside it, an open menu and the button's own focus show the «…»", () => {
    const shown = css.match(/([^{}]*)\{\s*opacity:\s*1;\s*\}/g)?.join("") ?? "";
    for (const part of [
      ".ws-list-row-template:hover",
      ".ws-list-row-template:focus-within",
      ".ws-dtable-row:hover",
      ".ws-dtable-row:focus-within",
      '.ws-row-actions--reveal .ws-icon-button[aria-expanded="true"]',
      ".ws-row-actions--reveal .ws-icon-button:focus-visible",
    ]) {
      expect(shown, part).toContain(part);
    }
  });

  it("DS-12@PoC FR 6: on touch screens (no hover) the «…» is always visible", () => {
    expect(css).toMatch(
      /@media \(hover: none\) \{\s*\.ws-row-actions--reveal \.ws-icon-button \{\s*opacity:\s*1;/,
    );
  });
});
