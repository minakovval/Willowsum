import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, render } from "@testing-library/react";
import { ChangeCell } from "./ComparePage.tsx";

/**
 * DS-01@poc AC18 on the screen «Порівняння» (BUD-06@poc b): the difference column paints the server's tone with the
 * tokens of DS-01 FR 26 — the light green `gain-soft` for «▼ 40 €» of «Продукти» and the blue `brand` words «без змін»
 * for an income on plan. The stylesheet is read as text: jsdom does not resolve `var(--ws-…)`.
 */
const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "compare.css"), "utf8");
const rule = (selector: string) => {
  const at = css.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return css.slice(at, css.indexOf("}", at) + 1);
};
const eur = (amount: string) => ({ amount, currency: "EUR" });

afterEach(cleanup);

describe("DS-01@poc AC18: the difference column of «Порівняння»", () => {
  it("DS-01@poc AC18: «Продукти» 580 € against the average 620 € — «▼ 40 €» in the green `gain-soft`, not red", () => {
    const { container } = render(
      <ChangeCell change={{ amount: eur("-40"), percent: "6.5", direction: "down", tone: "gain-soft" }} />,
    );
    const cell = container.querySelector(".cmp-tone")!;
    expect(cell.className).toBe("cmp-tone cmp-tone--gain-soft");
    expect(cell.textContent!.replace(/\s+/g, " ")).toMatch(/^▼ 40 €/);
    // the percent stands on its own second line under the amount (owner 2026-12-28)
    expect(cell.querySelector(".cmp-percent")!.textContent!.replace(/\s+/g, " ")).toBe("6,5 %");
    expect(rule(".cmp-percent")).toContain("display: block;");
    expect(rule(".cmp-tone--gain-soft")).toContain("color: var(--ws-gain-soft);");
  });

  it("DS-01@poc AC18: income 5 600 € against the plan 5 600 € — the words «без змін» in the blue `brand`, no dash", () => {
    const { container } = render(
      <ChangeCell change={{ amount: eur("0"), percent: "0.0", direction: "none", tone: "none" }} />,
    );
    const cell = container.querySelector(".cmp-tone")!;
    expect(cell.className).toBe("cmp-tone cmp-tone--none");
    // visible words, the same for the eye and for a screen reader (owner 2026-12-31)
    expect(cell.textContent).toBe("без змін");
    expect(cell.querySelector("[aria-hidden=true]")).toBeNull();
    expect(cell.querySelector(".ws-visually-hidden")).toBeNull();
    expect(rule(".cmp-tone--none")).toContain("color: var(--ws-brand);");
  });

  it("BUD-06@poc FR 12: the year table writes «без змін» in words too", () => {
    const { container } = render(
      <ChangeCell change={{ amount: eur("0"), percent: "0.0", direction: "none", tone: "none" }} short />,
    );
    expect(container.textContent).toBe("без змін");
  });

  it("BUD-06@poc FR 12: nothing to compare with — the dash, not «без змін»", () => {
    const { container } = render(<ChangeCell change={null} />);
    expect(container.textContent).toBe("–");
  });

  it("DS-01@poc AC18: the tones of the column are tokens, never a literal colour", () => {
    for (const tone of ["gain", "gain-soft", "loss", "loss-soft", "none"])
      expect(rule(`.cmp-tone--${tone}`)).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
