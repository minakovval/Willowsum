import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { createAuthClient } from "../auth/api.ts";
import { plain, renderAt, resetAuthState, withTestSpace } from "../auth/testing.tsx";
import type { Account, AccountsSummary } from "./api.ts";

/**
 * The accounts release of «Рахунки» (wave 18 row 25): FIN-01@accounts FR 14, 21, 23, 24 and GRID-02@accounts, on the
 * canvas v2 boards V2-S050 and V2-S051. Synthetic accounts only.
 */
const eur = (amount: string) => ({ amount, currency: "EUR" });
let n = 0;

/** `source` is a string: a bank connection is a value the API may add (`x-extensible-enum`). */
function account(name: string, over: { source?: string; balance?: string; status?: "closed" } = {}): Account {
  const balance = eur(over.balance ?? "100.00");
  return {
    id: `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}`,
    name,
    kind: "current",
    group: "cash",
    institution: null,
    number: null,
    status: over.status ?? "active",
    closedOn: over.status ? "2026-11-01" : null,
    source: (over.source ?? "manual") as Account["source"],
    updatedOn: "2026-11-01",
    favourite: false,
    hidden: false,
    includeInNetWorth: true,
    state: over.status ?? "active",
    inProfileCurrency: { total: balance, approximate: false, unavailableCount: 0 },
    currencies: [
      {
        currency: "EUR",
        amount: balance,
        equivalent: balance,
        rateDate: null,
        approximate: false,
        restricted: false,
      },
    ],
    creditCard: null,
    loan: null,
  };
}

const total = (amount: string | null) => ({
  total: amount === null ? null : eur(amount),
  approximate: false,
  unavailableCount: 0,
});
const sum: AccountsSummary = {
  currency: "EUR",
  cash: total("100.00"),
  moneyTogether: { ...total("100.00"), staleRateCount: 0, rate: null, breakdown: [] },
  credit: { cardDebt: total("0.00"), loanDebt: total(null) },
  sources: { import: 1, manual: 2 },
  netWorth: total("0.00"),
  hidden: { cash: 0, credit: 0 },
};

function open(items: Account[], hash = "#/money/accounts") {
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(new Request(input, init).url);
    const body =
      url.pathname === "/v1/accounts"
        ? { items, nextCursor: null }
        : url.pathname === "/v1/accounts/summary"
          ? sum
          : undefined;
    return body === undefined
      ? new Response(null, { status: 599 })
      : new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
  };
  return renderAt(hash, createAuthClient(withTestSpace(fetchImpl as typeof fetch)));
}

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});

describe("FIN-01@accounts «Рахунки»", () => {
  it("FIN-01@accounts FR 14, FIN-01@accounts AC 5: an account of a connected bank has the source «Підключення»", async () => {
    open([account("Поточний банку", { source: "connection" }), account("Готівка")]);
    await screen.findByText("Поточний банку");
    const source = (name: string) =>
      plain(within(screen.getByText(name).closest("tr")!).getAllByRole("cell")[3]!.textContent);
    expect(source("Поточний банку")).toContain("Підключення");
    expect(source("Готівка")).toContain("Вручну");
  });

  it("FIN-01@accounts FR 21: «Джерела даних» shows «Підключені банки», «Імпорт виписок», «Вручну» with the real counts of active accounts, and «Керувати підключеннями»", async () => {
    open([
      account("Банк 1", { source: "connection" }),
      account("Банк 2", { source: "connection" }),
      account("Банк закритий", { source: "connection", status: "closed" }),
      account("Готівка"),
    ]);
    const card = await screen.findByRole("region", { name: "Джерела даних" });
    await within(card).findByText("5 активних рахунків");
    expect(plain(card.textContent)).toContain(
      "Підключені банки2 рахункиІмпорт виписок1 рахунокВручну2 рахунки",
    );
    expect(within(card).getByRole("link", { name: "Керувати підключеннями" }).getAttribute("href")).toBe(
      "#/money/accounts/connections",
    );
  });

  it("FIN-01@accounts FR 21, GRID-02@accounts FR 21, GRID-02@accounts FR 1: the tabs «Рахунки» · «Підключення» — the second opens its own route without the list", async () => {
    open([account("Готівка")]);
    await screen.findByText("Готівка");
    const tab = screen.getByRole("tab", { name: "Підключення" });
    expect(tab.getAttribute("href")).toBe("#/money/accounts/connections");
    cleanup();
    open([account("Готівка")], "#/money/accounts/connections");
    const selected = await screen.findByRole("tab", { name: "Підключення", selected: true });
    expect(selected).toBeTruthy();
    expect(screen.queryByText("Готівка")).toBeNull();
    expect(screen.queryByRole("region", { name: "Джерела даних" })).toBeNull();
    expect(screen.getByRole("tab", { name: "Рахунки" }).getAttribute("href")).toBe("#/money/accounts");
  });

  it("FIN-01@accounts FR 21: the header has the same actions on both tabs", async () => {
    const actions = () =>
      [...document.querySelectorAll(".accounts-head a, .accounts-head button")].map((b) =>
        plain(b.textContent),
      );
    open([account("Готівка")], "#/money/accounts/connections");
    await screen.findByRole("tab", { name: "Підключення", selected: true });
    await screen.findByRole("button", { name: "Додати рахунок" });
    expect(actions()).toEqual(["Додати дані з файлів", "Додати рахунок"]);
  });

  it("FIN-01@accounts FR 23: the header's main action «Додати рахунок» is tonal, beside «Додати дані з файлів»", async () => {
    open([account("Готівка")]);
    await screen.findByText("Готівка");
    const add = screen.getByRole("button", { name: "Додати рахунок" });
    expect(add.className).toContain("ws-button-tonal");
    expect(screen.getByRole("link", { name: "Додати дані з файлів" }).getAttribute("href")).toBe("#/import");
  });

  it("FIN-01@accounts FR 24, FIN-01@accounts AC 16: «Додати рахунок» offers files («Рекомендовано»), by hand, then the bank, disabled with a visible reason", async () => {
    open([account("Готівка")]);
    await screen.findByText("Готівка");
    fireEvent.click(screen.getByRole("button", { name: "Додати рахунок" }));
    const dialog = await screen.findByRole("dialog", { name: "Додати рахунок" });
    const items = within(dialog).getAllByRole("listitem");
    expect(items.map((li) => li.querySelector("strong")!.textContent)).toEqual([
      "Додати дані з файлів",
      "Додати вручну",
      "Підключити банк",
    ]);
    expect(items[0]!.textContent).toContain("Рекомендовано");
    expect(within(dialog).getAllByRole("link")).toHaveLength(2);
    const bank = within(dialog).getByRole("button", {
      name: "Підключити банк",
      description: "Підключення банку поки недоступне",
    });
    expect(bank.getAttribute("aria-disabled")).toBe("true");
    expect(within(bank).getByText("Підключення банку поки недоступне")).toBeTruthy();
    bank.focus();
    expect(document.activeElement).toBe(bank);
    fireEvent.click(bank);
    fireEvent.keyDown(bank, { key: "Enter" });
    expect(screen.getByRole("dialog", { name: "Додати рахунок" })).toBeTruthy();
    expect(window.location.hash).toBe("#/money/accounts");
  });

  it("FIN-01@accounts AC 22: a current account with −200,00 € stays in «Готівкові» with its balance — no «доступно» and no debt", async () => {
    open([account("Овердрафт", { balance: "-200.00" })]);
    const cash = await screen.findByRole("region", { name: "Готівкові" });
    const row = within(cash).getByText("Овердрафт").closest("tr")!;
    expect(plain(row.textContent)).toContain("−200,00 €");
    expect(plain(row.textContent)).not.toMatch(/доступно|заборгованість|Борг|Ліміт/);
    expect(screen.queryByRole("region", { name: "Кредитні" })).toBeNull();
  });
});
