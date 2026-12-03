// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "@willowsum/i18n";
import type { MenuItem } from "@willowsum/ui";
import { ListParams } from "./ListParams.tsx";

afterEach(cleanup);

const items = [{ id: "x", label: "Пункт", icon: "eye" as const, checked: false, onSelect: () => {} }];
const show = (list: readonly MenuItem[]) =>
  render(
    <I18nProvider>
      <ListParams items={list} />
    </I18nProvider>,
  );

describe("FIN-03@PoC AC 24: «Параметри» of the list toolbar", () => {
  it("FIN-03@PoC AC 24: with at least one menu item the icon button «Параметри» is shown, and a click opens the menu under it; Escape closes it and focus returns to the button", () => {
    show(items);
    const button = screen.getByRole("button", { name: "Параметри" });
    expect(button.querySelector("svg")).toBeTruthy();
    fireEvent.click(button);
    const menu = screen.getByRole("menu");
    expect(within(menu).getByText("Пункт")).toBeTruthy();
    expect(button.getAttribute("aria-expanded")).toBe("true");
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("FIN-03@PoC AC 24: with no menu item there is no button", () => {
    const { container } = show([]);
    expect(screen.queryByRole("button", { name: "Параметри" })).toBeNull();
    expect(container.querySelector("button")).toBeNull();
  });
});

describe("CMP-60@PoC (third criterion, partial): the menu «Параметри» and «Показати оригінальні валюти»", () => {
  const original = (onSelect: () => void) => [
    {
      id: "originals",
      label: "Показати оригінальні валюти",
      icon: "money" as const,
      checked: false,
      onSelect,
    },
  ];

  it("CMP-60@PoC AC3 (the list parameters component): while the function is not switched on there is no item at all — no menu, no «Скоро» mark anywhere in the list parameters", () => {
    const { container } = show([]);
    expect(screen.queryByText("Показати оригінальні валюти")).toBeNull();
    expect(container.textContent ?? "").not.toMatch(/Скоро|Soon/);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("CMP-60@PoC (third criterion, menu only, the column switch is not tested): when the function is on, «Показати оригінальні валюти» is in the menu and choosing it tells the list to switch the amount column", () => {
    const onSelect = vi.fn();
    show(original(onSelect));
    fireEvent.click(screen.getByRole("button", { name: "Параметри" }));
    const item = within(screen.getByRole("menu")).getByRole("menuitemcheckbox", {
      name: "Показати оригінальні валюти",
    });
    expect(item).toBeTruthy();
    fireEvent.click(item);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});
