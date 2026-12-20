// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(fileURLToPath(new URL("../styles/components.css", import.meta.url)), "utf8");
const rule = (selector: string) =>
  css.match(new RegExp(`\\n${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`))?.[1] ?? "";

describe("CMP-19@poc Banner styles", () => {
  it("CMP-19@poc AC4: the page banner is `surface-inset` with a 1 px `line` frame, radius `radius-md`, 16 px padding and no coloured edge", () => {
    const r = rule(".ws-banner");
    expect(r).toMatch(/background-color:\s*var\(--ws-surface-inset\)/);
    expect(r).toMatch(/border:\s*1px solid var\(--ws-line\)/);
    expect(r).toMatch(/border-radius:\s*var\(--ws-radius-banner, var\(--ws-radius-md\)\)/);
    expect(r).toMatch(/padding:\s*var\(--ws-space-4\)/);
    expect(css).not.toMatch(/\.ws-banner[^{]*\{[^}]*border-(inline|block|left|right|top|bottom)[a-z-]*:/);
    expect(rule('.ws-banner[data-variant="page"] .ws-banner-marker svg')).toMatch(
      /inline-size:\s*calc\(var\(--ws-space-4\) \+ var\(--ws-space-1\) \/ 2\)/,
    );
    expect(rule('.ws-banner[data-tone="warning"] .ws-banner-marker')).toMatch(
      /color:\s*var\(--ws-on-warning\)/,
    );
  });

  it("CMP-19@poc AC5: the inline banner keeps the frame and fill, pads 12 × 14 px and sets its text in `ink`", () => {
    expect(rule('.ws-banner[data-variant="inline"]')).toMatch(
      /padding:\s*var\(--ws-space-3\) calc\(var\(--ws-space-3\) \+ var\(--ws-space-1\) \/ 2\)/,
    );
    expect(rule('.ws-banner[data-tone="info"] .ws-banner-marker')).toMatch(/color:\s*var\(--ws-link\)/);
    expect(rule('.ws-banner[data-variant="inline"] .ws-banner-text')).toMatch(/color:\s*var\(--ws-ink\)/);
    // No tinted fill for the tones.
    expect(css).not.toMatch(/\.ws-banner\[data-tone[^{]*\{[^}]*background/);
  });

  it("CMP-19@poc «Будова»: «×» is 28 px with a 44 px target and a 3 px focus ring; the body is at least 200 px and wraps", () => {
    expect(rule(".ws-banner-close")).toMatch(
      /inline-size:\s*calc\(var\(--ws-space-5\) \+ var\(--ws-space-1\)\)/,
    );
    expect(rule(".ws-banner-close::after")).toMatch(/--ws-touch-target/);
    expect(rule(".ws-banner-close:focus-visible")).toMatch(/--ws-focus-ring-width/);
    expect(rule(".ws-banner-body")).toMatch(
      /min-inline-size:\s*calc\(var\(--ws-space-8\) \* 3 \+ var\(--ws-space-2\)\)/,
    );
    expect(rule(".ws-banner-body")).toMatch(/overflow-wrap:\s*anywhere/);
  });
});
