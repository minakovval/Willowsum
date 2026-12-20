import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FilterBar, type FilterChipItem } from "./FilterBar.tsx";

const CHIPS: FilterChipItem[] = [
  { id: "accounts", field: "Рахунки", value: "Поточний, Ощадний", text: "Рахунки: Поточний, Ощадний" },
  { id: "type", field: "Тип", value: "списання", text: "Тип: списання" },
];

describe("CMP-32@ds FilterBar in design v2", () => {
  it("CMP-32@ds AC9, AC3, FR8: with two filters the button says «Фільтри · 2» with no separate badge, has aria-haspopup and aria-expanded, and each «×» is named «Прибрати фільтр: <поле> — <значення>»", () => {
    const onRemove = vi.fn();
    render(
      <div data-design="v2">
        <FilterBar count={2} chips={CHIPS} onRemove={onRemove} onApply={() => {}} onReset={() => {}}>
          <span />
        </FilterBar>
      </div>,
    );
    const button = screen.getByRole("button", { name: /^Фільтри/ });
    expect(button.textContent).toBe("Фільтри · 2");
    expect(button.querySelector(".ws-badge")).toBeNull();
    expect(button.getAttribute("aria-haspopup")).toBe("dialog");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    const remove = screen.getByRole("button", { name: "Прибрати фільтр: Рахунки — Поточний, Ощадний" });
    expect(remove.className).toContain("ws-filter-chip__remove");
    fireEvent.click(remove);
    expect(onRemove).toHaveBeenCalledWith("accounts");
  });
});
