// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(fileURLToPath(new URL("../styles/components.css", import.meta.url)), "utf8");
const rule = (selector: string) =>
  css.match(new RegExp(`\\n${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{([^}]*)\\}`))?.[1] ?? "";

describe("CMP-05@PoC Switch styles", () => {
  it("CMP-05@PoC AC4: the thumb is centred on the vertical centre of the track by the track's own box, in both positions (the checked rule moves it along x only)", () => {
    const thumb = rule(".ws-switch-track::after");
    expect(thumb).toMatch(/inset-block:\s*0;/);
    expect(thumb).toMatch(/margin-block:\s*auto;/);
    expect(thumb).not.toMatch(/inset-block-start/);
    const checked = rule(".ws-switch input:checked + .ws-switch-track::after");
    expect(checked).toMatch(/transform:\s*translateX\(/);
    expect(checked).not.toMatch(/inset-block|margin-block|translateY/);
  });
});
