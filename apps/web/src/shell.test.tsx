import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { App } from "./App.tsx";
import { fakeApi, renderAt } from "./auth/testing.tsx";
import { CHILDREN, resolveRoute, SECTIONS } from "./routing/routes.ts";
import { resetNavigationSession } from "./routing/session.ts";

/**
 * UX-09@ds, CMP-69@ds, CMP-71@ds, GRID-00@ds: the shell — a header with the L1 sections «Гроші» and
 * «Планування», «+ Додати» and the profile menu, a row with the L2 pages of the current section, and the
 * keyboard shortcuts.
 */
const go = (hash: string) =>
  act(() => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });

const header = () => screen.getByRole("banner");
const nav = () => screen.getByRole("navigation", { name: "Основна навігація" });
const rows = () => Array.from(document.querySelectorAll<HTMLElement>(".ws-subnav"));
/** A section of the header or a page of the row under it. */
const navLink = (name: string) => {
  const found = [nav(), ...rows()].flatMap((el) => within(el).queryAllByRole("link", { name }));
  expect(found, name).toHaveLength(1);
  return found[0]!;
};
const sectionLabels = () =>
  Array.from(nav().querySelectorAll(".ws-nav-top-item")).map((el) => el.textContent);
const pageLabels = () =>
  Array.from(document.querySelectorAll(".ws-nav-page .ws-nav-label")).map((el) => el.firstChild?.textContent);
const MONEY_PAGES = ["Транзакції", "Рахунки"];
const PLANNING_PAGES = ["Бюджет", "Цілі", "Регулярні платежі", "Борги"];
const h1 = () => screen.getByRole("heading", { level: 1 }).textContent;

/** Clicks a hash link the way a browser does (jsdom does not follow `#…` hrefs on its own). */
const follow = (link: HTMLElement) => {
  act(() => {
    fireEvent.click(link);
  });
  const href = link.getAttribute("href");
  if (href?.startsWith("#/")) go(href);
};

const key = (code: string, target: Element = document.body) =>
  act(() => {
    fireEvent.keyDown(target, { code, key: code.replace(/^Key/, "").toLowerCase() });
  });

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  window.location.hash = "#/";
  localStorage.clear();
  sessionStorage.clear();
  resetNavigationSession();
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe("UX-09@ds navigation", () => {
  it("UX-09@ds AC1, JRN-05 FR 1, DS-02@poc AC7: after sign-in the app opens «Планування › Бюджет»; the header has only «Гроші» and «Планування»", () => {
    render(<App />);
    expect(window.location.hash).toBe("#/planning/budget");
    expect(h1()).toBe("Бюджет");
    expect(document.title).toBe("Willowsum · Бюджет");
    expect(sectionLabels()).toEqual(["Гроші", "Планування"]);
    for (const absent of ["Головна", "Активи", "Ще"]) {
      expect(within(nav()).queryByRole("link", { name: absent })).toBeNull();
    }
    expect(navLink("Бюджет").getAttribute("aria-current")).toBe("page");
  });

  it("UX-09@ds FR 2: «Планування» has «Бюджет», «Цілі», «Регулярні платежі», «Борги» (always visible); no «Чи можу я дозволити» (PoC v2)", async () => {
    renderAt("#/", fakeApi({ "GET /v1/debts": { status: 200, body: { debts: [] } } }).client);
    expect(pageLabels()).toEqual(PLANNING_PAGES);
    expect(screen.queryByRole("link", { name: /Чи можу я дозволити/ })).toBeNull();
    follow(navLink("Борги"));
    expect(h1()).toBe("Борги");
    // BUD-19@poc FR 11: the page «Борги» itself (S-143), not the empty page of a missing screen; `GET /v1/debts` is
    // stubbed with no debts, so it settles on its own empty state (AC10) instead of the loading or error view.
    expect(await screen.findByRole("heading", { name: "Боргів не додано" })).toBeTruthy();
  });

  it("UX-09@ds AC2, AC8 (structure): «Гроші» lists only «Транзакції» and «Рахунки»; no «До розбору», «Пари», «Підключення» items", () => {
    window.location.hash = "#/money/transactions";
    render(<App />);
    expect(pageLabels()).toEqual(MONEY_PAGES);
    const row = screen.getByRole("navigation", { name: "Гроші" });
    for (const absent of ["До розбору", "Пари", "Підключення"]) {
      expect(within(row).queryByRole("link", { name: new RegExp(`^${absent}`) })).toBeNull();
    }
  });

  it("UX-09 item 2 (PoC v2 routes): «Чи можу я дозволити» and the bank connection pages are not registered", () => {
    for (const path of [
      "/planning/afford",
      "/money/connections",
      "/money/connections/new",
      "/money/connections/1/source",
      "/money/accounts/connections",
      "/money/accounts/connect",
      "/money/accounts/reconnect",
      "/money/accounts/monobank-token",
    ]) {
      expect(resolveRoute(path).kind, path).toBe("notFound");
    }
    const paths = [
      ...SECTIONS.flatMap((s) => [s.path, ...s.pages.map((p) => p.path)]),
      ...CHILDREN.map((c) => c.path),
    ];
    expect(paths.filter((p) => /afford|connect|bank|mono|token/.test(p))).toEqual([]);
    expect(SECTIONS.flatMap((s) => s.pages.map((p) => p.id))).toEqual([
      "transactions",
      "accounts",
      "budget",
      "goals",
      "recurring",
      "debts",
    ]);
  });

  it("UX-09 items 2, 18: «Рахунки» and «Налаштування» offer no bank connection entry points", () => {
    for (const hash of ["#/money/accounts", "#/settings"]) {
      window.location.hash = hash;
      const { unmount } = render(<App />);
      // The page really rendered, so the absence checks below are meaningful.
      expect(h1()).toBeTruthy();
      for (const absent of [
        /Підключення/,
        /Підключити/,
        /Перепідключити/,
        /monobank/i,
        /токен/i,
        /Керувати підключеннями/,
      ]) {
        expect(screen.queryByText(absent), `${hash} ${absent}`).toBeNull();
        expect(screen.queryByRole("link", { name: absent }), `${hash} ${absent}`).toBeNull();
        expect(screen.queryByRole("tab", { name: absent }), `${hash} ${absent}`).toBeNull();
      }
      unmount();
    }
  });

  it("UX-09@ds AC2, FR 6 / CMP-69@ds AC3: a section opens its first page; the current page pressed again returns to its root and scrolls up", () => {
    window.location.hash = "#/money/accounts";
    render(<App />);
    expect(h1()).toBe("Рахунки");
    follow(navLink("Планування"));
    expect(window.location.hash).toBe("#/planning/budget");
    expect(pageLabels()).toEqual(PLANNING_PAGES);
    follow(navLink("Гроші"));
    expect(window.location.hash).toBe("#/money/transactions");
    expect(pageLabels()).toEqual(MONEY_PAGES);
    follow(navLink("Рахунки"));
    expect(window.location.hash).toBe("#/money/accounts");

    vi.mocked(window.scrollTo).mockClear();
    follow(navLink("Рахунки"));
    expect(window.location.hash).toBe("#/money/accounts");
    expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it("UX-09@ds AC15, FR 6 / CMP-69@ds AC1, AC7: the current section and the deepest ancestor L2 page are current; only that section's pages are listed, «Налаштування» has no row", () => {
    window.location.hash = "#/money/transactions/import";
    render(<App />);
    expect(h1()).toBe("Імпорт");
    expect(navLink("Гроші").getAttribute("aria-current")).toBe("true");
    expect(navLink("Планування").getAttribute("aria-current")).toBeNull();
    expect(navLink("Транзакції").getAttribute("aria-current")).toBe("page");
    expect(navLink("Рахунки").getAttribute("aria-current")).toBeNull();
    expect(pageLabels()).toEqual(MONEY_PAGES);
    // UX-09 item 8: breadcrumbs from the page hierarchy.
    const crumbs = screen.getByRole("navigation", { name: "Хлібні крихти" });
    expect(
      within(crumbs)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["Гроші", "Транзакції", "Імпорт"]);
    go("#/settings");
    expect(rows()).toHaveLength(0);
    expect(nav().querySelector("[aria-current]")).toBeNull();
  });

  it("UX-09@ds AC14 / CMP-69@ds AC6: the header holds the mark, the sections, «+ Додати» and the space block with avatar, space and name; no search, bell or «Приховати суми»", () => {
    render(<App />);
    const add = within(header()).getByRole("button", { name: "Додати" });
    expect(add.className).toContain("ws-button-primary");
    expect(header().contains(nav())).toBe(true);
    const profile = within(header()).getByRole("button", { name: /Меню профілю/ });
    expect(profile.textContent).toContain("Власник");
    expect(profile.textContent).toContain("Мій простір");
    expect(profile.querySelector(".ws-avatar")).toBeTruthy();
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /Пошук|Сповіщення|Приховати суми/ })).toBeNull();
    expect(document.querySelector(".ws-nav-bottom, .ws-nav-rail, .ws-nav-sidebar")).toBeNull();
  });

  it("UX-09@main-flows FR 3, UX-09 AC10: «+ Додати» has only «Транзакція», «Рахунок», «Ціль» with icons; «T» opens the transaction form, «A» opens nothing", () => {
    render(<App />);
    act(() => screen.getByRole("button", { name: "Додати" }).click());
    const menu = screen.getByRole("menu", { name: "Додати" });
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((i) => i.querySelector(".ws-menu-label")?.textContent)).toEqual([
      "Транзакція",
      "Рахунок",
      "Ціль",
    ]);
    for (const item of items) expect(item.querySelector("svg")).toBeTruthy();
    expect(items[0]!.getAttribute("aria-keyshortcuts")).toBe("T");
    expect(items[0]!.textContent).toContain("T");

    key("KeyA", items[0]!);
    expect(window.location.hash).toBe("#/planning/budget");
    expect(screen.getByRole("menu", { name: "Додати" })).toBeTruthy();

    // FIN-03@poc d): the form «Нова транзакція» (S-048) opens over the page the user is on.
    key("KeyT", items[0]!);
    expect(window.location.hash).toBe("#/planning/budget");
    expect(screen.getByRole("dialog", { name: "Нова транзакція" })).toBeTruthy();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("UX-09@main-flows FR 3, FLW-19@main-flows FR 2, UX-09@main-flows AC2, UX-09 AC8: «+ Додати → Транзакція» opens the quick-add form with «Додати дані з файлів», which opens the import wizard in focus mode", () => {
    render(<App />);
    act(() => screen.getByRole("button", { name: "Додати" }).click());
    follow(screen.getByRole("menuitem", { name: "Транзакція" }));
    const form = screen.getByRole("dialog", { name: "Нова транзакція" });
    follow(within(form).getByRole("link", { name: "Додати дані з файлів" }));
    expect(window.location.hash).toBe("#/import");
    expect(h1()).toBe("Імпорт даних");
    expect(screen.queryByRole("navigation", { name: "Основна навігація" })).toBeNull();
  });

  it("UX-09@main-flows FR 2, UX-09@main-flows FR 3, FLW-17@main-flows FR 2, UX-09@main-flows AC3, UX-09 AC9 / AC5: «Додати дані з файлів» on «Транзакції» opens the same wizard; «×» goes back by history; focus mode has no navigation", () => {
    window.location.hash = "#/money/transactions";
    render(<App />);
    follow(screen.getByRole("link", { name: "Додати дані з файлів" }));
    expect(window.location.hash).toBe("#/import");
    expect(screen.queryByRole("navigation", { name: "Основна навігація" })).toBeNull();
    act(() => screen.getByRole("button", { name: "Закрити" }).click());
    go(window.location.hash);
    expect(window.location.hash).toBe("#/money/transactions");
    expect(h1()).toBe("Транзакції");
  });

  it("UX-09@main-flows FR 2, UX-09 item 10: «×» on a directly opened wizard (no earlier page) goes to «Гроші › Транзакції»", () => {
    window.location.hash = "#/import";
    render(<App />);
    const back = vi.spyOn(window.history, "back");
    act(() => screen.getByRole("button", { name: "Закрити" }).click());
    go(window.location.hash);
    expect(back).not.toHaveBeenCalled();
    expect(window.location.hash).toBe("#/money/transactions");
  });

  it("UX-09@main-flows FR 3, UX-09 item 2: «Історія імпорту» in the «…» of the «Транзакції» header opens the «Імпорт» page", () => {
    window.location.hash = "#/money/transactions";
    render(<App />);
    act(() => screen.getByRole("button", { name: "Ще дії" }).click());
    follow(screen.getByRole("menuitem", { name: "Історія імпорту" }));
    expect(h1()).toBe("Імпорт");
  });

  it("UX-09@ds AC13 / CMP-71@ds, GRID-00@ds FR 10: there is no side panel, rail or collapse button, and a stored rail flag changes nothing", () => {
    localStorage.setItem("ws-nav-collapsed", "1");
    installMatchMedia({ width: 1440 });
    const { container } = render(<App />);
    expect(container.querySelector(".ws-shell")!.hasAttribute("data-collapsed")).toBe(false);
    expect(screen.queryByRole("button", { name: /Згорнути|Розгорнути/ })).toBeNull();
    expect(within(header()).getByRole("button", { name: "Додати" }).textContent).toContain("Додати");
  });

  it("UX-09@ds FR 15: neither the sections nor the pages of the row have icons", () => {
    window.location.hash = "#/money/transactions";
    render(<App />);
    expect(nav().querySelectorAll("svg")).toHaveLength(0);
    expect(rows()).toHaveLength(1);
    expect(rows()[0]!.querySelectorAll("svg")).toHaveLength(0);
  });

  it("UX-09@ds AC16: an unknown address shows «Сторінку не знайдено» with «На Бюджет» to «Планування › Бюджет»", () => {
    window.location.hash = "#/assets";
    render(<App />);
    expect(h1()).toBe("Сторінку не знайдено");
    const toBudget = screen.getByRole("link", { name: "На Бюджет" });
    follow(toBudget);
    expect(h1()).toBe("Бюджет");
  });

  it("UX-09@ds AC17: «Налаштування» opens from the profile menu; there is no «Ще» section", () => {
    render(<App />);
    act(() =>
      within(header())
        .getByRole("button", { name: /Меню профілю/ })
        .click(),
    );
    const menu = screen.getByRole("menu", { name: "Меню профілю" });
    const settings = within(menu).getByRole("menuitem", { name: "Налаштування" });
    expect(settings.querySelector("svg")).toBeTruthy();
    follow(settings);
    expect(h1()).toBe("Налаштування");
    expect(screen.queryByRole("link", { name: "Ще" })).toBeNull();
  });

  it("UX-09 item 1: the old sections are gone: /money and /planning open their roots, / opens Бюджет", () => {
    window.location.hash = "#/money";
    render(<App />);
    expect(window.location.hash).toBe("#/money/transactions");
    go("#/planning");
    expect(window.location.hash).toBe("#/planning/budget");
    go("#/");
    expect(window.location.hash).toBe("#/planning/budget");
  });
});

describe("CMP-69@ds keyboard shortcuts", () => {
  it.each([
    ["KeyT", "Транзакції"],
    ["KeyB", "Бюджет"],
    ["KeyG", "Цілі"],
    ["KeyA", "Рахунки"],
  ])("G, then %s opens «%s» (CMP-69@ds AC2)", (code, title) => {
    window.location.hash = "#/settings";
    render(<App />);
    key("KeyG");
    key(code);
    go(window.location.hash);
    expect(h1()).toBe(title);
  });

  it("does not act while the focus is in an input field", () => {
    window.location.hash = "#/settings";
    render(<App />);
    const input = document.createElement("input");
    document.body.appendChild(input);
    key("KeyG", input);
    key("KeyB", input);
    expect(h1()).toBe("Налаштування");
    input.remove();
  });
});

describe("CMP-71@ds brand mark link", () => {
  it("CMP-71 AC3 / item «Стани»: the mark with the name links to «Планування → Бюджет» as «Willowsum, Бюджет»", () => {
    window.location.hash = "#/money/accounts";
    render(<App />);
    const brand = within(header()).getByRole("link", { name: "Willowsum, Бюджет" });
    expect(brand.getAttribute("href")).toBe("#/planning/budget");
    expect(brand.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
    expect(brand.querySelector("svg")!.getAttribute("width")).toBe("26");
    expect(brand.textContent).toBe("Willowsum");
  });
});

describe("UX-09@poc no «Приховати суми»", () => {
  it("has no «Приховати суми» action in the PoC shell (UX-09@poc), even when the gallery stored the mode", () => {
    localStorage.setItem("ws-hide-amounts", "1");
    render(<App />);
    expect(screen.queryByRole("button", { name: "Приховати суми" })).toBeNull();
    expect(screen.queryByRole("switch", { name: "Приховати суми" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Загальні дії" })).toBeNull();
  });
});

describe("GRID-00@ds shell", () => {
  it("GRID-00@ds AC2: at 1280 px the navigation is the header with the sections and the row of pages; no side panel", () => {
    const { container } = render(<App />);
    expect(container.querySelector(".ws-shell")!.getAttribute("data-nav")).toBe("top");
    expect(header().contains(nav())).toBe(true);
    expect(rows()).toHaveLength(1);
    expect(container.querySelector(".ws-nav-sidebar")).toBeNull();
  });

  it("GRID-00 AC8, DS-14@poc AC5, UX-09@poc FR 13: the first focusable element is «Перейти до вмісту»; after navigation the focus moves to main", () => {
    render(<App />);
    const focusables = document.querySelectorAll<HTMLElement>("a[href], button");
    expect(focusables[0]!.textContent).toBe("Перейти до вмісту");
    expect(screen.getByRole("link", { name: "Перейти до навігації" })).toBeTruthy();
    expect(screen.getByRole("main").getAttribute("tabindex")).toBe("-1");
    follow(navLink("Цілі"));
    expect(document.activeElement).toBe(screen.getByRole("main"));
    expect(screen.getAllByRole("heading", { level: 1 })).toHaveLength(1);
  });
  // One page per test (flaky-tests register): seven whole-app renders in one `it` ran close to the test timeout on a slow machine.
  it.each([
    ["#/planning/budget", "Бюджет"],
    ["#/planning/goals", "Цілі"],
    ["#/planning/recurring", "Регулярні платежі"],
    ["#/planning/debts", "Борги"],
    ["#/money/transactions", "Транзакції"],
    ["#/money/accounts", "Рахунки"],
    ["#/settings", "Налаштування"],
  ])(
    "GRID-00@poc FR 13, CMP-10@poc AC1: the page %s starts with its title as exactly one first-level heading and has at most one primary button in its header",
    (hash, title) => {
      window.location.hash = hash;
      render(<App />);
      const h1 = screen.getAllByRole("heading", { level: 1 });
      expect(h1.map((h) => h.textContent)).toEqual([title]);
      // The heading is inside the main area and is the first heading there: the page starts with it.
      const main = screen.getByRole("main");
      expect(main.querySelector("h1,h2,h3,h4")).toBe(h1[0]);
      expect(main.querySelectorAll(".app-page-head .ws-button-primary").length).toBeLessThanOrEqual(1);
    },
  );
});
