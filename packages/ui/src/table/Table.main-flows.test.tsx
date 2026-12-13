import { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { Table, type TableRow } from "./Table.tsx";
import { RowQuestion } from "./RowQuestion.tsx";
import { TablePanel } from "./TablePanel.tsx";
import { AcceptTemplate, type AcceptRow } from "../templates/AcceptTemplate.tsx";
import { Select } from "../select/Select.tsx";
import { AmountField } from "../field/Field.tsx";

/** CMP-26@main-flows: the comparison variant, the «рішення» column, accept suggestions, the question under a row. */
afterEach(cleanup);
const wrap = (node: React.ReactNode) => <I18nProvider initialLocale="uk">{node}</I18nProvider>;

describe("CMP-26@main-flows AC1: the comparison variant", () => {
  it("CMP-26@main-flows AC1: source names over the sides, mirrored columns, the date cell tinted on both sides, the match column says «дата»", () => {
    const col = (s: string) => [
      { key: `${s}Date`, label: "Дата", side: s, width: "10%" },
      { key: `${s}Sum`, label: "Сума", side: s, type: "amount" as const, width: "10%" },
    ];
    const { container } = render(
      wrap(
        <Table
          caption="Пари"
          sides={[
            { id: "bank", label: "З банку" },
            { id: "mine", label: "Ваша таблиця" },
          ]}
          columns={[...col("bank"), ...col("mine"), { key: "match", label: "Збіг" }]}
          rows={[
            {
              id: "1",
              cells: { bankDate: "12.11", bankSum: "1", mineDate: "13.11", mineSum: "1", match: "! дата" },
              marks: { bankDate: "diff", mineDate: "diff" },
            },
          ]}
        />,
      ),
    );
    const groups = screen.getAllByRole("columnheader", { name: /З банку|Ваша таблиця/ });
    expect(groups.map((g) => g.textContent)).toEqual(["З банку", "Ваша таблиця"]);
    expect(groups.every((g) => g.getAttribute("colspan") === "2")).toBe(true);
    // The sides are mirrored: the same labels in the same order and the same widths.
    const heads = [...container.querySelectorAll("thead tr:last-child th")].map((h) => h.textContent);
    expect(heads).toEqual(["Дата", "Сума", "Дата", "Сума", "Збіг"]);
    const cols = [...container.querySelectorAll("col")].map((c) => c.getAttribute("style"));
    expect(cols.slice(0, 2)).toEqual(cols.slice(2, 4));
    // The line between the sides is on the first column of the second side only.
    expect(container.querySelectorAll('thead tr:last-child th[data-side-start="true"]')).toHaveLength(1);
    const tinted = [...container.querySelectorAll('td[data-diff="true"]')].map((c) => c.textContent);
    expect(tinted).toEqual(["12.11", "13.11"]);
    expect(within(container.querySelector("tbody tr")!).getByText("! дата")).toBeTruthy();
  });
});

describe("CMP-26@main-flows AC2: the «рішення» column", () => {
  it("CMP-26@main-flows AC2: changing two decisions leaves the rows' background alone and the panel shows 2 changes", () => {
    function Page() {
      const [v, setV] = useState<Record<string, string>>({});
      const ids = Array.from({ length: 12 }, (_, i) => `r${i}`);
      const changed = ids.filter((id) => (v[id] ?? "keep") !== "keep").length;
      return wrap(
        <>
          <Table
            caption="Рішення"
            columns={[{ key: "d", label: "Рішення", type: "decision" }]}
            rows={ids.map((id) => ({
              id,
              cells: {
                d: (
                  <Select
                    size="cell"
                    labelHidden
                    label={`Рішення ${id}`}
                    options={[
                      { value: "keep", label: "Залишити" },
                      { value: "merge", label: "Об’єднати" },
                    ]}
                    value={v[id] ?? "keep"}
                    onChange={(x) => setV((p) => ({ ...p, [id]: x }))}
                  />
                ),
              },
            }))}
          />
          <TablePanel label="Рішення по рядках" status={`Змінено рішень: ${changed}`} />
        </>,
      );
    }
    const { container } = render(<Page />);
    const classes = () => [...container.querySelectorAll("tbody tr")].map((r) => r.className);
    const before = classes();
    fireEvent.change(screen.getByLabelText("Рішення r1"), { target: { value: "merge" } });
    fireEvent.change(screen.getByLabelText("Рішення r4"), { target: { value: "merge" } });
    expect(screen.getByRole("status").textContent).toBe("Змінено рішень: 2");
    const rows = [...container.querySelectorAll("tbody tr")];
    expect(rows.every((r) => !r.hasAttribute("data-selected") && !r.hasAttribute("data-tone"))).toBe(true);
    expect(before).toHaveLength(12);
    expect(classes()).toEqual(before);
    // The select of the column is the 32 px cell size.
    expect(container.querySelector('.ws-select[data-size="cell"]')).not.toBeNull();
  });
});

const ACCEPT_ROWS = (value: string[]): AcceptRow[] =>
  value.map((v, i) => ({
    id: `r${i}`,
    hasValue: v !== "",
    label: `Рядок ${i}`,
    cells: { name: `Рядок ${i}`, cat: v },
  }));
const accept = (rows: AcceptRow[], onAccept = vi.fn()) => (
  <AcceptTemplate
    caption="Пропозиції"
    columns={[
      { key: "name", label: "Назва" },
      { key: "cat", label: "Категорія" },
    ]}
    rows={rows}
    value={{ with: "категорією", choose: "категорію" }}
    onAccept={onAccept}
  />
);
const EIGHT = ["А", "Б", "В", "Г", "Д", "Е", "Є", ""];

describe("CMP-26@main-flows AC3-AC5: accept suggestions", () => {
  it("CMP-26@main-flows AC3: 7 boxes ticked, the empty row's box disabled with the reason, the heading box mixed, 7 in the status and on the button", () => {
    render(wrap(accept(ACCEPT_ROWS(EIGHT))));
    const rowBoxes = screen.getAllByRole("checkbox", { name: /Рядок/ });
    expect(rowBoxes.filter((b) => (b as HTMLInputElement).checked)).toHaveLength(7);
    const last = rowBoxes[7] as HTMLInputElement;
    expect(last.disabled).toBe(true);
    expect(last.checked).toBe(false);
    expect(last.closest("[title]")?.getAttribute("title")).toBe("Спершу оберіть категорію");
    const head = screen.getByRole("checkbox", {
      name: "Вибрати всі рядки, які можна прийняти",
    }) as HTMLInputElement;
    expect(head.indeterminate).toBe(false);
    expect(head.checked).toBe(true);
    expect(screen.getByRole("status").textContent).toBe("Позначено рядків з категорією: 7");
    expect(screen.getByRole("button", { name: "Прийняти обрані · 7" })).toBeTruthy();
    // The ticked row is on the selected background (as in bulk mode).
    expect(rowBoxes[0]!.closest("tr")!.getAttribute("data-selected")).toBe("true");
  });

  it("CMP-26@main-flows AC3: the heading box is mixed while only some rows are ticked, and ticks or unticks all that can be accepted", () => {
    render(wrap(accept(ACCEPT_ROWS(EIGHT))));
    const head = () =>
      screen.getByRole("checkbox", { name: "Вибрати всі рядки, які можна прийняти" }) as HTMLInputElement;
    fireEvent.click(screen.getAllByRole("checkbox", { name: /Рядок/ })[0]!);
    expect(head().indeterminate).toBe(true);
    expect(head().getAttribute("aria-checked")).toBe("mixed");
    expect(screen.getByRole("status").textContent).toContain(": 6");
    fireEvent.click(head());
    expect(screen.getByRole("status").textContent).toContain(": 7");
    fireEvent.click(head());
    expect(screen.getByRole("status").textContent).toContain(": 0");
  });

  it("CMP-26@main-flows AC4: choosing a value for the empty row enables its box, ticks it, and the status and button show 8", () => {
    const { rerender } = render(wrap(accept(ACCEPT_ROWS(EIGHT))));
    rerender(wrap(accept(ACCEPT_ROWS([...EIGHT.slice(0, 7), "Ж"]))));
    const box = screen.getAllByRole("checkbox", { name: /Рядок/ })[7] as HTMLInputElement;
    expect(box.disabled).toBe(false);
    expect(box.checked).toBe(true);
    expect(screen.getByRole("status").textContent).toBe("Позначено рядків з категорією: 8");
    expect(screen.getByRole("button", { name: "Прийняти обрані · 8" })).toBeTruthy();
  });

  it("CMP-26@main-flows AC5: pressing the button hands over the 7 ticked rows and nothing else (no rule)", () => {
    const onAccept = vi.fn();
    render(wrap(accept(ACCEPT_ROWS(EIGHT), onAccept)));
    fireEvent.click(screen.getByRole("button", { name: "Прийняти обрані · 7" }));
    expect(onAccept).toHaveBeenCalledTimes(1);
    expect(onAccept).toHaveBeenCalledWith(["r0", "r1", "r2", "r3", "r4", "r5", "r6"]);
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("CMP-26@main-flows AC3: with nothing ticked the button is off, and in the loading state there is no panel", () => {
    const { rerender } = render(wrap(accept(ACCEPT_ROWS(["", ""]))));
    expect(screen.getByRole("button", { name: "Прийняти обрані · 0" }).getAttribute("aria-disabled")).toBe(
      "true",
    );
    rerender(
      wrap(
        <AcceptTemplate
          caption="П"
          columns={[{ key: "n", label: "Н" }]}
          rows={[]}
          state="loading"
          value={{ with: "a", choose: "b" }}
          onAccept={() => undefined}
        />,
      ),
    );
    expect(screen.queryByRole("group", { name: "Прийняти пропозиції" })).toBeNull();
  });
});

function Questions({ onRule = vi.fn() }: { onRule?: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const rows: TableRow[] = ["a", "b"].map((id) => ({
    id,
    label: `Мерчант ${id}`,
    ...(open === id ? { tone: "info" as const } : {}),
    cells: { m: `Мерчант ${id}` },
    detail:
      open === id ? (
        <RowQuestion
          title={`Ставити «Дім › Побут» для ${id} завжди?`}
          basis="Збіглося б на 14 з 15 записів"
          actionLabel="Створити правило"
          onAction={() => {
            onRule();
            setOpen(null);
          }}
          onClose={() => setOpen(null)}
        />
      ) : undefined,
  }));
  return wrap(
    <Table caption="М" columns={[{ key: "m", label: "М" }]} rows={rows} onOpen={(r) => setOpen(r.id)} />,
  );
}

describe("CMP-26@main-flows AC6-AC8: the question under a row", () => {
  it("CMP-26@main-flows AC6: pressing a row opens a region with the title, the ground, «Створити правило» and «Закрити без змін», no «Ні» or «Питати щоразу»", () => {
    const { container } = render(<Questions />);
    fireEvent.click(screen.getByRole("row", { name: "Мерчант a" }));
    const region = screen.getByRole("region", { name: "Ставити «Дім › Побут» для a завжди?" });
    expect(within(region).getByText("Збіглося б на 14 з 15 записів")).toBeTruthy();
    const buttons = within(region)
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label") ?? b.textContent);
    expect(buttons).toEqual(["Створити правило", "Закрити без змін"]);
    // The row and the question are on the info tint; the focus is on the action.
    expect(container.querySelectorAll('tr[data-tone="info"]')).toHaveLength(2);
    expect(document.activeElement).toBe(within(region).getByRole("button", { name: "Створити правило" }));
  });

  it("CMP-26@main-flows AC7: Esc closes the question, no rule is made and the focus is on the row", () => {
    const onRule = vi.fn();
    render(<Questions onRule={onRule} />);
    fireEvent.click(screen.getByRole("row", { name: "Мерчант a" }));
    fireEvent.keyDown(screen.getByRole("button", { name: "Створити правило" }), { key: "Escape" });
    expect(screen.queryByRole("region")).toBeNull();
    expect(onRule).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole("row", { name: "Мерчант a" }));
  });

  it("CMP-26@main-flows AC6: the «×» closes without a rule and returns the focus to the row; the action makes the rule once", () => {
    const onRule = vi.fn();
    render(<Questions onRule={onRule} />);
    fireEvent.click(screen.getByRole("row", { name: "Мерчант a" }));
    fireEvent.click(screen.getByRole("button", { name: "Закрити без змін" }));
    expect(onRule).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(screen.getByRole("row", { name: "Мерчант a" }));
    fireEvent.click(screen.getByRole("row", { name: "Мерчант b" }));
    fireEvent.click(screen.getByRole("button", { name: "Створити правило" }));
    expect(onRule).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("CMP-26@main-flows AC8: pressing another row closes the first question and opens the second", () => {
    render(<Questions />);
    fireEvent.click(screen.getByRole("row", { name: "Мерчант a" }));
    fireEvent.click(screen.getByRole("row", { name: "Мерчант b" }));
    const regions = screen.getAllByRole("region");
    expect(regions).toHaveLength(1);
    expect(regions[0]!.getAttribute("aria-labelledby")).toBeTruthy();
    expect(within(regions[0]!).getByRole("heading").textContent).toContain("для b");
  });
});

describe("CMP-26@main-flows AC9: the amount field in a cell", () => {
  it("CMP-26@main-flows AC9: the amount column heading is at the end, the field's value is aligned to the end with tabular figures", () => {
    const { container } = render(
      wrap(
        <Table
          caption="Суми"
          columns={[{ key: "b", label: "Залишок на сьогодні", type: "amount" }]}
          rows={[
            {
              id: "1",
              cells: {
                b: <AmountField size="cell" label="Залишок" labelHidden value="3200.00" currency="EUR" />,
              },
            },
            { id: "2", cells: { b: "415,20 €" } },
          ]}
        />,
      ),
    );
    expect(container.querySelector("th")!.className).toContain("ws-dtable-end");
    expect(container.querySelector("td")!.className).toContain("ws-dtable-end");
    const input = container.querySelector<HTMLInputElement>(".ws-field-input")!;
    expect(input.hasAttribute("data-numeric")).toBe(true);
    expect(container.querySelector(".ws-field")!.hasAttribute("data-amount")).toBe(true);
  });
});

describe("CMP-26@main-flows AC10: sort icons", () => {
  it("CMP-26@main-flows AC10: the sorted heading has chevron-up or chevron-down, the others chevrons-up-down, no «▲ ▼ ↕» characters", () => {
    const cols = [
      { key: "d", label: "Дата", sortable: true },
      { key: "n", label: "Назва", sortable: true },
    ];
    const { container, rerender } = render(
      wrap(
        <Table
          caption="С"
          columns={cols}
          rows={[]}
          onSort={() => undefined}
          sort={{ key: "d", direction: "asc" }}
        />,
      ),
    );
    const icon = (key: number) =>
      container.querySelectorAll("th")[key]!.querySelector("[data-icon]")!.getAttribute("data-icon");
    expect(icon(0)).toBe("chevron-up");
    expect(icon(1)).toBe("chevrons-up-down");
    rerender(
      wrap(
        <Table
          caption="С"
          columns={cols}
          rows={[]}
          onSort={() => undefined}
          sort={{ key: "d", direction: "desc" }}
        />,
      ),
    );
    expect(icon(0)).toBe("chevron-down");
    expect(container.textContent).not.toMatch(/[▲▼↕]/);
    const svg = container.querySelector(".ws-sort-header-arrow svg")!;
    expect(svg.getAttribute("width")).toBe("12");
  });
});
