// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { I18nProvider } from "@willowsum/i18n";
import { ListParams } from "./ListParams.tsx";

afterEach(cleanup);

const items = [{ id: "x", label: "Пункт", icon: "eye" as const, checked: false, onSelect: () => {} }];
const show = (list: typeof items | []) =>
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
