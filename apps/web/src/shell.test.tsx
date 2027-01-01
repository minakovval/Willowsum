import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Icon, type IconName } from "@willowsum/ui";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { App } from "./App.tsx";
import { fakeApi, renderAt } from "./auth/testing.tsx";
import { CHILDREN, resolveRoute, SECTIONS, UNBUILT_PAGES } from "./routing/routes.ts";
import { resetNavigationSession } from "./routing/session.ts";
import { BRAND_NAME } from "@willowsum/i18n";

/**
 * UX-09@ds, CMP-69@ds, CMP-71@ds, GRID-00@ds: the shell — a header with the five L1 sections, search, «Приховати
 * суми», notifications, «+ Додати» and the profile menu, a row with the L2 pages of the current section, the pages
 * «ще будується» and the keyboard shortcuts.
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
const MONEY_PAGES = ["Транзакції", "Рахунки", "Імпорт"];
const PLANNING_PAGES = ["Бюджет", "Цілі", "Регулярні платежі", "Великі покупки", "Борги", "Прогноз", "Звіти"];
const ASSET_PAGES = ["Активи", "Зобов’язання", "Портфель", "Локації", "Документи", "Страхування"];
const MORE_PAGES = ["Сейф", "Налаштування", "Довідка і підтримка"];
const SECTION_LABELS = ["Головна", "Гроші", "Активи", "Планування", "Ще"];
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
  it("UX-09@ds AC1, JRN-05 FR 1, DS-02@poc AC7: after sign-in the app opens «Планування › Бюджет»; the header has the five sections in their order", () => {
    render(<App />);
    expect(window.location.hash).toBe("#/planning/budget");
    expect(h1()).toBe("Бюджет");
    expect(document.title).toBe(`${BRAND_NAME} · Бюджет`);
    expect(sectionLabels()).toEqual(SECTION_LABELS);
    expect(navLink("Бюджет").getAttribute("aria-current")).toBe("page");
  });

  it("UX-09@ds FR 2: «Планування» has its seven pages in the order of the canvas; «Борги» is built", async () => {
    renderAt("#/", fakeApi({ "GET /v1/debts": { status: 200, body: { debts: [] } } }).client);
    expect(pageLabels()).toEqual(PLANNING_PAGES);
    follow(navLink("Борги"));
    expect(h1()).toBe("Борги");
    // BUD-19@poc FR 11: the page «Борги» itself (S-143), not the empty page of a missing screen; `GET /v1/debts` is
    // stubbed with no debts, so it settles on its own empty state (AC10) instead of the loading or error view.
    expect(await screen.findByRole("heading", { name: "Боргів не додано" })).toBeTruthy();
  });

  it("UX-09@ds AC2, AC8 (structure): «Гроші» lists «Транзакції», «Рахунки» and «Імпорт»; no «До розбору», «Пари», «Підключення» items", () => {
    window.location.hash = "#/money/transactions";
    render(<App />);
    expect(pageLabels()).toEqual(MONEY_PAGES);
    const row = screen.getByRole("navigation", { name: "Гроші" });
    for (const absent of ["До розбору", "Пари", "Підключення"]) {
      expect(within(row).queryByRole("link", { name: new RegExp(`^${absent}`) })).toBeNull();
    }
  });

  it("UX-09@ds AC1, FR 2: «Активи» and «Ще» list the pages of the canvas; «Головна» has no row", () => {
    window.location.hash = "#/assets";
    const { unmount } = render(<App />);
    expect(window.location.hash).toBe("#/assets/overview");
    expect(pageLabels()).toEqual(ASSET_PAGES);
    unmount();
    window.location.hash = "#/settings";
    const more = render(<App />);
    expect(pageLabels()).toEqual(MORE_PAGES);
    expect(navLink("Налаштування").getAttribute("aria-current")).toBe("page");
    more.unmount();
    window.location.hash = "#/home/overview";
    render(<App />);
    expect(rows()).toHaveLength(0);
    expect(navLink("Головна").getAttribute("aria-current")).toBe("true");
  });

  it("UX-09@ds AC20, FR 22: every unbuilt item has its own address with its name as title and tab name, a sentence about it and «Відкрити бюджет»; it is the current item of the menu", () => {
    for (const item of UNBUILT_PAGES) {
      window.location.hash = `#${item.path}`;
      const { unmount } = render(<App />);
      const title = h1()!;
      expect(document.title, item.id).toBe(`${BRAND_NAME} · ${title}`);
      expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Ще будується");
      expect(screen.getByRole("main").querySelector("p")!.textContent!.length, item.id).toBeGreaterThan(20);
      expect(screen.getByRole("main").textContent).not.toMatch(/20\d\d/);
      expect(screen.getByRole("main").querySelector("img, table")).toBeNull();
      expect(screen.getByRole("link", { name: "Відкрити бюджет" }).getAttribute("href")).toBe(
        "#/planning/budget",
      );
      const section = SECTIONS.find((s) => s.id === item.sectionId);
      if (section && section.pages.length > 1) {
        const link = within(rows()[0]!).getByRole("link", { name: title });
        expect(link.getAttribute("aria-current"), item.id).toBe("page");
      }
      unmount();
    }
  });

  it("UX-09@ds AC15, FR 2: «Імпорт» is a page of «Гроші», reached again from «Транзакції»; «Правила» stays a tab of «Транзакції»", () => {
    window.location.hash = "#/money/transactions/import";
    render(<App />);
    follow(navLink("Транзакції"));
    expect(h1()).toBe("Транзакції");
    follow(navLink("Імпорт"));
    expect(window.location.hash).toBe("#/money/transactions/import");
    expect(h1()).toBe("Імпорт");
    go("#/money/transactions/rules");
    expect(navLink("Гроші").getAttribute("aria-current")).toBe("true");
    expect(navLink("Транзакції").getAttribute("aria-current")).toBe("page");
  });

  it.each(["#/money/transactions/import", "#/money/transactions/import/templates"])(
    "UX-09@ds AC15, FR 6, FR 8: on %s «Гроші» and «Імпорт» are current, the title is «Імпорт» and there are no breadcrumbs",
    (hash) => {
      window.location.hash = hash;
      render(<App />);
      expect(h1()).toBe("Імпорт");
      expect(document.title).toBe(`${BRAND_NAME} · Імпорт`);
      expect(navLink("Гроші").getAttribute("aria-current")).toBe("true");
      expect(navLink("Імпорт").getAttribute("aria-current")).toBe("page");
      expect(navLink("Транзакції").getAttribute("aria-current")).toBeNull();
      expect(pageLabels()).toEqual(MONEY_PAGES);
      expect(screen.queryByRole("navigation", { name: "Хлібні крихти" })).toBeNull();
    },
  );

  it("UX-09 item 2: the bank connection pages are not registered", () => {
    for (const path of [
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
    expect(paths.filter((p) => /connect|bank|mono|token/.test(p))).toEqual([]);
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

  it("UX-09@ds AC15, FR 6 / CMP-69@ds AC1, AC7: the current section and the deepest ancestor L2 page are current; only that section's pages are listed, «Налаштування» belongs to «Ще»", () => {
    window.location.hash = "#/money/transactions/rules/suggestions";
    render(<App />);
    expect(h1()).toBe("Правила з вашої історії");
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
    ).toEqual(["Гроші", "Транзакції", "Правила", "Правила з вашої історії"]);
    go("#/settings");
    expect(navLink("Ще").getAttribute("aria-current")).toBe("true");
    expect(pageLabels()).toEqual(MORE_PAGES);
  });

  it("UX-09@ds AC14 / CMP-69@ds AC6: the header holds the mark, the sections, «+ Додати» and the space block with avatar, space and role; search, «Приховати суми» and the bell stand before «+ Додати»", () => {
    render(<App />);
    const add = within(header()).getByRole("button", { name: "Додати" });
    expect(add.className).toContain("ws-button-primary");
    expect(header().contains(nav())).toBe(true);
    const profile = within(header()).getByRole("button", { name: /Меню профілю/ });
    expect(profile.textContent).toContain("власник");
    expect(profile.textContent).toContain("Мій простір");
    expect(profile.querySelector(".ws-avatar")).toBeTruthy();
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(
      within(header())
        .getAllByRole("button")
        .slice(0, 4)
        .map((b) => b.getAttribute("aria-label") ?? b.textContent),
    ).toEqual(["Пошук", "Приховати суми", "Сповіщення", "Додати"]);
    expect(document.querySelector(".ws-nav-bottom, .ws-nav-rail, .ws-nav-sidebar")).toBeNull();
  });

  it("UX-09@ds AC11, FR 13: «+ Додати» has the eight items of the canvas with icons, the unbuilt ones marked; «T» opens the transaction form, «A» opens nothing", () => {
    render(<App />);
    act(() => screen.getByRole("button", { name: "Додати" }).click());
    const menu = screen.getByRole("menu", { name: "Додати" });
    const items = within(menu).getAllByRole("menuitem");
    expect(items.map((i) => i.querySelector(".ws-menu-label")?.textContent)).toEqual([
      "Транзакція",
      "Чек",
      "Актив",
      "Зобов’язання",
      "Рахунок",
      "Ціль",
      "Документ",
      "Документ у Сейф",
    ]);
    expect(
      items.filter((i) => i.textContent!.includes("ще будується")).map((i) => i.getAttribute("href")),
    ).toEqual(["#/new/receipt", "#/new/asset", "#/new/liability", "#/new/document", "#/new/vault-document"]);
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

  it("UX-09@ds FR 13, FR 18; DS-12@ds FR 1: the menu items carry the icons of canvas DS16", () => {
    const glyph = (name: IconName) => {
      const { container, unmount } = render(<Icon name={name} size={16} />);
      const html = container.querySelector("svg")!.innerHTML;
      unmount();
      return html;
    };
    render(<App />);
    const check = (menuButton: string | RegExp, expected: Record<string, IconName>) => {
      act(() => within(header()).getByRole("button", { name: menuButton }).click());
      const items = within(screen.getByRole("menu")).getAllByRole("menuitem");
      for (const [label, name] of Object.entries(expected)) {
        const item = items.find((i) => i.querySelector(".ws-menu-label")!.textContent === label)!;
        expect(item.querySelector("svg")!.innerHTML, label).toBe(glyph(name));
      }
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    };
    check("Додати", { Чек: "receipt", Рахунок: "wallet", "Документ у Сейф": "lock" });
    check(/Меню профілю/, { Профіль: "person", Налаштування: "settings", Учасники: "household" });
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

  it("UX-09@main-flows FR 3, UX-09 item 2: «Історія імпорту» in the «Транзакції» header opens the «Імпорт» page", () => {
    window.location.hash = "#/money/transactions";
    render(<App />);
    follow(screen.getByRole("link", { name: "Історія імпорту" }));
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
    window.location.hash = "#/nowhere";
    render(<App />);
    expect(h1()).toBe("Сторінку не знайдено");
    const toBudget = screen.getByRole("link", { name: "На Бюджет" });
    follow(toBudget);
    expect(h1()).toBe("Бюджет");
  });

  it("UX-09@ds AC17, FR 18: the profile menu names the user and the role; «Профіль» and «Налаштування» open their pages, «Учасники» says «ще будується»", async () => {
    renderAt(
      "#/planning/budget",
      fakeApi({
        "GET /v1/profile": {
          status: 200,
          body: { name: "Олена", email: "o@example.test", locale: "uk-UA", timeZone: "Europe/Kyiv" },
        },
      }).client,
    );
    const trigger = () => document.querySelector<HTMLButtonElement>("button.ws-nav-profile")!;
    await waitFor(() => expect(trigger().textContent).toContain("Олена · власник"));
    act(() => trigger().click());
    follow(
      within(screen.getByRole("menu", { name: "Меню профілю" })).getByRole("menuitem", { name: "Профіль" }),
    );
    expect(h1()).toBe("Профіль");
    act(() =>
      within(header())
        .getByRole("button", { name: /Меню профілю/ })
        .click(),
    );
    follow(screen.getByRole("menuitem", { name: "Налаштування" }));
    expect(h1()).toBe("Налаштування");
    act(() =>
      within(header())
        .getByRole("button", { name: /Меню профілю/ })
        .click(),
    );
    follow(screen.getByRole("menuitem", { name: "Учасники" }));
    expect(h1()).toBe("Учасники");
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Ще будується");
  });

  it("UX-09@ds AC19: «Довідка і підтримка» opens the page of the same name, still being built", () => {
    render(<App />);
    act(() =>
      within(header())
        .getByRole("button", { name: /Меню профілю/ })
        .click(),
    );
    follow(screen.getByRole("menuitem", { name: "Довідка і підтримка" }));
    expect(h1()).toBe("Довідка і підтримка");
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Ще будується");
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
    const brand = within(header()).getByRole("link", { name: `${BRAND_NAME}, Бюджет` });
    expect(brand.getAttribute("href")).toBe("#/planning/budget");
    expect(brand.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
    expect(brand.querySelector("svg")!.getAttribute("width")).toBe("26");
    expect(brand.textContent).toBe(BRAND_NAME);
  });
});

describe("UX-09@ds «Приховати суми», not built yet", () => {
  it("UX-09@ds AC22: even when the gallery stored the mode, the button does not look pressed and only says it is being built", () => {
    localStorage.setItem("ws-hide-amounts", "1");
    render(<App />);
    const eye = screen.getByRole("button", { name: "Приховати суми" });
    expect(eye.getAttribute("aria-pressed")).toBeNull();
    act(() => eye.click());
    expect(screen.getByText("Приховування сум ще будується")).toBeTruthy();
    expect(screen.queryByRole("switch", { name: "Приховати суми" })).toBeNull();
  });

  it("UX-09@ds AC21: «/» opens the search of the header, not while typing in a field", () => {
    render(<App />);
    const input = document.body.appendChild(document.createElement("input"));
    const slash = (target: Element) =>
      act(() => {
        fireEvent.keyDown(target, { code: "Slash", key: "/" });
      });
    slash(input);
    expect(screen.queryByRole("searchbox", { name: "Пошук і команди" })).toBeNull();
    input.remove();
    slash(document.body);
    expect(screen.getByRole("searchbox", { name: "Пошук і команди" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Транзакції" })).toBeTruthy();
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
