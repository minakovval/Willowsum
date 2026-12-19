import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { useState } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { ColumnPicker, type ColumnChoice } from "./ColumnPicker.tsx";

afterEach(cleanup);

const COLUMNS: ColumnChoice[] = [
  { key: "name", label: "Назва", required: true },
  { key: "category", label: "Категорія" },
  { key: "account", label: "Рахунок" },
];

/** A consumer: the table shows the columns that are not hidden; «типові» is the empty hidden set. */
function Case({ initial = [] }: { initial?: string[] }) {
  const [hidden, setHidden] = useState(new Set(initial));
  return (
    <I18nProvider>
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
      <ul aria-label="таблиця">
        {COLUMNS.filter((c) => !hidden.has(c.key)).map((c) => (
          <li key={c.key}>{c.label}</li>
        ))}
      </ul>
    </I18nProvider>
  );
}

const opener = () => screen.getByRole("button", { name: "Колонки" });
const openPanel = () => {
  fireEvent.click(opener());
  return screen.getByRole("dialog", { name: "Колонки" });
};
const shown = () => within(screen.getByRole("list", { name: "таблиця" })).queryAllByRole("listitem");

describe("CMP-63@accounts ColumnPicker", () => {
  it("CMP-63@accounts AC1: clearing «Категорія» removes the column at once, with no confirm button, and the change is announced", () => {
    render(<Case />);
    const dialog = openPanel();
    expect(shown().map((e) => e.textContent)).toEqual(["Назва", "Категорія", "Рахунок"]);
    expect(within(dialog).queryByRole("button", { name: /Застосувати/ })).toBeNull();
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Категорія" }));
    expect(shown().map((e) => e.textContent)).toEqual(["Назва", "Рахунок"]);
    expect(screen.getByTestId("columns-announcement").textContent).toBe("Колонку «Категорія» приховано");
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Категорія" }));
    expect(shown()).toHaveLength(3);
    expect(screen.getByTestId("columns-announcement").textContent).toBe("Колонку «Категорія» показано");
  });

  it("CMP-63@accounts AC2: the required column «Назва» is a disabled checked box with the note «завжди»", () => {
    render(<Case />);
    const dialog = openPanel();
    const name = within(dialog).getByRole("checkbox", { name: /Назва/ }) as HTMLInputElement;
    expect(name.disabled).toBe(true);
    expect(name.checked).toBe(true);
    expect(within(dialog).getByText("завжди")).toBeTruthy();
    fireEvent.click(name);
    expect(shown().map((e) => e.textContent)).toContain("Назва");
  });

  it("CMP-63@accounts AC4: «Скинути до типових» shows the default set again and announces it", () => {
    render(<Case initial={["category", "account"]} />);
    const dialog = openPanel();
    expect(shown().map((e) => e.textContent)).toEqual(["Назва"]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Скинути до типових" }));
    expect(shown().map((e) => e.textContent)).toEqual(["Назва", "Категорія", "Рахунок"]);
    expect((within(dialog).getByRole("checkbox", { name: "Категорія" }) as HTMLInputElement).checked).toBe(
      true,
    );
    expect(screen.getByTestId("columns-announcement").textContent).toBe("Показано типові колонки");
  });

  it("CMP-63@accounts «Клавіатура»: the button has aria-haspopup=dialog and aria-expanded; the panel is a dialog named «Колонки»; Esc closes it and focus returns to the button; focus starts on the first enabled box", () => {
    render(<Case />);
    expect(opener().getAttribute("aria-haspopup")).toBe("dialog");
    expect(opener().getAttribute("aria-expanded")).toBe("false");
    const dialog = openPanel();
    expect(opener().getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(within(dialog).getByRole("checkbox", { name: "Категорія" }));
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener());
  });

  it("CMP-63@accounts states: hover and focus come from the stylesheet with tokens only (row hover surface-300, 3 px focus ring); empty, loading and error do not apply to a list of checkboxes", () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(dir, "../styles/components.css"), "utf8").replace(/\s+/g, " ");
    expect(css).toContain(".ws-column-picker-list li:hover { background: var(--ws-surface-300); }");
    expect(css).toContain(
      ".ws-column-picker-reset:focus-visible { outline: var(--ws-focus-ring-width) solid var(--ws-focus); outline-offset: var(--ws-focus-ring-offset); }",
    );
    const block = css.slice(css.indexOf("/* CMP-63@PoC v2"));
    expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
  });

  it("CMP-63@accounts «Колір не єдина ознака»: a chosen column is a ticked native checkbox, not only a colour", () => {
    render(<Case initial={["account"]} />);
    const dialog = openPanel();
    expect((within(dialog).getByRole("checkbox", { name: "Рахунок" }) as HTMLInputElement).checked).toBe(
      false,
    );
    expect((within(dialog).getByRole("checkbox", { name: "Категорія" }) as HTMLInputElement).checked).toBe(
      true,
    );
  });
});
