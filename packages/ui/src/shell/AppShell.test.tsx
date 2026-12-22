import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { AppShell, FocusShell, type NavSection } from "./AppShell.tsx";

const sections: NavSection[] = [
  {
    id: "money",
    label: "Гроші",
    href: "#/money/transactions",
    pages: [
      {
        id: "transactions",
        label: "Транзакції",
        href: "#/money/transactions",
        badge: { count: 3, label: "3 до розбору" },
      },
      { id: "accounts", label: "Рахунки", href: "#/money/accounts" },
    ],
  },
  {
    id: "planning",
    label: "Планування",
    href: "#/planning/budget",
    pages: [{ id: "budget", label: "Бюджет", href: "#/planning/budget" }],
  },
];

const shell = (
  props: {
    currentSectionId: string | null;
    currentPageId: string | null;
  },
  list: readonly NavSection[] = sections,
) => (
  <I18nProvider>
    <AppShell
      sections={list}
      {...props}
      brand={{ href: "#/planning/budget", label: "Willowsum, Бюджет" }}
      add={{
        label: "Додати",
        kicker: "Створити",
        items: [
          {
            id: "transaction",
            label: "Транзакція",
            subtitle: "вручну або з файлів",
            icon: "transactions",
            href: "#/money/transactions/new",
            shortcut: { code: "KeyT", label: "T" },
          },
        ],
      }}
      profile={{
        name: "Олена Коваль",
        space: "Мій простір",
        menuLabel: "Меню профілю",
        items: [{ id: "settings", label: "Налаштування", icon: "settings", href: "#/settings" }],
      }}
    >
      <h1>Сторінка</h1>
    </AppShell>
  </I18nProvider>
);
const transactions = { currentSectionId: "money", currentPageId: "transactions" };

const mainNav = () => screen.getByRole("navigation", { name: "Основна навігація" });
const row = (name: string) => screen.getByRole("navigation", { name });
const linkNames = (el: HTMLElement) =>
  within(el)
    .getAllByRole("link")
    .map((a) => a.textContent);

describe("AppShell top menu (CMP-69@ds, UX-09@ds)", () => {
  it("CMP-69@ds AC1, FR 1; UX-09@ds FR 7: on a page below L2 the header marks the section and the row marks the L2 page", () => {
    render(shell(transactions));
    const section = within(mainNav()).getByRole("link", { name: "Гроші" });
    expect(section.getAttribute("aria-current")).toBe("true");
    expect(
      within(mainNav()).getByRole("link", { name: "Планування" }).getAttribute("aria-current"),
    ).toBeNull();
    expect(
      within(row("Гроші"))
        .getByRole("link", { name: /^Транзакції/ })
        .getAttribute("aria-current"),
    ).toBe("page");
  });

  it("CMP-69@ds AC7, FR 7; UX-09@ds AC15, FR 6: the row lists the pages of the current section only; a page of no section has no row and no current section", () => {
    const { container, rerender } = render(shell(transactions));
    expect(linkNames(mainNav())).toEqual(["Гроші", "Планування"]);
    expect(linkNames(row("Гроші"))).toEqual(["Транзакції, 3 до розбору3", "Рахунки"]);
    expect(screen.getAllByRole("navigation")).toHaveLength(2);
    rerender(shell({ currentSectionId: null, currentPageId: null }));
    expect(screen.getAllByRole("navigation")).toHaveLength(1);
    expect(container.querySelector(".ws-subnav")).toBeNull();
    expect(mainNav().querySelectorAll("[aria-current]")).toHaveLength(0);
  });

  it("UX-09@ds FR 4, AC13: no side panel, rail or bottom bar, and no collapse button", () => {
    const { container } = render(shell(transactions));
    expect(container.querySelector(".ws-shell")!.getAttribute("data-nav")).toBe("top");
    expect(container.querySelector(".ws-nav-sidebar, .ws-nav-rail, .ws-nav-bottom, aside")).toBeNull();
    expect(screen.queryByRole("button", { name: /навігацію/ })).toBeNull();
  });

  it("CMP-69@ds FR 3, AC3; UX-09@ds FR 6: a section leads to its first page; the current L2 page pressed again runs its own handler", () => {
    const onClick = vi.fn((e: { preventDefault: () => void }) => e.preventDefault());
    const withHandler = structuredClone(sections) as NavSection[];
    withHandler[0]!.pages[1]!.onClick = onClick;
    render(shell({ currentSectionId: "money", currentPageId: "accounts" }, withHandler));
    expect(within(mainNav()).getByRole("link", { name: "Гроші" }).getAttribute("href")).toBe(
      "#/money/transactions",
    );
    expect(within(mainNav()).getByRole("link", { name: "Планування" }).getAttribute("href")).toBe(
      "#/planning/budget",
    );
    fireEvent.click(within(row("Гроші")).getByRole("link", { name: "Рахунки" }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("CMP-69@ds AC4; UX-09@ds AC8, FR 2: the count «3» is read as part of the item name; no badge at zero", () => {
    const { unmount } = render(shell(transactions));
    const badge = screen
      .getByRole("link", { name: "Транзакції, 3 до розбору" })
      .querySelector(".ws-nav-badge")!;
    expect(badge.textContent).toBe("3");
    expect(badge.getAttribute("aria-hidden")).toBe("true");
    unmount();
    const zero = structuredClone(sections);
    zero[0]!.pages[0]!.badge = { count: 0, label: "0 до розбору" };
    render(shell(transactions, zero));
    expect(screen.getByRole("link", { name: "Транзакції" }).querySelector(".ws-nav-badge")).toBeNull();
  });

  it("UX-09@ds FR 15: header sections and row pages are labels without icons", () => {
    render(shell(transactions));
    expect(mainNav().querySelectorAll("svg")).toHaveLength(0);
    expect(row("Гроші").querySelectorAll("svg")).toHaveLength(0);
  });

  it("CMP-69@ds AC6, FR 6; UX-09@ds AC14: the header holds the brand, the sections, «+ Додати» and the space block — no search, bell or «Приховати суми»", () => {
    const { container } = render(shell(transactions));
    const header = container.querySelector<HTMLElement>("header")!;
    expect(within(header).getByRole("link", { name: "Willowsum, Бюджет" })).toBeTruthy();
    expect(header.contains(mainNav())).toBe(true);
    expect(within(header).getAllByRole("button")).toHaveLength(2);
    expect(header.querySelector("input, [role='search']")).toBeNull();
    expect(header.textContent).not.toContain("Приховати суми");
    fireEvent.click(within(header).getByRole("button", { name: "Додати" }));
    const menu = screen.getByRole("menu", { name: "Додати" });
    expect(document.querySelector(".ws-menu-add.ws-menu-down")).toBeTruthy();
    expect(document.querySelector(".ws-menu-kicker")!.textContent).toBe("Створити");
    // The explanation is the item's description, so its name stays «Транзакція».
    const item = within(menu).getByRole("menuitem", { name: "Транзакція" });
    const description = document.getElementById(item.getAttribute("aria-describedby")!)!;
    expect(description.textContent).toBe("вручну або з файлів");
    expect(item.querySelector(".ws-menu-tile svg")).toBeTruthy();
    expect(item.querySelector(".ws-menu-shortcut")!.textContent).toBe("T");
  });

  it("UX-09@ds FR 17, FR 18: the space block shows the initials, the space and the user; its menu opens downwards and leads to «Налаштування»", () => {
    render(shell(transactions));
    const profile = screen.getByRole("button", { name: /Меню профілю/ });
    expect(profile.querySelector(".ws-avatar")!.textContent).toBe("ОК");
    expect(profile.querySelector(".ws-nav-profile-space")!.textContent).toBe("Мій простір");
    expect(profile.querySelector(".ws-nav-profile-name")!.textContent).toBe("Олена Коваль");
    fireEvent.click(profile);
    expect(document.querySelector(".ws-menu.ws-menu-down")).toBeTruthy();
    const item = within(screen.getByRole("menu", { name: "Меню профілю" })).getByRole("menuitem", {
      name: "Налаштування",
    });
    expect(item.querySelector("svg")).toBeTruthy();
    expect(item.getAttribute("href")).toBe("#/settings");
  });

  it("UX-09@ds FR 12: the first two stops are «Перейти до вмісту» and «Перейти до навігації»; they move focus to the main area and into the header navigation", () => {
    const { container } = render(shell(transactions));
    const skips = Array.from(container.querySelectorAll<HTMLAnchorElement>("a.ws-skip"));
    expect(skips.map((a) => a.textContent)).toEqual(["Перейти до вмісту", "Перейти до навігації"]);
    expect(container.querySelector(".ws-shell")!.firstElementChild).toBe(skips[0]);
    fireEvent.click(skips[0]!);
    expect(document.activeElement).toBe(screen.getByRole("main"));
    fireEvent.click(skips[1]!);
    expect(mainNav().contains(document.activeElement)).toBe(true);
    const items = container.querySelectorAll(".ws-nav-item, .ws-nav-profile, .ws-nav-add");
    expect(items.length).toBe(6);
    for (const item of items) expect(["A", "BUTTON"]).toContain(item.tagName);
  });
});

describe("UX-09@poc focus mode", () => {
  const renderFocus = (unsaved?: { onSave: () => void }) => {
    const onClose = vi.fn();
    render(
      <I18nProvider>
        <FocusShell title="Імпорт виписки" closeLabel="Закрити" onClose={onClose} unsaved={unsaved}>
          <p>Форма</p>
        </FocusShell>
      </I18nProvider>,
    );
    return onClose;
  };

  it("UX-09@poc FR 10: with unsaved data «×» asks «Зберегти зміни?» inside the page with «Редагувати далі», «Не зберігати», «Зберегти»; nothing closes until a choice", () => {
    const onSave = vi.fn();
    const onClose = renderFocus({ onSave });
    expect(screen.queryByRole("navigation")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Закрити" }));
    expect(onClose).not.toHaveBeenCalled();
    const dialog = screen.getByRole("alertdialog", { name: "Зберегти зміни?" });
    const labels = within(dialog)
      .getAllByRole("button")
      .map((b) => b.textContent)
      .filter((l) => l !== "");
    expect(labels).toEqual(expect.arrayContaining(["Редагувати далі", "Не зберігати", "Зберегти"]));

    fireEvent.click(within(dialog).getByRole("button", { name: "Редагувати далі" }));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Закрити" }));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Не зберігати" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Закрити" }));
    act(() => {
      fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Зберегти" }));
    });
    expect(onSave).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("UX-09@poc FR 10: without unsaved data «×» leaves at once, without a dialog", () => {
    const onClose = renderFocus();
    fireEvent.click(screen.getByRole("button", { name: "Закрити" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});
