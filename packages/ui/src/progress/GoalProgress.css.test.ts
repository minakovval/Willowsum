// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cssDeclarations } from "../tokens/index.ts";

/** CMP-09@ds FR 2, AC 4 on the stylesheet (release ds, row C4a part 1): the goal bar, read as roles. */
const all = cssDeclarations(
  readFileSync(fileURLToPath(new URL("../styles/components.css", import.meta.url)), "utf8"),
);
const rule = (selector: string) => {
  const out: Record<string, string> = {};
  for (const d of all) if (d.selector === selector && d.atRules.length === 0) out[d.property] = d.value;
  return out;
};

describe("CMP-09@ds FR 2: the goal bar (stylesheet)", () => {
  it("CMP-09@ds AC4: the bar is a 6 px pill (1,5 × the 4 px step) on `surface-300`, without a border; the fill is a pill too", () => {
    const track = rule(".ws-goal-track");
    expect(track["block-size"]).toBe("calc(var(--ws-space-1) + var(--ws-space-1) / 2)");
    expect(track["border-radius"]).toBe("var(--ws-radius-pill)");
    expect(track["background-color"]).toBe("var(--ws-surface-300)");
    expect(track["border"]).toBeUndefined();
    expect(rule(".ws-goal-fill")["border-radius"]).toBe("var(--ws-radius-pill)");
  });

  it("CMP-09@ds FR 2: the percent is 12/16 (`subline`), weight 600, tabular, `ink`; the sums line is `ink-muted`; gaps are 8 px", () => {
    const percent = rule(".ws-goal-percent");
    expect(percent["font-size"]).toBe("var(--ws-text-subline-size)");
    expect(percent["line-height"]).toBe("var(--ws-text-subline-line)");
    expect(percent["font-weight"]).toBe("600");
    expect(percent["font-variant-numeric"]).toBe("tabular-nums");
    expect(percent["color"]).toBe("var(--ws-ink)");
    expect(rule(".ws-goal-caption")["color"]).toBe("var(--ws-ink-muted)");
    expect(rule(".ws-goal-row")["gap"]).toBe("var(--ws-space-2)");
  });

  it("CMP-09@ds FR 4: «✓ Досягнуто» and the exceeded sum are `gain`; the plan mark is `ink`", () => {
    expect(rule(".ws-goal-reached")["color"]).toBe("var(--ws-gain)");
    expect(rule(".ws-goal-over")["color"]).toBe("var(--ws-gain)");
    expect(rule(".ws-goal-mark")["background-color"]).toBe("var(--ws-ink)");
  });
});
