// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(fileURLToPath(new URL("../styles/components.css", import.meta.url)), "utf8");
const rule = (selector: string) =>
  css.match(new RegExp(`\\n${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`))?.[1] ?? "";

describe("CMP-18@PoC Badge styles", () => {
  it("CMP-18@PoC AC2: the plate is 20 px high with radius `radius-sm` (4 px) and no border", () => {
    const badge = rule(".ws-badge");
    expect(badge).toMatch(/block-size:\s*calc\(var\(--ws-space-4\) \+ var\(--ws-space-1\)\)/);
    expect(badge).toMatch(/border-radius:\s*var\(--ws-radius-sm\)/);
    expect(badge).not.toMatch(/border:|outline/);
  });

  it("CMP-18@PoC AC1, AC2, AC5, AC7: the tones paint only the tint pairs of the dictionary — loss on tint-negative, on-warning on tint-warning, gain on tint-positive; no amber", () => {
    expect(rule(".ws-badge-negative")).toMatch(
      /background:\s*var\(--ws-tint-negative\);\s*color:\s*var\(--ws-loss\)/,
    );
    expect(rule(".ws-badge-attention")).toMatch(
      /background:\s*var\(--ws-tint-warning\);\s*color:\s*var\(--ws-on-warning\)/,
    );
    expect(rule(".ws-badge-positive")).toMatch(
      /background:\s*var\(--ws-tint-positive\);\s*color:\s*var\(--ws-gain\)/,
    );
    for (const tone of ["positive", "negative", "attention", "info", "neutral"])
      expect(rule(`.ws-badge-${tone}`)).not.toMatch(/accent|#[0-9a-fA-F]{3,8}/);
  });

  it("CMP-18@PoC AC4: the plate may shrink to its container, and the label is cut with an ellipsis on one line", () => {
    expect(rule(".ws-badge")).toMatch(/max-inline-size:\s*100%/);
    expect(rule(".ws-badge")).toMatch(/white-space:\s*nowrap/);
    expect(rule(".ws-truncate")).toMatch(/text-overflow:\s*ellipsis/);
  });
});
