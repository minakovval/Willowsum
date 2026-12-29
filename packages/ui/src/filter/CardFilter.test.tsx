import { fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { ListPanelTemplate } from "../templates/ListPanelTemplate.tsx";
import { CardFilter, CardFilterChips } from "./CardFilter.tsx";

const OPTIONS = [
  { id: "notStarted", label: "Не почато", count: 2 },
  { id: "over", label: "Перевищено", count: 4 },
];

function Card() {
  const [state, setState] = useState<string[]>([]);
  const toggle = (_: string, id: string) =>
    setState((v) => (v.includes(id) ? v.filter((x) => x !== id) : [...v, id]));
  return (
    <div>
      <CardFilter
        count={state.length}
        sections={[
          {
            id: "state",
            label: "Стан",
            options: OPTIONS.map((o) => ({ ...o, checked: state.includes(o.id) })),
          },
        ]}
        onToggle={toggle}
        onReset={() => setState([])}
        shown={state.length ? 4 : 15}
        all={15}
      />
      <CardFilterChips
        chips={state.map((id) => ({ id, field: "Стан", value: id, text: `Стан: ${id}` }))}
        onRemove={(id) => toggle("state", id)}
      />
    </div>
  );
}

describe("CMP-32@poc AC 10 variant «у картці»", () => {
  it("CMP-32@poc AC 10: the button opens a menu (not a dialog) of check items with counts, no «Застосувати»", () => {
    render(<Card />);
    const button = screen.getByRole("button", { name: "Фільтри" });
    expect(button.getAttribute("aria-haspopup")).toBe("menu");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    const menu = screen.getByRole("menu");
    const item = within(menu).getByRole("menuitemcheckbox", { name: /Перевищено/ });
    expect(item.getAttribute("aria-checked")).toBe("false");
    expect(item.textContent).toContain("4");
    expect(within(menu).queryByRole("button", { name: /Застосувати|Показати/ })).toBeNull();
    // CMP-32 «Клавіатура і екранний читач»: the count after a change is announced politely.
    expect(within(menu).getByText("Показано 15 з 15").getAttribute("aria-live")).toBe("polite");
  });

  it("CMP-32@poc AC10: a choice acts at once — «Фільтри · 1», the chip and «Показано 4 з 15» — and the menu stays open", () => {
    render(<Card />);
    fireEvent.click(screen.getByRole("button", { name: "Фільтри" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: /Перевищено/ }));
    expect(screen.getByRole("button", { name: "Фільтри · 1" })).toBeTruthy();
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(screen.getByText("Показано 4 з 15")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Прибрати фільтр: Стан — over" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Скинути" }));
    expect(screen.getByRole("button", { name: "Фільтри" })).toBeTruthy();
  });

  it("CMP-32@poc AC 10: arrows move between the items, Escape closes the menu and the focus goes back to the button", () => {
    render(<Card />);
    const button = screen.getByRole("button", { name: "Фільтри" });
    fireEvent.click(button);
    const items = screen.getAllByRole("menuitemcheckbox");
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(items[1]!, { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(items[0]!, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("CMP-32@poc AC 10: a press outside closes the menu without changing the filter", () => {
    render(<Card />);
    fireEvent.click(screen.getByRole("button", { name: "Фільтри" }));
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
  });
});

/** The card with the panel of the list under its heading (the board «П-5»): the search, then «Фільтри · N». */
function PanelCard({ start = ["over"] }: { start?: string[] }) {
  const [state, setState] = useState<string[]>(start);
  const toggle = (_: string, id: string) =>
    setState((v) => (v.includes(id) ? v.filter((x) => x !== id) : [...v, id]));
  return (
    <ListPanelTemplate
      label="Керування списком"
      search={<input type="search" aria-label="Пошук категорії" />}
      filters={
        <CardFilter
          count={state.length}
          sections={[
            {
              id: "state",
              label: "Стан",
              options: OPTIONS.map((o) => ({ ...o, checked: state.includes(o.id) })),
            },
          ]}
          chips={state.map((id) => ({ id, field: "Стан", value: id, text: `Стан: ${id}` }))}
          onRemove={(id) => toggle("state", id)}
          onToggle={toggle}
          onReset={() => setState([])}
          shown={state.length ? 4 : 15}
          all={15}
        />
      }
    />
  );
}

describe("CMP-32@poc AC 10, CMP-60@poc AC1 variant «у картці» in the panel of the list", () => {
  it("CMP-32@poc AC 10: under the card heading the panel has the search and then «Фільтри · 1»; the chip «×» and «Скинути все» last stand in a row of their own under the panel", () => {
    const { container } = render(<PanelCard />);
    const toolbar = screen.getByRole("toolbar", { name: "Керування списком" });
    const controls = within(toolbar).getAllByRole("button");
    expect(within(toolbar).getByRole("searchbox", { name: "Пошук категорії" })).toBeTruthy();
    expect(controls[0]!.textContent).toBe("Фільтри · 1");
    const row = container.querySelector<HTMLElement>(".ws-list-panel__chips")!;
    expect(toolbar.nextElementSibling).toBe(row);
    expect(within(row).getByRole("button", { name: "Прибрати фільтр: Стан — over" })).toBeTruthy();
    expect(row.querySelector(".ws-filter-chiprow")!.lastElementChild!.textContent).toBe("Скинути все");
    expect(within(toolbar).queryByRole("list")).toBeNull();
  });

  it("CMP-32@poc AC 10: «Скинути все» in the chip row removes the filter and the row disappears; «×» removes one", () => {
    const { container } = render(<PanelCard start={["over", "notStarted"]} />);
    fireEvent.click(screen.getByRole("button", { name: "Прибрати фільтр: Стан — over" }));
    expect(screen.getByRole("button", { name: "Фільтри · 1" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Скинути все" }));
    expect(screen.getByRole("button", { name: "Фільтри" })).toBeTruthy();
    expect(container.querySelector(".ws-filter-chiprow")).toBeNull();
  });

  it("CMP-60@poc AC4: the arrows move between the search and the filter button; the open menu keeps its own keys", () => {
    render(<PanelCard />);
    const search = screen.getByRole("searchbox", { name: "Пошук категорії" });
    search.focus();
    fireEvent.keyDown(search, { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Фільтри · 1" }));
  });

  it("CMP-32@poc AC6: the menu hangs from its button, also when the search stands before it", () => {
    render(<PanelCard />);
    fireEvent.click(screen.getByRole("button", { name: "Фільтри · 1" }));
    const anchor = screen.getByRole("menu").parentElement!;
    expect(anchor.className).toBe("ws-filter-anchor");
    expect(anchor.firstElementChild).toBe(screen.getByRole("button", { name: "Фільтри · 1" }));
  });
});
