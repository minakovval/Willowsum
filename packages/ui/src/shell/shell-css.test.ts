// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { layout } from "../tokens/index.ts";

/** CMP-69@ds, UX-09@ds, GRID-00@ds FR 14: shell styles. */
const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8");
const css = read("../styles/shell.css");
const tokens = read("../styles/tokens.css");
const rule = (selector: string) =>
  css.match(
    new RegExp(`(?:^|\\n|\\} )${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`),
  )?.[1] ?? "";

describe("shell styles", () => {
  it("CMP-69@ds FR 5, AC5; UX-09@ds FR 16, AC12, AC13: the header sticks and scroll padding keeps focus from under it; the row of pages scrolls away", () => {
    expect(rule(".ws-header")).toMatch(/position:\s*sticky/);
    expect(rule(".ws-header")).toMatch(/height:\s*var\(--ws-shell-header-height\)/);
    expect(rule(".ws-subnav")).not.toMatch(/position/);
    expect(rule(":root:has(.ws-header)")).toMatch(/--ws-shell-sticky-top:\s*var\(--ws-shell-header-height\)/);
    expect(rule(":root:has(.ws-header)")).toMatch(/scroll-padding-top:\s*var\(--ws-shell-sticky-top\)/);
    // The window scrolls: a wrapper with its own overflow would unstick the header and the page's bars.
    for (const selector of [".ws-shell", ".ws-main", ".ws-main-inner"])
      expect(rule(selector), selector).not.toMatch(/overflow/);
  });

  it("CMP-69@ds «Форми і розміри»: header, row, pill, avatar and menu sizes come from the layout tokens", () => {
    for (const [name, px] of [
      ["shell-header-height", 68],
      ["shell-row-height", 48],
      ["shell-pill-height", 32],
      ["shell-avatar", 36],
      ["shell-menu-width", 300],
      ["shell-menu-tile", 30],
    ] as const) {
      expect(layout[name], name).toBe(px);
      expect(tokens).toContain(`--ws-${name}: ${px}px;`);
      expect(css, name).toContain(`var(--ws-${name})`);
    }
  });

  it("CMP-69@ds FR 1: the current section is ink, 600, with a 2 px line; the current page is a surface-300 pill in ink, 600", () => {
    const top = rule('.ws-nav-top-item[aria-current="true"]');
    expect(top).toMatch(/color:\s*var\(--ws-ink\)/);
    expect(top).toMatch(/font-weight:\s*600/);
    const line = rule('.ws-nav-top-item[aria-current="true"]::after');
    expect(line).toMatch(/height:\s*2px/);
    expect(line).toMatch(/background:\s*var\(--ws-ink\)/);
    expect(css).toMatch(/\.ws-nav-subitem\[aria-current="page"\] \{\s*background: var\(--ws-surface-300\);/);
    const page = css.match(/\n\.ws-nav-subitem\[aria-current="page"\] \{\n\s*color([^}]*)\}/)![0];
    expect(page).toMatch(/color:\s*var\(--ws-ink\)/);
    expect(page).toMatch(/font-weight:\s*600/);
  });

  it("CMP-69@ds FR 4; UX-09@ds FR 11: the count is a plain ink-muted number without a pill, never amber", () => {
    const badge = rule(".ws-nav-badge");
    expect(badge).toMatch(/color:\s*var\(--ws-ink-muted\)/);
    expect(badge).not.toMatch(/background/);
    expect(badge).not.toMatch(/radius/);
    expect(css).not.toMatch(/accent/);
  });

  it("GRID-00@ds FR 14; UX-09@ds FR 12: the 32 px pill and the 40 px «+ Додати» keep a 44 px hit area, as do the brand, the sections and the space block", () => {
    expect(tokens).toContain(`--ws-touch-target: ${layout["touch-target"]}px;`);
    for (const selector of [".ws-nav-subitem::after", ".ws-nav-add::after"])
      expect(rule(selector), selector).toMatch(/var\(--ws-touch-target\)/);
    for (const selector of [".ws-header-brand", ".ws-nav-profile", ".ws-menu-add .ws-menu-item"])
      expect(rule(selector), selector).toMatch(/min-height:\s*var\(--ws-touch-target\)/);
    // The sections keep equal gaps between their words (canvas DS16): the 44 px are a hit area, not the box.
    expect(rule(".ws-nav-top-item::before")).toContain("width: max(100%, var(--ws-touch-target))");
    expect(rule(".ws-nav-top-item")).not.toMatch(/min-width/);
  });

  it("UX-09@ds FR 17, FR 18: canvas DS16: a space has a light tinted letter, the person a dark round one; the current space row is shaded", () => {
    expect(rule(".ws-nav-profile > .ws-avatar,\n.ws-menu-avatar")).toContain(
      "background: var(--ws-brand-tint)",
    );
    expect(rule(".ws-nav-profile > .ws-avatar,\n.ws-menu-avatar")).toContain("color: var(--ws-brand)");
    expect(rule(".ws-menu-header .ws-avatar")).toContain("border-radius: 50%");
    expect(rule(".ws-avatar")).toContain("background: var(--ws-brand)");
    expect(rule('.ws-menu-profile .ws-menu-item[aria-current="true"]')).toContain(
      "background: var(--ws-surface-300)",
    );
  });

  it("DS-14@ds FR 3; GRID-00@ds: the main area draws a ring only after the skip link; controls keep theirs", () => {
    expect(rule(".ws-main:focus:not([data-skip-target])")).toContain("outline: none");
  });

  it("UX-09@ds FR 4: no rule is left for a side panel, a rail or a shifted body", () => {
    expect(css).not.toMatch(
      /sidebar-width|ws-nav-width|ws-nav-sidebar|ws-nav-rail|ws-shell-body|data-collapsed/,
    );
  });
});
