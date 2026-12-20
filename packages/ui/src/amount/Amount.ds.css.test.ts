// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { cssDeclarations } from "../tokens/index.ts";

/**
 * CMP-08@ds FR 3 and CMP-07@ds FR 2 on the stylesheet (release ds, row C4a part 1): the colour of a change by its tone
 * and step in design v2, and the 55 % currency sign of the display size. jsdom resolves no `var()`, so the colours are
 * read as roles. The real rendering at 1280 px: the gallery screenshot (PR body).
 */
const css = readFileSync(fileURLToPath(new URL("../styles/components.css", import.meta.url)), "utf8");
const base = readFileSync(fileURLToPath(new URL("../styles/base.css", import.meta.url)), "utf8");
const all = cssDeclarations(css);
const colour = (selector: string, list = all) =>
  list.find((d) => d.selector === selector && d.property === "color" && d.atRules.length === 0)?.value;
const utilities = cssDeclarations(base);
const V2 = '[data-design="v2"] .ws-delta';

describe("CMP-08@ds FR 3: the change colours in design v2 (stylesheet)", () => {
  it("CMP-08@ds AC1, AC2, AC7: better in the soft step is `gain-soft`, worse in the soft step `loss-soft`; the saturated step keeps `gain` and `loss`", () => {
    expect(colour(`${V2}[data-tone="good"][data-tier="soft"]`)).toBe("var(--ws-gain-soft)");
    expect(colour(`${V2}[data-tone="bad"][data-tier="soft"]`)).toBe("var(--ws-loss-soft)");
    expect(colour(".ws-gain", utilities)).toBe("var(--ws-gain)");
    expect(colour(".ws-loss", utilities)).toBe("var(--ws-loss)");
    expect(colour(`${V2}[data-tone="good"][data-tier="strong"]`)).toBeUndefined();
  });

  it("CMP-08@ds AC6: no change is `brand` in design v2", () => {
    expect(colour(`${V2}[data-tone="none"]`)).toBe("var(--ws-brand)");
  });

  it("CMP-08@ds FR 3: the soft steps and the brand tone exist in design v2 only — design v1 keeps `gain`, `loss` and `ink-muted`", () => {
    const soft = all.filter(
      (d) =>
        d.property === "color" &&
        /gain-soft|loss-soft|--ws-brand/.test(d.value) &&
        /ws-delta/.test(d.selector),
    );
    expect(soft.length).toBe(3);
    for (const d of soft) expect(d.selector.startsWith('[data-design="v2"] ')).toBe(true);
    expect(colour(".ws-muted", utilities)).toBe("var(--ws-ink-muted)");
  });

  it("CMP-08@ds FR 2: a change weighs `action` (500 in design v2) and keeps its break after «·» only", () => {
    const weight = all.find((d) => d.selector === V2 && d.property === "font-weight");
    expect(weight?.value).toBe("var(--ws-text-action-weight)");
    const plain = all.find((d) => d.selector === ".ws-delta" && d.property === "white-space");
    expect(plain?.value).toBe("normal");
  });
});

describe("CMP-07@ds FR 2: the display amount (stylesheet)", () => {
  it("CMP-07@ds AC11: the currency sign of the display size is 55 % of the digits and only there", () => {
    const sign = all.filter((d) => d.selector.includes(".ws-amount-currency") && d.property === "font-size");
    expect(sign.map((d) => d.selector)).toEqual(['.ws-amount-fit[data-size="display"] .ws-amount-currency']);
    expect(Number.parseFloat(sign[0]!.value)).toBe(0.55);
    expect(sign[0]!.value.endsWith("em")).toBe(true);
    const any = all.filter(
      (d) => d.selector.includes(".ws-amount-currency") && d.property === "vertical-align",
    );
    expect(any).toEqual([]);
  });
});
