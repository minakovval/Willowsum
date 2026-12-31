import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { useState } from "react";
import { HideAmountsProvider } from "../privacy/HideAmounts.tsx";
import { layout } from "../tokens/index.ts";
import { describe, expect, it, vi } from "vitest";
import { DataList, type DataListProps } from "./DataList.tsx";
import {
  EMPTY_DATA_LIST_STATE,
  type DataListField,
  type DataListRecord,
  type DataListState,
} from "./dataListModel.ts";
import type { SavedViewItem, SavedViewsController, SaveResult } from "./SavedViews.tsx";

const fields: DataListField[] = [
  { key: "name", label: "Назва", sortable: true, required: true },
  {
    key: "kind",
    label: "Вид",
    filter: [
      { value: "wine", label: "Вино" },
      { value: "art", label: "Мистецтво" },
    ],
  },
  { key: "note", label: "Нотатка", optional: true },
];
const rec = (id: string, kind: string): DataListRecord => ({
  id,
  label: id,
  values: { name: id, kind },
  cells: { name: id, kind, note: "" },
  card: { title: id },
  actions: [{ id: "open", label: `Відкрити ${id}`, icon: "chevron-right", onSelect: () => undefined }],
});
const records = [rec("Бордо", "wine"), rec("Рембрандт", "art"), rec("Токай", "wine")];

function Harness(
  p: Partial<DataListProps> & { initial?: Partial<DataListState>; controller?: SavedViewsController },
) {
  const [state, setState] = useState<DataListState>({
    ...EMPTY_DATA_LIST_STATE,
    hidden: ["note"],
    ...p.initial,
  });
  return (
    <I18nProvider>
      <HideAmountsProvider initialHidden={false}>
        <DataList
          label="Колекція"
          fields={fields}
          records={records}
          state={state}
          onState={setState}
          empty={{ title: "Порожньо", text: "Додайте запис" }}
          savedViews={p.controller}
          {...(p.dropped ? { dropped: p.dropped } : {})}
          {...(p.status ? { status: p.status } : {})}
          {...(p.onRetry ? { onRetry: p.onRetry } : {})}
          {...(p.records ? { records: p.records } : {})}
        />
      </HideAmountsProvider>
    </I18nProvider>
  );
}

function controller(over: Partial<SavedViewsController> = {}): SavedViewsController {
  const wines: SavedViewItem = {
    id: "v1",
    name: "Вина до продажу",
    isDefault: false,
    state: { ...EMPTY_DATA_LIST_STATE, filters: { kind: ["wine"] }, hidden: ["note"] },
  };
  const ok = (): Promise<SaveResult> => Promise.resolve("ok");
  return {
    views: [wines],
    active: null,
    onApply: vi.fn(),
    onSave: vi.fn(ok),
    onUpdate: vi.fn(ok),
    onRename: vi.fn(ok),
    onDefault: vi.fn(ok),
    onDelete: vi.fn(ok),
    ...over,
  };
}

describe("DAT-01@accounts DataList", () => {
  it("DAT-01@accounts FR 2: «Картки» is the default and «Таблиця» is a switch that the keyboard reaches", () => {
    render(<Harness />);
    expect(screen.queryByRole("table")).toBeNull();
    expect(screen.getAllByRole("listitem").length).toBeGreaterThanOrEqual(3);
    const rest = screen.getByRole("button", { name: "Параметри" });
    fireEvent.click(rest);
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Таблиця" }));
    expect(screen.getByRole("table")).toBeTruthy();
    fireEvent.click(rest);
    expect(screen.getByRole("menuitemradio", { name: "Таблиця" }).getAttribute("aria-checked")).toBe("true");
  });

  it("DAT-01@accounts FR 4: the button «Фільтри · N» counts the filters and the list narrows on «Показати N»", () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole("button", { name: /Фільтри/ }));
    fireEvent.click(screen.getByRole("button", { name: /Вид/ }));
    fireEvent.click(screen.getByRole("option", { name: "Вино" }));
    fireEvent.click(screen.getByRole("button", { name: "Показати 2" }));
    expect(screen.getByRole("button", { name: /Фільтри · 1/ })).toBeTruthy();
    expect(screen.queryByText("Рембрандт")).toBeNull();
    expect(screen.getByText("Бордо")).toBeTruthy();
  });

  it("DAT-01@accounts FR 4: no match shows «Нічого не знайдено» with a reset", () => {
    render(<Harness initial={{ filters: { kind: ["nothing"] } }} />);
    expect(screen.getByText("Нічого не знайдено")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Скинути фільтри" }));
    expect(screen.getByText("Бордо")).toBeTruthy();
  });

  it("DAT-01@accounts FR 11: a column the user switches off in «Колонки» leaves the table", () => {
    render(<Harness initial={{ mode: "table", hidden: [] }} />);
    expect(screen.getByRole("columnheader", { name: /Вид/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Колонки/ }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Вид" }));
    expect(screen.queryByRole("columnheader", { name: /Вид/ })).toBeNull();
  });

  it("DAT-01@accounts FR 4: a sortable heading sorts and announces the order", () => {
    render(<Harness initial={{ mode: "table" }} />);
    fireEvent.click(screen.getByRole("button", { name: /Назва/ }));
    expect(
      screen
        .getAllByRole("status")
        .map((n) => n.textContent)
        .join(" "),
    ).toContain("за зростанням");
    fireEvent.click(screen.getByRole("button", { name: /Назва/ }));
    expect(
      screen
        .getAllByRole("status")
        .map((n) => n.textContent)
        .join(" "),
    ).toContain("за спаданням");
  });

  it("DAT-01@accounts FR 12: the table is the CMP-26 template that becomes cards below 520 px of its container", () => {
    // jsdom has no layout: assert the two things that make the switch happen. The table sits in the container
    // (`container-type: inline-size`) of the template, not in its `flat` variant (which keeps rows as rows), and the
    // stylesheet turns such a table into cards below 520 px of that container. The real 480 px run is the e2e.
    const { container } = render(<Harness initial={{ mode: "table" }} />);
    const wrap = container.querySelector(".ws-dtable-wrap");
    expect(wrap).not.toBeNull();
    expect(wrap!.classList.contains("ws-dtable-wrap--flat")).toBe(false);
    expect(wrap!.querySelector("table.ws-dtable")).not.toBeNull();
    const css = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), "../styles/components.css"),
      "utf8",
    );
    expect(css).toMatch(/\.ws-dtable-wrap\s*\{[^}]*container-type:\s*inline-size/);
    // Below `table-stack-below` (520 px, tokens.test.ts) of the container.
    const below = `@container \\(max-width: ${layout["table-stack-below"] - 1}px\\)`;
    expect(css).toMatch(
      new RegExp(`${below}\\s*\\{[^@]*\\.ws-dtable-wrap:not\\(\\.ws-dtable-wrap--flat\\) \\.ws-dtable`),
    );
  });

  it("DAT-01@accounts EC2: a deleted attribute shows a warning and the list keeps working", () => {
    render(<Harness dropped={["Колір"]} />);
    expect(screen.getByText("Частину умов вимкнено")).toBeTruthy();
    expect(screen.getByText(/Колір/)).toBeTruthy();
    expect(screen.getByText("Бордо")).toBeTruthy();
  });

  it("DAT-01@accounts FR 1: loading, error with a retry and empty are separate states", () => {
    const onRetry = vi.fn();
    const { rerender } = render(<Harness status="loading" />);
    expect(document.querySelector("[aria-busy='true']")).not.toBeNull();
    rerender(<Harness status="error" onRetry={onRetry} />);
    fireEvent.click(screen.getByRole("button", { name: /ще раз|Повторити/i }));
    expect(onRetry).toHaveBeenCalled();
    rerender(<Harness records={[]} />);
    expect(screen.getByText("Порожньо")).toBeTruthy();
  });

  it("DAT-01@accounts FR 1: a long list is cut into pages", () => {
    const many = Array.from({ length: 30 }, (_, i) => rec(`Запис ${String(i).padStart(2, "0")}`, "wine"));
    render(<Harness records={many} />);
    expect(screen.queryByText("Запис 29")).toBeNull();
    expect(screen.getByText("Запис 00")).toBeTruthy();
  });
});

describe("DAT-01@accounts saved views", () => {
  const openMenu = () => fireEvent.click(screen.getByRole("button", { name: "Збережені вигляди" }));

  it("DAT-01@accounts AC1: «Зберегти вигляд» asks a name, saves it and the view is in the menu", async () => {
    const c = controller();
    render(<Harness controller={c} initial={{ filters: { kind: ["wine"] } }} />);
    expect(screen.getByText("Незбережені зміни")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Зберегти вигляд" }));
    const dialog = screen.getByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText(/Назва вигляду/), {
      target: { value: "Вина до продажу" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти вигляд" }));
    await waitFor(() =>
      expect(c.onSave).toHaveBeenCalledWith(
        "Вина до продажу",
        expect.objectContaining({ filters: { kind: ["wine"] } }),
      ),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    openMenu();
    expect(
      within(screen.getByRole("menu", { name: "Збережені вигляди" })).getByText("Вина до продажу"),
    ).toBeTruthy();
  });

  it("DS-05@poc FR 12: a view name longer than 60 characters stays in the field, is not saved and the field says how much to remove", () => {
    const c = controller();
    render(<Harness controller={c} initial={{ filters: { kind: ["wine"] } }} />);
    fireEvent.click(screen.getByRole("button", { name: "Зберегти вигляд" }));
    const dialog = screen.getByRole("dialog");
    const input = within(dialog).getByLabelText<HTMLInputElement>(/Назва вигляду/);
    fireEvent.change(input, { target: { value: "в".repeat(63) } });
    expect(input.value).toHaveLength(63);
    expect(within(dialog).getByText(/Приберіть зайві символи: 3\./)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти вигляд" }));
    expect(c.onSave).not.toHaveBeenCalled();
  });

  it("DAT-01@accounts FR 7: an opened view is applied, then makeDefault, rename and delete work", async () => {
    const view = controller().views[0]!;
    const c = controller({ active: view });
    render(<Harness controller={c} initial={view.state} />);
    expect(screen.queryByText("Незбережені зміни")).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "Ще дії" })[0]!);
    fireEvent.click(screen.getByRole("menuitem", { name: "Зробити типовим" }));
    await waitFor(() => expect(c.onDefault).toHaveBeenCalledWith("v1"));
    fireEvent.click(screen.getAllByRole("button", { name: "Ще дії" })[0]!);
    fireEvent.click(screen.getByRole("menuitem", { name: "Перейменувати" }));
    fireEvent.change(screen.getByLabelText(/Назва вигляду/), { target: { value: "Нове" } });
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Перейменувати" }));
    await waitFor(() => expect(c.onRename).toHaveBeenCalledWith("v1", "Нове"));
    fireEvent.click(screen.getAllByRole("button", { name: "Ще дії" })[0]!);
    fireEvent.click(screen.getByRole("menuitem", { name: "Видалити" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Видалити вигляд" }));
    await waitFor(() => expect(c.onDelete).toHaveBeenCalledWith("v1"));
  });

  it("CMP-21@ds FR 6: a typed view name is asked about before the name dialog closes", () => {
    const c = controller();
    render(<Harness controller={c} initial={{ filters: { kind: ["wine"] } }} />);
    fireEvent.click(screen.getByRole("button", { name: "Зберегти вигляд" }));
    fireEvent.change(screen.getByLabelText(/Назва вигляду/), { target: { value: "Мої вина" } });
    fireEvent.click(screen.getByRole("button", { name: "Закрити" }));
    const question = screen.getByRole("alertdialog", { name: "Зберегти зміни?" });
    expect(question.textContent).toContain("Назву вигляду не збережено.");
    fireEvent.click(within(question).getByRole("button", { name: "Не зберігати" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(c.onSave).not.toHaveBeenCalled();
  });

  it("DAT-01@accounts FR 7: opening a view from the menu applies it", () => {
    const c = controller();
    render(<Harness controller={c} />);
    openMenu();
    fireEvent.click(
      within(screen.getByRole("menu", { name: "Збережені вигляди" })).getByText("Вина до продажу"),
    );
    expect(c.onApply).toHaveBeenCalledWith(c.views[0]);
  });

  it("DAT-01@accounts FR 7: a taken name, the limit and a failure keep the dialog open with the reason", async () => {
    for (const [result, text] of [
      ["taken", /вже є/],
      ["limit", /межі/],
      ["error", /Не вдалося виконати/],
    ] as const) {
      const c = controller({ onSave: vi.fn(() => Promise.resolve(result)) });
      const { unmount } = render(<Harness controller={c} initial={{ filters: { kind: ["art"] } }} />);
      fireEvent.click(screen.getByRole("button", { name: "Зберегти вигляд" }));
      fireEvent.change(screen.getByLabelText(/Назва вигляду/), { target: { value: "X" } });
      fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Зберегти вигляд" }));
      await waitFor(() => expect(screen.getByRole("dialog").textContent).toMatch(text));
      unmount();
    }
  });

  it("CMP-32@accounts AC2: without a saved view a remembered mode or columns raise no badge, a filter does", () => {
    const c = controller({ active: null });
    const { unmount } = render(<Harness controller={c} initial={{ mode: "table", hidden: [] }} />);
    expect(screen.queryByText("Незбережені зміни")).toBeNull();
    expect(screen.queryByRole("button", { name: "Зберегти вигляд" })).toBeNull();
    unmount();
    render(<Harness controller={c} initial={{ filters: { kind: ["art"] } }} />);
    expect(screen.getByText("Незбережені зміни")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Зберегти вигляд" })).toBeTruthy();
  });

  it("CMP-32@accounts AC2: the badge «Незбережені зміни» and «Зберегти вигляд» show only while the state differs", () => {
    const view = controller().views[0]!;
    const c = controller({ active: view });
    const { rerender } = render(<Harness controller={c} initial={view.state} />);
    expect(screen.queryByText("Незбережені зміни")).toBeNull();
    expect(screen.queryByRole("button", { name: "Зберегти вигляд" })).toBeNull();
    rerender(<Harness controller={c} initial={{ ...view.state, mode: "table" }} key="x" />);
    expect(screen.getByText("Незбережені зміни")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Зберегти вигляд" })).toBeTruthy();
  });
});
