import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeApi, renderAt, resetAuthState, TEST_SPACE, type Call, type Reply } from "../auth/testing.tsx";
import { importPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import { decisionsOf, shownRows } from "./accountsModel.ts";
import type { AccountRow } from "./accountsApi.ts";

/**
 * IMP-15@main-flows (acceptance scenario 2, #1761): the step «Рахунки» of a file with several accounts that names no
 * currency (a sheet per account, accounts as columns) makes its accounts in the space's currency, and a column of the wide
 * format can be taken out of the accounts before «Підтвердити рахунки» (FR 7, AC9). Synthetic batches only; every request
 * of the page is answered (`GET /v1/space` by the fake's own space, reporting currency EUR).
 */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const at = `#${importPath(BATCH, "accounts")}`;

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

const row = (key: string, name: string, count: number, over: Record<string, unknown> = {}) => ({
  parts: [{ fileId: F1, key }],
  name,
  source: "sheet",
  currency: null,
  currencies: [],
  period: { from: "2025-03-01", to: "2025-05-29" },
  rowCount: count,
  decision: null,
  accountId: null,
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
  ...over,
});

type Handlers = Record<string, (c: Call) => Reply | Promise<Reply>>;
function api(rows: () => unknown[], over: Handlers = {}) {
  return fakeApi({
    [`GET /v1/import/batches/${BATCH}`]: () => ({ status: 200, body: batch }),
    [`GET /v1/import/batches/${BATCH}/accounts`]: () => ({ status: 200, body: { accounts: rows() } }),
    [`POST /v1/import/batches/${BATCH}/decisions`]: () => ({ status: 200, body: { version: 4 } }),
    "GET /v1/accounts": () => ({ status: 200, body: { items: [], nextCursor: null } }),
    [`GET /v1/import/batches/${BATCH}/parse`]: () => ({ status: 200, body: { files: [] } }),
    "GET /v1/me/permissions": () => ({ status: 200, body: { permissions: ["accounts.create"] } }),
    ...over,
  });
}
const decisions = (calls: Call[]) =>
  calls
    .filter((c) => c.method === "POST" && c.path.endsWith("/decisions"))
    .flatMap((c) => (c.body as { decisions: Record<string, unknown>[] }).decisions);

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
});
afterEach(cleanup);

describe("IMP-15@main-flows: accounts of a file with several, the file naming no currency", () => {
  it("IMP-08@main-flows FR 7: a sheet per account without a currency column reads as «unknown» — nothing is saved and «Далі» waits for the person's currency", async () => {
    const unknown = { currencyBasis: "unknown", multiCurrency: false };
    const { client, calls } = api(() => [
      row("a0", "Synthetic Card", 15, unknown),
      row("a1", "Synthetic Cash", 20, unknown),
    ]);
    renderAt(at, client);
    await screen.findByRole("table");
    expect(screen.getByRole("button", { name: "Далі: перевірка" }).getAttribute("aria-disabled")).toBe(
      "true",
    );
    expect(decisions(calls)).toEqual([]);
  });

  it("IMP-08@main-flows FR 7: an older answer without `currencyBasis` — each «Створити рахунок» is saved in the space's currency and no error shows", async () => {
    const { client, calls } = api(() => [row("a0", "Synthetic Card", 15), row("a1", "Synthetic Cash", 20)]);
    renderAt(at, client);
    await screen.findByText(/^Буде створено рахунків: 2/);
    await waitFor(() => expect(decisions(calls)).toHaveLength(2));
    for (const d of decisions(calls)) expect(d).toMatchObject({ action: "create", currency: "EUR" });
    // The row names the currency the account is made in and asks no balance (IMP-08@main-flows FR 8).
    const table = within(screen.getByRole("table"));
    expect(table.getAllByText(/аркуш · EUR/)).toHaveLength(2);
    expect(table.queryAllByRole("textbox")).toEqual([]);
    expect(table.getAllByText("Залишок порахуємо з транзакцій")).toHaveLength(2);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("IMP-08@main-flows FR 7: a currency the file names is kept, the space's is only the fallback", () => {
    const named = row("a0", "Revolut", 3, { currency: "PLN", currencies: ["PLN"] }) as unknown as AccountRow;
    const bare = row("a1", "Готівка", 3) as unknown as AccountRow;
    expect(decisionsOf(named, { action: "create" }, [named, bare], "EUR")[0]).toMatchObject({
      currency: "PLN",
    });
    expect(decisionsOf(bare, { action: "create" }, [named, bare], "EUR")[0]).toMatchObject({
      currency: "EUR",
    });
    // No space currency known: no currency is sent, the server refuses and the step shows its error.
    expect(decisionsOf(bare, { action: "create" }, [named, bare], null)[0]).not.toHaveProperty("currency");
    // Only an account that will be made takes the fallback; «Пропустити» has no currency.
    const shown = shownRows(
      [named, bare],
      new Map([["00000000-0000-4000-8000-0000000000f1|a1", { action: "skip" }]]),
      "EUR",
    );
    expect(shown.map((s) => s.currencies)).toEqual([["PLN"], []]);
  });

  it("IMP-15@main-flows AC9: «Прибрати колонку» takes a column of the wide format out before «Підтвердити рахунки»; after the confirmation its row is gone", async () => {
    let confirmed = false;
    const all = () => [
      row("a0", "Synthetic Card", 18, { source: "column", awaitsConfirmation: !confirmed }),
      row("a1", "Synthetic Cash", 12, { source: "column", awaitsConfirmation: !confirmed }),
      row("a2", "Synthetic Savings", 6, { source: "column", awaitsConfirmation: !confirmed }),
    ];
    const { client, calls } = api(
      () => (confirmed ? all().filter((r) => r.name !== "Synthetic Cash") : all()),
      {
        [`POST /v1/import/batches/${BATCH}/decisions`]: (c) => {
          const list = (c.body as { decisions: { kind: string }[] }).decisions;
          if (list.some((d) => d.kind === "file-accounts-confirm")) confirmed = true;
          return { status: 200, body: { version: 4 } };
        },
      },
    );
    renderAt(at, client);
    await screen.findByText("Підтвердьте рахунки з колонок");
    // Nothing is decided for the columns before the person acts (FR 7).
    expect(decisions(calls)).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Прибрати колонку Synthetic Cash з рахунків" }));
    await screen.findByRole("button", { name: "Повернути колонку Synthetic Cash до рахунків" });
    expect(screen.getByText("Колонку прибрано з рахунків: її рядки не імпортуються.")).toBeTruthy();
    await waitFor(() =>
      expect(decisions(calls)).toEqual([{ kind: "file-account", fileId: F1, account: "a1", action: "skip" }]),
    );
    // «Повернути колонку» brings it back, «Прибрати колонку» takes it out again.
    fireEvent.click(screen.getByRole("button", { name: "Повернути колонку Synthetic Cash до рахунків" }));
    await screen.findByRole("button", { name: "Прибрати колонку Synthetic Cash з рахунків" });
    await waitFor(() => expect(decisions(calls).at(-1)).toMatchObject({ account: "a1", action: "create" }));
    fireEvent.click(screen.getByRole("button", { name: "Прибрати колонку Synthetic Cash з рахунків" }));
    fireEvent.click(screen.getByRole("button", { name: "Підтвердити рахунки" }));
    await waitFor(() =>
      expect(decisions(calls)).toContainEqual({ kind: "file-accounts-confirm", fileId: F1 }),
    );
    // The confirmation is sent only after the column's own decision.
    const sent = decisions(calls);
    const skipAt = sent.findLastIndex((d) => d["account"] === "a1" && d["action"] === "skip");
    expect(skipAt).toBeGreaterThanOrEqual(0);
    expect(skipAt).toBeLessThan(sent.findIndex((d) => d["kind"] === "file-accounts-confirm"));
    await waitFor(() => expect(screen.queryByText("Підтвердьте рахунки з колонок")).toBeNull());
    expect(within(screen.getByRole("table")).queryByText("Synthetic Cash")).toBeNull();
    await screen.findByText(/^Буде створено рахунків: 2/);
    expect(screen.queryByRole("button", { name: /Прибрати колонку/ })).toBeNull();
  });
  it("IMP-15@main-flows AC9: when the column's «Пропустити» is not saved, «Підтвердити рахунки» is not sent and the error stays", async () => {
    let confirmed = false;
    const all = () => [
      row("a0", "Synthetic Card", 18, { source: "column", awaitsConfirmation: !confirmed }),
      row("a1", "Synthetic Cash", 12, { source: "column", awaitsConfirmation: !confirmed }),
    ];
    const { client, calls } = api(all, {
      [`POST /v1/import/batches/${BATCH}/decisions`]: (c) => {
        const list = (c.body as { decisions: { kind: string; action?: string }[] }).decisions;
        if (list.some((d) => d.action === "skip")) return { status: 500, body: { code: "INTERNAL" } };
        if (list.some((d) => d.kind === "file-accounts-confirm")) confirmed = true;
        return { status: 200, body: { version: 4 } };
      },
    });
    renderAt(at, client);
    await screen.findByText("Підтвердьте рахунки з колонок");
    fireEvent.click(screen.getByRole("button", { name: "Прибрати колонку Synthetic Cash з рахунків" }));
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Підтвердити рахунки" }));
    await new Promise((r) => setTimeout(r, 50));
    expect(decisions(calls)).not.toContainEqual({ kind: "file-accounts-confirm", fileId: F1 });
    expect(decisions(calls)).not.toContainEqual(expect.objectContaining({ account: "a1", action: "create" }));
    expect(screen.getByRole("alert").textContent).toMatch(/Не вдалося зберегти рішення/);
  });

  it("IMP-15@main-flows AC9: «Підтвердити рахунки» is sent only after the column's «Пропустити» has been answered", async () => {
    let confirmed = false;
    let release: () => void = () => {};
    const held = new Promise<void>((r) => (release = r));
    const all = () => [
      row("a0", "Synthetic Card", 18, { source: "column", awaitsConfirmation: !confirmed }),
      row("a1", "Synthetic Cash", 12, { source: "column", awaitsConfirmation: !confirmed }),
    ];
    const { client, calls } = api(
      () => (confirmed ? all().filter((r) => r.name !== "Synthetic Cash") : all()),
      {
        [`POST /v1/import/batches/${BATCH}/decisions`]: async (c) => {
          const list = (c.body as { decisions: { kind: string; action?: string }[] }).decisions;
          if (list.some((d) => d.action === "skip")) await held;
          if (list.some((d) => d.kind === "file-accounts-confirm")) confirmed = true;
          return { status: 200, body: { version: 4 } };
        },
      },
    );
    renderAt(at, client);
    await screen.findByText("Підтвердьте рахунки з колонок");
    fireEvent.click(screen.getByRole("button", { name: "Прибрати колонку Synthetic Cash з рахунків" }));
    await waitFor(() => expect(decisions(calls)).toContainEqual(expect.objectContaining({ action: "skip" })));
    fireEvent.click(screen.getByRole("button", { name: "Підтвердити рахунки" }));
    await new Promise((r) => setTimeout(r, 50));
    expect(decisions(calls)).not.toContainEqual({ kind: "file-accounts-confirm", fileId: F1 });
    release();
    await waitFor(() =>
      expect(decisions(calls)).toContainEqual({ kind: "file-accounts-confirm", fileId: F1 }),
    );
  });

  it("IMP-15@main-flows FR 7: «Повернути колонку» does not offer «Створити рахунок» to a member without `accounts.create`; the column waits for an account", async () => {
    const { client, calls } = api(
      () => [
        row("a0", "Synthetic Card", 18, { source: "column", awaitsConfirmation: true }),
        row("a1", "Synthetic Cash", 12, { source: "column", awaitsConfirmation: true }),
      ],
      { "GET /v1/me/permissions": () => ({ status: 200, body: { permissions: [] } }) },
    );
    renderAt(at, client);
    await screen.findByText("Підтвердьте рахунки з колонок");
    fireEvent.click(screen.getByRole("button", { name: "Прибрати колонку Synthetic Cash з рахунків" }));
    await waitFor(() =>
      expect(decisions(calls)).toEqual([{ kind: "file-account", fileId: F1, account: "a1", action: "skip" }]),
    );
    fireEvent.click(screen.getByRole("button", { name: "Повернути колонку Synthetic Cash до рахунків" }));
    await screen.findByRole("button", { name: "Прибрати колонку Synthetic Cash з рахунків" });
    expect(
      (screen.getByRole("combobox", { name: "Що зробити з рахунком Synthetic Cash" }) as HTMLSelectElement)
        .value,
    ).toBe("existing");
    await new Promise((r) => setTimeout(r, 50));
    expect(decisions(calls)).not.toContainEqual(expect.objectContaining({ account: "a1", action: "create" }));
  });

  it("IMP-08@main-flows FR 7: when the space's currency cannot be read, the account is not saved without one and the error shows", async () => {
    const { client, calls } = api(() => [row("a0", "Synthetic Card", 15)], {
      "GET /v1/space": () => ({ status: 500, body: { code: "INTERNAL" } }),
      [`POST /v1/import/batches/${BATCH}/decisions`]: (c) => {
        const list = (c.body as { decisions: { action?: string; currency?: string }[] }).decisions;
        if (list.some((d) => d.action === "create" && !d.currency))
          return { status: 422, body: { code: "ACCOUNT_CURRENCY_REQUIRED" } };
        return { status: 200, body: { version: 4 } };
      },
    });
    renderAt(at, client);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Не вдалося зберегти рішення/);
    // The space was read again before the save, not only on load.
    expect(calls.filter((c) => c.method === "GET" && c.path === "/v1/space").length).toBeGreaterThanOrEqual(
      2,
    );
  });

  it("IMP-08@main-flows FR 7: a space currency that failed on load is read again before the save, and the account is made in it", async () => {
    let reads = 0;
    const { client, calls } = api(() => [row("a0", "Synthetic Card", 15)], {
      "GET /v1/space": () =>
        ++reads === 1
          ? { status: 500, body: { code: "INTERNAL" } }
          : { status: 200, body: { ...TEST_SPACE, reportingCurrency: "EUR" } },
    });
    renderAt(at, client);
    await waitFor(() =>
      expect(decisions(calls)).toEqual([expect.objectContaining({ action: "create", currency: "EUR" })]),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("IMP-15@main-flows AC9: a column whose «Пропустити» was not saved stays unsaved after another row is saved: the error stays and «Підтвердити рахунки» is not sent", async () => {
    const { client, calls } = api(
      () => [
        row("a0", "Synthetic Card", 18, { source: "column", awaitsConfirmation: true }),
        row("a1", "Synthetic Cash", 12, { source: "column", awaitsConfirmation: true }),
      ],
      {
        [`POST /v1/import/batches/${BATCH}/decisions`]: (c) => {
          const list = (c.body as { decisions: { action?: string; account?: string }[] }).decisions;
          if (list.some((d) => d.action === "skip" && d.account === "a1"))
            return { status: 500, body: { code: "INTERNAL" } };
          return { status: 200, body: { version: 4 } };
        },
      },
    );
    renderAt(at, client);
    await screen.findByText("Підтвердьте рахунки з колонок");
    fireEvent.click(screen.getByRole("button", { name: "Прибрати колонку Synthetic Cash з рахунків" }));
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button", { name: "Прибрати колонку Synthetic Card з рахунків" }));
    await waitFor(() =>
      expect(decisions(calls)).toContainEqual(expect.objectContaining({ account: "a0", action: "skip" })),
    );
    fireEvent.click(screen.getByRole("button", { name: "Підтвердити рахунки" }));
    await new Promise((r) => setTimeout(r, 50));
    expect(decisions(calls)).not.toContainEqual({ kind: "file-accounts-confirm", fileId: F1 });
    expect(screen.getByRole("alert").textContent).toMatch(/Не вдалося зберегти рішення/);
  });

  it("IMP-15@main-flows FR 7: «Повернути колонку» brings back the column's earlier choice — an existing account stays that account", async () => {
    const ACC = "00000000-0000-4000-8000-0000000000a9";
    const { client, calls } = api(
      () => [
        row("a0", "Synthetic Card", 18, { source: "column", awaitsConfirmation: true }),
        row("a1", "Synthetic Cash", 12, { source: "column", awaitsConfirmation: true, accountId: ACC }),
      ],
      {
        "GET /v1/accounts": () => ({
          status: 200,
          body: {
            items: [
              {
                id: ACC,
                kind: "cash",
                name: "Synthetic Wallet",
                status: "active",
                number: null,
                currencies: [{ currency: "EUR" }],
              },
            ],
            nextCursor: null,
          },
        }),
      },
    );
    renderAt(at, client);
    await screen.findByText("Підтвердьте рахунки з колонок");
    fireEvent.click(screen.getByRole("button", { name: "Прибрати колонку Synthetic Cash з рахунків" }));
    await waitFor(() =>
      expect(decisions(calls)).toEqual([{ kind: "file-account", fileId: F1, account: "a1", action: "skip" }]),
    );
    fireEvent.click(screen.getByRole("button", { name: "Повернути колонку Synthetic Cash до рахунків" }));
    await screen.findByRole("button", { name: "Прибрати колонку Synthetic Cash з рахунків" });
    expect(
      (screen.getByRole("combobox", { name: "Що зробити з рахунком Synthetic Cash" }) as HTMLSelectElement)
        .value,
    ).toBe("existing");
    await waitFor(() =>
      expect(decisions(calls).at(-1)).toEqual({
        kind: "file-account",
        fileId: F1,
        account: "a1",
        action: "existing",
        accountId: ACC,
      }),
    );
  });
});
