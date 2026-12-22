import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { App } from "./App.tsx";
import { fakeApi, renderAt } from "./auth/testing.tsx";
import { CHILDREN, resolveRoute, SECTIONS } from "./routing/routes.ts";
import { resetNavigationSession } from "./routing/session.ts";

/**
 * UX-09@poc, CMP-69@poc, CMP-71@poc, GRID-00@poc: the PoC shell — a 212 px sidebar with the L1
 * sections «Гроші» and «Планування», their L2 pages, «+ Додати», the profile menu and the
 * keyboard shortcuts.
 */
const go = (hash: string) =>
  act(() => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });

const nav = () => screen.getByRole("navigation", { name: "Основна навігація" });
const navLink = (name: string) => within(nav()).getByRole("link", { name });
const sectionLabels = () =>
  Array.from(nav().querySelectorAll(".ws-nav-section > .ws-nav-group")).map((el) => el.textContent);
const pageLabels = () =>
  Array.from(nav().querySelectorAll(".ws-nav-page .ws-nav-label")).map((el) => el.firstChild?.textContent);
const ALL_PAGES = ["Транзакції", "Рахунки", "Бюджет", "Цілі", "Регулярні платежі", "Борги"];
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

describe("UX-09@poc navigation", () => {
  it("UX-09 AC1, JRN-05 FR 1, DS-02@poc AC7: after sign-in the app opens «Планування › Бюджет»; the sidebar has only «Гроші» and «Планування»", () => {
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

  it("UX-09 item 2: «Планування» has «Бюджет», «Цілі», «Регулярні платежі», «Борги» (always visible); no «Чи можу я дозволити» (PoC v2)", async () => {
    renderAt("#/", fakeApi({ "GET /v1/debts": { status: 200, body: { debts: [] } } }).client);
    expect(pageLabels()).toEqual(ALL_PAGES);
    expect(within(nav()).queryByRole("link", { name: /Чи можу я дозволити/ })).toBeNull();
    follow(navLink("Борги"));
    expect(h1()).toBe("Борги");
    // BUD-19@poc FR 11: the page «Борги» itself (S-143), not the empty page of a missing screen; `GET /v1/debts` is
    // stubbed with no debts, so it settles on its own empty state (AC10) instead of the loading or error view.
    expect(await screen.findByRole("heading", { name: "Боргів не додано" })).toBeTruthy();
  });

  it("UX-09 AC7 (structure): «Гроші» lists only «Транзакції» and «Рахунки»; no «До розбору», «Пари», «Підключення» items", () => {
    window.location.hash = "#/money/transactions";
    render(<App />);
    expect(pageLabels()).toEqual(ALL_PAGES);
    for (const absent of ["До розбору", "Пари", "Підключення"]) {
      expect(within(nav()).queryByRole("link", { name: new RegExp(`^${absent}`) })).toBeNull();
    }
  });

  it("UX-09 item 2 (PoC v2 routes): «Чи можу я дозволити» and the bank connection pages are not registered", () => {
    for (const path of [
      "/planning/afford",
      "/money/connections",
      "/money/connections/new",
      "/money/connections/1/source",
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
    // The accounts release registers one of them: the tab «Підключення» of «Рахунки» (FIN-01@accounts FR 21).
    expect(paths.filter((p) => /afford|connect|bank|mono|token/.test(p))).toEqual([
      "/money/accounts/connections",
    ]);
    expect(SECTIONS.flatMap((s) => s.pages.map((p) => p.id))).toEqual([
      "transactions",
      "accounts",
      "budget",
      "goals",
      "recurring",
      "debts",
    ]);
  });

  // «Рахунки» has the tab «Підключення» and «Керувати підключеннями» (FIN-01@accounts FR 21); neither connects a bank.
  it("UX-09 items 2, 18: «Рахунки» and «Налаштування» offer no way to connect a bank", () => {
    for (const hash of ["#/money/accounts", "#/settings"]) {
      window.location.hash = hash;
      const { unmount } = render(<App />);
      // The page really rendered, so the absence checks below are meaningful.
      expect(h1()).toBeTruthy();
      const entries = [/Підключення/, /Керувати підключеннями/];
      for (const absent of [
        /Підключити/,
        /Перепідключити/,
        /monobank/i,
        /токен/i,
        ...(hash === "#/settings" ? entries : []),
      ]) {
        expect(screen.queryByText(absent), `${hash} ${absent}`).toBeNull();
        expect(screen.queryByRole("link", { name: absent }), `${hash} ${absent}`).toBeNull();
        expect(screen.queryByRole("tab", { name: absent }), `${hash} ${absent}`).toBeNull();
      }
      unmount();
    }
  });

  it("UX-09 AC2 / CMP-69 AC3, AC7 (П-4): a group label is not a link and nothing folds; the current page pressed again returns to its root and scrolls up", () => {
    window.location.hash = "#/money/accounts";
    render(<App />);
    expect(h1()).toBe("Рахунки");
    expect(within(nav()).queryByRole("link", { name: "Гроші" })).toBeNull();
    expect(within(nav()).queryByRole("link", { name: "Планування" })).toBeNull();

    follow(navLink("Бюджет"));
    expect(window.location.hash).toBe("#/planning/budget");
    expect(pageLabels()).toEqual(ALL_PAGES);

    vi.mocked(window.scrollTo).mockClear();
    follow(navLink("Бюджет"));
    expect(window.location.hash).toBe("#/planning/budget");
    expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
  });

  it("UX-09 item 7 / CMP-69 AC1: the deepest ancestor L2 page is current on a page below it (the group label is never highlighted)", () => {
    window.location.hash = "#/money/transactions/import";
    render(<App />);
    expect(h1()).toBe("Імпорт");
    expect(navLink("Транзакції").getAttribute("aria-current")).toBe("page");
    expect(navLink("Рахунки").getAttribute("aria-current")).toBeNull();
    // UX-09 item 8: breadcrumbs from the page hierarchy.
    const crumbs = screen.getByRole("navigation", { name: "Хлібні крихти" });
    expect(
      within(crumbs)
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["Гроші", "Транзакції", "Імпорт"]);
  });

  it("UX-09 AC13 / CMP-69 AC7: «+ Додати» full width under the mark, profile with avatar, name and space at the bottom; no search, bell or «Приховати суми»", () => {
    render(<App />);
    const sidebar = nav();
    const add = within(sidebar).getByRole("button", { name: "Додати" });
    expect(add.className).toContain("ws-button-primary");
    expect(add.closest(".ws-nav-top")).toBeTruthy();
    const profile = within(sidebar).getByRole("button", { name: /Меню профілю/ });
    expect(profile.closest(".ws-nav-bottom-area")).toBeTruthy();
    expect(profile.textContent).toContain("Власник");
    expect(profile.textContent).toContain("Мій простір");
    expect(profile.querySelector(".ws-avatar")).toBeTruthy();
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /Пошук|Сповіщення|Приховати суми/ })).toBeNull();
    expect(screen.queryByRole("banner")).toBeNull();
    expect(document.querySelector(".ws-nav-bottom, .ws-nav-rail")).toBeNull();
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

  it("UX-09 AC11 / CMP-69 AC5, GRID-00@poc FR 10: the collapse button beside the mark makes a 64 px icon rail that survives a reload", () => {
    installMatchMedia({ width: 1440 });
    const { container, unmount } = render(<App />);
    const shell = () => container.querySelector(".ws-shell")!;
    expect(shell().getAttribute("data-collapsed")).toBe("false");
    const collapse = within(nav()).getByRole("button", { name: "Згорнути навігацію" });
    expect(collapse.closest(".ws-nav-brand")).toBeTruthy();
    act(() => collapse.click());
    expect(shell().getAttribute("data-collapsed")).toBe("true");
    unmount();

    const again = render(<App />);
    expect(again.container.querySelector(".ws-shell")!.getAttribute("data-collapsed")).toBe("true");
    // Names stay as accessible names and show as tooltips; only the avatar remains at the bottom.
    expect(navLink("Рахунки")).toBeTruthy();
    expect(within(nav()).getByRole("button", { name: "Додати" }).textContent).not.toContain("Додати");
    expect(within(nav()).getByRole("button", { name: /Меню профілю/ }).textContent).not.toContain(
      "Мій простір",
    );
    expect(within(nav()).queryByRole("button", { name: "Згорнути навігацію" })).toBeNull();
  });

  it("UX-09 AC12 / CMP-69 AC6: a collapsed sidebar has only the «›» handle on its edge, which expands it", () => {
    localStorage.setItem("ws-nav-collapsed", "1");
    const { container } = render(<App />);
    const handle = screen.getByRole("button", { name: "Розгорнути навігацію" });
    expect(handle.textContent).toBe("›");
    expect(handle.closest(".ws-nav-edge")).toBeTruthy();
    act(() => handle.click());
    expect(container.querySelector(".ws-shell")!.getAttribute("data-collapsed")).toBe("false");
    expect(screen.queryByRole("button", { name: "Розгорнути навігацію" })).toBeNull();
    expect(localStorage.getItem("ws-nav-collapsed")).toBeNull();
  });

  it("UX-09 AC14 / CMP-69 AC7: group labels have no icon; every L2 page has its own 16 px icon", () => {
    window.location.hash = "#/money/transactions";
    render(<App />);
    expect(nav().querySelectorAll(".ws-nav-group svg")).toHaveLength(0);
    const pageIcons = Array.from(nav().querySelectorAll(".ws-nav-page svg"));
    expect(pageIcons).toHaveLength(6);
    for (const svg of pageIcons) expect(svg.getAttribute("width")).toBe("16");
    const glyphs = pageIcons.map((svg) => svg.innerHTML);
    expect(new Set(glyphs).size).toBe(glyphs.length);
  });

  it("UX-09@poc AC16: an unknown address shows «Сторінку не знайдено» with «На Бюджет» to «Планування › Бюджет»", () => {
    window.location.hash = "#/assets";
    render(<App />);
    expect(h1()).toBe("Сторінку не знайдено");
    const toBudget = screen.getByRole("link", { name: "На Бюджет" });
    follow(toBudget);
    expect(h1()).toBe("Бюджет");
  });

  it("UX-09@poc AC17: «Налаштування» opens from the profile menu; there is no «Ще» section", () => {
    render(<App />);
    act(() =>
      within(nav())
        .getByRole("button", { name: /Меню профілю/ })
        .click(),
    );
    const menu = screen.getByRole("menu", { name: "Меню профілю" });
    const settings = within(menu).getByRole("menuitem", { name: "Налаштування" });
    expect(settings.querySelector("svg")).toBeTruthy();
    follow(settings);
    expect(h1()).toBe("Налаштування");
    expect(within(nav()).queryByRole("link", { name: "Ще" })).toBeNull();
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

describe("CMP-69@poc keyboard shortcuts", () => {
  it.each([
    ["KeyT", "Транзакції"],
    ["KeyB", "Бюджет"],
    ["KeyG", "Цілі"],
    ["KeyA", "Рахунки"],
  ])("G, then %s opens «%s» (CMP-69 AC2)", (code, title) => {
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

describe("CMP-71@poc brand mark link", () => {
  it("CMP-71 AC3 / item «Стани»: the mark with the name links to «Планування → Бюджет» as «Willowsum, Бюджет»", () => {
    window.location.hash = "#/money/accounts";
    render(<App />);
    const brand = within(nav()).getByRole("link", { name: "Willowsum, Бюджет" });
    expect(brand.getAttribute("href")).toBe("#/planning/budget");
    expect(brand.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
    expect(brand.querySelector("svg")!.getAttribute("width")).toBe("24");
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

describe("GRID-00@poc shell", () => {
  it("GRID-00 AC2: at 1280 px the navigation is the 212 px sidebar", () => {
    const { container } = render(<App />);
    expect(container.querySelector(".ws-shell")!.getAttribute("data-nav")).toBe("sidebar");
    expect(nav().className).toContain("ws-nav-sidebar");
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
