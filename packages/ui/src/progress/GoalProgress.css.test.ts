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

  it("CMP-09@ds AC7: the icon plate is 36 px (the 44 px target less 8) with `radius-md` on `surface-300`", () => {
    const plate = rule(".ws-icon-plate");
    expect(plate["inline-size"]).toBe("calc(var(--ws-touch-target) - var(--ws-space-2))");
    expect(plate["block-size"]).toBe(plate["inline-size"]);
    expect(plate["border-radius"]).toBe("var(--ws-radius-md)");
    expect(plate["background-color"]).toBe("var(--ws-surface-300)");
  });

  it("CMP-09@ds FR 2, FR 4: the name is 14/20 in 600; a link row is `surface-300` on hover and has the 3 px focus ring", () => {
    const name = rule(".ws-goal-name");
    expect(name["font-size"]).toBe("var(--ws-text-body-sm-size)");
    expect(name["font-weight"]).toBe("600");
    expect(rule("a.ws-goal-line:hover")["background-color"]).toBe("var(--ws-surface-300)");
    const focus = rule("a.ws-goal-line:focus-visible");
    expect(focus["outline"]).toBe("var(--ws-focus-ring-width) solid var(--ws-focus-ring-color)");
    expect(focus["outline-offset"]).toBe("var(--ws-focus-ring-offset)");
  });

  it("CMP-09@ds FR2: in design v2 the selected row is `tint-info` with a 3 px `brand-2` line on the inline start; the «Головна» plate is `brand` on `tint-info`", () => {
    const row = rule('[data-design="v2"] .ws-goal-line[aria-current="true"]');
    expect(row["background-color"]).toBe("var(--ws-tint-info)");
    expect(row["position"]).toBe("relative");
    const line = rule('[data-design="v2"] .ws-goal-line[aria-current="true"]::before');
    expect(line["inset-inline-start"]).toBe("0");
    expect(line["inline-size"]).toBe("var(--ws-focus-ring-width)");
    expect(line["background-color"]).toBe("var(--ws-brand-2)");
    const home = rule(".ws-goal-home");
    expect(home["background-color"]).toBe("var(--ws-tint-info)");
    expect(home["color"]).toBe("var(--ws-brand)");
  });

  it("CMP-09@ds FR2: the selected link row in design v2 stays `tint-info` on hover", () => {
    const hover = rule('[data-design="v2"] a.ws-goal-line[aria-current="true"]:hover');
    expect(hover["background-color"]).toBe("var(--ws-tint-info)");
  });
});
