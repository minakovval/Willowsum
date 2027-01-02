import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeApi, problem, renderAt, resetAuthState, type Call, type Reply } from "../auth/testing.tsx";
import { importPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";

/**
 * IMP-02@main-flows FR 2, AC2: the step «Рахунки» — «Винести в окремий рахунок», «Приєднати рахунок як гаманець»,
 * «Скасувати» (7 days) and the refusals the server of #1855 gives. Synthetic data only; every request is answered.
 */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const WISE = "00000000-0000-4000-8000-0000000000a1";
const WISE_PLN = "00000000-0000-4000-8000-0000000000a2";
const MONO = "00000000-0000-4000-8000-0000000000a3";
const MOVE = "00000000-0000-4000-8000-0000000000c1";
const at = `#${importPath(BATCH, "accounts")}`;
// The clock is frozen (beforeEach) three days before the undo deadline, so the tests do not depend on today.
const NOW = "2026-12-21T10:00:00.000Z";
const UNTIL = "2026-12-24T10:00:00.000Z";

const batch = {
  id: BATCH,
  name: null,
  state: "needs-review",
  version: 3,
  createdAt: "2026-11-02T10:00:00Z",
  lastActionAt: "2026-11-02T10:00:00Z",
  applying: false,
  rollbackUntil: null,
  files: { accepted: 1, rejected: 0 },
  fileList: [],
};
const item = (id: string, name: string, codes: string[], kind = "current") => ({
  id,
  kind,
  name,
  status: "active",
  number: null,
  currencies: codes.map((currency) => ({ currency })),
});
const WISE_ITEM = item(WISE, "Wise", ["EUR", "PLN"]);
const MONO_ITEM = item(MONO, "Моно", ["UAH"]);
const PERMS = (permissions: string[]) => () => ({
  status: 200,
  body: { role: "editor", scoped: false, permissions },
});
const ROW_ON_MONO = {
  parts: [{ fileId: "00000000-0000-4000-8000-0000000000f1", key: null }],
  name: "Моно",
  source: "statement",
  currency: "UAH",
  currencies: ["UAH"],
  period: { from: "2026-01-10", to: "2026-03-20" },
  rowCount: 20,
  decision: "existing",
  accountId: MONO,
  into: null,
  awaitsConfirmation: false,
  balances: [],
  addCurrencies: [],
  suggestedBalance: null,
  mergedRows: 0,
  mergedFrom: [],
  reissuedOf: [],
  balanceMissing: false,
  balanceAbsent: false,
};
const ALL = ["household.data.read", "household.data.write", "accounts.create"];

type Handlers = Record<string, (c: Call) => Reply | Promise<Reply>>;
function api(accounts: () => unknown[], over: Handlers = {}) {
  return fakeApi({
    [`GET /v1/import/batches/${BATCH}`]: () => ({ status: 200, body: batch }),
    [`GET /v1/import/batches/${BATCH}/accounts`]: () => ({ status: 200, body: { accounts: [] } }),
    [`GET /v1/import/batches/${BATCH}/parse`]: () => ({ status: 200, body: { files: [] } }),
    [`POST /v1/import/batches/${BATCH}/decisions`]: () => ({ status: 200, body: { version: 4 } }),
    "GET /v1/me/permissions": PERMS(ALL),
    "GET /v1/accounts": () => ({ status: 200, body: { items: accounts(), nextCursor: null } }),
    ...over,
  });
}
const posts = (calls: Call[]) => calls.filter((c) => c.method === "POST" && !c.path.includes("/import/"));
const ready = () => screen.findByRole("heading", { name: "Наявні рахунки: гаманці" });
const splitButton = () => screen.findByRole("button", { name: /Винести в окремий рахунок гаманець PLN/ });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(NOW));
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("IMP-02@main-flows FR 2: split, join, undo in the step «Рахунки»", () => {
  it("IMP-02@main-flows AC2: «Винести в окремий рахунок» PLN of «Wise» asks the server once, the list is read again and the new account «Wise · PLN» is named with the undo date", async () => {
    let moved = false;
    const { client, calls } = api(
      () => (moved ? [item(WISE, "Wise", ["EUR"]), item(WISE_PLN, "Wise · PLN", ["PLN"])] : [WISE_ITEM]),
      {
        [`POST /v1/accounts/${WISE}/wallets/PLN/split`]: () => {
          moved = true;
          return {
            status: 200,
            body: {
              moveId: MOVE,
              undoableUntil: UNTIL,
              account: item(WISE_PLN, "Wise · PLN", ["PLN"]),
              source: item(WISE, "Wise", ["EUR"]),
            },
          };
        },
      },
    );
    renderAt(at, client);
    await ready();
    // the main currency (EUR) has no such action
    expect(screen.queryByRole("button", { name: /гаманець EUR/ })).toBeNull();
    const button = await splitButton();
    fireEvent.click(button);
    fireEvent.click(button);
    await screen.findByText(/Створено рахунок «Wise · PLN»/);
    expect(posts(calls).filter((c) => c.path.endsWith("/split"))).toHaveLength(1);
    // the account list was read again: the split account is now a single-currency one, no split button left
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Винести в окремий рахунок/ })).toBeNull(),
    );
  });

  it("IMP-02@main-flows FR 2: «Скасувати» sends the undo of the move and the wallet is back", async () => {
    let moved = false;
    let undone = false;
    const { client, calls } = api(
      () =>
        moved && !undone ? [item(WISE, "Wise", ["EUR"]), item(WISE_PLN, "Wise · PLN", ["PLN"])] : [WISE_ITEM],
      {
        [`POST /v1/accounts/${WISE}/wallets/PLN/split`]: () => {
          moved = true;
          return {
            status: 200,
            body: {
              moveId: MOVE,
              undoableUntil: UNTIL,
              account: item(WISE_PLN, "Wise · PLN", ["PLN"]),
              source: WISE_ITEM,
            },
          };
        },
        [`POST /v1/accounts/wallet-moves/${MOVE}/undo`]: () => {
          undone = true;
          return { status: 200, body: WISE_ITEM };
        },
      },
    );
    renderAt(at, client);
    fireEvent.click(await splitButton());
    const undo = await screen.findByRole("button", { name: "Відмінити винесення рахунку Wise · PLN" });
    fireEvent.click(undo);
    await screen.findByText("Гаманець PLN повернуто в його рахунок.");
    expect(posts(calls).map((c) => c.path)).toContain(`/v1/accounts/wallet-moves/${MOVE}/undo`);
    await screen.findByRole("button", { name: /Винести в окремий рахунок гаманець PLN/ });
  });

  it("IMP-02@main-flows FR 2: the refusals of the server are lines of the step — an expired undo, a posting still running, the main currency", async () => {
    let moved = false;
    const { client } = api(() => [WISE_ITEM], {
      [`POST /v1/accounts/${WISE}/wallets/PLN/split`]: () =>
        moved
          ? problem(409, "ACCOUNT_MAIN_CURRENCY")
          : ((moved = true),
            {
              status: 200,
              body: {
                moveId: MOVE,
                undoableUntil: UNTIL,
                account: item(WISE_PLN, "Wise · PLN", ["PLN"]),
                source: WISE_ITEM,
              },
            }),
      [`POST /v1/accounts/wallet-moves/${MOVE}/undo`]: () => problem(409, "ACCOUNT_WALLET_MOVE_EXPIRED"),
    });
    renderAt(at, client);
    fireEvent.click(await splitButton());
    fireEvent.click(await screen.findByRole("button", { name: /Відмінити винесення/ }));
    await screen.findByText("Минуло 7 днів: винесення вже не відмінити.");
    // the button of an undo the server refuses goes away
    expect(screen.queryByRole("button", { name: /Відмінити винесення/ })).toBeNull();
    fireEvent.click(await splitButton());
    await screen.findByText(/Основну валюту рахунку не можна винести/);
  });

  it("IMP-02@main-flows FR 2: a split refused with 409 ACCOUNT_POSTINGS_PENDING and a lost connection each get their line", async () => {
    let n = 0;
    const { client } = api(() => [WISE_ITEM], {
      [`POST /v1/accounts/${WISE}/wallets/PLN/split`]: () =>
        ++n === 1 ? problem(409, "ACCOUNT_POSTINGS_PENDING") : "network",
    });
    renderAt(at, client);
    fireEvent.click(await splitButton());
    await screen.findByText(/ще проводять/);
    fireEvent.click(await splitButton());
    await screen.findByText("Немає зв’язку. Перевірте інтернет і спробуйте ще раз.");
  });

  it("IMP-02@main-flows FR 2: «Приєднати рахунок як гаманець» asks for a confirmation (it cannot be undone), then joins the one-currency account to the chosen one", async () => {
    let joined = false;
    const { client, calls } = api(
      () => (joined ? [item(WISE, "Wise", ["EUR", "UAH"])] : [item(WISE, "Wise", ["EUR"]), MONO_ITEM]),
      {
        [`POST /v1/accounts/${WISE}/join`]: () => {
          joined = true;
          return { status: 200, body: item(WISE, "Wise", ["EUR", "UAH"]) };
        },
      },
    );
    renderAt(at, client);
    await ready();
    const join = screen.getByRole("button", { name: "Приєднати рахунок Моно як гаманець" });
    expect(join.getAttribute("aria-disabled")).toBe("true");
    fireEvent.change(screen.getByRole("combobox", { name: "До якого рахунку приєднати Моно" }), {
      target: { value: WISE },
    });
    fireEvent.click(join);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/Це не можна відмінити/)).toBeTruthy();
    expect(posts(calls)).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole("button", { name: "Приєднати рахунок як гаманець" }));
    await screen.findByText("Рахунок «Моно» тепер гаманець рахунку «Wise».");
    expect(posts(calls).map((c) => [c.path, c.body])).toEqual([
      [`/v1/accounts/${WISE}/join`, { accountId: MONO }],
    ]);
  });

  it("IMP-02@main-flows FR 2: a join the server refuses for different owners shows that reason", async () => {
    const { client } = api(() => [item(WISE, "Wise", ["EUR"]), MONO_ITEM], {
      [`POST /v1/accounts/${WISE}/join`]: () => ({
        status: 400,
        body: {
          type: "about:blank",
          title: "Bad",
          status: 400,
          code: "VALIDATION_FAILED",
          errors: [{ field: "accountId", issue: "owners_differ" }],
        },
      }),
    });
    renderAt(at, client);
    await ready();
    fireEvent.change(screen.getByRole("combobox", { name: "До якого рахунку приєднати Моно" }), {
      target: { value: WISE },
    });
    fireEvent.click(screen.getByRole("button", { name: "Приєднати рахунок Моно як гаманець" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Приєднати рахунок як гаманець" }));
    await screen.findByText("Рахунки мають різних власників або частки.");
  });

  it("IMP-02@main-flows FR 2: without `accounts.create` the split is off with its reason and sends nothing; join stays available", async () => {
    const { client, calls } = api(() => [WISE_ITEM, MONO_ITEM], {
      "GET /v1/me/permissions": PERMS(["household.data.read", "household.data.write"]),
    });
    renderAt(at, client);
    await ready();
    const split = screen.getByRole("button", { name: /Винести в окремий рахунок гаманець PLN/ });
    expect(split.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(split);
    expect(posts(calls)).toHaveLength(0);
    fireEvent.change(screen.getByRole("combobox", { name: "До якого рахунку приєднати Моно" }), {
      target: { value: WISE },
    });
    expect(
      screen
        .getByRole("button", { name: "Приєднати рахунок Моно як гаманець" })
        .getAttribute("aria-disabled"),
    ).not.toBe("true");
  });

  it("IMP-02@main-flows FR 2: a split refused with 403 FORBIDDEN and 402 PLAN_LIMIT_REACHED each get their own line, never the generic one", async () => {
    let n = 0;
    const { client } = api(() => [WISE_ITEM], {
      [`POST /v1/accounts/${WISE}/wallets/PLN/split`]: () =>
        ++n === 1 ? problem(403, "FORBIDDEN") : problem(402, "PLAN_LIMIT_REACHED"),
    });
    renderAt(at, client);
    fireEvent.click(await splitButton());
    await screen.findByText("У вас немає права на цю дію.");
    fireEvent.click(await splitButton());
    await screen.findByText("Ваш тариф не включає цієї дії.");
  });

  it("IMP-02@main-flows FR 2: without `accounts.create` the disabled split names its reason", async () => {
    const { client } = api(() => [WISE_ITEM], {
      "GET /v1/me/permissions": PERMS(["household.data.read", "household.data.write"]),
    });
    renderAt(at, client);
    await ready();
    expect(
      screen.getByRole("button", {
        name: /Винести в окремий рахунок гаманець PLN/,
        description: "Для цього потрібне право створювати рахунки.",
      }),
    ).toBeTruthy();
  });

  it("IMP-02@main-flows FR 2: after «Приєднати» a file row that had chosen the joined (now closed) account has no account again and «Далі» waits for a new choice", async () => {
    let joined = false;
    const { client } = api(
      () => (joined ? [item(WISE, "Wise", ["EUR", "UAH"])] : [item(WISE, "Wise", ["EUR"]), MONO_ITEM]),
      {
        [`GET /v1/import/batches/${BATCH}/accounts`]: () => ({
          status: 200,
          body: { accounts: [ROW_ON_MONO] },
        }),
        [`POST /v1/accounts/${WISE}/join`]: () => {
          joined = true;
          return { status: 200, body: item(WISE, "Wise", ["EUR", "UAH"]) };
        },
      },
    );
    renderAt(at, client);
    await ready();
    const rowAccount = () =>
      screen.getByRole("combobox", { name: "Наявний рахунок для Моно" }) as HTMLSelectElement;
    const next = () => screen.getByText(/^Далі: /).closest("a, button") as HTMLElement;
    expect(rowAccount().value).toBe(MONO);
    expect(next().getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.change(screen.getByRole("combobox", { name: "До якого рахунку приєднати Моно" }), {
      target: { value: WISE },
    });
    fireEvent.click(screen.getByRole("button", { name: "Приєднати рахунок Моно як гаманець" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Приєднати рахунок як гаманець" }));
    await screen.findByText("Рахунок «Моно» тепер гаманець рахунку «Wise».");
    await waitFor(() => expect(rowAccount().value).toBe(""));
    // the row waits for a new account: «Далі» is off until the person picks one (the closed one is not kept)
    await waitFor(() => expect(next().getAttribute("aria-disabled")).toBe("true"));
    expect(within(rowAccount()).queryByRole("option", { name: /Моно/ })).toBeNull();
  });
});
