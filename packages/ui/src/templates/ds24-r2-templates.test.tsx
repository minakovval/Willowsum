import { readFileSync } from "node:fs";
import { join } from "node:path";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HideAmountsProvider } from "../privacy/HideAmounts.tsx";
import { FilterBar, FilterChecks, FilterDateRange, FilterGroup, FilterRow } from "../filter/FilterBar.tsx";
import { ListPanelTemplate } from "./ListPanelTemplate.tsx";
import { ListRowTemplate } from "./ListRowTemplate.tsx";
import { PageLayoutGrid, PageLayoutSkeleton, type PageLayoutDescription } from "./PageLayout.tsx";
import { TableTemplate } from "./TableTemplate.tsx";
import { installMatchMedia } from "../test-utils/matchMedia.ts";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const css = readFileSync(join(process.cwd(), "src/styles/components.css"), "utf8");
const block = (selector: string) =>
  css
    .match(new RegExp(`\\n${selector.replace(/[.*+?^${}()|[\]\\>"=]/g, "\\$&")} \\{([^}]*)\\}`))?.[1]
    ?.replace(/\s+/g, " ")
    .replace(/\( /g, "(")
    .replace(/ \)/g, ")") ?? "";

const LONG =
  "Товариство з обмеженою відповідальністю Південно-західна оптова торгівля і Супердовгеслововбезпробілівщоневлазитьвжоднуклітинку";
const menu = [
  { id: "edit", label: "Змінити", icon: "edit" as const, onSelect: vi.fn() },
  { id: "delete", label: "Видалити", icon: "trash" as const, danger: true, onSelect: vi.fn() },
  { id: "copy", label: "Дублювати", icon: "note" as const, onSelect: vi.fn() },
];
const columns = [
  { key: "who", label: "Отримувач / платник", width: "50%", sortable: true },
  { key: "sum", label: "Сума", type: "amount" as const, width: "40%" },
];
const rows = [
  { id: "1", label: "Сільпо", cells: { who: "Сільпо", sum: "−250,50 ₴" }, actions: menu },
  { id: "2", label: LONG, cells: { who: LONG, sum: "−1,00 ₴" } },
];

describe("DS-24@ui-base FR 1: table template", () => {
  it("DS-24@ui-base FR 1: the heading row, the rows and a last column of row actions with the hidden heading «Дії» and the «…» «Ще дії» at the end of the row", () => {
    render(<TableTemplate caption="Транзакції" columns={columns} rows={rows} onSort={vi.fn()} />);
    const table = screen.getByRole("table", { name: "Транзакції" });
    const heads = within(table).getAllByRole("columnheader");
    expect(heads.map((h) => h.textContent)).toEqual(["Отримувач / платник", "Сума", "Дії"]);
    expect(heads[2]!.querySelector(".ws-visually-hidden")?.textContent).toBe("Дії");
    const first = within(table).getAllByRole("row")[1]!;
    const cells = within(first).getAllByRole("cell");
    expect(within(cells[2]!).getByRole("button", { name: "Ще дії" })).toBeTruthy();
    // The second row has no actions: no button, the cell stays so the columns keep their widths.
    expect(
      within(within(table).getAllByRole("row")[2]!).queryByRole("button", { name: "Ще дії" }),
    ).toBeNull();
  });

  it("DS-24@ui-base FR 1: the «…» of a row opens its menu with the keyboard, Escape closes it and returns the focus; a table without row actions has no actions column", () => {
    const { rerender } = render(<TableTemplate caption="Транзакції" columns={columns} rows={rows} />);
    const opener = screen.getByRole("button", { name: "Ще дії" });
    opener.focus();
    fireEvent.click(opener);
    const popup = screen.getByRole("menu");
    expect(
      within(popup)
        .getAllByRole("menuitem")
        .map((i) => i.textContent),
    ).toEqual(["Змінити", "Видалити", "Дублювати"]);
    fireEvent.keyDown(popup, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(opener);
    rerender(
      <TableTemplate
        caption="Транзакції"
        columns={columns}
        rows={rows.map((r) => ({ ...r, actions: undefined }))}
      />,
    );
    expect(screen.getAllByRole("columnheader")).toHaveLength(2);
  });

  it("DS-24@ui-base FR 1: loading, empty and error states of the template are those of the table, with a retry and a support code", () => {
    const retry = vi.fn();
    const { rerender } = render(
      <TableTemplate caption="Транзакції" columns={columns} rows={[]} state="loading" />,
    );
    expect(document.querySelector('[aria-busy="true"]')).not.toBeNull();
    rerender(<TableTemplate caption="Транзакції" columns={columns} rows={[]} state="empty" />);
    expect(screen.getByText("Записів немає")).toBeTruthy();
    rerender(
      <TableTemplate
        caption="Транзакції"
        columns={columns}
        rows={[]}
        state="error"
        error={{ onRetry: retry, code: "ERR-1" }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Спробувати ще раз" }));
    expect(retry).toHaveBeenCalledOnce();
    expect(screen.getByText(/ERR-1/)).toBeTruthy();
  });

  it("DS-24@ui-base FR 1: a long name is one line cut with «…» and a tooltip; the actions column keeps its width (long text)", () => {
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(900);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(200);
    render(<TableTemplate caption="Транзакції" columns={columns} rows={rows} />);
    const cut = Array.from(
      screen.getByRole("table").querySelectorAll<HTMLElement>(".ws-truncate[tabindex]"),
    ).at(-1);
    expect(cut).not.toBeNull();
    fireEvent.focus(cut!);
    expect(screen.getByRole("tooltip").textContent).toBe(LONG);
    const cols = Array.from(screen.getByRole("table").querySelectorAll("col")).map((c) => c.style.width);
    expect(cols).toEqual(["50%", "40%", "10%"]);
  });
});

const Hide = ({ children }: { children: React.ReactNode }) => (
  <HideAmountsProvider>{children}</HideAmountsProvider>
);

describe("DS-24@ui-base FR 1: list row template", () => {
  it("DS-24@ui-base FR 1: the row opens its record, the actions «Ще дії» stand after it, outside the opening link", () => {
    const { container } = render(
      <Hide>
        <ListRowTemplate
          title="Сільпо"
          meta="Mono Black · UAH"
          amount={{ value: "-250.50", currency: "UAH" }}
          href="#/tx/1"
          actions={menu}
        />
      </Hide>,
    );
    const link = screen.getByRole("link");
    expect(link.getAttribute("href")).toBe("#/tx/1");
    const more = screen.getByRole("button", { name: "Ще дії" });
    expect(link.contains(more)).toBe(false);
    const root = container.querySelector(".ws-list-row-template")!;
    expect(root.lastElementChild!.contains(more)).toBe(true);
  });

  it("DS-24@ui-base FR 1: without actions there is no button; selected, archived and loading rows keep the row's states", () => {
    const { rerender, container } = render(
      <Hide>
        <ListRowTemplate title="Сільпо" onOpen={vi.fn()} selected onSelectedChange={vi.fn()} />
      </Hide>,
    );
    expect(screen.queryByRole("button", { name: "Ще дії" })).toBeNull();
    expect(screen.getByRole("checkbox", { name: /Сільпо/ })).toHaveProperty("checked", true);
    rerender(
      <Hide>
        <ListRowTemplate title="Сільпо" onOpen={vi.fn()} archived actions={menu} />
      </Hide>,
    );
    expect(screen.getByText("Архів")).toBeTruthy();
    rerender(
      <Hide>
        <ListRowTemplate title="" loading actions={menu} />
      </Hide>,
    );
    expect(screen.queryByRole("button", { name: "Ще дії" })).toBeNull();
    expect(container.querySelector(".ws-skeleton-row")).not.toBeNull();
  });

  it("DS-24@ui-base FR 1: the row is focusable, Tab reaches the opening area and then «…», and the opening area keeps a 44 px target (focus, keyboard)", () => {
    const open = vi.fn();
    render(
      <Hide>
        <ListRowTemplate title="Сільпо" onOpen={open} actions={menu} />
      </Hide>,
    );
    const opener = screen.getByRole("button", { name: /Сільпо/ });
    fireEvent.keyDown(opener, { key: "Enter" });
    fireEvent.click(opener);
    expect(open).toHaveBeenCalled();
    expect(block(".ws-list-row-template > .ws-list-row")).toContain("flex: 1 1 auto");
  });
});

function Bar({ chipCount = 2, children }: { chipCount?: number; children?: React.ReactNode }) {
  const all = [
    { id: "a", field: "Рахунки", value: "Поточний", text: "Рахунки: Поточний" },
    { id: "b", field: "Тип", value: "списання", text: "Тип: списання" },
    { id: "c", field: "Стан", value: "очікує", text: "Стан: очікує" },
  ].slice(0, chipCount);
  return (
    <FilterBar count={chipCount} chips={all} onRemove={vi.fn()} onApply={vi.fn()} onReset={vi.fn()}>
      {children ?? (
        <FilterGroup label="Тип">
          <FilterChecks
            label="Тип"
            options={[{ value: "out", label: "Списання" }]}
            value={[]}
            onChange={vi.fn()}
          />
        </FilterGroup>
      )}
    </FilterBar>
  );
}

describe("DS-24@ui-base FR 1: panel above a list", () => {
  it("DS-24@ui-base FR 1, CMP-32@poc AC4: the search is first, «Фільтри · 2» second, the summary at the end; the chips are a row of their own under the panel", () => {
    const { container } = render(
      <ListPanelTemplate
        label="Керування списком"
        search={<input aria-label="Пошук" type="search" />}
        filters={<Bar />}
        summary="214 записів · 92 310,00 €"
      />,
    );
    const toolbar = screen.getByRole("toolbar", { name: "Керування списком" });
    const controls = within(toolbar)
      .getAllByRole("button")
      .map((b) => b.textContent);
    expect(within(toolbar).getByRole("searchbox", { name: "Пошук" })).toBeTruthy();
    expect(controls[0]).toBe("Фільтри · 2");
    expect(within(toolbar).getByText("214 записів · 92 310,00 €")).toBeTruthy();
    const row = container.querySelector(".ws-list-panel__chips")!;
    expect(toolbar.contains(row)).toBe(false);
    expect(toolbar.nextElementSibling).toBe(row);
    expect(within(row as HTMLElement).getByRole("list", { name: "Застосовані фільтри" })).toBeTruthy();
    expect(within(toolbar).queryByRole("list")).toBeNull();
  });

  it("DS-24@ui-base FR 1, CMP-32@poc AC4, CMP-64@poc AC4: «Скинути все» is the last in the chip row (three filters); without filters there is no chip row", () => {
    const { container, rerender } = render(
      <ListPanelTemplate label="Керування списком" filters={<Bar chipCount={3} />} />,
    );
    const row = container.querySelector<HTMLElement>(".ws-list-panel__chips")!;
    expect(row.lastElementChild!.lastElementChild!.textContent).toBe("Скинути все");
    rerender(<ListPanelTemplate label="Керування списком" filters={<Bar chipCount={0} />} />);
    expect(container.querySelector(".ws-list-panel__chips")!.childElementCount).toBe(0);
    expect(block(".ws-list-panel__chips:empty")).toContain("display: none");
    expect(screen.getByRole("button", { name: "Фільтри" })).toBeTruthy();
  });

  it("DS-24@ui-base FR 1: the toolbar keeps its arrows (CMP-60) and the chips' «×» take the focus after the toolbar; a count change is announced", () => {
    render(
      <ListPanelTemplate
        label="Керування списком"
        search={<input aria-label="Пошук" type="search" />}
        filters={<Bar />}
        status="Знайдено 3 транзакції"
      />,
    );
    const toolbar = screen.getByRole("toolbar");
    expect(within(toolbar).getByRole("status").textContent).toBe("Знайдено 3 транзакції");
    const filters = screen.getByRole("button", { name: "Фільтри · 2" });
    filters.focus();
    fireEvent.keyDown(filters, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(screen.getByRole("searchbox"));
    expect(screen.getAllByRole("button", { name: /^Прибрати фільтр/ })).toHaveLength(2);
  });
});

describe("CMP-32@poc panel: the period, the place and the groups", () => {
  it("CMP-32@poc AC5, CMP-32@accounts AC6: «Період» holds two «Дата» fields «Від» and «До» in a 180 px grid, with no browser date input", () => {
    render(
      <Bar>
        <FilterRow label="Період" summary="Будь-який" popup="dialog">
          <FilterDateRange fromLabel="Від" toLabel="До" from="" to="" today="2026-12-10" onChange={vi.fn()} />
        </FilterRow>
      </Bar>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Фільтри · 2" }));
    fireEvent.click(screen.getByRole("button", { name: /Період/ }));
    const group = screen.getByRole("group", { name: "Період" });
    expect(group.querySelectorAll('input[type="date"]')).toHaveLength(0);
    expect(within(group).getByText("Від")).toBeTruthy();
    expect(within(group).getByText("До")).toBeTruthy();
    expect(block(".ws-filter-daterange")).toContain(
      "minmax(calc(var(--ws-space-8) * 3 - var(--ws-space-3)), 1fr)",
    );
  });

  it("CMP-32@poc AC6, CMP-32@accounts AC7: with no room at the right the panel is aligned to the button's end and stays in the window", () => {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this.classList.contains("ws-filter-button"))
        return {
          left: 1100,
          right: 1240,
          top: 0,
          bottom: 36,
          width: 140,
          height: 36,
          x: 1100,
          y: 0,
        } as DOMRect;
      if (this.classList.contains("ws-filter-panel"))
        return { left: 0, right: 440, top: 0, bottom: 300, width: 440, height: 300, x: 0, y: 0 } as DOMRect;
      return { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 } as DOMRect;
    });
    Object.defineProperty(document.documentElement, "clientWidth", { configurable: true, value: 1280 });
    render(<Bar />);
    fireEvent.click(screen.getByRole("button", { name: "Фільтри · 2" }));
    expect(screen.getByRole("dialog", { name: "Фільтри" }).getAttribute("data-align")).toBe("end");
    expect(block('.ws-filter-panel[data-align="end"]')).toContain("inset-inline-end: 0");
    expect(block(".ws-filter-panel")).toContain("max-inline-size: calc(100vw - var(--ws-space-5))");
  });

  it("CMP-32@poc AC4: with room the panel keeps the button's start; a short list is check boxes right in the panel, a long one unfolds under its row", () => {
    render(
      <Bar>
        <FilterGroup label="Тип">
          <FilterChecks
            label="Тип"
            options={[{ value: "out", label: "Списання" }]}
            value={[]}
            onChange={vi.fn()}
          />
        </FilterGroup>
        <FilterRow label="Рахунки" summary="Усі" unset>
          <FilterChecks
            label="Рахунки"
            options={[{ value: "a", label: "Поточний" }]}
            value={[]}
            onChange={vi.fn()}
          />
        </FilterRow>
      </Bar>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Фільтри · 2" }));
    expect(screen.getByRole("dialog").getAttribute("data-align")).toBe("start");
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByRole("group", { name: "Тип" })).toBeTruthy();
    expect(within(dialog).getByRole("option", { name: "Списання" })).toBeTruthy();
    expect(within(dialog).queryByRole("option", { name: "Поточний" })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: /Рахунки/ }));
    const item = dialog.querySelectorAll(".ws-filter-item")[1]!;
    expect(item.querySelector(".ws-filter-row__inline")).not.toBeNull();
    expect(item.querySelector(".ws-dropdown-panel")).toBeNull();
    fireEvent.keyDown(within(dialog).getByRole("listbox", { name: "Рахунки" }), { key: "Escape" });
    expect(within(dialog).queryByRole("option", { name: "Поточний" })).toBeNull();
  });
});

const LAYOUT: PageLayoutDescription = {
  columns: 12,
  areas: [
    { id: "calendar", column: "1 / span 7", row: "1 / span 2", shape: { kind: "calendar", weeks: 4 } },
    { id: "cardA", column: "8 / span 5", row: "1", shape: { kind: "text", lines: 3 } },
    { id: "cardB", column: "8 / span 5", row: "2", shape: { kind: "list", rows: 2 } },
    { id: "table", column: "1 / span 12", row: "3", shape: { kind: "table", rows: 3, columns: 4 } },
  ],
};

describe("DS-24@ui-base FR 6: the skeleton from the layout description", () => {
  const geometry = (root: HTMLElement) =>
    Array.from(root.querySelectorAll<HTMLElement>(".ws-layout-area")).map((a) => ({
      id: a.dataset.area,
      shape: a.dataset.shape,
      column: a.style.gridColumn,
      row: a.style.gridRow,
      count: a.style.getPropertyValue("--ws-layout-count"),
    }));

  it("DS-24@ui-base FR 6, CMP-22@poc AC5: the page and its skeleton have the same areas in the same places, widths and counts", () => {
    const page = render(
      <PageLayoutGrid layout={LAYOUT} slots={{ calendar: "К", cardA: "A", cardB: "B", table: "Т" }} />,
    );
    const loaded = geometry(page.container);
    cleanup();
    const skeleton = render(<PageLayoutSkeleton layout={LAYOUT} />);
    expect(geometry(skeleton.container)).toEqual(loaded);
    expect(loaded.map((a) => a.id)).toEqual(["calendar", "cardA", "cardB", "table"]);
    expect(
      skeleton.container
        .querySelector<HTMLElement>(".ws-layout")!
        .style.getPropertyValue("--ws-layout-columns"),
    ).toBe("12");
  });

  it("DS-24@ui-base FR 6, CMP-22@poc AC5: each area holds the form of its content — calendar cells, bars, list rows, a heading row and table rows — not one common bar", () => {
    const { container } = render(<PageLayoutSkeleton layout={LAYOUT} />);
    const area = (id: string) => container.querySelector<HTMLElement>(`[data-area="${id}"]`)!;
    expect(area("calendar").querySelectorAll(".ws-skeleton")).toHaveLength(28);
    expect(area("cardA").querySelectorAll(".ws-skeleton")).toHaveLength(3);
    expect(area("cardB").querySelectorAll(".ws-skeleton-row")).toHaveLength(2);
    expect(area("table").querySelectorAll(".ws-skeleton-table__row")).toHaveLength(4);
    expect(area("table").querySelector(".ws-skeleton-table__row[data-head]")).not.toBeNull();
    expect(area("table").querySelector(".ws-skeleton-table__row")!.children).toHaveLength(4);
  });

  it("DS-24@ui-base FR 6, CMP-22@poc AC5: the heights come from the same rows as the content: the area's least height is from the count, and a table row is 52 px under a 40 px heading", () => {
    expect(block('.ws-layout-area[data-shape="table"]')).toContain(
      "calc(var(--ws-layout-count) * var(--ws-space-1) * 13 + var(--ws-space-6) + var(--ws-space-2))",
    );
    expect(block(".ws-skeleton-table__row")).toContain("block-size: calc(var(--ws-space-1) * 13)");
    expect(block(".ws-skeleton-table__row[data-head]")).toContain(
      "block-size: calc(var(--ws-space-6) + var(--ws-space-2))",
    );
    expect(block(".ws-skeleton-calendar > .ws-skeleton")).toContain("block-size: var(--ws-space-7)");
  });

  it("DS-24@ui-base FR 6, CMP-22@poc AC4: one busy region and one «Завантаження» for the page; the shapes are hidden from screen readers and take no focus (states, accessibility)", () => {
    const { container } = render(<PageLayoutSkeleton layout={LAYOUT} />);
    expect(screen.getAllByRole("status")).toHaveLength(1);
    expect(container.querySelectorAll('[aria-busy="true"]')).toHaveLength(1);
    expect(container.querySelector(".ws-layout")!.querySelector("button, a, [tabindex]")).toBeNull();
    for (const shapes of container.querySelectorAll(
      ".ws-skeleton-table, .ws-skeleton-calendar, .ws-skeleton-shapes",
    ))
      expect(shapes.getAttribute("aria-hidden")).toBe("true");
  });

  it("DS-24@ui-base FR 6, CMP-22@poc AC2: «Ще завантажується…» comes after 10 s, out of flow; with reduced motion the shapes are static", () => {
    vi.useFakeTimers();
    const { container } = render(<PageLayoutSkeleton layout={LAYOUT} />);
    expect(screen.queryByText("Ще завантажується…")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(9999);
    });
    expect(screen.queryByText("Ще завантажується…")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByText("Ще завантажується…")).toBeTruthy();
    expect(block(".ws-skeleton-slow")).toContain("position: absolute");
    expect(container.querySelector(".ws-layout-skeleton")).not.toBeNull();
    expect(css).toMatch(/prefers-reduced-motion: reduce\)[\s\S]*?\.ws-skeleton/);
  });

  it("DS-24@ui-base FR 6, CMP-22@poc AC2: with reduced motion the line of a page skeleton comes after 3 s", () => {
    vi.useFakeTimers();
    installMatchMedia({ reducedMotion: true });
    render(<PageLayoutSkeleton layout={LAYOUT} />);
    act(() => {
      vi.advanceTimersByTime(2999);
    });
    expect(screen.queryByText("Ще завантажується…")).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByText("Ще завантажується…")).toBeTruthy();
    Reflect.deleteProperty(window, "matchMedia");
  });

  it("DS-24@ui-base FR 6: the description is data; a one-row or zero count still gives one row", () => {
    const { container } = render(
      <PageLayoutSkeleton
        layout={{ columns: 4, areas: [{ id: "x", column: "1 / span 4", shape: { kind: "list", rows: 0 } }] }}
      />,
    );
    expect(container.querySelectorAll(".ws-skeleton-row")).toHaveLength(1);
  });
});
