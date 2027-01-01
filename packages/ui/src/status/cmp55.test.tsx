import { cleanup, render } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { afterEach, describe, expect, it } from "vitest";
import { usageFill } from "./rules.ts";
import { UsageStatus } from "./UsageStatus.tsx";

afterEach(cleanup);
const norm = (s: string | null | undefined) => (s ?? "").replace(/[\u00a0\u202f]/g, " ").trim();
const wrap = (ui: React.ReactElement) => render(<I18nProvider initialLocale="uk">{ui}</I18nProvider>);

describe("CMP-55@poc the usage bar of a budget row", () => {
  it("CMP-55@poc AC1: 380 of 500 — the fill is 76 % wide in the scale colour at 76 %, «є залишок», «використано 76 % ліміту», the remainder sum is not repeated under the bar", () => {
    const { container } = wrap(<UsageStatus spent="380" limit="500" />);
    const fill = container.querySelector<HTMLElement>(".ws-usage-fill")!;
    expect(parseFloat(fill.style.inlineSize)).toBe(76);
    expect(fill.style.backgroundColor).toBe(usageFill("76"));
    expect(container.querySelector(".ws-usage")!.getAttribute("data-state")).toBe("remaining");
    expect(norm(container.querySelector(".ws-status")!.textContent)).toContain("є залишок");
    expect(norm(container.querySelector(".ws-usage-sub")!.textContent)).toBe("використано 76 % ліміту");
    expect(norm(container.textContent)).not.toMatch(/120/);
  });

  const sub = (spent: string, limit = "100", locale: "uk" | "en" = "uk") => {
    cleanup();
    const { container } = render(
      <I18nProvider initialLocale={locale}>
        <UsageStatus spent={spent} limit={limit} />
      </I18nProvider>,
    );
    return norm(container.querySelector(".ws-usage-sub")?.textContent);
  };

  it("CMP-55@poc AC1: the words and the bar tell the same — the share spent, in both languages", () => {
    expect(sub("77")).toBe("використано 77 % ліміту");
    expect(sub("77", "100", "en")).toBe("77% of limit used");
  });

  it("CMP-55@poc AC1: the share is rounded down, and is never «0 %» while something is spent", () => {
    expect(sub("79.6")).toBe("використано 79 % ліміту");
    expect(sub("2", "500")).toBe("використано менше 1 % ліміту");
    expect(sub("0")).toBe("використано 0 % ліміту");
    expect(sub("100")).toBe("використано 100 % ліміту");
  });

  it("DS-01@poc AC37: above 0 and below 1 % — «менше 1 %», spent and overspent; 0 and 1 % read as before", () => {
    expect(sub("0.40", "200")).toBe("використано менше 1 % ліміту");
    expect(sub("-0.40", "200")).toBe("використано 0 % ліміту");
    expect(sub("2", "200")).toBe("використано 1 % ліміту");
    expect(sub("2000.40", "2000")).toBe("менше 1 % понад ліміт");
    expect(sub("2020", "2000")).toBe("1 % понад ліміт");
    expect(sub("0.40", "200", "en")).toBe("less than 1% of limit used");
  });

  it("CMP-55@poc AC2: 545 of 500 in an optional category with 3 000 optional limits — a full bar, a short tail of shade 1, «✕ перевищено», «9 % понад ліміт», no sum under the bar", () => {
    const { container } = wrap(<UsageStatus spent="545" limit="500" optionalLimits="3000" />);
    const usage = container.querySelector(".ws-usage")!;
    expect(usage.getAttribute("data-state")).toBe("over");
    expect(usage.getAttribute("data-level")).toBe("1");
    expect(parseFloat(container.querySelector<HTMLElement>(".ws-usage-fill")!.style.inlineSize)).toBe(100);
    expect(container.querySelector<HTMLElement>(".ws-usage-fill")!.style.backgroundColor).toBe(
      "var(--ws-over-1)",
    );
    expect(container.querySelector<HTMLElement>(".ws-usage-tail")!.style.backgroundColor).toBe(
      "var(--ws-over-1)",
    );
    expect(container.querySelector(".ws-status-marker")!.textContent).toBe("✕");
    expect(norm(container.querySelector(".ws-status")!.textContent)).toContain("перевищено");
    expect(norm(container.querySelector(".ws-usage-sub")!.textContent)).toBe("9 % понад ліміт");
    expect(norm(container.textContent)).not.toMatch(/45/);
  });

  it("CMP-55@poc AC3: a screen reader gets a progressbar named by the category with the spent, the limit and the remainder, or the overspend", () => {
    const ok = wrap(<UsageStatus spent="380" limit="500" name="Продукти" currency="EUR" />);
    const bar = ok.getByRole("progressbar", { name: "Продукти" });
    expect(bar.getAttribute("aria-valuenow")).toBe("380");
    expect(bar.getAttribute("aria-valuemax")).toBe("500");
    expect(bar.getAttribute("aria-valuemin")).toBe("0");
    expect(norm(bar.getAttribute("aria-valuetext"))).toBe(
      "Продукти: витрачено 380,00 € з 500,00 €, залишилось 120,00 €",
    );
    cleanup();
    const over = wrap(<UsageStatus spent="545" limit="500" name="Продукти" currency="EUR" />);
    const bar2 = over.getByRole("progressbar", { name: "Продукти" });
    expect(bar2.getAttribute("aria-valuenow")).toBe("500");
    expect(norm(bar2.getAttribute("aria-valuetext"))).toBe(
      "Продукти: витрачено 545,00 € з 500,00 €, перевищено на 45,00 €",
    );
  });

  it("CMP-55@poc AC4: the bar is a 6 px pill on the track and under it come the marker and the word of the state", () => {
    const { container } = wrap(<UsageStatus spent="380" limit="500" />);
    const usage = container.querySelector(".ws-usage")!;
    const [track, status] = Array.from(usage.children);
    expect(track!.className).toBe("ws-usage-track");
    expect(status!.classList.contains("ws-status")).toBe(true);
    expect(norm(status!.textContent)).toContain("є залишок");
    expect(status!.querySelector(".ws-status-marker")!.textContent).not.toBe("");
  });

  it("CMP-55@poc AC6: 86 % of the limit — the fill is the scale colour at 86 %, the marker and the word «! майже вичерпано · 86 %» stay `on-warning`", () => {
    const { container } = wrap(<UsageStatus spent="86" limit="100" />);
    const fill = container.querySelector<HTMLElement>(".ws-usage-fill")!;
    expect(fill.style.inlineSize).toBe("86%");
    expect(fill.style.backgroundColor).toBe(usageFill("86"));
    const status = container.querySelector(".ws-status")!;
    expect(status.getAttribute("data-ink")).toBe("on-warning");
    expect(norm(status.textContent)).toContain("майже вичерпано · 86 %");
  });
});
