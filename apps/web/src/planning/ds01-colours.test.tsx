import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, render, screen } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { ChangeCell } from "./compare/ComparePage.tsx";
import type { Change } from "./compare/model.ts";
import { GoalBar } from "./goals/GoalCard.tsx";

/**
 * DS-01@PoC AC23 (goal bars: 55 %, achieved, paused) and AC25 (the difference column against the average), boards
 * PocPlanGoals / PocPlanGoalCard and PocPlanBudgetCompare. The goals and amounts are the synthetic ones of the criteria.
 */
afterEach(cleanup);
const here = dirname(fileURLToPath(import.meta.url));
const goalsCss = readFileSync(join(here, "goals", "goals.css"), "utf8");
const compareCss = readFileSync(join(here, "compare", "compare.css"), "utf8");

const ui = (node: React.ReactNode) => render(<I18nProvider initialLocale="uk">{node}</I18nProvider>);
const goal = (progressPercent: string) => ({ progressPercent });
const fillOf = (c: HTMLElement) => c.querySelector<HTMLElement>(".goal-bar-fill")!;

describe("DS-01@PoC AC23: the colours of the goal bars", () => {
  it("DS-01@PoC AC23: 1 650,00 € of 3 000,00 € (55 %) fills 55 % of the bar in goal-55 #9ACD32", () => {
    const { container } = ui(<GoalBar goal={goal("55")} label="Відпустка" />);
    expect(fillOf(container).style.inlineSize).toBe("55%");
    expect(fillOf(container).style.backgroundColor).toBe("var(--ws-goal-55)");
  });

  it("DS-01@PoC AC23: an achieved goal (3 200,00 € of 3 000,00 €) has the full bar in goal-100 #2E7D32", () => {
    const { container } = ui(<GoalBar goal={goal("106.67")} label="Машина" />);
    expect(fillOf(container).style.inlineSize).toBe("100%");
    expect(fillOf(container).style.backgroundColor).toBe("var(--ws-goal-100)");
  });

  it("DS-01@PoC AC23: a paused goal has a grey goal-paused #C5CAD1 bar and the word «На паузі» beside it, not colour alone", () => {
    const { container } = ui(<GoalBar goal={goal("30")} label="Весілля" paused />);
    expect(fillOf(container).style.backgroundColor).toBe("var(--ws-goal-paused)");
    expect(screen.getByText("На паузі")).toBeTruthy();
    expect(screen.getByRole("progressbar", { name: "Весілля" }).getAttribute("aria-valuetext")).toBe(
      "На паузі",
    );
  });

  it("DS-01@PoC AC23: no amber on the bars", () => {
    expect(goalsCss.match(/\.goal-bar(-fill)? \{[^}]*\}/g)!.join("")).not.toMatch(/accent|amber/);
  });
});

const change = (tone: Change["tone"], direction: "up" | "down", amount: string, percent: string): Change =>
  ({ tone, direction, amount: { amount, currency: "EUR" }, percent }) as unknown as Change;

describe("DS-01@PoC AC25: the difference column against the average", () => {
  const rows: [string, string, Change, string][] = [
    ["Продукти", "gain-soft", change("gain-soft", "down", "-50.00", "8.1"), "▼ 50,00 €"],
    ["Кафе і ресторани", "gain", change("gain", "down", "-60.00", "15.0"), "▼ 60,00 €"],
    ["Пальне", "loss-soft", change("loss-soft", "up", "10.00", "5.6"), "▲ 10,00 €"],
    ["Транспорт", "loss", change("loss", "up", "10.00", "20.0"), "▲ 10,00 €"],
    ["Рівно 10,0 %", "loss-soft", change("loss-soft", "up", "62.00", "10.0"), "▲ 62,00 €"],
  ];
  it.each(rows)("DS-01@PoC AC25: %s — arrow, amount and percent in the %s step", (_n, step, c, text) => {
    const { container } = ui(<ChangeCell change={c} />);
    const mark = container.querySelector(`.cmp-tone--${step}`)!;
    expect(mark).not.toBeNull();
    const shown = mark.querySelector("[aria-hidden]")!.textContent!.replace(/[\u00A0\u202F]/g, " ");
    expect(shown).toContain(text);
    // DS-04 writes the percent after the amount («· 8,1 %»); the AC's brackets are its own notation.
    expect(shown).toContain(`${c.percent!.replace(".", ",")} %`);
  });

  it("DS-01@PoC AC25: the soft steps use gain-soft and loss-soft, the strong ones gain and loss (tokens only)", () => {
    expect(compareCss).toMatch(/\.cmp-tone--gain-soft \{\s*color: var\(--ws-gain-soft\);/);
    expect(compareCss).toMatch(/\.cmp-tone--loss-soft \{\s*color: var\(--ws-loss-soft\);/);
    expect(compareCss).not.toMatch(/#[0-9a-f]{3,8}\b/i);
  });
});
