import { cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { fakeApi, problem, renderAt, resetAuthState } from "../auth/testing.tsx";

/**
 * UX-09@poc items 3–5, №№ 2, 15–17 (board RuleNav, section 1 and 3): the five tabs of «Бюджет» have one head — the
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

describe("UX-09@poc item 3: one head on the five tabs of «Бюджет»", () => {
  it.each(PAGES)(
    "UX-09@poc item 3: the tab «%s» has the heading «Бюджет», the five tabs and «Налаштування»",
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
      expect(screen.getByRole("link", { name: "Налаштування" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Ще дії" })).toBeNull();
    },
  );

  it.each(PAGES)("UX-09@poc item 8: the tab «%s» has no breadcrumbs", (_id, hash) => {
    renderAt(hash, fakeApi({}).client);
    expect(screen.queryByRole("navigation", { name: "Хлібні крихти" })).toBeNull();
  });

  it("UX-09@poc item 3: the tab row sits at the same place under the heading on «Порівняння» as on «Бюджет»", async () => {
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

  it("UX-09@poc item 3: only the selected tab is in the Tab order", async () => {
    renderAt("#/planning/budget/compare", fakeApi({}).client);
    const tabs = await screen.findAllByRole("tab");
    expect(tabs.map((t) => t.getAttribute("tabindex"))).toEqual(["-1", "-1", "0", "-1", "-1"]);
    expect(screen.getByRole("tablist", { name: "Розділи бюджету" })).toBeTruthy();
  });
});

describe("UX-09@poc item 5, № 2: «Налаштування» replaces the menu of «Бюджет» and «План»", () => {
  const handlers = {
    "GET /v1/budget": { status: 200, body: BUDGET_BODY },
    "GET /v1/categories": { status: 200, body: { groups: [] } },
  };

  it.each(["#/planning/budget", "#/planning/budget/plan"])(
    "UX-09@poc item 5: %s has the button «Налаштування» that leads to the settings of the budget, and no «…»",
    async (hash) => {
      renderAt(hash, fakeApi(handlers).client);
      await screen.findByRole("tab", { name: "План" });
      const link = await screen.findByRole("link", { name: "Налаштування" });
      expect(link.getAttribute("href")).toBe("#/planning/budget/settings/accounts");
      expect(screen.queryByRole("button", { name: "Ще дії" })).toBeNull();
    },
  );

  it.each(["#/planning/budget", "#/planning/budget/plan"])(
    "UX-09@poc item 5: %s without a budget has no «Налаштування»",
    async (hash) => {
      const api = fakeApi({
        ...handlers,
        "GET /v1/budget": { status: 200, body: { budget: null } },
        "GET /v1/budget/plan-grid": problem(404, "NOT_FOUND"),
      });
      renderAt(hash, api.client);
      await waitFor(() => expect(screen.queryByRole("link", { name: "Налаштування" })).toBeNull());
    },
  );
});
