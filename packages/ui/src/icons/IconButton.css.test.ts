// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { asDesignV1 } from "../tokens/index.ts";

const sheet = (name: string) =>
  readFileSync(fileURLToPath(new URL(`../styles/${name}`, import.meta.url)), "utf8");
/** Design v1 (asked for by name; the default is v2); design v2 sizes: button/Button.ds.css.test.ts. */
const css = asDesignV1(sheet("components.css"), sheet("tokens.css"));
const rule = (selector: string) =>
  css.match(new RegExp(`\\n${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`))?.[1] ?? "";

describe("CMP-59@poc IconButton styles", () => {
  it("CMP-59@poc AC1: the button has no border and the icon is `ink-muted` (566174, light)", () => {
    const button = rule(".ws-icon-button");
    expect(button).toMatch(/border:\s*0/);
    expect(button).toMatch(/background:\s*transparent/);
    expect(button).toMatch(/color:\s*var\(--ws-ink-muted\)/);
  });

  it('CMP-59@poc AC3: while its menu is open (aria-expanded="true") the button ground is `surface-300` (F1F1EF, light)', () => {
    expect(css).toMatch(
      /\.ws-icon-button\[aria-expanded="true"\] \{\s*background:\s*var\(--ws-surface-300\)/,
    );
  });

  it("CMP-59@poc AC5: whatever the visible size (32 px, 28 px compact), the hit area is 44 × 44 px (`touch-target`)", () => {
    const button = rule(".ws-icon-button");
    expect(button).toMatch(/min-width:\s*var\(--ws-space-6\)/);
    expect(button).toMatch(/min-height:\s*var\(--ws-space-6\)/);
    expect(rule(".ws-icon-button-compact")).toMatch(
      /min-width:\s*calc\(var\(--ws-space-5\) \+ var\(--ws-space-1\)\)/,
    );
    const hit = rule(".ws-icon-button::after");
    expect(hit).toMatch(/width:\s*var\(--ws-touch-target\)/);
    expect(hit).toMatch(/height:\s*var\(--ws-touch-target\)/);
  });

  it("DS-24@poc FR 4: an inactive (aria-disabled) button looks inactive like Button — 35 % opacity, not-allowed cursor, no hover ground", () => {
    expect(css).toMatch(
      /\.ws-icon-button\[aria-disabled="true"\],\s*\.ws-icon-button\[aria-disabled="true"\]:hover \{\s*background:\s*transparent;\s*opacity:\s*0\.35;\s*cursor:\s*not-allowed;/,
    );
  });
});
