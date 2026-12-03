// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { colors } from "../tokens/index.ts";

const css = readFileSync(fileURLToPath(new URL("../styles/components.css", import.meta.url)), "utf8");
const rule = (selector: string) =>
  css.match(new RegExp(`\\n${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`))?.[1] ?? "";

describe("CMP-59@PoC IconButton styles", () => {
  it("CMP-59@PoC AC1: the button has no border and the icon is `ink-muted` (566174, light)", () => {
    const button = rule(".ws-icon-button");
    expect(button).toMatch(/border:\s*0/);
    expect(button).toMatch(/background:\s*transparent/);
    expect(button).toMatch(/color:\s*var\(--ws-ink-muted\)/);
    expect(colors["ink-muted"].light).toBe("#566174");
  });

  it('CMP-59@PoC AC3: while its menu is open (aria-expanded="true") the button ground is `surface-300` (F1F1EF, light)', () => {
    expect(css).toMatch(
      /\.ws-icon-button\[aria-expanded="true"\] \{\s*background:\s*var\(--ws-surface-300\)/,
    );
    expect(colors["surface-300"].light.toUpperCase()).toBe("#F1F1EF");
  });

  it("CMP-59@PoC AC5: whatever the visible size, the hit area is 44 × 44 px (`touch-target`)", () => {
    const button = rule(".ws-icon-button");
    expect(button).toMatch(/min-width:\s*var\(--ws-touch-target\)/);
    expect(button).toMatch(/min-height:\s*var\(--ws-touch-target\)/);
  });
});
