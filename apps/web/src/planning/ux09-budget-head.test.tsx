import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { fakeApi, renderAt, resetAuthState } from "../auth/testing.tsx";

/**
 * UX-09@PoC items 3–5, №№ 2, 15–17 (board RuleNav, section 1 and 3): the five tabs of «Бюджет» have one head — the
 * title «Бюджет» with «…», under it the tab row — and no breadcrumbs; «…» replaces the gear and opens a menu.
 */
const PAGES = [
  ["budget", "#/planning/budget", "Бюджет"],
  ["plan", "#/planning/budget/plan", "План"],
  ["compare", "#/planning/budget/compare", "Порівняння"],
  ["trend", "#/planning/budget/trend", "Тренд"],
  ["flow", "#/planning/budget/money-flow", "Грошовий потік"],
] as const;

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});
afterEach(cleanup);

const BUDGET_BODY = {
  budget: { id: "b0000000-0000-4000-8000-000000000001", currency: "EUR", firstPeriod: "2026-01" },
};

describe("UX-09@PoC item 3: one head on the five tabs of «Бюджет»", () => {
  it.each(PAGES)(
    "UX-09@PoC item 3: the tab «%s» has the heading «Бюджет», the five tabs and «Ще дії»",
    async (_id, hash, tab) => {
      renderAt(hash, fakeApi({}).client);
      await screen.findAllByRole("tab");
      expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Бюджет");
      expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
        "Бюджет",
        "План",
        "Порівняння",
        "Тренд",
        "Грошовий потік",
      ]);
      expect(screen.getByRole("tab", { name: tab }).getAttribute("aria-selected")).toBe("true");
      expect(screen.getByRole("button", { name: "Ще дії" })).toBeTruthy();
    },
  );

  it.each(PAGES)("UX-09@PoC item 8: the tab «%s» has no breadcrumbs", (_id, hash) => {
    renderAt(hash, fakeApi({}).client);
    expect(screen.queryByRole("navigation", { name: "Хлібні крихти" })).toBeNull();
  });

  it("UX-09@PoC item 3: the tab row sits at the same place under the heading on «Порівняння» as on «Бюджет»", async () => {
    const place = async (hash: string) => {
      renderAt(hash, fakeApi({}).client);
      const list = await screen.findByRole("tablist");
      const head = screen.getByRole("heading", { level: 1 }).closest("header")!;
      const before = head.nextElementSibling === list;
      cleanup();
      return before;
    };
    expect(await place("#/planning/budget")).toBe(true);
    expect(await place("#/planning/budget/compare")).toBe(true);
  });

  it("UX-09@PoC item 3: only the selected tab is in the Tab order", async () => {
    renderAt("#/planning/budget/compare", fakeApi({}).client);
    const tabs = await screen.findAllByRole("tab");
    expect(tabs.map((t) => t.getAttribute("tabindex"))).toEqual(["-1", "-1", "0", "-1", "-1"]);
    expect(screen.getByRole("tablist", { name: "Розділи бюджету" })).toBeTruthy();
  });
});

describe("UX-09@PoC item 5, № 2: «…» replaces the gear of «Бюджет» and «План»", () => {
  const handlers = {
    "GET /v1/budget": { status: 200, body: BUDGET_BODY },
    "GET /v1/categories": { status: 200, body: { groups: [] } },
  };

  it.each(["#/planning/budget", "#/planning/budget/plan"])(
    "UX-09@PoC item 5: %s has no gear link; «Ще дії» opens «Рахунки в бюджеті…» and «Видалити бюджет…»",
    async (hash) => {
      renderAt(hash, fakeApi(handlers).client);
      await screen.findByRole("tab", { name: "План" });
      expect(screen.queryByRole("link", { name: /Налаштування бюджету/ })).toBeNull();
      await waitFor(() => expect(screen.getByRole("button", { name: "Ще дії" })).toBeTruthy());
      fireEvent.click(screen.getByRole("button", { name: "Ще дії" }));
      const items = within(screen.getByRole("menu")).getAllByRole("menuitem");
      expect(items.map((i) => i.textContent)).toEqual(["Рахунки в бюджеті…", "Видалити бюджет…"]);
      expect(items[0]!.getAttribute("href")).toBe("#/planning/budget/settings/accounts");
    },
  );

  it("UX-09@PoC item 5: Esc closes the menu and the focus returns to «…»", async () => {
    renderAt("#/planning/budget/trend", fakeApi(handlers).client);
    const more = screen.getByRole("button", { name: "Ще дії" });
    fireEvent.click(more);
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(document.activeElement).toBe(more);
  });

  it("UX-09@PoC item 5: «Видалити бюджет…» asks over the page, «Скасувати» closes it, the confirmation sends DELETE /v1/budget", async () => {
    const api = fakeApi({ ...handlers, "DELETE /v1/budget": { status: 200, body: { deleted: true } } });
    renderAt("#/planning/budget/trend", api.client);
    fireEvent.click(screen.getByRole("button", { name: "Ще дії" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Видалити бюджет…" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Видалити бюджет" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Скасувати" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(api.calls.some((c) => c.method === "DELETE")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Ще дії" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Видалити бюджет…" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Видалити бюджет" }),
    );
    await waitFor(() =>
      expect(api.calls.some((c) => c.method === "DELETE" && c.path === "/v1/budget")).toBe(true),
    );
    await waitFor(() => expect(window.location.hash).toBe("#/planning/budget"));
  });

  it("UX-09@PoC item 5: a failed delete keeps the dialog with the error (no silent catch)", async () => {
    const api = fakeApi({ ...handlers, "DELETE /v1/budget": { status: 500, body: {} } });
    renderAt("#/planning/budget/trend", api.client);
    fireEvent.click(screen.getByRole("button", { name: "Ще дії" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "Видалити бюджет…" }));
    fireEvent.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Видалити бюджет" }),
    );
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("alertdialog")).toBeTruthy();
  });
});
