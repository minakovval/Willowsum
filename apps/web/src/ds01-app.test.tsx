import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { CATALOGUES } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { cssDeclarations } from "@willowsum/ui/tokens";
import { App } from "./App.tsx";
import { fakeApi, renderAt } from "./auth/testing.tsx";
import { CHILDREN, resolveRoute, SECTIONS } from "./routing/routes.ts";
import { resetNavigationSession } from "./routing/session.ts";

/**
 * DS-01@poc page-level items on the real app shell: the keyboard shortcuts (AC5, AC6), no «Скоро буде» stubs (FR 8),
 * named page actions (FR 19). The components behind the other items are tested in `packages/ui/src/ds01-*.test.tsx`
 * and `packages/ui/src/status/ds01-items.test.tsx`. Today is the jsdom clock; nothing here depends on the date.
 */
const here = dirname(fileURLToPath(import.meta.url));
const walk = (dir: string): string[] =>
  readdirSync(dir).flatMap((n) => {
    const full = join(dir, n);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
const h1 = () => screen.getByRole("heading", { level: 1 }).textContent;
const go = (hash: string) =>
  act(() => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
/** A keydown the way a browser sends it: `code` is the physical key, `key` the character of the layout. */
const press = (code: string, character: string, target: Element = document.body) =>
  act(() => {
    fireEvent.keyDown(target, { code, key: character });
  });

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  window.location.hash = "#/settings";
  localStorage.clear();
  sessionStorage.clear();
  resetNavigationSession();
  vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe("DS-01@poc AC5, AC6: single-key shortcuts", () => {
  it("DS-01@poc AC5: with the focus outside a field, «G» then «T» opens «Транзакції»", () => {
    render(<App />);
    press("KeyG", "g");
    press("KeyT", "t");
    go(window.location.hash);
    expect(h1()).toBe("Транзакції");
  });

  it("DS-01@poc AC5: with the focus in a field the same keys are typed and nothing opens", () => {
    render(<App />);
    const field = document.createElement("input");
    document.body.appendChild(field);
    field.focus();
    press("KeyG", "g", field);
    press("KeyT", "t", field);
    expect(window.location.hash).toBe("#/settings");
    expect(h1()).toBe("Налаштування");
    field.remove();
  });

  it("DS-01@poc AC5: with a window open the shortcuts do not act", () => {
    render(<App />);
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    document.body.appendChild(dialog);
    press("KeyG", "g");
    press("KeyT", "t");
    expect(window.location.hash).toBe("#/settings");
    dialog.remove();
  });

  it("DS-01@poc AC6: in the Ukrainian layout the physical keys «G» and «T» (characters «п» and «е») open «Транзакції»", () => {
    render(<App />);
    press("KeyG", "п");
    press("KeyT", "е");
    go(window.location.hash);
    expect(h1()).toBe("Транзакції");
  });
});

describe("DS-01@poc FR 8: no stubs", () => {
  it("DS-01@accounts: every link of the navigation opens a page — a built one or «ще будується»; there is no «Скоро буде» anywhere in the catalogues", () => {
    window.location.hash = "#/planning/budget";
    render(<App />);
    const hrefs = [...document.querySelectorAll<HTMLAnchorElement>("a.ws-nav-item")].map((a) =>
      a.getAttribute("href")!.slice(1),
    );
    expect(hrefs.length).toBeGreaterThan(3);
    for (const href of hrefs)
      expect(["page", "child", "settings", "unbuilt"], href).toContain(resolveRoute(href).kind);
    expect(SECTIONS.length).toBeGreaterThan(0);
    expect(CHILDREN.length).toBeGreaterThan(0);
    for (const [locale, messages] of Object.entries(CATALOGUES)) {
      for (const [key, value] of Object.entries(messages as Record<string, string>)) {
        expect(value, `${locale}:${key}`).not.toMatch(/скоро буде|незабаром|coming soon/i);
      }
    }
  });
});

describe("DS-01@poc FR 19: an action is named directly", () => {
  it("DS-01@poc FR 19: no page has a bare «+ Додати» button; the global «Додати» opens a menu of named items", () => {
    const plus = Object.entries(CATALOGUES.uk as Record<string, string>).filter(([, v]) =>
      /^\+\s*Додати$/.test(v),
    );
    expect(plus).toEqual([]);
    render(<App />);
    act(() => screen.getByRole("button", { name: "Додати" }).click());
    const items = within(screen.getByRole("menu", { name: "Додати" })).getAllByRole("menuitem");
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
  });
});

describe("DS-01@poc AC1, AC2: one main action per area, one raised card per screen", () => {
  it.each([
    "#/planning/budget",
    "#/planning/goals",
    "#/planning/recurring",
    "#/planning/debts",
    "#/money/transactions",
    "#/money/accounts",
    "#/settings",
  ])("DS-01@poc AC1: the page %s has at most one filled `brand` button in its area", async (hash) => {
    renderAt(hash, fakeApi({}).client);
    await screen.findByRole("heading", { level: 1 });
    expect(document.querySelectorAll("main .ws-button-primary").length).toBeLessThanOrEqual(1);
    cleanup();
  });

  it("DS-01@poc AC2: the raised shadow is on one card class only (and the chosen segment), and no page of the app uses that class", () => {
    const selectors = cssDeclarations(
      [
        readFileSync(resolve(here, "../../../packages/ui/src/styles/components.css"), "utf8"),
        readFileSync(resolve(here, "app.css"), "utf8"),
      ].join("\n"),
    )
      .filter((d) => /shadow-raised/.test(d.value))
      // Design v2 raises every card on the page (DS-09@ds FR 5); this criterion is about v1.
      .filter((d) => !d.selector.startsWith('[data-design="v2"]'))
      .map((d) => d.selector);
    // Two card selectors: the gallery's `.ws-card-raised` and the `Card` component's `tone="raised"` (CMP-53 «raised»).
    expect(selectors.sort()).toEqual(
      [
        ".tx-segment:has(input:checked)",
        '.ws-card[data-tone="raised"]',
        ".ws-card-raised",
        ".ws-segmented-option:has(input:checked)",
      ].sort(),
    );
    const files = walk(here).filter((f) => /\.tsx$/.test(f) && !/\.test\./.test(f));
    const users = files.filter((f) => /ws-card-raised/.test(readFileSync(f, "utf8")));
    expect(users.map((f) => f.slice(here.length + 1))).toEqual(["pages/GalleryTokensPage.tsx"]);
  });
});

describe("DS-01@poc AC12: an existing element is used, not a new one", () => {
  it("DS-01@poc AC12: every chart in time takes its period choice from the one `PeriodSwitch`; no screen builds its own «1М · 3М · 1Р · Усе»", () => {
    const sources = walk(here).filter((f) => /\.tsx$/.test(f) && !/\.test\./.test(f));
    const own = sources.filter((f) => /trend\.range\.(1m|3m|1y|all)/.test(readFileSync(f, "utf8")));
    expect(own).toEqual([]);
    const users = sources
      .filter((f) => /<PeriodSwitch\b/.test(readFileSync(f, "utf8")))
      .map((f) => f.slice(here.length + 1))
      .sort();
    expect(users).toEqual([
      "accounts/BalanceChart.tsx",
      "pages/ChartsDemo.tsx",
      "planning/trend/TrendScreen.tsx",
    ]);
  });
});
