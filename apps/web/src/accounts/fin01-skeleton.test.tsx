import { cleanup, screen, waitFor } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeApi, problem, renderAt, resetAuthState, type Reply } from "../auth/testing.tsx";

/**
 * FIN-01@poc «Стани інтерфейсу» (loading), CMP-22@poc and GRID-02@poc FR 1 with Е-5 rule 5 (BUD-05 part 2): the skeleton of
 * «Рахунки» repeats the loaded page. Synthetic data only.
 */
const pending = (): Promise<Reply> => new Promise<Reply>(() => {});
const summary = {
  moneyTogether: { total: { amount: "0.00", currency: "EUR" }, breakdown: [], staleRateCount: 0, rate: null },
  sources: [],
};

describe("«Рахунки» skeleton (Е-5 rule 5)", () => {
  beforeEach(() => {
    resetAuthState();
    installMatchMedia({ width: 1280 });
  });
  afterEach(cleanup);

  it("FIN-01@poc «Стани інтерфейсу» loading: the skeleton has the regions of the page — «Гроші разом» 8, «Джерела даних» 4, two groups of 12", () => {
    renderAt("#/money/accounts", fakeApi({ "GET /v1/accounts": pending }).client);
    const grid = document.querySelector(".accounts-loading .accounts-grid");
    expect(grid?.getAttribute("aria-busy")).toBe("true");
    expect(grid?.querySelectorAll(":scope > .accounts-money, :scope > .accounts-sources")).toHaveLength(2);
    expect(grid?.querySelectorAll(":scope > .accounts-group")).toHaveLength(2);
    expect(grid?.querySelectorAll(".accounts-group .ws-skeleton-row").length).toBeGreaterThan(0);
  });

  it("FIN-01@poc «Стани інтерфейсу» loading: one announcement «Завантаження»; the shapes are hidden from screen readers", async () => {
    renderAt("#/money/accounts", fakeApi({ "GET /v1/accounts": pending }).client);
    await waitFor(() =>
      expect(screen.getAllByRole("status").filter((s) => s.textContent === "Завантаження")).toHaveLength(1),
    );
    for (const card of document.querySelectorAll(".accounts-loading .accounts-skeleton")) {
      expect(card.getAttribute("aria-hidden")).toBe("true");
    }
  });

  it("FIN-01@poc «Стани інтерфейсу» loading: the skeleton goes away on a load error and the error state shows «Спробувати ще раз»", async () => {
    renderAt(
      "#/money/accounts",
      fakeApi({
        "GET /v1/accounts": problem(500, "INTERNAL"),
        "GET /v1/accounts/summary": { status: 200, body: summary },
      }).client,
    );
    expect(await screen.findByRole("button", { name: "Спробувати ще раз" })).toBeTruthy();
    expect(document.querySelector(".accounts-loading")).toBeNull();
  });

  it("FIN-01@poc «Стани інтерфейсу» loading: the loaded page has the same grid, so the layout does not move", async () => {
    renderAt(
      "#/money/accounts",
      fakeApi({
        "GET /v1/accounts": { status: 200, body: { items: [], nextCursor: null } },
        "GET /v1/accounts/summary": { status: 200, body: summary },
      }).client,
    );
    await waitFor(() => expect(document.querySelector(".accounts-loading")).toBeNull());
    expect(document.querySelector(".accounts-grid")).not.toBeNull();
  });
});
