import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { MoreActions, RowActions } from "./MoreActions.tsx";
import type { MenuItem } from "./MenuButton.tsx";

afterEach(cleanup);

const EXPORT: MenuItem = { id: "export", label: "Експортувати", icon: "download" };
const DUPLICATE: MenuItem = { id: "duplicate", label: "Дублювати", icon: "note" };
const DELETE: MenuItem = { id: "delete", label: "Видалити", icon: "trash", danger: true };

describe("CMP-61@poc extra actions", () => {
  it("CMP-61@poc AC11: a single action that is not dangerous is a button with its name — there is no «…» with one item", () => {
    const onSelect = vi.fn();
    render(<MoreActions items={[{ ...EXPORT, onSelect }]} />);
    expect(screen.queryByRole("button", { name: "Ще дії" })).toBeNull();
    const button = screen.getByRole("button", { name: "Експортувати" });
    expect(button.hasAttribute("aria-haspopup")).toBe(false);
    fireEvent.click(button);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("CMP-61@poc AC11: a link action is a link-button with its name", () => {
    render(<MoreActions items={[{ ...EXPORT, href: "#/export" }]} />);
    expect(screen.getByRole("link", { name: "Експортувати" }).getAttribute("href")).toBe("#/export");
    expect(screen.queryByRole("button", { name: "Ще дії" })).toBeNull();
  });

  it("CMP-61@poc AC11: no action — nothing at all", () => {
    const { container } = render(<MoreActions items={[]} />);
    expect(container.innerHTML).toBe("");
    const row = render(<RowActions items={[]} />);
    expect(within(row.container).queryAllByRole("button")).toEqual([]);
  });

  it("CMP-61@poc AC11: two actions are two named buttons; a dangerous one is no exception", () => {
    const onDelete = vi.fn();
    render(<MoreActions items={[DUPLICATE, { ...DELETE, onSelect: onDelete }]} />);
    expect(screen.queryByRole("button", { name: "Ще дії" })).toBeNull();
    expect(screen.getByRole("button", { name: "Дублювати" }).textContent).toBe("Дублювати");
    fireEvent.click(screen.getByRole("button", { name: "Видалити" }));
    expect(onDelete).toHaveBeenCalledTimes(1);
    cleanup();
    render(<MoreActions items={[DELETE]} />);
    expect(screen.queryByRole("button", { name: "Ще дії" })).toBeNull();
    expect(screen.getByRole("button", { name: "Видалити" })).toBeTruthy();
  });

  it("CMP-61@poc AC11: three actions are the «…» button «Ще дії» with a menu", () => {
    render(<MoreActions items={[DUPLICATE, EXPORT, DELETE]} />);
    const more = screen.getByRole("button", { name: "Ще дії" });
    expect(more.getAttribute("aria-haspopup")).toBe("menu");
    expect(screen.queryByRole("button", { name: "Дублювати" })).toBeNull();
    fireEvent.click(more);
    expect(within(screen.getByRole("menu")).getAllByRole("menuitem")).toHaveLength(3);
  });

  it("CMP-61@poc AC11: a menu takes its own names and note", () => {
    render(
      <MoreActions
        items={[DUPLICATE, EXPORT, DELETE]}
        menuLabel="Дії категорії «Кава»"
        ariaLabel="Ще дії: Кава"
        note="Чому не можна видалити"
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Ще дії: Кава" }));
    const menu = screen.getByRole("menu", { name: "Дії категорії «Кава»" });
    expect(document.getElementById(menu.getAttribute("aria-describedby")!)?.textContent).toBe(
      "Чому не можна видалити",
    );
  });

  it("CMP-61@poc AC11: the icon look — icon buttons with the name and a tooltip; a link stays a link", () => {
    const onSelect = vi.fn();
    render(
      <MoreActions
        look="icon"
        items={[
          { ...DUPLICATE, ariaLabel: "Дублювати: Кава", onSelect },
          { ...EXPORT, href: "#/export" },
        ]}
      />,
    );
    const button = screen.getByRole("button", { name: "Дублювати: Кава" });
    expect(button.classList.contains("ws-icon-button")).toBe(true);
    expect(button.textContent).toBe("");
    fireEvent.focus(button);
    expect(screen.getByRole("tooltip").textContent).toBe("Дублювати: Кава");
    fireEvent.click(button);
    expect(onSelect).toHaveBeenCalledTimes(1);
    const link = screen.getByRole("link", { name: "Експортувати" });
    expect(link.getAttribute("href")).toBe("#/export");
    expect(link.classList.contains("ws-icon-button")).toBe(true);
  });

  it("CMP-61@poc AC11: the English name comes from the catalogue", () => {
    render(
      <I18nProvider initialLocale="en">
        <MoreActions items={[DUPLICATE, EXPORT, DELETE]} />
      </I18nProvider>,
    );
    expect(screen.getByRole("button", { name: "More actions" })).toBeTruthy();
  });
});

describe("CMP-61@poc row actions", () => {
  it("CMP-61@poc AC10: the «…» at the end of the row opens every action; the row has no edit pencil", () => {
    const { container } = render(<RowActions items={[DUPLICATE, EXPORT, DELETE]} />);
    const buttons = within(container).getAllByRole("button");
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual(["Ще дії"]);
    expect(buttons[0]!.getAttribute("aria-haspopup")).toBe("menu");

    fireEvent.click(buttons[0]!);
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual([
      "Дублювати",
      "Експортувати",
      "Видалити",
    ]);
  });

  it("CMP-61@poc AC10, DS-12@poc FR 6: the «…» waits for hover unless the page keeps it visible", () => {
    const items = [DUPLICATE, EXPORT, DELETE];
    const hover = render(<RowActions items={items} />);
    expect(hover.container.querySelector(".ws-row-actions--reveal")).not.toBeNull();
    cleanup();
    const always = render(<RowActions items={items} alwaysVisible />);
    expect(always.container.querySelector(".ws-row-actions--reveal")).toBeNull();
  });

  it("CMP-61@poc AC10: one or two actions of a row are small buttons with words; a link stays a link", () => {
    const onDuplicate = vi.fn();
    const { container } = render(
      <RowActions
        items={[
          { ...DUPLICATE, onSelect: onDuplicate },
          { ...EXPORT, short: "Відкрити", ariaLabel: "Відкрити рахунок «Кава»", href: "#/a" },
        ]}
      />,
    );
    const button = within(container).getByRole("button", { name: "Дублювати" });
    expect(button.classList.contains("ws-button-sm")).toBe(true);
    expect(button.querySelector("svg")).toBeNull();
    fireEvent.click(button);
    expect(onDuplicate).toHaveBeenCalledTimes(1);
    const link = within(container).getByRole("link", { name: "Відкрити рахунок «Кава»" });
    expect([link.textContent, link.getAttribute("href")]).toEqual(["Відкрити", "#/a"]);
    expect(within(container).queryByRole("button", { name: "Ще дії" })).toBeNull();
  });

  it("CMP-61@poc AC10: the icon look for a narrow row", () => {
    const { container } = render(<RowActions items={[DUPLICATE, DELETE]} look="icon" />);
    const buttons = within(container).getAllByRole("button");
    expect(buttons.map((b) => [b.getAttribute("aria-label"), b.textContent])).toEqual([
      ["Дублювати", ""],
      ["Видалити", ""],
    ]);
  });
});
