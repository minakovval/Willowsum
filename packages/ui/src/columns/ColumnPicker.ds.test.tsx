import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { ColumnPicker, type ColumnChoice } from "./ColumnPicker.tsx";

/**
 * CMP-63@ds on the markup (release ds, row C4b part 2): the button, the dialog, the rows, the required column, the
 * change at once, the reset. The 36 px rows, the 20 px glyph and the colours are in `ColumnPicker.ds.css.test.ts`.
 */
afterEach(cleanup);
const COLUMNS: ColumnChoice[] = [
  { key: "name", label: "Назва", required: true },
  { key: "category", label: "Категорія" },
  { key: "account", label: "Рахунок" },
];

function Case() {
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  return (
    <I18nProvider initialLocale="uk">
      <ColumnPicker
        columns={COLUMNS}
        hidden={hidden}
        onToggle={(key, visible) =>
          setHidden((h) => {
            const next = new Set(h);
            if (visible) next.delete(key);
            else next.add(key);
            return next;
          })
        }
        onReset={() => setHidden(new Set())}
      />
      <p data-testid="table">
        {COLUMNS.filter((c) => !hidden.has(c.key))
          .map((c) => c.label)
          .join("|")}
      </p>
    </I18nProvider>
  );
}
const open = () => {
  fireEvent.click(screen.getByRole("button", { name: "Колонки" }));
  return screen.getByRole("dialog", { name: "Колонки" });
};
const table = () => screen.getByTestId("table").textContent;

describe("CMP-63@ds ColumnPicker", () => {
  it("CMP-63@ds FR1, FR6: the button has `aria-haspopup=dialog` and `aria-expanded`; the panel is a dialog «Колонки» with the title and a checkbox per column; Escape closes it and returns the focus", () => {
    render(<Case />);
    const button = screen.getByRole("button", { name: "Колонки" });
    expect(button.getAttribute("aria-haspopup")).toBe("dialog");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    const dialog = open();
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(within(dialog).getByRole("heading", { name: "Колонки" })).toBeTruthy();
    expect(within(dialog).getAllByRole("checkbox").length).toBe(3);
    fireEvent.keyDown(dialog, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("CMP-63@ds FR5, AC1, AC4: a box shows or hides its column at once and the change is announced; «Скинути до типових» returns the default set", () => {
    render(<Case />);
    const dialog = open();
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Категорія" }));
    expect(table()).toBe("Назва|Рахунок");
    expect(screen.getByTestId("columns-announcement").textContent).toBe("Колонку «Категорія» приховано");
    fireEvent.click(within(dialog).getByRole("button", { name: "Скинути до типових" }));
    expect(table()).toBe("Назва|Категорія|Рахунок");
  });

  it("CMP-63@ds FR2, FR4, AC2: the required column is a disabled box marked «завжди» with `aria-disabled`, and pressing it changes nothing", () => {
    render(<Case />);
    const dialog = open();
    const box = within(dialog).getByRole("checkbox", { name: /Назва/ }) as HTMLInputElement;
    expect(box.disabled).toBe(true);
    expect(box.checked).toBe(true);
    expect(box.closest('[aria-disabled="true"]')).not.toBeNull();
    expect(within(dialog).getByText("завжди")).toBeTruthy();
    fireEvent.click(box);
    expect(table()).toBe("Назва|Категорія|Рахунок");
  });
});
