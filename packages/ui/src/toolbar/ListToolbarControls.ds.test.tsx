import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { I18nProvider } from "@willowsum/i18n";
import { ListToolbar } from "./ListToolbar.tsx";
import { ListToolbarControls, useStoredColumns } from "./ListToolbarControls.tsx";
import { useStoredView, type ViewOption } from "../viewswitch/ViewSwitch.tsx";
import type { ColumnChoice } from "../columns/ColumnPicker.tsx";

/**
 * CMP-62@ds FR 1, FR 5, AC 2, AC 4 and CMP-63@ds FR 1, FR 6 on the markup: «Сортувати» and «Колонки» are two buttons of
 * the toolbar over the table, «Параметри» is the small «…» for the rest, the view among it (CMP-32@ds FR 1, AC 12). In design v1 the table view's «Сортувати» sits
 * under `hidden` (the stylesheet test in `ColumnPicker.ds.css.test.ts` shows it in v2), so it is not read and not a stop
 * of the arrow keys there.
 */
const views: ViewOption[] = [
  { id: "cards", label: "Картки", icon: "card" },
  { id: "table", label: "Таблиця", icon: "table" },
];
const columns: ColumnChoice[] = [
  { key: "name", label: "Назва", required: true },
  { key: "amount", label: "Сума" },
];

function Bar({ reason }: { reason?: string }) {
  const [view, setView] = useStoredView("ds-list", views, "table");
  const cols = useStoredColumns("ds-list", columns);
  return (
    <ListToolbar
      label="Керування списком"
      end={
        <ListToolbarControls
          views={views}
          view={view}
          onView={setView}
          columns={columns}
          hidden={cols.hidden}
          onToggleColumn={cols.toggle}
          onResetColumns={cols.reset}
          sort={{ items: [], current: "сума, від більшої", applied: true }}
          {...(reason ? { viewDisabledReason: reason } : {})}
          options={[{ id: "x", label: "Показати закриті", icon: "money", onSelect: () => undefined }]}
        />
      }
    >
      <button type="button">Фільтри</button>
    </ListToolbar>
  );
}

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);
const renderBar = (reason?: string) =>
  render(
    <I18nProvider initialLocale="uk">
      <Bar {...(reason ? { reason } : {})} />
    </I18nProvider>,
  );
const openRest = () => fireEvent.click(screen.getByRole("button", { name: "Параметри" }));
const SORT = { name: "Сортувати: сума, від більшої", hidden: true };

describe("CMP-62@ds / CMP-63@ds: the buttons over the table", () => {
  it("CMP-62@ds FR1, AC2, AC4 / CMP-63@ds FR1: over the table «Сортувати» and «Колонки» are separate buttons, «Сортувати» first, then «Параметри»", () => {
    renderBar();
    const names = [...document.querySelectorAll<HTMLElement>("button[aria-label], [role=radio]")].map(
      (b) => b.getAttribute("aria-label") ?? b.textContent,
    );
    expect(names.indexOf("Сортувати: сума, від більшої")).toBeGreaterThanOrEqual(0);
    expect(names.indexOf("Сортувати: сума, від більшої")).toBeLessThan(names.indexOf("Колонки"));
    expect(names.indexOf("Колонки")).toBeLessThan(names.indexOf("Параметри"));
    openRest();
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Картки" }));
    expect(screen.getByRole("button", { name: SORT.name })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Колонки" })).toBeNull();
  });

  it("CMP-62@ds FR5: the sort button names the current sort, opens a menu, and the dot shows a changed sort", () => {
    renderBar();
    const sort = screen.getByRole("button", SORT);
    expect(sort.getAttribute("aria-haspopup")).toBe("menu");
    expect(sort.querySelector('[data-testid="sort-dot"]')).not.toBeNull();
    expect(screen.queryByRole("button", { name: SORT.name })).toBeNull();
  });

  it("CMP-63@ds FR6: «Колонки» opens a dialog, and ← → skip the sort button that design v1 does not draw over the table", () => {
    renderBar();
    const columnsButton = screen.getByRole("button", { name: "Колонки" });
    expect(columnsButton.getAttribute("aria-haspopup")).toBe("dialog");
    columnsButton.focus();
    fireEvent.keyDown(columnsButton, { key: "ArrowLeft" });
    expect(document.activeElement?.getAttribute("aria-label")).not.toBe(SORT.name);
  });

  it("CMP-63@ds FR5, AC3: a hidden column stays hidden after a reload of the same list and is not hidden in another list", () => {
    const first = renderBar();
    fireEvent.click(screen.getByRole("button", { name: "Колонки" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Сума" }));
    first.unmount();
    renderBar();
    fireEvent.click(screen.getByRole("button", { name: "Колонки" }));
    expect((screen.getByRole("checkbox", { name: "Сума" }) as HTMLInputElement).checked).toBe(false);
    expect(window.localStorage.getItem("ws.columns.other")).toBeNull();
  });

  it("CMP-32@ds FR1, AC12: the view is not a group of the toolbar: «…» holds «Вигляд» with a radio item per view, the current one checked and focused, then the other items", () => {
    renderBar();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    openRest();
    const menu = screen.getByRole("menu", { name: "Параметри" });
    expect(menu.textContent).toBe("ВиглядКарткиТаблицяПоказати закриті");
    const radios = screen.getAllByRole("menuitemradio");
    expect(radios.map((r) => r.getAttribute("aria-checked"))).toEqual(["false", "true"]);
    expect(document.activeElement).toBe(radios[1]);
    expect(menu.querySelectorAll('[role="separator"]')).toHaveLength(1);
  });

  it("CMP-32@ds AC12: the view opens «…», with no dividing line above its caption", () => {
    renderBar();
    openRest();
    expect(screen.getByRole("menu").querySelector("li")!.getAttribute("role")).not.toBe("separator");
  });

  it("CMP-32@ds AC12: choosing a view changes it, is remembered, is announced and closes the menu", () => {
    renderBar();
    openRest();
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Картки" }));
    expect(screen.queryByRole("menu")).toBeNull();
    expect(screen.getByText("Показано: Картки").getAttribute("role")).toBe("status");
    expect(window.localStorage.getItem("ws.view.ds-list")).toBe("cards");
  });

  it("CMP-32@ds AC12: a view that cannot be changed stays in the menu as disabled, reached by the keyboard, with the reason as its description", () => {
    renderBar("дані ще не готові");
    openRest();
    const cards = screen.getByRole("menuitemradio", { name: "Картки" });
    expect(cards.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(cards.getAttribute("aria-describedby")!)!.textContent).toBe(
      "дані ще не готові",
    );
    fireEvent.keyDown(document.activeElement!, { key: "ArrowUp" });
    expect(document.activeElement).toBe(cards);
    fireEvent.click(cards);
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(window.localStorage.getItem("ws.view.ds-list")).toBeNull();
  });

  it("CMP-32@ds AC12: design v1 keeps the view group in the toolbar and no view in «…»", () => {
    render(
      <I18nProvider initialLocale="uk">
        <div data-design="v1">
          <Bar />
        </div>
      </I18nProvider>,
    );
    expect(screen.getByRole("radiogroup", { name: "Показати як" })).toBeTruthy();
    openRest();
    expect(screen.queryByRole("menuitemradio")).toBeNull();
  });
});
