import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { FilterBar, FilterChecks, FilterRow, type FilterChipItem } from "./FilterBar.tsx";

const ACCOUNTS = [
  { value: "a1", label: "Поточний", count: 120 },
  { value: "a2", label: "Ощадний", count: 40 },
  { value: "a3", label: "Кредитна", count: 7 },
];

/** The list of the example in CMP-32@accounts AC5: «Рахунки: Поточний, Ощадний» and «Тип: списання» applied. */
function Bar() {
  const [applied, setApplied] = useState({ accounts: ["a1", "a2"], type: ["out"] });
  const [draft, setDraft] = useState(applied);
  const names = (ids: readonly string[]) =>
    ids.map((id) => ACCOUNTS.find((a) => a.value === id)!.label).join(", ");
  const chips: FilterChipItem[] = [];
  if (applied.accounts.length)
    chips.push({
      id: "accounts",
      field: "Рахунки",
      value: names(applied.accounts),
      text: `Рахунки: ${names(applied.accounts)}`,
    });
  if (applied.type.length) chips.push({ id: "type", field: "Тип", value: "списання", text: "Тип: списання" });
  // The consumer counts the records of the draft (synthetic).
  const found = (draft.accounts.length ? draft.accounts : ACCOUNTS.map((a) => a.value)).reduce(
    (sum, id) => sum + ACCOUNTS.find((a) => a.value === id)!.count,
    0,
  );
  return (
    <FilterBar
      count={chips.length}
      chips={chips}
      onOpen={() => setDraft(applied)}
      onRemove={(id) => setApplied((a) => ({ ...a, [id]: [] }))}
      onApply={() => setApplied(draft)}
      applyLabel={`Показати ${String(found)} транзакцій`}
      onReset={() => setApplied({ accounts: [], type: [] })}
    >
      <FilterRow
        label="Рахунки"
        summary={draft.accounts.length ? names(draft.accounts) : "Усі"}
        unset={draft.accounts.length === 0}
      >
        <FilterChecks
          label="Рахунки"
          options={ACCOUNTS}
          value={draft.accounts}
          onChange={(accounts) => setDraft((d) => ({ ...d, accounts }))}
        />
      </FilterRow>
      <FilterRow
        label="Тип"
        summary={draft.type.length ? "Списання" : "Будь-який"}
        unset={draft.type.length === 0}
      >
        <FilterChecks
          label="Тип"
          multiple={false}
          options={[{ value: "out", label: "Списання" }]}
          value={draft.type}
          onChange={(type) => setDraft((d) => ({ ...d, type }))}
        />
      </FilterRow>
      <FilterRow label="Стан" summary="Будь-який" unset>
        <FilterChecks
          label="Стан"
          options={[{ value: "x", label: "Перевірено" }]}
          value={[]}
          onChange={() => {}}
        />
      </FilterRow>
    </FilterBar>
  );
}

describe("CMP-32@accounts FilterBar: active filters, chips and the panel", () => {
  it("CMP-32@accounts AC5: «Рахунки: Поточний, Ощадний» and «Тип: списання» give «Фільтри · 2», chips with «×», the panel rows, grey «Будь-який» and «Скинути все» with «Показати N транзакцій»", () => {
    render(<Bar />);
    const button = screen.getByRole("button", { name: "Фільтри · 2" });
    // The chips stand beside the button, each with its own remove button.
    const chips = within(screen.getByRole("list", { name: "Застосовані фільтри" })).getAllByRole("listitem");
    expect(chips.map((c) => c.textContent)).toEqual(["Рахунки: Поточний, Ощадний", "Тип: списання"]);
    expect(chips.map((c) => within(c).getByRole("button").getAttribute("aria-label"))).toEqual([
      "Прибрати фільтр: Рахунки — Поточний, Ощадний",
      "Прибрати фільтр: Тип — списання",
    ]);
    fireEvent.click(button);
    const dialog = screen.getByRole("dialog", { name: "Фільтри" });
    expect(within(dialog).getByRole("button", { name: "Рахунки: Поточний, Ощадний" })).toBeTruthy();
    const unset = within(dialog).getByRole("button", { name: "Стан: Будь-який" });
    expect(unset.hasAttribute("data-unset")).toBe(true);
    expect(within(dialog).getByRole("button", { name: "Скинути все" })).toBeTruthy();
    // 120 + 40 records of the two accounts; no «Застосувати» in this variant.
    expect(within(dialog).getByRole("button", { name: "Показати 160 транзакцій" })).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: "Застосувати" })).toBeNull();
  });

  it("CMP-32@accounts AC5: a change in the panel recounts «Показати N транзакцій» at once, and the list (the chips) changes only when it is pressed", () => {
    render(<Bar />);
    fireEvent.click(screen.getByRole("button", { name: "Фільтри · 2" }));
    fireEvent.click(screen.getByRole("button", { name: /^Рахунки:/ }));
    fireEvent.click(
      within(screen.getByRole("listbox", { name: "Рахунки" })).getByRole("option", { name: "Ощадний" }),
    );
    expect(screen.getByRole("button", { name: "Показати 120 транзакцій" })).toBeTruthy();
    expect(screen.getByRole("list", { name: "Застосовані фільтри" }).textContent).toContain(
      "Поточний, Ощадний",
    );
    fireEvent.click(screen.getByRole("button", { name: "Показати 120 транзакцій" }));
    expect(screen.getByRole("list", { name: "Застосовані фільтри" }).textContent).toContain(
      "Рахунки: Поточний",
    );
    expect(screen.getByRole("list", { name: "Застосовані фільтри" }).textContent).not.toContain("Ощадний");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Фільтри · 2" }));
  });

  it("CMP-32@accounts AC5: a chip's «×» removes only its filter, the count in the button drops, and the focus moves on without colour as the only sign (the chip is text and a named button)", () => {
    render(<Bar />);
    fireEvent.click(screen.getByRole("button", { name: "Прибрати фільтр: Тип — списання" }));
    expect(screen.getByRole("button", { name: "Фільтри · 1" })).toBeTruthy();
    expect(screen.getByRole("list", { name: "Застосовані фільтри" }).textContent).toBe(
      "Рахунки: Поточний, Ощадний",
    );
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "Прибрати фільтр: Рахунки — Поточний, Ощадний",
    );
  });
});
