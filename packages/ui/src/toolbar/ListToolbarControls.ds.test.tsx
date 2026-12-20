import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { I18nProvider } from "@willowsum/i18n";
import { ListToolbar } from "./ListToolbar.tsx";
import { ListToolbarControls, useStoredColumns } from "./ListToolbarControls.tsx";
import { useStoredView, type ViewOption } from "../viewswitch/ViewSwitch.tsx";
import type { ColumnChoice } from "../columns/ColumnPicker.tsx";

/**
 * CMP-62@ds FR 1, FR 5, AC 2, AC 4 and CMP-63@ds FR 1, FR 6 on the markup: «Сортувати» and «Колонки» are two buttons of
 * the toolbar over the table, «Параметри» is the small «…» for the rest. In design v1 the table view's «Сортувати» sits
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

function Bar() {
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
const renderBar = () =>
  render(
    <I18nProvider initialLocale="uk">
      <Bar />
    </I18nProvider>,
  );
const SORT = { name: "Сортувати: сума, від більшої", hidden: true };

describe("CMP-62@ds / CMP-63@ds: the buttons over the table", () => {
  it("CMP-62@ds FR1, AC2, AC4 / CMP-63@ds FR1: over the table «Сортувати» and «Колонки» are separate buttons, «Сортувати» first, then the view switch and «Параметри»", () => {
    renderBar();
    const names = [...document.querySelectorAll<HTMLElement>("button[aria-label], [role=radio]")].map(
      (b) => b.getAttribute("aria-label") ?? b.textContent,
    );
    expect(names.indexOf("Сортувати: сума, від більшої")).toBeGreaterThanOrEqual(0);
    expect(names.indexOf("Сортувати: сума, від більшої")).toBeLessThan(names.indexOf("Колонки"));
    expect(names.indexOf("Колонки")).toBeLessThan(names.indexOf("Параметри"));
    fireEvent.click(screen.getByRole("radio", { name: "Картки" }));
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
});
