import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import type { ReactNode } from "react";
import { Table, type TableColumn, type TableProps, type TableRow } from "./Table.tsx";
import { ViewSwitch, useStoredView, type ViewOption } from "../viewswitch/ViewSwitch.tsx";

/**
 * CMP-26@ds (release ds, row C4b part 1): the table in design v2 — the markup the slice names (sort glyphs ▲ ▼ ↕, the
 * summary, the tooltip, the widths, the stored view); the 48 px row and the line between rows are in `Table.ds.css.test.ts`.
 */
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

const norm = (s: string | null) => (s ?? "").replace(/[\u00A0\u202F]/g, " ");
const COLUMNS: TableColumn[] = [
  { key: "name", label: "Рахунок", width: "34%", sortable: true },
  { key: "when", label: "Дата і час", width: "30%", sortable: true },
  { key: "value", label: "Вартість", type: "amount", width: "36%", sortable: true },
];
const row = (id: string, name: string): TableRow => ({
  id,
  label: name,
  cells: { name, when: "12.11.2026 09:30", value: "1 000,00 €" },
});
const ROWS = [row("a", "Зарплатна ··4417"), row("b", "Кредитна ··9021")];
const ui = (props: Partial<TableProps> = {}): ReactNode => (
  <I18nProvider initialLocale="uk">
    <Table caption="Рахунки" columns={COLUMNS} rows={ROWS} {...props} />
  </I18nProvider>
);
describe("CMP-26@ds sorting (FR 3)", () => {
  it("CMP-26@ds AC3: pressing «Вартість» asks to sort; the descending column has aria-sort=descending and the «▼» state (v2 arrow, stylesheet test)", () => {
    const onSort = vi.fn();
    const { rerender } = render(ui({ onSort, sort: { key: "name", direction: "asc" } }));
    fireEvent.click(screen.getByRole("button", { name: /Вартість/ }));
    expect(onSort).toHaveBeenCalledWith("value");
    rerender(ui({ onSort, sort: { key: "value", direction: "desc" } }));
    const head = screen.getByRole("columnheader", { name: /Вартість/ });
    expect(head.getAttribute("aria-sort")).toBe("descending");
    expect(head.querySelector('.ws-sort-header[data-sort="desc"]')).not.toBeNull();
  });

  it("CMP-26@ds AC9, FR3: only the active «Дата і час» is in the direction state, the other sortable headings are `none` (grey «↕»), and no sort menu stands over the table", () => {
    const { container, rerender } = render(
      ui({ onSort: () => undefined, sort: { key: "when", direction: "asc" } }),
    );
    const states = () =>
      [...container.querySelectorAll(".ws-sort-header")].map((b) => b.getAttribute("data-sort"));
    expect(states()).toEqual(["none", "asc", "none"]);
    // The arrow is decoration: the direction is `aria-sort`, the button's name is the column's text alone.
    expect(screen.getByRole("button", { name: "Дата і час" })).toBeTruthy();
    expect(container.querySelector(".ws-sort-header-arrow")!.getAttribute("aria-hidden")).toBe("true");
    rerender(ui({ onSort: () => undefined, sort: { key: "when", direction: "desc" } }));
    expect(states()).toEqual(["none", "desc", "none"]);
    const outside = [...container.querySelectorAll("button, [role='listbox'], [role='menu']")].filter(
      (el) => !el.closest("thead"),
    );
    expect(outside).toEqual([]);
  });
});

describe("CMP-26@ds structure and content (FR 1, 4, 5, 6)", () => {
  it("CMP-26@ds AC4, FR1: 128 records show «128 записів» and the total above the table", () => {
    render(ui({ summary: { count: 128, total: "1 284 560,00 €" } }));
    const summary = screen.getByTestId("table-summary");
    expect(norm(summary.textContent)).toBe("128 записів · 1 284 560,00 €");
    expect(
      summary.compareDocumentPosition(screen.getByRole("table")) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("CMP-26@ds AC5, FR4: a name longer than its cell is cut and, when cut, shows a tooltip with the full name", () => {
    const full = "Накопичувальний рахунок для великих планових витрат родини на кілька років уперед";
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(100);
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(400);
    const { container } = render(ui({ rows: [row("a", full)] }));
    const cut = container.querySelector<HTMLElement>("td .ws-truncate")!;
    fireEvent.mouseEnter(cut);
    expect(screen.getByRole("tooltip").textContent).toBe(full);
  });

  it("CMP-26@ds AC10, FR4: another page with other name lengths keeps the column widths", () => {
    const { container, rerender } = render(ui());
    const widths = () => [...container.querySelectorAll("col")].map((c) => (c as HTMLElement).style.width);
    const before = widths();
    expect(before).toEqual(["34%", "30%", "36%"]);
    rerender(
      ui({
        rows: [row("c", "Дуже довга назва контрагента, яка не вміщається в клітинку таблиці"), row("d", "А")],
      }),
    );
    expect(widths()).toEqual(before);
  });

  it("CMP-26@ds AC1, FR6: every cell carries its column name for the card form (a container query, stylesheet test)", () => {
    const { container } = render(ui());
    const cells = [...container.querySelectorAll("tbody tr:first-child td")];
    expect(cells.map((c) => c.getAttribute("data-label"))).toEqual(["Рахунок", "Дата і час", "Вартість"]);
    expect(cells[0]!.getAttribute("data-first")).toBe("true");
  });

  it("CMP-26@ds AC2, FR6: in a wide container it is a table with colgroup widths and no scroll wrapper", () => {
    const { container } = render(ui());
    expect(container.querySelector("table colgroup")).not.toBeNull();
    expect(container.querySelector('[style*="overflow"]')).toBeNull();
  });

  it("CMP-26@ds AC7: `flat` keeps the table as a table (the wrapper carries the flat variant)", () => {
    const { container } = render(ui({ flat: true }));
    expect(container.querySelector(".ws-dtable-wrap--flat table")).not.toBeNull();
  });

  it("CMP-26@ds FR5: a semantic table with a name and th scope=col; the row that opens a record takes focus and Enter opens it", () => {
    const onOpen = vi.fn();
    const { container } = render(ui({ onOpen }));
    const table = screen.getByRole("table", { name: "Рахунки" });
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.getAttribute("scope")),
    ).toEqual(["col", "col", "col"]);
    const first = container.querySelector<HTMLElement>("tbody tr")!;
    expect(first.tabIndex).toBe(0);
    fireEvent.keyDown(first, { key: "Enter" });
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "a" }));
  });

  it("CMP-26@ds FR3: the states are loading (skeleton), empty and error with «Спробувати ще раз»; a selected row ticks its box", () => {
    const { container, rerender } = render(ui({ state: "loading" }));
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    rerender(ui({ state: "empty" }));
    expect(screen.queryByRole("table")).toBeNull();
    const onRetry = vi.fn();
    rerender(ui({ state: "error", error: { onRetry } }));
    fireEvent.click(screen.getByRole("button", { name: "Спробувати ще раз" }));
    expect(onRetry).toHaveBeenCalled();
    rerender(ui({ selection: { selected: new Set(["a"]), onChange: () => undefined } }));
    expect(container.querySelector('tr[data-selected="true"]')).not.toBeNull();
    expect((screen.getByRole("checkbox", { name: /Зарплатна/ }) as HTMLInputElement).checked).toBe(true);
  });
});

const VIEWS: ViewOption[] = [
  { id: "cards", label: "Картки", icon: "card" },
  { id: "table", label: "Таблиця", icon: "table" },
];
function AssetList() {
  const [view, setView] = useStoredView("assets", VIEWS, "cards");
  return (
    <section aria-label="assets">
      <ViewSwitch variant="group" views={VIEWS} value={view} onChange={setView} />
      {view === "table" ? (
        <Table
          caption="Таблиця"
          columns={[{ key: "n", label: "Назва" }]}
          rows={[{ id: "1", cells: { n: "Квартира" } }]}
        />
      ) : null}
    </section>
  );
}

describe("CMP-26@ds the remembered view (FR 7)", () => {
  it("CMP-26@ds AC8, FR7: the list where «Таблиця» was chosen is a table after a reload", () => {
    const first = render(
      <I18nProvider initialLocale="uk">
        <AssetList />
      </I18nProvider>,
    );
    expect(screen.queryByRole("table")).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: "Таблиця" }));
    expect(screen.getByRole("table")).toBeTruthy();
    first.unmount();
    render(
      <I18nProvider initialLocale="uk">
        <AssetList />
      </I18nProvider>,
    );
    expect(screen.getByRole("table")).toBeTruthy();
  });
});
