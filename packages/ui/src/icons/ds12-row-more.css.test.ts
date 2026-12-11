import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// The vitest root is packages/ui.
const css = readFileSync(resolve(process.cwd(), "src/styles/shell.css"), "utf8");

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
      /@media \(hover: none\), \(pointer: coarse\) \{\s*\.ws-row-actions--reveal \.ws-icon-button \{\s*opacity:\s*1;/,
    );
  });
});

describe("DS-12@PoC FR 6: the «…» of a row — computed style", () => {
  const mount = (expanded: boolean) => {
    const style = document.createElement("style");
    style.textContent = css;
    document.head.append(style);
    document.body.innerHTML = `<div class="ws-list-row-template"><span class="ws-row-actions"><span class="ws-row-actions ws-row-actions--reveal"><button class="ws-icon-button" aria-expanded="${expanded}"></button></span></span></div>`;
    return { button: document.querySelector<HTMLElement>("button")!, style };
  };

  it("DS-12@PoC FR 6: at rest the «…» is transparent but still takes its place (not display: none)", () => {
    const { button, style } = mount(false);
    const computed = getComputedStyle(button);
    expect(computed.opacity).toBe("0");
    expect(computed.display).not.toBe("none");
    style.remove();
  });

  it("DS-12@PoC FR 6: with its menu open the «…» is fully visible", () => {
    const { button, style } = mount(true);
    expect(getComputedStyle(button).opacity).toBe("1");
    style.remove();
  });
});
