import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { createRef } from "react";
import { Popover } from "./popover/Popover.tsx";
import { EmptyState } from "./states/EmptyState.tsx";
import { ErrorState } from "./states/ErrorState.tsx";
import { Skeleton } from "./skeleton/Skeleton.tsx";
import { Table, type TableColumn, type TableRow } from "./table/Table.tsx";
import { colors, cssDeclarations } from "./tokens/index.ts";

/**
 * DS-01@poc on the shared components and the real stylesheet (jsdom has no layout: what depends on it is read from
 * the CSS): the four states of a data view (FR 7, AC4, AC7), a panel opens from its control (FR 15, AC8), a table
 * cell is one line (FR 16, AC9), the usage bar has its own place (FR 30), the goal scale (FR 31).
 */
const css = readFileSync(
  resolve(dirname(fileURLToPath(import.meta.url)), "styles/components.css"),
  "utf8",
).replace(/\/\*[\s\S]*?\*\//g, "");
const decls = cssDeclarations(css);
const rule = (selector: string): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const d of decls)
    if (d.atRules.length === 0 && d.selector.split(",").some((s) => s.trim() === selector))
      out[d.property] = d.value;
  return out;
};
const wrap = (ui: React.ReactElement) => render(<I18nProvider initialLocale="uk">{ui}</I18nProvider>);

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("DS-01@poc FR 7: four states of every data view", () => {
  it("DS-01@poc FR 7, AC4: loading is a skeleton (no spinner), empty explains, error offers «Спробувати ще раз», and the content is the fourth state", () => {
    const loading = wrap(<Skeleton variant="row" lines={3} />);
    expect(loading.container.querySelector("[aria-busy='true']")).not.toBeNull();
    expect(loading.container.querySelectorAll(".ws-skeleton").length).toBeGreaterThan(0);
    expect(loading.container.querySelector("[role='progressbar'], .ws-spinner")).toBeNull();
    cleanup();

    const empty = wrap(
      <EmptyState title="Транзакцій ще немає" text="Додайте першу вручну." icon="transactions" />,
    );
    expect(empty.container.querySelector("[data-state='empty']")).not.toBeNull();
    expect(empty.container.textContent).toContain("Транзакцій ще немає");
    cleanup();

    const retry = vi.fn();
    wrap(<ErrorState text="Не вдалося завантажити." onRetry={retry} />);
    fireEvent.click(screen.getByRole("button", { name: "Спробувати ще раз" }));
    expect(retry).toHaveBeenCalledTimes(1);
    cleanup();

    const columns: TableColumn[] = [{ key: "name", label: "Рахунок" }];
    const rows: TableRow[] = [{ id: "a", cells: { name: "Зарплатна ··4417" } }];
    wrap(<Table caption="Рахунки" columns={columns} rows={rows} />);
    expect(screen.getByText("Зарплатна ··4417")).toBeTruthy();
    const states = (state: "loading" | "empty" | "error") =>
      wrap(<Table caption="Рахунки" columns={columns} rows={[]} state={state} />).container;
    cleanup();
    expect(states("loading").querySelector("[aria-busy='true']")).not.toBeNull();
    cleanup();
    expect(states("empty").querySelector("[data-state='empty']")).not.toBeNull();
    cleanup();
    states("error");
    expect(screen.getByRole("button", { name: "Спробувати ще раз" })).toBeTruthy();
  });

  it("DS-01@poc FR 7: the error of one widget stays in its place and does not break the others", () => {
    wrap(
      <>
        <section aria-label="Тренд">
          <ErrorState text="Не вдалося завантажити тренд." onRetry={() => {}} />
        </section>
        <section aria-label="Дохід">
          <p>Зарплата 5 600,00 €</p>
        </section>
      </>,
    );
    expect(screen.getByRole("region", { name: "Тренд" }).textContent).toContain("Помилка");
    expect(screen.getByRole("region", { name: "Дохід" }).textContent).toBe("Зарплата 5 600,00 €");
    expect(screen.getAllByRole("alert")).toHaveLength(1);
  });

  it("DS-01@poc AC7: a list that loads longer than 10 s gets «Ще завантажується…» under the skeleton", () => {
    vi.useFakeTimers();
    wrap(<Skeleton variant="row" lines={4} />);
    expect(screen.queryByText("Ще завантажується…")).toBeNull();
    act(() => vi.advanceTimersByTime(9999));
    expect(screen.queryByText("Ще завантажується…")).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByText("Ще завантажується…")).toBeTruthy();
  });
});

describe("DS-01@poc FR 15: a panel opens from its control, aligned with it", () => {
  it("DS-01@poc FR 15, AC8: the popover sits in the host of its button under it, lined up with its start or end edge", () => {
    const anchor = createRef<HTMLDivElement>();
    for (const align of ["start", "end"] as const) {
      const { container } = render(
        <div ref={anchor} className="ws-popover-host">
          <button type="button">Внести</button>
          <Popover open onClose={() => {}} label="Внести" anchor={anchor} align={align}>
            <input aria-label="Сума" />
          </Popover>
        </div>,
      );
      const host = container.querySelector(".ws-popover-host")!;
      const panel = host.querySelector(".ws-popover")!;
      expect(panel.parentElement).toBe(host);
      expect(panel.className).toContain(`ws-popover--${align}`);
      cleanup();
    }
  });

  it("DS-01@poc FR 15, AC8: in the stylesheet the popover is positioned from the host: below it, above when there is no room, never at a fixed place of the screen", () => {
    expect(rule(".ws-popover-host").position).toBe("relative");
    const panel = rule(".ws-popover");
    expect(panel.position).toBe("absolute");
    expect(panel["inset-block-start"]).toBe("calc(100% + var(--ws-space-1))");
    expect(rule('.ws-popover[data-placement="above"]')["inset-block-end"]).toBe(
      "calc(100% + var(--ws-space-1))",
    );
    expect(rule(".ws-popover--start")["inset-inline-start"]).toBe("0");
    expect(rule(".ws-popover--end")["inset-inline-end"]).toBe("0");
    expect(panel.top).toBeUndefined();
    expect(panel.left).toBeUndefined();
  });

  it("DS-01@poc FR 15, AC8: with no room below the popover moves above its control", () => {
    const anchor = createRef<HTMLDivElement>();
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      const box = (top: number, height: number) =>
        ({
          top,
          bottom: top + height,
          height,
          left: 0,
          right: 0,
          width: 0,
          x: 0,
          y: top,
          toJSON: () => ({}),
        }) as DOMRect;
      if (this.classList.contains("ws-popover")) return box(780, 120);
      if (this.classList.contains("ws-popover-host")) return box(740, 40);
      return box(0, 0);
    });
    const ui = (open: boolean) => (
      <div ref={anchor} className="ws-popover-host">
        <button type="button">Внести</button>
        <Popover open={open} onClose={() => {}} label="Внести" anchor={anchor}>
          <input aria-label="Сума" />
        </Popover>
      </div>
    );
    const { container, rerender } = render(ui(false));
    rerender(ui(true));
    expect(container.querySelector(".ws-popover")!.getAttribute("data-placement")).toBe("above");
  });
});

describe("DS-01@poc FR 16: a table cell is one line", () => {
  const COLUMNS: TableColumn[] = [
    { key: "name", label: "Контрагент", width: "40%" },
    { key: "when", label: "Дата", width: "30%" },
    { key: "value", label: "Сума", type: "amount", width: "30%" },
  ];
  const row = (id: string, name: string): TableRow => ({
    id,
    cells: { name, when: "12.11.2026", value: "10,00 €" },
  });
  const LONG = "Торговельний дім «Південна зірка» — оптові поставки побутової хімії та господарських товарів";
  const table = (rows: TableRow[]) => (
    <I18nProvider>
      <Table caption="Транзакції" columns={COLUMNS} rows={rows} />
    </I18nProvider>
  );

  it("DS-01@poc FR 16, AC9: a long name is one line with «…», the full name is in the tooltip at hover and focus", () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(100);
    vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(500);
    const { container } = render(table([row("a", LONG)]));
    const cut = container.querySelector<HTMLElement>("td .ws-truncate")!;
    const one = rule(".ws-truncate");
    expect([one["white-space"], one["text-overflow"], one.overflow]).toEqual([
      "nowrap",
      "ellipsis",
      "hidden",
    ]);
    expect(cut.tabIndex).toBe(0);
    fireEvent.mouseEnter(cut);
    expect(screen.getByRole("tooltip").textContent).toBe(LONG);
    fireEvent.mouseLeave(cut);
    fireEvent.focus(cut);
    expect(screen.getByRole("tooltip").textContent).toBe(LONG);
  });

  it("DS-01@poc FR 16, AC9: the column width comes from the schema, not from the text: the same `colgroup` for a short and a long name, a fixed layout", () => {
    const widths = (rows: TableRow[]) => {
      const { container } = render(table(rows));
      const w = [...container.querySelectorAll<HTMLElement>("col")].map((c) => c.style.width);
      cleanup();
      return w;
    };
    expect(widths([row("a", "Кафе")])).toEqual(["40%", "30%", "30%"]);
    expect(widths([row("a", LONG)])).toEqual(["40%", "30%", "30%"]);
    expect(rule(".ws-dtable")["table-layout"]).toBe("fixed");
    expect(rule(".ws-dtable td").overflow).toBe("hidden");
  });
});

describe("DS-01@poc FR 30: a usage bar has its own place", () => {
  it("DS-01@poc FR 30: the bar is a full-width block of its own; the word and the percent follow in the column, nothing is laid over it", () => {
    const usage = rule(".ws-usage");
    expect([usage.display, usage["flex-direction"]]).toEqual(["flex", "column"]);
    const track = rule(".ws-usage-track");
    expect(track["inline-size"]).toBe("100%");
    for (const sel of [".ws-usage", ".ws-usage-track", ".ws-usage-fill", ".ws-usage-tail", ".ws-usage-sub"]) {
      const r = rule(sel);
      expect(r.position, sel).toBeUndefined();
      expect(r["z-index"], sel).toBeUndefined();
      expect(r["margin-block-start"], sel).toBeUndefined();
    }
  });
});

describe("DS-01@poc FR 31: the goal scale is its own", () => {
  it("DS-01@poc FR 31: the stops are `goal-0` #FFD000, `goal-25` #E6CF1A, `goal-55` #9ACD32, `goal-80` #4CAF50, `goal-100` #2E7D32 and the pause `goal-paused` #C5CAD1", () => {
    const light = (n: keyof typeof colors) => colors[n].light.toUpperCase();
    // Six tokens of their own, each a different colour (the values: tokens.test.ts, «canvas P0 tokens»).
    const goal = (["goal-0", "goal-25", "goal-55", "goal-80", "goal-100", "goal-paused"] as const).map(light);
    expect(new Set(goal).size).toBe(goal.length);
    // Not the scale of the limit usage, and not the amber of the goal's icon.
    const usage = (["usage-0", "usage-30", "usage-55", "usage-75", "usage-95"] as const).map(light);
    for (const stop of goal) expect(usage).not.toContain(stop);
    expect(light("goal-0")).not.toBe(light("accent"));
  });
});
