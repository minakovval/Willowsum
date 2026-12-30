import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BRAND_NAME, I18nProvider } from "@willowsum/i18n";
import { AppShell, NAV_ID, ShellHeader, type ShellHeaderProps } from "./AppShell.tsx";

const PROPS: ShellHeaderProps = {
  sections: [
    {
      id: "money",
      label: "Гроші",
      href: "#/money",
      pages: [
        { id: "a", label: "Транзакції", href: "#/a" },
        { id: "b", label: "Рахунки", href: "#/b" },
      ],
    },
  ],
  currentSectionId: "money",
  currentPageId: "a",
  brand: { href: "#/", label: `${BRAND_NAME}, Бюджет` },
  add: { label: "Додати", kicker: "Створити", items: [] },
  profile: {
    name: "Олена",
    role: "власник",
    space: "Дім",
    ownerLine: "власник простору «Дім»",
    menuLabel: "Меню профілю",
    items: [],
  },
  searchHref: "#/search",
};

afterEach(cleanup);

describe("CMP-69@ds: a second header on a page", () => {
  it("CMP-69@ds FR 6: repeats no id and no landmark name, also with the panels open; the shell keeps its own", () => {
    render(
      <I18nProvider>
        <AppShell {...PROPS}>
          <ShellHeader {...PROPS} scrolled copy={{ id: "x", name: "зразок" }} />
        </AppShell>
      </I18nProvider>,
    );
    for (const name of ["Сповіщення", "Пошук"])
      for (const button of screen.getAllByRole("button", { name })) fireEvent.click(button);
    const ids = [...document.querySelectorAll("[id]")].map((el) => el.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(document.getElementById(NAV_ID)).toBe(
      screen.getByRole("navigation", { name: "Основна навігація" }),
    );
    screen.getByRole("navigation", { name: "Гроші" });
    screen.getByRole("navigation", { name: "Основна навігація, зразок" });
    screen.getByRole("navigation", { name: "Гроші, зразок" });
    const headers = document.querySelectorAll(".ws-header");
    expect(headers[0]!.hasAttribute("data-scrolled")).toBe(false);
    expect(headers[1]!.hasAttribute("data-scrolled")).toBe(true);
  });
});
