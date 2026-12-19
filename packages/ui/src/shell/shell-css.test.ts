// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { layout } from "../tokens/index.ts";

/** CMP-69@poc, UX-09@poc item 11, GRID-00@poc item 14: shell styles. */
const css = readFileSync(fileURLToPath(new URL("../styles/shell.css", import.meta.url)), "utf8");
const rule = (selector: string) =>
  css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";

const tokens = readFileSync(fileURLToPath(new URL("../styles/tokens.css", import.meta.url)), "utf8");

describe("shell styles", () => {
  it("UX-09@poc FR 4: the sidebar is 212 px wide and the shell takes its width from that token; the collapsed rail is 64 px (FR 17)", () => {
    expect(tokens).toContain(`--ws-sidebar-width: ${layout["sidebar-width"]}px;`);
    expect(tokens).toContain(`--ws-rail-width: ${layout["rail-width"]}px;`);
    expect(rule(".ws-nav-sidebar")).toMatch(/width:\s*var\(--ws-nav-width\)/);
  });

  it("UX-09@poc FR 13: every navigation target — L1 and L2 items, profile, «+ Додати», the menu items and the rail handle — keeps a 44 px target", () => {
    expect(tokens).toContain(`--ws-touch-target: ${layout["touch-target"]}px;`);
    for (const selector of [".ws-nav-item", ".ws-nav-profile", ".ws-nav-expand"])
      expect(rule(selector), selector).toMatch(/min-(height|width):\s*var\(--ws-touch-target\)/);
  });

  it("UX-09@poc FR 17: on the collapsed rail the edge is highlighted on hover and the round «›» handle appears; names show as tooltips", () => {
    expect(rule(".ws-nav-edge:hover,\n.ws-nav-edge:focus-within") || css).toMatch(
      /border-inline-start-color:\s*var\(--ws-brand-2\)/,
    );
    expect(rule(".ws-nav-expand")).toMatch(/border-radius:\s*var\(--ws-radius-pill\)/);
    expect(css).toMatch(/\.ws-nav-edge:hover \.ws-nav-expand[^{]*\{[^}]*opacity:\s*1/);
    expect(css).toMatch(/\.ws-nav-item:hover \.ws-nav-label[^{]*\{[^}]*opacity:\s*1/);
  });

  it("CMP-69 AC1: the current item has the surface-300 background (F1F1EF in the light theme)", () => {
    expect(rule('.ws-nav-item[aria-current="page"]')).toMatch(/background:\s*var\(--ws-surface-300\)/);
  });

  it("CMP-69 AC1: the current L1 item has brand text, the current L2 item brand on surface-100", () => {
    expect(rule('.ws-nav-item[aria-current="page"]')).toMatch(/color:\s*var\(--ws-brand\)/);
    const sub = rule('.ws-nav-subitem[aria-current="page"]');
    expect(sub).toMatch(/background:\s*var\(--ws-surface-100\)/);
    expect(sub).toMatch(/color:\s*var\(--ws-brand\)/);
  });

  it("CMP-69 AC4 / UX-09 item 11: the count is a plain ink-muted number without a pill, never amber", () => {
    const badge = rule(".ws-nav-badge");
    expect(badge).toMatch(/color:\s*var\(--ws-ink-muted\)/);
    expect(badge).not.toMatch(/background/);
    expect(badge).not.toMatch(/radius/);
    expect(css).not.toMatch(/accent/);
  });

  it("CMP-69 (canvas P0): white sidebar, 44 px L1 items with a 4 px radius", () => {
    expect(rule(".ws-nav-sidebar")).toMatch(/background:\s*var\(--ws-surface-200\)/);
    const item = rule(".ws-nav-item");
    expect(item).toMatch(/min-height:\s*var\(--ws-touch-target\)/);
    expect(item).toMatch(/border-radius:\s*var\(--ws-radius-sm\)/);
  });

  it("CMP-69 / UX-09 items 4, 16: sidebar 212 px, collapsed rail 64 px, from the layout tokens", () => {
    expect(rule(".ws-shell")).toMatch(/--ws-nav-width:\s*var\(--ws-sidebar-width\)/);
    expect(rule('.ws-shell[data-collapsed="true"]')).toMatch(/--ws-nav-width:\s*var\(--ws-rail-width\)/);
  });

  it("GRID-00 item 14: navigation targets keep the 44 px touch target", () => {
    expect(rule(".ws-nav-item::after")).toMatch(/inset-block/);
    expect(rule(".ws-nav-expand")).toMatch(/min-height:\s*var\(--ws-touch-target\)/);
    expect(rule(".ws-nav-profile")).toMatch(/min-height:\s*var\(--ws-touch-target\)/);
    // The menu items are 36 px, and 44 px on touch screens: CMP-61@poc «Будова»; board Е-1.
    expect(css).toMatch(
      /@media \(hover: none\), \(pointer: coarse\) \{\s*\.ws-menu-item \{\s*min-height: var\(--ws-touch-target\);/,
    );
  });

  it("CMP-69@poc AC7 (П-4): the group label is a small ink-muted caption in capitals; groups are separated by a thin line in the rail", () => {
    const group = rule(".ws-nav-group");
    expect(group).toMatch(/color:\s*var\(--ws-ink-muted\)/);
    expect(group).toMatch(/text-transform:\s*uppercase/);
    expect(rule('.ws-shell[data-collapsed="true"] .ws-nav-section + .ws-nav-section')).toMatch(
      /border-block-start:\s*1px solid var\(--ws-line\)/,
    );
    // The label leaves the rail visually but stays in the DOM as the list's name.
    expect(rule('.ws-shell[data-collapsed="true"] .ws-nav-group')).toMatch(/clip-path:\s*inset\(50%\)/);
  });

  it("CMP-69@poc rail, UX-09 № 46: the corner badge sits on the icon and shows only in the rail; the full count and the tooltip text appear only there", () => {
    expect(rule(".ws-nav-badge-corner,\n.ws-nav-tip-extra")).toMatch(/display:\s*none/);
    const corner = rule('.ws-shell[data-collapsed="true"] .ws-nav-badge-corner');
    expect(corner).toMatch(/position:\s*absolute/);
    expect(corner).toMatch(/border-radius:\s*var\(--ws-radius-pill\)/);
    expect(rule('.ws-shell[data-collapsed="true"] .ws-nav-badge')).toMatch(/display:\s*none/);
    expect(rule('.ws-shell[data-collapsed="true"] .ws-nav-tip-extra')).toMatch(/display:\s*inline/);
  });
});
