// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const css = readFileSync(fileURLToPath(new URL("../styles/components.css", import.meta.url)), "utf8");

describe("CMP-24@PoC ErrorState styles", () => {
  it("CMP-24@PoC AC5: the «area» kind is centred, and the error title is «loss»", () => {
    expect(css).toMatch(
      /\.ws-state\[data-placement="area"\] \{[^}]*align-items: center[^}]*text-align: center/,
    );
    expect(css).toMatch(/\.ws-state\[data-state="error"\] \.ws-state-title \{[^}]*color: var\(--ws-loss\)/);
  });
});
