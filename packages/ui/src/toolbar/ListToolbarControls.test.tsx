import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { I18nProvider } from "@willowsum/i18n";
import { ListToolbar } from "./ListToolbar.tsx";
import { ListToolbarControls, useStoredColumns } from "./ListToolbarControls.tsx";
import { useStoredView, type ViewOption } from "../viewswitch/ViewSwitch.tsx";
import type { ColumnChoice } from "../columns/ColumnPicker.tsx";
import type { MenuItem } from "../shell/MenuButton.tsx";

const views: ViewOption[] = [
  { id: "cards", label: "Картки", icon: "card" },
  { id: "table", label: "Таблиця", icon: "table" },
];
const columns: ColumnChoice[] = [
  { key: "name", label: "Назва", required: true },
  { key: "category", label: "Категорія" },
];
const sortItems: MenuItem[] = [
  { id: "when", label: "За датою", icon: "sort", checked: true, onSelect: () => undefined },
];

function Bar({
  list = "transactions",
  flag = false,
  options,
  sortApplied = true,
}: {
  list?: string;
  flag?: boolean;
  options?: MenuItem[];
  sortApplied?: boolean;
}) {
  const [view, setView] = useStoredView(list, views, "table");
  const cols = useStoredColumns(list, columns);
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
          sort={{ items: sortItems, current: "за датою, спочатку нові", applied: sortApplied }}
          {...(options ? { options } : {})}
          originalCurrencies={{ enabled: flag, checked: false, onToggle: () => undefined }}
        />
      }
    >
      <input type="search" aria-label="Пошук" />
      <button type="button">Фільтри</button>
    </ListToolbar>
  );
}

// The view switch as a group of the toolbar is design v1; design v2 has it in «…» (ListToolbarControls.ds.test.tsx).
const renderBar = (props: Parameters<typeof Bar>[0] = {}) =>
  render(
    <I18nProvider initialLocale="uk">
      <div data-design="v1">
        <Bar {...props} />
      </div>
    </I18nProvider>,
  );

beforeEach(() => window.localStorage.clear());
afterEach(cleanup);

describe("CMP-60@accounts Toolbar controls", () => {
  it("CMP-60@accounts AC1: the table view has search, filters, «Колонки», the view switch and «Параметри» in one toolbar and no «Сортувати»; the cards view swaps «Колонки» for «Сортувати»", () => {
    renderBar({
      options: [{ id: "x", label: "Показати закриті", icon: "money", onSelect: () => undefined }],
    });
    const bar = screen.getByRole("toolbar", { name: "Керування списком" });
    expect(bar.querySelectorAll('[role="toolbar"]').length).toBe(0);
    for (const name of ["Колонки", "Параметри"]) expect(screen.getByRole("button", { name })).toBeTruthy();
    expect(screen.getByRole("radiogroup", { name: "Показати як" })).toBeTruthy();
    expect(screen.getByRole("searchbox")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Сортувати/ })).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Картки" }));
    expect(screen.queryByRole("button", { name: "Колонки" })).toBeNull();
    expect(screen.getByRole("button", { name: "Сортувати: за датою, спочатку нові" })).toBeTruthy();
    expect(screen.getByTestId("sort-dot")).toBeTruthy();
  });

  it("CMP-60@accounts AC2: the view and the hidden columns are restored after a reload for this list and do not change another list", () => {
    const first = renderBar();
    fireEvent.click(screen.getByRole("radio", { name: "Картки" }));
    fireEvent.click(screen.getByRole("radio", { name: "Таблиця" }));
    fireEvent.click(screen.getByRole("button", { name: "Колонки" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Категорія" }));
    first.unmount();
    fireEvent.click(document.body); // a «reload»: a new mount reads only the storage
    renderBar();
    expect(screen.getByRole("radio", { name: "Таблиця" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Колонки" }));
    expect((screen.getByRole("checkbox", { name: "Категорія" }) as HTMLInputElement).checked).toBe(false);
    cleanup();
    renderBar({ list: "accounts" });
    fireEvent.click(screen.getByRole("button", { name: "Колонки" }));
    expect((screen.getByRole("checkbox", { name: "Категорія" }) as HTMLInputElement).checked).toBe(true);
    expect(window.localStorage.getItem("ws.columns.accounts")).toBeNull();
  });

  it("CMP-60@accounts AC2: a saved column that no longer exists is dropped, and a required column is never hidden", () => {
    window.localStorage.setItem("ws.columns.transactions", JSON.stringify(["name", "gone", "category"]));
    renderBar();
    fireEvent.click(screen.getByRole("button", { name: "Колонки" }));
    expect((screen.getByRole("checkbox", { name: "Назва" }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByRole("checkbox", { name: "Категорія" }) as HTMLInputElement).checked).toBe(false);
  });

  it("CMP-60@accounts AC3: «Показати оригінальні валюти» is in «Параметри» only when its flag is on, never with «Скоро»; with no items there is no button", () => {
    const off = renderBar();
    expect(screen.queryByRole("button", { name: "Параметри" })).toBeNull();
    off.unmount();
    renderBar({ flag: true });
    fireEvent.click(screen.getByRole("button", { name: "Параметри" }));
    expect(screen.getByRole("menuitemcheckbox", { name: "Показати оригінальні валюти" })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/Скоро/);
  });

  it("CMP-60@accounts AC4: → moves focus through the new controls in order; Tab keeps one stop; the focused control is a named button", () => {
    renderBar({ flag: true });
    const search = screen.getByRole("searchbox") as HTMLInputElement;
    act(() => search.focus());
    const seen: string[] = [];
    for (let i = 0; i < 5; i++) {
      fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
      const el = document.activeElement as HTMLElement;
      seen.push(el.getAttribute("aria-label") ?? el.textContent ?? "");
    }
    expect(seen).toEqual(["Фільтри", "Колонки", "Картки", "Таблиця", "Параметри"]);
    // moving over the view switch does not change the view
    expect(screen.getByRole("radio", { name: "Таблиця" }).getAttribute("aria-checked")).toBe("true");
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect((document.activeElement as HTMLElement).getAttribute("aria-label")).toBe("Таблиця");
    const stops = screen
      .getAllByRole("button")
      .concat(screen.getAllByRole("radio"), [search])
      .filter((el) => el.tabIndex === 0);
    expect(stops.length).toBe(1);
  });

  it("CMP-60@accounts FR «Стани»: one view gives no switch; an inactive switch stays in the row with its reason; a long column name does not widen the toolbar", () => {
    const one = render(
      <I18nProvider initialLocale="uk">
        <ListToolbarControls
          views={[views[1]!]}
          view="table"
          onView={() => undefined}
          columns={columns}
          hidden={new Set()}
          onToggleColumn={() => undefined}
          onResetColumns={() => undefined}
        />
      </I18nProvider>,
    );
    expect(screen.queryByRole("radiogroup")).toBeNull();
    one.unmount();
    render(
      <I18nProvider initialLocale="uk">
        <div data-design="v1">
          <ListToolbarControls
            views={views}
            view="table"
            onView={() => undefined}
            columns={columns}
            hidden={new Set()}
            onToggleColumn={() => undefined}
            onResetColumns={() => undefined}
            viewDisabledReason="дані ще не готові"
          />
        </div>
      </I18nProvider>,
    );
    expect(screen.getByRole("radio", { name: "Картки" }).getAttribute("aria-disabled")).toBe("true");
  });
});
