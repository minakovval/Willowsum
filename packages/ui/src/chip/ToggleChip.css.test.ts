// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { colors, space } from "../tokens/index.ts";

const css = readFileSync(fileURLToPath(new URL("../styles/components.css", import.meta.url)), "utf8");
const rule = (selector: string) =>
  css.match(new RegExp(`\\n${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`))?.[1] ?? "";

describe("CMP-64@PoC ToggleChip styles", () => {
  it("CMP-64@PoC AC3: the chip is 32 px high; on it is tint-info EEF2F7 with brand 0B2545 text of weight 600 (light)", () => {
    expect(rule(".ws-toggle-chip")).toMatch(/min-block-size:\s*var\(--ws-space-6\)/);
    expect(space["space-6"]).toBe(32);
    const on = rule('.ws-toggle-chip[aria-pressed="true"]');
    expect(on).toMatch(/background:\s*var\(--ws-tint-info\)/);
    expect(on).toMatch(/color:\s*var\(--ws-brand\)/);
    expect(on).toMatch(/font-weight:\s*600/);
    expect(colors["tint-info"].light.toUpperCase()).toBe("#EEF2F7");
    expect(colors.brand.light.toUpperCase()).toBe("#0B2545");
  });

  it("DS-06@PoC AC2: the on chip keeps the control border, because tint-info on the page is only 1.09:1", () => {
    expect(rule('.ws-toggle-chip[aria-pressed="true"]')).not.toMatch(/border-color/);
    expect(rule(".ws-toggle-chip")).toMatch(/border:\s*1px solid var\(--ws-border-control\)/);
  });
});
