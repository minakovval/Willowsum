import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeApi, problem, renderAt, resetAuthState, type Call, type Reply } from "../auth/testing.tsx";
import { importPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";

/**
 * G14 part 1 (release main-flows): the step «Рахунки» of the import wizard (IMP-08@main-flows FR 6–8, AC28, AC30, AC32–AC34,
 * canvas «Рахунки», v2 board of Q-073) on the merged server of #1638: `GET …/accounts`, `POST …/decisions`
 * (`file-account`: create, existing, merge, skip). Synthetic batches only; every request of the page is answered.
 */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const F2 = "00000000-0000-4000-8000-0000000000f2";
const ACC1 = "00000000-0000-4000-8000-000000000a01";
const ACC2 = "00000000-0000-4000-8000-000000000a02";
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
  files: { accepted: 2, rejected: 0 },
  fileList: [],
};

const row = (key: string | null, name: string, count: number | null, over: Record<string, unknown> = {}) => ({
  parts: [{ fileId: F1, key }],
  name,
  source: "column",
  currency: "UAH",
  period: { from: "2023-01-10", to: "2025-11-20" },
  rowCount: count,
  decision: null,
  accountId: null,
  into: null,
  awaitsConfirmation: false,
  ...over,
});

const SIX = [
  row("a3", "Старий", 9),
  row("a0", "Моно чорна", 1420, {
    suggestedBalance: { amount: "1500.00", currency: "UAH", source: "statement", date: "2025-11-20" },
  }),
  row("a4", "ПриватБанк 2023", 8),
  row("a1", "Revolut EUR", 790, { currency: "EUR" }),
  row("a2", "Готівка", 610),
  row("a5", "Дружина — картка", 3),
];

const account = (id: string, name: string, last4: string, kind = "current") => ({
  id,
  kind,
  group: kind === "credit-card" ? "credit" : "cash",
  name,
  institution: null,
  number: { last4, masked: `··${last4}` },
  status: "active",
  closedOn: null,
  source: "manual",
  updatedOn: "2026-11-01",
  favourite: false,
  hidden: false,
  includeInNetWorth: true,
  state: "active",
  inProfileCurrency: { total: null, approximate: false, unavailableCount: 0 },
  currencies: [],
  creditCard: null,
});

type Handlers = Record<string, (c: Call) => Reply | Promise<Reply>>;
function api(rows: unknown[], over: Handlers = {}, accounts: unknown[] = []) {
  return fakeApi({
    [`GET /v1/import/batches/${BATCH}`]: () => ({ status: 200, body: batch }),
    [`GET /v1/import/batches/${BATCH}/accounts`]: () => ({ status: 200, body: { accounts: rows } }),
    [`POST /v1/import/batches/${BATCH}/decisions`]: () => ({ status: 200, body: { version: 4 } }),
    "GET /v1/accounts": () => ({ status: 200, body: { items: accounts, nextCursor: null } }),
    [`GET /v1/import/batches/${BATCH}/parse`]: () => ({
      status: 200,
      body: {
        batch: { id: BATCH, state: "needs-review" },
        progress: { pending: 0, parsed: 1, failed: 0 },
        files: [],
      },
    }),
    ...over,
  });
}
const decisions = (calls: Call[]) =>
  calls
    .filter((c) => c.method === "POST" && c.path.endsWith("/decisions"))
    .flatMap((c) => (c.body as { decisions: Record<string, unknown>[] }).decisions);
const nextClosed = () =>
  screen.getByRole("button", { name: "Далі: перевірка" }).getAttribute("aria-disabled") === "true";
const body = () => within(screen.getByRole("table"));

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
});
afterEach(cleanup);

describe("IMP-08@main-flows G14 part 1: the step «Рахунки»", () => {
  it("IMP-08@main-flows FR 6: one row per account value, by the number of transactions, with source, currency, period and the four choices", async () => {
    const { client } = api(SIX);
    renderAt(at, client);
    await screen.findByRole("heading", { name: "Рахунки з ваших файлів" });
    const names = body()
      .getAllByRole("row")
      .slice(1)
      .map((r) => within(r).getAllByRole("cell")[0]!.textContent ?? "");
    expect(names.map((n) => n.split("колонка")[0])).toEqual([
      "Моно чорна",
      "Revolut EUR",
      "Готівка",
      "Старий",
      "ПриватБанк 2023",
      "Дружина — картка",
    ]);
    expect(names[1]).toContain("колонка рахунку · EUR");
    const first = body().getAllByRole("row")[1]!;
    expect(within(first).getAllByRole("cell")[1]!.textContent).toMatch(/1\s420/);
    const options = within(within(first).getByRole("combobox", { name: /Що зробити з рахунком Моно чорна/ }))
      .getAllByRole("option")
      .map((o) => o.textContent);
    expect(options).toEqual(
      expect.arrayContaining(["Створити рахунок", "Це мій наявний", "Додати до іншого…", "Пропустити"]),
    );
    expect(screen.getByText(/Перекази між цими рахунками позначимо після застосування/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Назад" })).toBeTruthy();
  });

  it("IMP-08@main-flows AC32, IMP-01@main-flows AC1: six values with 1 420, 790, 610, 9, 8 and 3 rows — six rows, each «Створити рахунок», and the status line counts six accounts", async () => {
    const { client, calls } = api(SIX);
    renderAt(at, client);
    await screen.findByRole("heading", { name: "Рахунки з ваших файлів" });
    const selects = body().getAllByRole("combobox") as HTMLSelectElement[];
    expect(selects).toHaveLength(6);
    expect(selects.every((s) => s.value === "create")).toBe(true);
    await screen.findByText("Буде створено рахунків: 6 · без залишку: 5");
    // FR 8: the defaults are saved as the batch's decisions; nothing is made (no account, no apply).
    await waitFor(() => expect(decisions(calls)).toHaveLength(6));
    expect(decisions(calls).every((d) => d.kind === "file-account" && d.action === "create")).toBe(true);
    expect(calls.some((c) => c.method === "POST" && !c.path.endsWith("/decisions"))).toBe(false);
  });

  it("IMP-08@main-flows AC33: «Додати до іншого…» for the row of 9 with the row of 610 — the first row is gone, the second shows 619 and the added name, the status says five; «Відмінити» brings it back", async () => {
    const { client, calls } = api(SIX);
    renderAt(at, client);
    await screen.findByText("Буде створено рахунків: 6 · без залишку: 5");
    const small = body().getByRole("combobox", { name: /Що зробити з рахунком Старий/ });
    fireEvent.change(small, { target: { value: "merge" } });
    const target = await screen.findByRole("combobox", { name: /До якого рядка додати Старий/ });
    fireEvent.change(target, { target: { value: `${F1}|a2` } });
    await screen.findByText("Буде створено рахунків: 5 · без залишку: 4");
    expect(body().queryByText("Старий")).toBeNull();
    const cash = body().getByText("Готівка").closest("tr")!;
    expect(within(cash).getAllByRole("cell")[1]!.textContent).toContain("619");
    expect(within(cash).getAllByRole("cell")[0]!.textContent).toContain("також Старий");
    expect(decisions(calls)).toContainEqual({
      kind: "file-account",
      fileId: F1,
      account: "a3",
      action: "merge",
      into: "a2",
    });
    expect(screen.getByText("Додано «Старий» до «Готівка».")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Відмінити" }));
    await screen.findByText("Буде створено рахунків: 6 · без залишку: 5");
    expect(body().getByText("Старий")).toBeTruthy();
  });

  it("IMP-08@main-flows AC28, IMP-01@main-flows FR 2: two statements whose accounts are in the space — two rows with «Це мій наявний» and the account chosen", async () => {
    const rows = [
      row(null, "··4417", null, { source: "statement" }),
      { ...row(null, "··9021", null, { source: "statement" }), parts: [{ fileId: F2, key: null }] },
    ];
    const { client } = api(rows, {}, [
      account(ACC1, "Моно чорна", "4417"),
      account(ACC2, "Кредитна", "9021", "credit-card"),
    ]);
    renderAt(at, client);
    await screen.findByRole("heading", { name: "Рахунки з ваших файлів" });
    const [a, b] = body()
      .getAllByRole("combobox")
      .filter((c) => (c as HTMLSelectElement).value === "existing") as HTMLSelectElement[];
    expect(a).toBeTruthy();
    expect(b).toBeTruthy();
    const accounts = body().getByRole("combobox", {
      name: /Наявний рахунок для ··9021/,
    }) as HTMLSelectElement;
    expect(accounts.value).toBe(ACC2);
    // FR 6: the list marks a credit card.
    expect(
      within(accounts).getByRole("option", { name: "Кредитна · ··9021 · кредитна картка" }),
    ).toBeTruthy();
    expect(screen.queryByText("!")).toBeNull();
    expect(screen.getByText("Нових рахунків не буде")).toBeTruthy();
  });

  it("IMP-08@main-flows FR 7, IMP-01@main-flows FR 2: the account of the file that matches an open one gets «Це мій наявний», the rest «Створити рахунок»", async () => {
    const rows = [row(null, "··4417", 5, { source: "statement" }), row("a1", "Нова картка", 3)];
    const { client } = api(rows, {}, [account(ACC1, "Моно чорна", "4417")]);
    renderAt(at, client);
    await screen.findByRole("heading", { name: "Рахунки з ваших файлів" });
    const values = (body().getAllByRole("combobox") as HTMLSelectElement[]).map((c) => c.value);
    expect(values).toEqual(["existing", ACC1, "create"]);
  });

  it("IMP-08@main-flows AC30: a statement of Revolut in EUR with a card ··5678, the space has other accounts — «Створити рахунок» with the data of the file and no form", async () => {
    const rows = [row(null, "··5678", null, { source: "statement", currency: "EUR" })];
    const { client, calls } = api(rows, {}, [account(ACC1, "Monobank Чорна", "1234")]);
    renderAt(at, client);
    await screen.findByText(/^Буде створено рахунків: 1( · без залишку: \d+)?$/);
    const select = body().getByRole("combobox") as HTMLSelectElement;
    expect(select.value).toBe("create");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(body().getByText(/виписка · EUR/)).toBeTruthy();
    await waitFor(() =>
      expect(decisions(calls)).toEqual([
        {
          kind: "file-account",
          fileId: F1,
          account: "own",
          action: "create",
          name: "··5678",
          currency: "EUR",
        },
      ]),
    );
  });

  it("IMP-08@main-flows AC34: with four accounts on «Створити рахунок», nothing is created and nothing is applied until «Застосувати»", async () => {
    const { client, calls } = api(SIX.slice(0, 4));
    renderAt(at, client);
    await screen.findByText(/^Буде створено рахунків: 4( · без залишку: \d+)?$/);
    await waitFor(() => expect(decisions(calls)).toHaveLength(4));
    const writes = calls.filter((c) => c.method !== "GET" && c.path !== "/v1/import/draft/step");
    expect(writes.every((c) => c.path === `/v1/import/batches/${BATCH}/decisions`)).toBe(true);
    // The criterion's action: «×» closes the wizard, and still nothing is created or applied.
    fireEvent.click(screen.getByRole("button", { name: "Закрити" }));
    await waitFor(() => expect(window.location.hash).not.toBe(at));
    expect(
      calls.some((c) => c.path.endsWith("/apply") || (c.path === "/v1/accounts" && c.method === "POST")),
    ).toBe(false);
  });

  it("IMP-08@main-flows FR 6: «Пропустити» and «Це мій наявний» are sent as the row's decision", async () => {
    const { client, calls } = api([SIX[1]!, SIX[3]!], {}, [account(ACC1, "Моно чорна", "4417")]);
    renderAt(at, client);
    await screen.findByText(/^Буде створено рахунків: 2( · без залишку: \d+)?$/);
    fireEvent.change(body().getByRole("combobox", { name: /Що зробити з рахунком Моно чорна/ }), {
      target: { value: "skip" },
    });
    await screen.findByText(/^Буде створено рахунків: 1( · без залишку: \d+)?$/);
    fireEvent.change(body().getByRole("combobox", { name: /Що зробити з рахунком Revolut EUR/ }), {
      target: { value: "existing" },
    });
    // «Це мій наявний» without an account is not an answer yet: «Далі» waits.
    expect(nextClosed()).toBe(true);
    fireEvent.change(await screen.findByRole("combobox", { name: /Наявний рахунок для Revolut EUR/ }), {
      target: { value: ACC1 },
    });
    await waitFor(() =>
      expect(decisions(calls)).toContainEqual({
        kind: "file-account",
        fileId: F1,
        account: "a1",
        action: "existing",
        accountId: ACC1,
      }),
    );
    expect(decisions(calls)).toContainEqual({
      kind: "file-account",
      fileId: F1,
      account: "a0",
      action: "skip",
    });
    expect(nextClosed()).toBe(false);
  });

  it("IMP-08@main-flows FR 8: more than 200 decisions are all saved, 200 a request, none dropped", async () => {
    const many = Array.from({ length: 450 }, (_, i) => row(`v${i}`, `Рахунок ${i}`, 1000 - i));
    const { client, calls } = api(many);
    renderAt(at, client);
    await screen.findByRole("heading", { name: "Рахунки з ваших файлів" });
    await waitFor(() => expect(decisions(calls)).toHaveLength(450));
    const sizes = calls
      .filter((c) => c.method === "POST" && c.path.endsWith("/decisions"))
      .map((c) => (c.body as { decisions: unknown[] }).decisions.length);
    expect(sizes).toEqual([200, 200, 50]);
    expect(new Set(decisions(calls).map((d) => d.account)).size).toBe(450);
  });

  it("IMP-08@main-flows FR 6: counts use the locale's number format — «1 420» in the row, «1 200» in the status", async () => {
    const rows = [
      ...Array.from({ length: 1200 }, (_, i) => row(`v${i}`, `Рахунок ${i}`, 2)),
      row("big", "Велика", 1420),
    ];
    const { client } = api(rows);
    renderAt(at, client);
    await screen.findByRole("heading", { name: "Рахунки з ваших файлів" });
    expect(screen.getByText(/Буде створено рахунків: 1\s201/)).toBeTruthy();
    expect(screen.getAllByText(/^1\s420$/).length).toBeGreaterThan(0);
    // The status says «1 200» only with 1 201 accounts on the step, so the rows cannot be cut; the table
    // is not virtualised and renders them all (~2 s here, over the 5 s default on the slower CI runner).
  }, 20_000);

  it("IMP-08@main-flows FR 8: the owner's decision of 2026-12-12 — a 403 (the flag is off) turns «Створити рахунок» off and says so, the rows wait for a choice", async () => {
    const { client, calls } = api(
      [SIX[1]!, SIX[3]!],
      {
        [`POST /v1/import/batches/${BATCH}/decisions`]: (c) =>
          (c.body as { decisions: { action: string }[] }).decisions.some((d) => d.action === "create")
            ? problem(403, "FORBIDDEN")
            : { status: 200, body: { version: 4 } },
      },
      [account(ACC1, "Моно чорна", "4417")],
    );
    renderAt(at, client);
    await screen.findByText("Створити рахунок тут не можна");
    const select = body().getAllByRole("combobox")[0] as HTMLSelectElement;
    expect(
      (within(select).getByRole("option", { name: "Створити рахунок" }) as HTMLOptionElement).disabled,
    ).toBe(true);
    expect(nextClosed()).toBe(true);
    // «Пропустити» and an existing account still work.
    fireEvent.change(body().getByRole("combobox", { name: /Що зробити з рахунком Моно чорна/ }), {
      target: { value: "skip" },
    });
    await waitFor(() =>
      expect(decisions(calls)).toContainEqual({
        kind: "file-account",
        fileId: F1,
        account: "a0",
        action: "skip",
      }),
    );
  });

  it("IMP-08@main-flows FR 8: the owner's decision of 2026-12-17 — a member without the permission `accounts.create` is not offered «Створити рахунок»: nothing is sent with it, the rows wait for a choice and the step says why", async () => {
    const { client, calls } = api(
      [SIX[1]!, SIX[3]!],
      {
        "GET /v1/me/permissions": () => ({
          status: 200,
          body: {
            role: "editor",
            scoped: false,
            permissions: ["household.data.read", "household.data.write"],
          },
        }),
      },
      [account(ACC1, "Моно чорна", "4417")],
    );
    renderAt(at, client);
    await screen.findByText("Немає права створювати рахунки");
    expect(screen.getByText(/потрібне ще право створювати рахунки/)).toBeTruthy();
    const select = body().getAllByRole("combobox")[0] as HTMLSelectElement;
    expect(
      (within(select).getByRole("option", { name: "Створити рахунок" }) as HTMLOptionElement).disabled,
    ).toBe(true);
    expect(nextClosed()).toBe(true);
    expect(decisions(calls).filter((d) => d.action === "create")).toEqual([]);
    fireEvent.change(body().getByRole("combobox", { name: /Що зробити з рахунком Моно чорна/ }), {
      target: { value: "skip" },
    });
    await waitFor(() =>
      expect(decisions(calls)).toContainEqual({
        kind: "file-account",
        fileId: F1,
        account: "a0",
        action: "skip",
      }),
    );
  });

  it("IMP-08@main-flows FR 8: a member with the permission `accounts.create` sees no such note and «Створити рахунок» stays on", async () => {
    const { client } = api([SIX[1]!], {
      "GET /v1/me/permissions": () => ({
        status: 200,
        body: { role: "owner", scoped: false, permissions: ["household.data.write", "accounts.create"] },
      }),
    });
    renderAt(at, client);
    await screen.findByRole("heading", { name: "Рахунки з ваших файлів" });
    const select = body().getAllByRole("combobox")[0] as HTMLSelectElement;
    expect(
      (within(select).getByRole("option", { name: "Створити рахунок" }) as HTMLOptionElement).disabled,
    ).toBe(false);
    expect(screen.queryByText("Немає права створювати рахунки")).toBeNull();
  });

  it("IMP-08@main-flows FR 8: a 402 (the plan has no account creation) says so with the plan's own words", async () => {
    const { client } = api(SIX.slice(0, 1), {
      [`POST /v1/import/batches/${BATCH}/decisions`]: () => problem(402, "PLAN_LIMIT_REACHED"),
    });
    renderAt(at, client);
    await screen.findByText("Створити рахунок не дозволяє тариф");
    expect(screen.getByText(/У вашому тарифі немає створення рахунків/)).toBeTruthy();
  });

  it("IMP-08@main-flows FR 6: the wide format's columns wait for «Підтвердити рахунки»; «Далі» is unavailable until then", async () => {
    let confirmed = false;
    const { client, calls } = api([], {
      [`GET /v1/import/batches/${BATCH}/accounts`]: () => ({
        status: 200,
        body: { accounts: [row("a0", "Моно", 5, { awaitsConfirmation: !confirmed })] },
      }),
      [`POST /v1/import/batches/${BATCH}/decisions`]: () => (
        (confirmed = true),
        { status: 200, body: { version: 4 } }
      ),
    });
    renderAt(at, client);
    await screen.findByText("Підтвердьте рахунки з колонок");
    expect(nextClosed()).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Підтвердити рахунки" }));
    await waitFor(() =>
      expect(decisions(calls)).toContainEqual({ kind: "file-accounts-confirm", fileId: F1 }),
    );
    // The count line is on screen before the answer (a row waiting for the confirmation counts as «Створити рахунок»),
    // so the step is confirmed when the banner of the confirmation is gone.
    await waitFor(() => expect(screen.queryByText("Підтвердьте рахунки з колонок")).toBeNull());
    await screen.findByText(/^Буде створено рахунків: 1( · без залишку: \d+)?$/);
    expect(nextClosed()).toBe(false);
  });

  it("IMP-08@main-flows FR 5: «Назад» goes back to the files", async () => {
    const { client } = api(SIX.slice(0, 1));
    renderAt(at, client);
    await screen.findByText(/^Буде створено рахунків: 1( · без залишку: \d+)?$/);
    fireEvent.click(screen.getByRole("button", { name: "Назад" }));
    await waitFor(() => expect(window.location.hash).toBe(`#${importPath(BATCH)}`));
  });

  it("IMP-08@main-flows FR 5: «Далі» goes to the check", async () => {
    const { client } = api(SIX.slice(0, 1));
    renderAt(at, client);
    await screen.findByText(/^Буде створено рахунків: 1( · без залишку: \d+)?$/);
    fireEvent.click(screen.getByRole("button", { name: "Далі: перевірка" }));
    await waitFor(() => expect(window.location.hash).toBe(`#${importPath(BATCH, "review")}`));
  });

  it("IMP-08@main-flows FR 6: another space's or unknown batch is «не знайдено»; a failed read shows the retry and the code", async () => {
    const a = api([], { [`GET /v1/import/batches/${BATCH}`]: () => problem(404, "NOT_FOUND") });
    renderAt(at, a.client);
    await screen.findByText(/не знайдено|Не знайдено/i);
    cleanup();
    const b = api([], { [`GET /v1/import/batches/${BATCH}/accounts`]: () => problem(403, "FORBIDDEN") });
    renderAt(at, b.client);
    await screen.findByText("Не вдалося завантажити рахунки з файлів.");
    expect(screen.getByRole("button", { name: /Спробувати/ })).toBeTruthy();
  });
});

describe("IMP-08@main-flows AC 17 — the step «Рахунки» from the keyboard", () => {
  it("IMP-08@main-flows AC 17: Tab moves from a row's decision field to the next row's, the answer is chosen in the field and saved, «+ додати ще валюту» is a checkbox reached by Tab and set with Space, and nothing is out of the Tab order", async () => {
    const user = userEvent.setup();
    const rows = [
      row("a0", "Моно чорна", 1420),
      row("a1", "Готівка", 610),
      row(null, "Revolut", 20, {
        source: "statement",
        currency: "EUR",
        currencies: ["EUR", "GBP"],
        decision: "existing",
        accountId: ACC1,
      }),
    ];
    const { client, calls } = api(rows, {}, [
      { ...account(ACC1, "Revolut", "4417"), currencies: [{ currency: "EUR" }] },
    ]);
    renderAt(at, client);
    await screen.findByRole("heading", { name: "Рахунки з ваших файлів" });
    const main = document.querySelector("main") ?? document.body;
    for (const el of main.querySelectorAll<HTMLElement>("button, a[href], input, select")) {
      expect(el.getAttribute("tabindex") ?? "0").not.toMatch(/^[1-9]/);
    }
    const field = (name: string) =>
      body().getByRole("combobox", {
        name: new RegExp(`Що зробити з рахунком ${name}`),
      }) as HTMLSelectElement;
    // Tab moves on from the field of the first row to the field of the second one.
    const [first, second] = [field("Моно чорна"), field("Готівка")];
    first.focus();
    expect(document.activeElement).toBe(first);
    for (let i = 0; i < 6 && document.activeElement !== second; i += 1) await user.tab();
    expect(document.activeElement).toBe(second);
    // The field takes the answer from the keyboard (the focus is on it) and the decision is saved.
    await user.selectOptions(second, "skip");
    expect(second.value).toBe("skip");
    expect(document.activeElement).toBe(second);
    await waitFor(() =>
      expect(decisions(calls)).toContainEqual(expect.objectContaining({ account: "a1", action: "skip" })),
    );
    // «+ додати ще валюту GBP» is the next stop after the row's fields and Space sets it.
    const box = await screen.findByRole("checkbox", { name: "+ додати ще валюту GBP" });
    const stops: Element[] = [];
    second.focus();
    for (let i = 0; i < 12 && document.activeElement !== box; i += 1) {
      await user.tab();
      stops.push(document.activeElement!);
    }
    expect(document.activeElement).toBe(box);
    await user.keyboard(" ");
    await screen.findByRole("checkbox", { name: "+ додати ще валюту GBP", checked: true });
    await waitFor(() =>
      expect(decisions(calls)).toContainEqual(
        expect.objectContaining({ action: "existing", addCurrencies: ["GBP"] }),
      ),
    );
    // The focus ring is the global :focus-visible one: the step's own styles do not turn it off.
    expect(readFileSync(join(dirname(fileURLToPath(import.meta.url)), "import.css"), "utf8")).not.toMatch(
      /outline:\s*(none|0)/,
    );
    // The last stop is «Далі: перевірка», a button.
    for (
      let i = 0;
      i < 12 && document.activeElement !== screen.getByRole("button", { name: "Далі: перевірка" });
      i += 1
    )
      await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Далі: перевірка" }));
  });
});

describe("IMP-08@main-flows FR 21: one row of several files of one account", () => {
  const joined = (over: Record<string, unknown> = {}) => ({
    ...row(null, "··4417", 5, { source: "statement", currency: "EUR", ...over }),
    parts: [
      { fileId: F1, key: null },
      { fileId: F2, key: null },
    ],
    joined: { status: "proven", reasons: [], gaps: [] },
  });

  it("IMP-08@main-flows AC51: «Створити рахунок» makes one account — the first file creates it with the balance, the other goes into that file", async () => {
    const suggestedBalance = { amount: "90.00", currency: "EUR", source: "statement", date: "2026-03-31" };
    const { client, calls } = api([joined({ suggestedBalance })]);
    renderAt(at, client);
    await screen.findByText(/^Буде створено рахунків: 1( · без залишку: \d+)?$/);
    await waitFor(() =>
      expect(decisions(calls)).toEqual([
        {
          kind: "file-account",
          fileId: F1,
          account: "own",
          action: "create",
          name: "··4417",
          currency: "EUR",
          balances: [{ currency: "EUR", amount: "90.00" }],
        },
        { kind: "file-account", fileId: F2, account: "own", action: "merge", intoFile: F1 },
      ]),
    );
  });

  it("IMP-08@main-flows FR 21: «Це мій наявний» is said for each file of the row", async () => {
    const { client, calls } = api([joined()], {}, [account(ACC1, "Моно чорна", "4417")]);
    renderAt(at, client);
    await screen.findByRole("heading", { name: "Рахунки з ваших файлів" });
    await waitFor(() =>
      expect(decisions(calls)).toEqual(
        [F1, F2].map((fileId) => ({
          kind: "file-account",
          fileId,
          account: "own",
          action: "existing",
          accountId: ACC1,
        })),
      ),
    );
  });
});

describe("IMP-08@main-flows G14: an account currency that was not recognised and a refused decision", () => {
  const several = (key: string | null, name: string, currencies: string[], over = {}) =>
    row(key, name, null, { source: "statement", currency: null, currencies, ...over });
  const TWO = [
    several(null, "Мандрівна", ["EUR", "UAH", "USD"]),
    { ...several(null, "Запасна", ["EUR", "USD"]), parts: [{ fileId: F2, key: null }] },
    row("a1", "Готівка", 3),
  ];
  const posts = (calls: Call[]) =>
    calls
      .filter((c) => c.method === "POST" && c.path.endsWith("/decisions"))
      .map((c) => (c.body as { decisions: Record<string, unknown>[] }).decisions);
  const action = (name: string) =>
    body().getByRole("combobox", { name: new RegExp(`Що зробити з рахунком ${name}`) });
  const rowOf = (name: string) => within(body().getByText(name).closest("tr")!);
  const WHY = /Валюту цього рахунку не розпізнано/;
  /** The server's own refusal of a «create» without a currency (422, all or none). */
  const refusal = (index: number, issue: string): Reply => ({
    status: 422,
    headers: { "content-type": "application/problem+json" },
    body: {
      type: "urn:willowsum:problem:import-decision-invalid",
      title: "Server text",
      status: 422,
      code: "IMPORT_DECISION_INVALID",
      errors: [{ in: "body", path: `decisions[${index}]`, issue }],
    },
  });
  /** The real server refuses a «create» whose currency neither the request nor the file names. */
  const strict: Handlers = {
    [`POST /v1/import/batches/${BATCH}/decisions`]: (c) => {
      const list = (c.body as { decisions: { action: string; currency?: string }[] }).decisions;
      const i = list.findIndex((d) => d.action === "create" && !d.currency);
      return i < 0 ? { status: 200, body: { version: 4 } } : refusal(i, "ACCOUNT_CURRENCY_REQUIRED");
    },
  };

  it("IMP-08@main-flows FR 7, FR 8: a «Створити» row whose account currency was not recognised says so, is not sent and does not block the others", async () => {
    const { client, calls } = api(TWO, strict, [account(ACC1, "Основна", "1111")]);
    renderAt(at, client);
    await waitFor(() => expect(posts(calls)).toHaveLength(1));
    expect(posts(calls)[0]!.map((d) => d.account)).toEqual(["a1"]);
    for (const name of ["Мандрівна", "Запасна"]) {
      expect(rowOf(name).getByText(WHY).textContent).toBe(
        "Валюту цього рахунку не розпізнано, тому створити його поки не можна. Виберіть наявний рахунок або пропустіть.",
      );
      expect(rowOf(name).queryByRole("textbox")).toBeNull();
    }
    expect(body().queryByRole("combobox", { name: /Валюта рахунку/ })).toBeNull();
    expect(screen.getByText("Буде створено рахунків: 1 · без залишку: 1")).toBeTruthy();
    expect(nextClosed()).toBe(true);
    expect(screen.queryByRole("alert")).toBeNull();

    fireEvent.change(action("Мандрівна"), { target: { value: "existing" } });
    fireEvent.change(rowOf("Мандрівна").getAllByRole("combobox")[1]!, { target: { value: ACC1 } });
    await waitFor(() =>
      expect(decisions(calls)).toContainEqual(
        expect.objectContaining({ account: "own", action: "existing", accountId: ACC1 }),
      ),
    );
    expect(rowOf("Мандрівна").queryByText(WHY)).toBeNull();
    expect(nextClosed()).toBe(true);
    fireEvent.change(action("Запасна"), { target: { value: "skip" } });
    await waitFor(() => expect(nextClosed()).toBe(false));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("IMP-08@main-flows FR 7: one listed currency and none named for the account — the same, and such a row is no target of «Додати до іншого…»", async () => {
    const rows = [several("a0", "Мандрівна", ["EUR"]), row("a1", "Готівка", 3)];
    const { client, calls } = api(rows, strict);
    renderAt(at, client);
    await screen.findByRole("heading", { name: "Рахунки з ваших файлів" });
    expect(rowOf("Мандрівна").getByText(WHY)).toBeTruthy();
    expect(nextClosed()).toBe(true);
    await waitFor(() => expect(posts(calls)).toHaveLength(1));
    expect(posts(calls)[0]!.map((d) => d.account)).toEqual(["a1"]);
    const merge = within(action("Готівка")).getByRole("option", { name: "Додати до іншого…" });
    expect((merge as HTMLOptionElement).disabled).toBe(true);
  });

  const THREE = [row("a0", "Перша", 9), row("a1", "Друга", 8), row("a2", "Третя", 7)];
  const refuses = (bad: Record<string, string>): Handlers => ({
    [`POST /v1/import/batches/${BATCH}/decisions`]: (c) => {
      const list = (c.body as { decisions: { account: string; action: string }[] }).decisions;
      const i = list.findIndex((d) => d.action === "create" && d.account in bad);
      return i < 0 ? { status: 200, body: { version: 4 } } : refusal(i, bad[list[i]!.account]!);
    },
  });

  it("IMP-08@main-flows FR 8, AC43: a refused decision names the account and the reason, the others are saved, and a new choice clears it", async () => {
    const { client, calls } = api(THREE, refuses({ a1: "ACCOUNT_NAME_REQUIRED" }));
    renderAt(at, client);
    const alert = await screen.findByRole("alert");
    await waitFor(() => expect(posts(calls)).toHaveLength(2));
    expect(posts(calls)[1]!.map((d) => d.account)).toEqual(["a0", "a2"]);
    expect(alert.textContent).toContain("Друга: немає назви для нового рахунку");
    expect(alert.textContent).toContain("Решту рішень збережено");
    expect(alert.textContent).not.toMatch(/ACCOUNT_|IMPORT_|Server text/);
    const second = body().getByText("Друга").closest("tr")!;
    expect(within(second).getByText("Не збережено: немає назви для нового рахунку")).toBeTruthy();
    // «Далі» resends only the refused one and stays.
    fireEvent.click(screen.getByRole("button", { name: "Далі: перевірка" }));
    await waitFor(() => expect(posts(calls)).toHaveLength(3));
    expect(posts(calls)[2]!.map((d) => d.account)).toEqual(["a1"]);
    expect(window.location.hash).toBe(at);
    fireEvent.change(body().getByRole("combobox", { name: /Що зробити з рахунком Друга/ }), {
      target: { value: "skip" },
    });
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(body().queryByText(/немає назви для нового рахунку/)).toBeNull();
  });

  it.each([
    ["ACCOUNT_CURRENCY_REQUIRED", "валюту рахунку не розпізнано — виберіть наявний рахунок або пропустіть"],
    ["UNKNOWN_ACCOUNT", "вибраного рахунку вже немає серед ваших — виберіть інший"],
    ["ACCOUNT_IBAN_MISMATCH", "IBAN у файлі інший, ніж у вибраного рахунку"],
    ["ADD_CURRENCY_INVALID", "вибрану валюту не можна додати до цього рахунку"],
    ["ACCOUNT_BALANCE_INVALID", "залишок на сьогодні записано неправильно — перевірте суму"],
    ["NOT_IN_CHECKS", "це рішення не підходить до файлу — виберіть інше"],
  ])("IMP-08@main-flows FR 8, AC43: the refusal %s is said in plain words", async (issue, words) => {
    const { client } = api(THREE, refuses({ a0: issue }));
    renderAt(at, client);
    expect((await screen.findByRole("alert")).textContent).toContain(`Перша: ${words}`);
  });

  it("IMP-08@main-flows FR 8: at most 20 refused rows are tried one by one, the rest stay unsaved with the general message", async () => {
    const many = Array.from({ length: 25 }, (_, i) => row(`v${i}`, `Рахунок ${i}`, 100 - i));
    const bad = Object.fromEntries(many.map((_, i) => [`v${i}`, "ACCOUNT_NAME_REQUIRED"]));
    const { client, calls } = api(many, refuses(bad));
    renderAt(at, client);
    await screen.findByText("Помилка: не вдалося зберегти рішення. Спробуйте ще раз.");
    expect(posts(calls)).toHaveLength(21);
  });

  it.each([
    [() => problem(409, "BATCH_STATE_CONFLICT"), "Файл ще читається. Спробуйте ще раз за мить"],
    [() => problem(500, "INTERNAL_ERROR"), "не вдалося зберегти рішення"],
  ])("IMP-08@main-flows FR 8: another failure says what to do, not a code", async (reply, title) => {
    const { client } = api(THREE, { [`POST /v1/import/batches/${BATCH}/decisions`]: reply });
    renderAt(at, client);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain(title);
    expect(alert.textContent).not.toMatch(/BATCH_|INTERNAL/);
  });

  it("IMP-08@main-flows FR 8: a new choice lost to the network is not explained by the old refusal", async () => {
    let down = false;
    const h = refuses({ a1: "ACCOUNT_NAME_REQUIRED" });
    const key = `POST /v1/import/batches/${BATCH}/decisions`;
    const { client } = api(THREE, { [key]: (c) => (down ? problem(500, "INTERNAL_ERROR") : h[key]!(c)) });
    renderAt(at, client);
    await screen.findByText(/Решту рішень збережено/);
    down = true;
    fireEvent.change(action("Друга"), { target: { value: "skip" } });
    await screen.findByText(/не вдалося зберегти рішення/);
    expect(body().queryByText(/немає назви для нового рахунку/)).toBeNull();
  });

  it("IMP-08@main-flows FR 8: with a row that cannot be created yet, «the other decisions are saved» is not claimed", async () => {
    const { client } = api([...TWO, row("a2", "Третя", 2)], refuses({ a2: "ACCOUNT_NAME_REQUIRED" }));
    renderAt(at, client);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Третя");
    expect(alert.textContent).not.toContain("Решту рішень збережено");
  });

  it("IMP-08@main-flows FR 8: a refused «Додати до іншого…» is named though its row is folded into the target", async () => {
    const key = `POST /v1/import/batches/${BATCH}/decisions`;
    const { client } = api(THREE, {
      [key]: (c) => {
        const list = (c.body as { decisions: { action: string }[] }).decisions;
        const i = list.findIndex((d) => d.action === "merge");
        return i < 0 ? { status: 200, body: { version: 4 } } : refusal(i, "NOT_IN_CHECKS");
      },
    });
    renderAt(at, client);
    await screen.findByRole("heading", { name: "Рахунки з ваших файлів" });
    fireEvent.change(action("Перша"), { target: { value: "merge" } });
    fireEvent.change(rowOf("Перша").getAllByRole("combobox")[1]!, { target: { value: `${F1}|a1` } });
    expect((await screen.findByRole("alert")).textContent).toContain(
      "Перша: це рішення не підходить до файлу",
    );
  });

  it("IMP-08@main-flows FR 6: a row of several files is not offered a target that is not in all of them", async () => {
    const both = {
      ...row("a0", "Перша", 9, { decision: "existing", accountId: ACC1 }),
      parts: [
        { fileId: F1, key: "a0" },
        { fileId: F2, key: "a0" },
      ],
    };
    const { client } = api([both, row("a1", "Друга", 8)], {}, [account(ACC1, "Основна", "1111")]);
    renderAt(at, client);
    await screen.findByRole("heading", { name: "Рахунки з ваших файлів" });
    const merge = within(action("Перша")).getByRole("option", { name: "Додати до іншого…" });
    expect((merge as HTMLOptionElement).disabled).toBe(true);
  });

  it("IMP-08@main-flows FR 8: while another choice is being completed, the old refusal is not its reason", async () => {
    const { client } = api(THREE, refuses({ a1: "ACCOUNT_NAME_REQUIRED" }), [
      account(ACC1, "Основна", "1111"),
    ]);
    renderAt(at, client);
    await screen.findByRole("alert");
    fireEvent.change(action("Друга"), { target: { value: "existing" } });
    expect(body().queryByText(/немає назви для нового рахунку/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(nextClosed()).toBe(true);
  });
});
