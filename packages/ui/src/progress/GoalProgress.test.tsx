import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { goalProgressColour } from "../chart/math.ts";
import { GoalProgress, type GoalProgressProps } from "./GoalProgress.tsx";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const tooltip = () => document.querySelector<HTMLElement>(".ws-tooltip:not([hidden])");
/** A name box 200 px wide with 20 px lines: `lines` is how many lines the text needs at the two-line step. */
function layout(lines: number) {
  const fit = (el: HTMLElement) => el.dataset["fit"] ?? "one";
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(200);
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockImplementation(function (this: HTMLElement) {
    return fit(this) === "two" || lines === 1 ? 200 : 400;
  });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(40);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) {
    return fit(this) === "two" ? lines * 20 : 20;
  });
}
const LONG = "Накопичення на подорож до Нової Зеландії";

const SUMS = "1 860,00 € з 3 000,00 €";
function bar(props: Partial<GoalProgressProps> & { percent: number }, locale: "uk" | "en" = "uk") {
  return render(
    <I18nProvider initialLocale={locale}>
      <GoalProgress label="Відпустка" summary={SUMS} summaryText={SUMS} {...props} />
    </I18nProvider>,
  );
}
const fill = (c: HTMLElement) => c.querySelector<HTMLElement>(".ws-goal-fill")!;

describe("CMP-09@ds: the goal bar", () => {
  it("CMP-09@ds AC1: 1 860 of 3 000 fills 62 % in the scale colour at 62 %, with «62 %» beside it and the sums under it", () => {
    const { container } = bar({ percent: 62 });
    expect(fill(container).style.inlineSize).toBe("62%");
    expect(fill(container).getAttribute("style")).toContain(goalProgressColour(62).slice(0, 24));
    expect(container.querySelector(".ws-goal-percent")!.textContent).toBe("62\u00A0%");
    expect(container.querySelector(".ws-goal-caption")!.textContent).toBe(SUMS);
  });

  it("CMP-09@ds AC2: 3 200 of 3 000 is a full bar in `goal-100`, «✓ Досягнуто» instead of the percent and «+ 200,00 € понад ціль»", () => {
    const { container } = bar({ percent: 106.7, over: "+ 200,00 € понад ціль" });
    expect(fill(container).style.inlineSize).toBe("100%");
    expect(fill(container).getAttribute("style")).toContain("--ws-goal-100");
    expect(container.querySelector(".ws-goal-percent")!.textContent).toBe("✓ Досягнуто");
    expect(container.querySelector(".ws-goal-over")!.textContent).toBe("+ 200,00 € понад ціль");
    expect(container.querySelector(".ws-goal-mark")).toBeNull();
  });

  it("CMP-09@ds AC3: behind the plan the bar keeps its scale colour, a mark stands at the plan and «! Відстає · 300,00 €» beside it; no amber", () => {
    const { container } = bar({ percent: 50, behind: { amount: "300,00 €", planPercent: 60 } });
    expect(fill(container).getAttribute("style")).toContain(goalProgressColour(50).slice(0, 24));
    expect(fill(container).getAttribute("style")).not.toMatch(/accent|warning/);
    expect(container.querySelector<HTMLElement>(".ws-goal-mark")!.style.insetInlineStart).toBe("60%");
    expect(screen.getByText("Відстає · 300,00 €")).toBeTruthy();
    expect(container.querySelector(".ws-badge")!.textContent!.replace(/\u00A0/g, " ")).toBe(
      "!Відстає · 300,00 €",
    );
  });

  it("CMP-09@ds AC6: a debt repaid 34 % uses the same bar, filled 34 % with the goal scale and no loss colour", () => {
    const { container } = bar({ percent: 34, summary: "сплачено 34 %", summaryText: "сплачено 34 %" });
    expect(fill(container).style.inlineSize).toBe("34%");
    expect(fill(container).getAttribute("style")).toContain(goalProgressColour(34).slice(0, 24));
    expect(fill(container).getAttribute("style")).not.toMatch(/loss/);
    expect(container.querySelector(".ws-goal-percent")!.textContent).toBe("34\u00A0%");
  });

  it("CMP-09@ds FR 4: 0 % is an empty track with «0 %»; paused is the grey fill and the plate «• На паузі»", () => {
    const empty = bar({ percent: 0 });
    expect(fill(empty.container).style.inlineSize).toBe("0%");
    expect(empty.container.querySelector(".ws-goal-percent")!.textContent).toBe("0\u00A0%");
    cleanup();
    const { container } = bar({ percent: 40, paused: true });
    expect(fill(container).getAttribute("style")).toContain("--ws-goal-paused");
    expect(container.querySelector(".ws-badge")!.textContent).toBe("•На паузі");
    expect(container.querySelector(".ws-goal-progress")!.getAttribute("data-state")).toBe("paused");
  });

  it("CMP-09@ds FR 6: a progressbar 0–100 with the value and the sums spoken: «62 %, 1 860,00 € з 3 000,00 €»", () => {
    bar({ percent: 62 });
    const progress = screen.getByRole("progressbar", { name: "Відпустка" });
    expect(progress.getAttribute("aria-valuemin")).toBe("0");
    expect(progress.getAttribute("aria-valuemax")).toBe("100");
    expect(progress.getAttribute("aria-valuenow")).toBe("62");
    expect(progress.getAttribute("aria-valuetext")!.replace(/\u00A0/g, " ")).toBe(`62 %, ${SUMS}`);
  });

  it("CMP-09@ds FR 4: in English the texts are «Reached», «Behind · …» and «Paused»", () => {
    const { container } = bar({ percent: 100 }, "en");
    expect(container.querySelector(".ws-goal-percent")!.textContent).toBe("✓ Reached");
    cleanup();
    const behind = bar({ percent: 20, behind: { amount: "€300.00", planPercent: 50 } }, "en");
    expect(behind.container.querySelector(".ws-badge")!.textContent).toBe("!Behind · €300.00");
  });

  it("CMP-09@ds AC5: a 40-character name that does not fit two lines is cut with an ellipsis and the full name appears in a tooltip; a name that fits has none", () => {
    expect(LONG).toHaveLength(40);
    layout(3);
    const { container } = bar({ label: LONG, percent: 62, row: { icon: "plane" } });
    const name = container.querySelector<HTMLElement>(".ws-goal-name .ws-truncate")!;
    expect(name.dataset["fit"]).toBe("two");
    expect(name.getAttribute("tabindex")).toBe("0");
    fireEvent.mouseEnter(name);
    expect(tooltip()!.textContent).toBe(LONG);
    expect(container.querySelector(".ws-goal-percent")!.textContent).toBe("62\u00A0%");
    cleanup();
    layout(1);
    const short = bar({ label: "Відпустка", percent: 62, row: { icon: "plane" } });
    const fits = short.container.querySelector<HTMLElement>(".ws-goal-name .ws-truncate")!;
    fireEvent.mouseEnter(fits);
    expect(fits.hasAttribute("tabindex")).toBe(false);
    expect(tooltip()).toBeNull();
  });

  it("CMP-09@ds AC7: a goals-list row has the icon plate before the name and the bar; the plate is decorative", () => {
    const { container } = bar({ percent: 62, row: { icon: "plane" } });
    const line = container.querySelector(".ws-goal-line")!;
    expect(line.firstElementChild!.className).toBe("ws-icon-plate");
    expect(line.firstElementChild!.getAttribute("aria-hidden")).toBe("true");
    expect(line.querySelector(".ws-goal-name")!.textContent).toBe("Відпустка");
    expect(screen.getByRole("progressbar", { name: "Відпустка" })).toBeTruthy();
  });

  it("CMP-09@ds FR 4: a link row is one link; loading is a skeleton of the name and the bar, busy, with no value announced", () => {
    const { container } = bar({ percent: 62, row: { icon: "plane", href: "#/goals/vacation" } });
    expect(container.querySelector("a.ws-goal-line")!.getAttribute("href")).toBe("#/goals/vacation");
    expect(container.querySelector("a.ws-goal-line .ws-icon-plate")).not.toBeNull();
    cleanup();
    const loading = bar({ percent: 62, loading: true, row: { icon: "plane" } });
    expect(loading.container.querySelector(".ws-goal-progress")!.getAttribute("aria-busy")).toBe("true");
    expect(loading.container.querySelectorAll(".ws-skeleton")).toHaveLength(2);
    expect(screen.queryByRole("progressbar")).toBeNull();
  });

  it("CMP-09@ds FR2: the selected row is marked `aria-current` and the «Головна» goal has a plate with a star and the word; neither is in a plain row", () => {
    const sel = bar({
      percent: 62,
      row: { icon: "plane", href: "#/goals/vacation", selected: true, home: true },
    });
    expect(sel.container.querySelector("a.ws-goal-line")!.getAttribute("aria-current")).toBe("true");
    const plate = sel.container.querySelector(".ws-goal-home")!;
    expect(plate.textContent).toBe("★ Головна");
    expect(plate.querySelector('[aria-hidden="true"]')!.textContent).toBe("★");
    cleanup();
    const plain = bar({ percent: 62, row: { icon: "plane" } });
    expect(plain.container.querySelector(".ws-goal-line")!.hasAttribute("aria-current")).toBe(false);
    expect(plain.container.querySelector(".ws-goal-home")).toBeNull();
  });
});
