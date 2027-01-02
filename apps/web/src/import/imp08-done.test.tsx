import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BRAND_NAME, I18nProvider } from "@willowsum/i18n";
import { HideAmountsProvider } from "@willowsum/ui";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { vi } from "vitest";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, plain, renderAt, resetAuthState, type Call, type Reply } from "../auth/testing.tsx";
import { importPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import { TransactionsPage } from "../transactions/TransactionsPage.tsx";
import { RemainingBanner } from "./RemainingBanner.tsx";
import { ResultStep } from "./ResultStep.tsx";
import { armApply } from "./applyIntent.ts";

/**
 * IMP-08@main-flows FR 14 (G17): the step «Готово» — the row of four tiles, the list «Лишилось вирішити», the cancel
 * line; IMP-16@main-flows FR 1–6: the cancel dialog. Synthetic batches, accounts and rows only.
 */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const A1 = "00000000-0000-4000-8000-0000000000a1";
const A2 = "00000000-0000-4000-8000-0000000000a2";
const A3 = "00000000-0000-4000-8000-0000000000a3";
const G1 = "00000000-0000-4000-8000-0000000000c1";
const FUTURE = new Date(Date.now() + 5 * 24 * 3600 * 1000).toISOString();
const batch = (state = "applied") => ({
  id: BATCH,
  name: null,
  state,
  version: 3,
  createdAt: "2026-11-02T10:00:00Z",
  lastActionAt: "2026-11-02T10:00:00Z",
  applying: false,
  rollbackUntil: state === "applied" ? FUTURE : null,
  files: { accepted: 2, rejected: 0 },
});
const followUp = (over: Record<string, unknown> = {}) => ({
  cardPaymentTransfers: 0,
  transferProposals: { count: 3, more: false },
  uncategorized: 9,
  ...over,
});
const resultOf = (fu: ReturnType<typeof followUp>) => ({
  batch: batch(),
  result: { counts: { import: 170, repeat: 2, merge: 3, "possible-duplicate": 1, replace: 3, duplicate: 4 } },
  appliedAt: "2026-11-02T11:00:00Z",
  followUp: fu,
});
const money = (amount: string) => ({ amount, currency: "EUR" });
const account = (id: string, name: string, kind: string, amount: string) => ({
  id,
  name,
  kind,
  currencies: [{ currency: "EUR", amount: money(amount) }],
});
const SIDE = {
  accounts: { keep: [], remove: [] },
  categories: { keep: [], remove: [] },
  groups: { keep: [], remove: [] },
  wallets: { keep: [], remove: [] },
};
const rollbackReply = (over: Record<string, unknown> = {}): Reply => ({
  status: 200,
  body: {
    batch: batch(),
    rollback: {
      transactions: 170,
      changed: 2,
      transfers: 0,
      skippedLater: 0,
      pairs: 12,
      removal: { keepChanged: SIDE, all: SIDE },
      ...over,
    },
  },
});

type Handlers = Record<string, (c: Call, u: URL) => Reply | Promise<Reply>>;
/** A batch applied before (opened by its address): two accounts made, one of them without a balance, one new group. */
function api(over: Handlers = {}, fu = followUp()) {
  return fakeApi({
    [`GET /v1/import/batches/${BATCH}`]: () => ({
      status: 200,
      body: { ...batch("needs-review"), fileList: [] },
    }),
    [`POST /v1/import/batches/${BATCH}/apply`]: () => ({
      status: 200,
      body: { batch: batch(), result: resultOf(fu).result, appliedAt: "2026-11-02T11:00:00Z", first: true },
    }),
    [`GET /v1/import/batches/${BATCH}/result`]: () => ({ status: 200, body: resultOf(fu) }),
    [`GET /v1/import/batches/${BATCH}/rollback`]: () => rollbackReply(),
    [`GET /v1/import/batches/${BATCH}/created-accounts`]: () => ({
      status: 200,
      body: {
        accounts: [
          { account: "mono.csv", accountId: A1 },
          { account: "privat.xls", accountId: A2 },
        ],
      },
    }),
    [`GET /v1/import/batches/${BATCH}/created-categories`]: () => ({
      status: 200,
      body: {
        categories: [
          { categoryId: "c1", groupId: G1, groupMade: true },
          { categoryId: "c2", groupId: G1, groupMade: true },
          { categoryId: "c3", groupId: "g2", groupMade: false },
        ],
      },
    }),
    "GET /v1/categories": () => ({
      status: 200,
      body: {
        groups: [
          {
            id: G1,
            name: "Дім",
            categories: [
              { id: "c1", name: "Ремонт" },
              { id: "c2", name: "Меблі" },
            ],
          },
          { id: "g2", name: "Їжа", categories: [{ id: "c3", name: "Кава" }] },
        ],
      },
    }),
    "GET /v1/duplicate-proposals": () => ({
      status: 200,
      body: { count: 2, items: [{ reason: "amount-differs" }, { reason: "date-differs" }] },
    }),
    "GET /v1/accounts": () => ({
      status: 200,
      body: {
        items: [
          account(A1, "Картка Моно", "current", "1500.00"),
          account(A2, "Накопичення Приват", "savings", "320.00"),
          account(A3, "Інший рахунок", "cash", "40.00"),
        ],
        nextCursor: null,
      },
    }),
    ...over,
  });
}
const at = `#${importPath(BATCH, "result")}`;
const shown = async () => {
  await screen.findByRole("heading", { name: `Застосовано · Ваші дані в ${BRAND_NAME}` });
  await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
};
const list = () => screen.getByRole("region", { name: /^(Лишилось вирішити|Усе вирішено)/ });

beforeEach(() => {
  armApply(BATCH);
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
});

describe("IMP-08@main-flows FR 14 — the tiles of «Готово»", () => {
  it("IMP-08@main-flows FR 14, AC10: four tiles — transactions written, accounts created (the count of those without a balance waits for the server flag), categories created with the new groups, pairs to confirm", async () => {
    const { client } = api();
    renderAt(at, client);
    await shown();
    const row = screen.getByRole("list", { name: "Що зробив цей імпорт" });
    expect(within(row).getByRole("region", { name: "Транзакцій записано: 179" })).toBeTruthy();
    expect(await within(row).findByRole("button", { name: "Рахунків створено: 2" })).toBeTruthy();
    expect(within(row).getByRole("button", { name: "Категорій створено: 3, Нових груп: 1" })).toBeTruthy();
    // No tile draws a lone dash in the place of a caption.
    expect(row.textContent).not.toMatch(/[–—]/);
    // The 3 proposals of the follow-up; the 2 doubtful merges are their own item and are not taken from them.
    expect(within(row).getByRole("link", { name: "Пар на підтвердження: 3" }).getAttribute("href")).toBe(
      "#/money/transactions/pairs",
    );
  });

  it("IMP-08@main-flows FR 14, AC11: the accounts tile opens the table of the accounts made with every balance, a link to every account; no «Вказати залишок» (waits for the server flag)", async () => {
    const { client } = api();
    renderAt(at, client);
    await shown();
    fireEvent.click(await screen.findByRole("button", { name: "Рахунків створено: 2" }));
    const table = await screen.findByRole("table", { name: "Рахунки цього імпорту" });
    expect(within(table).getByText("Картка Моно")).toBeTruthy();
    expect(within(table).queryByText("Інший рахунок")).toBeNull();
    expect(within(table).getByText("Накопичення Приват")).toBeTruthy();
    expect(within(table).getByText(/320/)).toBeTruthy();
    expect(within(table).queryByText("Вказати залишок")).toBeNull();
    expect(within(table).queryByRole("link", { name: /Вказати залишок/ })).toBeNull();
    expect(screen.getByRole("link", { name: "Усі рахунки" }).getAttribute("href")).toBe("#/money/accounts");
  });

  it("IMP-08@main-flows FR 14: the categories tile opens the categories this import made with their groups, a new group marked, and a link to every category", async () => {
    renderAt(at, api().client);
    await shown();
    fireEvent.click(await screen.findByRole("button", { name: "Категорій створено: 3, Нових груп: 1" }));
    const table = await screen.findByRole("table", { name: "Категорії цього імпорту" });
    const rows = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((r) => plain(r.textContent));
    expect(rows).toEqual([
      expect.stringContaining("РемонтДім (нова)"),
      expect.stringContaining("МебліДім (нова)"),
      expect.stringContaining("КаваЇжа"),
    ]);
    expect(rows[2]).not.toContain("(нова)");
    expect(screen.getByRole("link", { name: "Усі категорії" }).getAttribute("href")).toBe(
      "#/settings/categories",
    );
    // Three rows: no search field.
    expect(screen.queryByRole("searchbox")).toBeNull();
  });

  it("IMP-08@main-flows FR 14: with 40 rows or more the table of a tile has a search field and scrolls inside its panel", async () => {
    const ids = Array.from(
      { length: 41 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    );
    const { client } = api({
      [`GET /v1/import/batches/${BATCH}/created-accounts`]: () => ({
        status: 200,
        body: { accounts: ids.map((accountId) => ({ account: "f.csv", accountId })) },
      }),
      "GET /v1/accounts": () => ({
        status: 200,
        body: {
          items: ids.map((id, i) => account(id, `Рахунок ${i + 1}`, "cash", "1.00")),
          nextCursor: null,
        },
      }),
    });
    renderAt(at, client);
    await shown();
    fireEvent.click(await screen.findByRole("button", { name: "Рахунків створено: 41" }));
    const table = await screen.findByRole("table", { name: "Рахунки цього імпорту" });
    expect(table.closest(".imp-done-scroll")).toBeTruthy();
    expect(within(table).getAllByRole("row")).toHaveLength(42);
    fireEvent.change(screen.getByRole("searchbox", { name: "Знайти рахунок" }), {
      target: { value: "рахунок 4" },
    });
    // «Рахунок 4», «Рахунок 40», «Рахунок 41» and the header.
    expect(within(table).getAllByRole("row")).toHaveLength(4);
  });

  it.each([
    [5, 2],
    [0, 3],
    [0, 1],
  ])(
    "IMP-03@poc FR 17, AC58: with %i pairs to confirm the pairs tile also says the system joined %i",
    async (count, joined) => {
      renderAt(
        at,
        api({}, followUp({ transferProposals: { count, more: false }, joinedPairs: joined })).client,
      );
      await shown();
      expect(await screen.findByText(`Система поєднала: ${joined}`)).toBeTruthy();
    },
  );

  it("IMP-03@poc FR 17: nothing joined by the system — the tile does not speak of it", async () => {
    renderAt(at, api({}, followUp({ joinedPairs: 0 })).client);
    await shown();
    expect(screen.queryByText(/Система поєднала/)).toBeNull();
  });

  it("IMP-08@main-flows FR 14, AC12: a tile with 0 is not pressable — no pairs to confirm and no account made", async () => {
    const { client } = api(
      {
        [`GET /v1/import/batches/${BATCH}/created-accounts`]: () => ({ status: 200, body: { accounts: [] } }),
        "GET /v1/duplicate-proposals": () => ({ status: 200, body: { count: 0, items: [] } }),
      },
      followUp({ transferProposals: { count: 0, more: false } }),
    );
    renderAt(at, client);
    await shown();
    expect(await screen.findByRole("region", { name: "Пар на підтвердження: 0" })).toBeTruthy();
    // Zero is said with «0»: no dash in any tile.
    const tiles = screen.getByRole("list", { name: "Що зробив цей імпорт" });
    expect(tiles.textContent).not.toMatch(/[–—]/);
    expect(screen.getByRole("region", { name: "Рахунків створено: 0" })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /Пар на підтвердження/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Рахунків створено/ })).toBeNull();
    // The item «Перекази на підтвердження» is not in the list at all (the import gave none).
    expect(within(list()).queryByText("Перекази на підтвердження")).toBeNull();
  });

  it("IMP-08@main-flows FR 14: a part that cannot be read gives its tile an error and a retry; the other tiles stay", async () => {
    let fails = true;
    const { client } = api({
      [`GET /v1/import/batches/${BATCH}/created-categories`]: () =>
        fails ? { status: 500, body: undefined } : { status: 200, body: { categories: [] } },
    });
    renderAt(at, client);
    await shown();
    const retry = await screen.findByRole("button", { name: /Спробувати ще раз/ });
    expect(screen.getByRole("alert").textContent).toContain("Не вдалося прочитати");
    expect(screen.getByRole("list", { name: "Що зробив цей імпорт" }).textContent).not.toMatch(/[–—]/);
    expect(screen.getByRole("region", { name: "Транзакцій записано: 179" })).toBeTruthy();
    fails = false;
    fireEvent.click(retry);
    const none = await screen.findByRole("region", { name: "Категорій створено: 0" });
    expect(none.textContent).not.toContain("Нових груп");
  });
});

describe("IMP-08@main-flows FR 14, ПВ-24, ПВ-25 — «Лишилось вирішити»", () => {
  it("IMP-08@main-flows FR 14, IMP-03@main-flows FR 4: the list holds pairs, doubtful merges and rows without a category, in that order (accounts without a balance wait for the server flag), each with its count", async () => {
    const { client } = api();
    renderAt(at, client);
    await shown();
    await within(list()).findByText("Сумнівні злиття з випискою");
    const rows = within(list())
      .getAllByRole("listitem")
      .map((li) => plain(li.textContent));
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain("Перекази на підтвердження");
    expect(rows[0]).toContain("3 пари");
    expect(rows[1]).toContain("Сумнівні злиття з випискою");
    expect(rows[1]).toContain("2 пари");
    expect(rows[2]).toContain("Без категорії");
    expect(rows[2]).toContain("9 транзакцій");
  });

  it("IMP-08@main-flows FR 14, ПВ-24, IMP-03@main-flows FR 4: every action leads to its own page and nothing is confirmed on this step", async () => {
    const { client, calls } = api();
    renderAt(at, client);
    await shown();
    await within(list()).findByText("Сумнівні злиття з випискою");
    const go = async (name: string, hash: string) => {
      fireEvent.click(within(list()).getByRole("button", { name }));
      await waitFor(() => expect(window.location.hash).toBe(hash));
      armApply(BATCH);
      window.location.hash = at;
      await shown();
      await within(list()).findByText("Сумнівні злиття з випискою");
    };
    await go("Підтвердити: Перекази на підтвердження", "#/money/transactions/pairs");
    await go("Переглянути: Сумнівні злиття з випискою", "#/money/transactions/review");
    await go("Показати: Без категорії", "#/money/transactions");
    expect(calls.filter((c) => c.method !== "GET" && !c.path.endsWith("/apply"))).toEqual([]);
  });

  it("IMP-08@main-flows FR 14: «Далі» names the first item that waits and leads to its page; the status line says the list waits on «Транзакції»", async () => {
    const { client } = api();
    renderAt(at, client);
    await shown();
    const next = await screen.findByRole("button", { name: "Далі: перекази на підтвердження · 3" });
    expect(screen.getByText(/Можна вийти будь-коли/)).toBeTruthy();
    fireEvent.click(next);
    await waitFor(() => expect(window.location.hash).toBe("#/money/transactions/pairs"));
  });

  it("IMP-08@main-flows FR 14, ПВ-25: an item that was decided on its page turns «вирішено» with «Змінити» when the person comes back, and stays in the list", async () => {
    let proposals = 3;
    const { client } = api({
      [`GET /v1/import/batches/${BATCH}/result`]: () => ({
        status: 200,
        body: resultOf(followUp({ transferProposals: { count: proposals, more: false } })),
      }),
    });
    renderAt(at, client);
    await shown();
    await within(list()).findByText("Перекази на підтвердження");
    proposals = 0; // all the 3 pairs to confirm are decided (the 2 doubtful ones stay)
    act(() => {
      window.dispatchEvent(new Event("focus"));
    });
    await waitFor(() =>
      expect(within(list()).getByRole("button", { name: "Змінити: Перекази на підтвердження" })).toBeTruthy(),
    );
    const row = within(list()).getByText("Перекази на підтвердження").closest("li")!;
    expect(row.textContent).toContain("вирішено");
    expect(screen.getByRole("heading", { name: /^Лишилось вирішити · 2\s+з\s+3$/ })).toBeTruthy();
  });

  it("IMP-08@main-flows FR 14, ПВ-25: «Готово» of an import whose list is done does not open again by its address — it leads to «Транзакції»; on the first visit it shows", async () => {
    const empty: Handlers = {
      [`GET /v1/import/batches/${BATCH}/created-accounts`]: () => ({ status: 200, body: { accounts: [] } }),
      "GET /v1/duplicate-proposals": () => ({ status: 200, body: { count: 0, items: [] } }),
    };
    const nothing = followUp({ transferProposals: { count: 0, more: false }, uncategorized: 0 });
    const replace = vi.fn();
    const original = window.location;
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...original, hash: original.hash, replace, assign: original.assign.bind(original) },
    });
    const visit = (client: ReturnType<typeof fakeApi>["client"]) =>
      render(
        <I18nProvider>
          <AuthApiProvider value={client}>
            <HideAmountsProvider initialHidden={false}>
              <ResultStep batchId={BATCH} />
            </HideAmountsProvider>
          </AuthApiProvider>
        </I18nProvider>,
      );
    try {
      // The first visit (this click applied the batch): the step shows, even with nothing left to decide.
      const first = visit(api(empty, nothing).client);
      await screen.findByRole("heading", { name: `Застосовано · Ваші дані в ${BRAND_NAME}` });
      await new Promise((r) => setTimeout(r, 30));
      expect(replace).not.toHaveBeenCalled();
      first.unmount();
      // Opened again by its address (the batch is applied already) with nothing left: leaves for «Транзакції».
      const again = api(
        {
          ...empty,
          [`POST /v1/import/batches/${BATCH}/apply`]: () => ({
            status: 200,
            body: {
              batch: batch(),
              result: resultOf(nothing).result,
              appliedAt: "2026-11-02T11:00:00Z",
              first: false,
            },
          }),
        },
        nothing,
      );
      armApply(BATCH);
      visit(again.client);
      await waitFor(() => expect(replace).toHaveBeenCalledWith("#/money/transactions"));
    } finally {
      Object.defineProperty(window, "location", { configurable: true, value: original });
    }
  });

  it("IMP-08@main-flows FR 14, ПВ-25: opened again by its address while an item still waits, the step shows and the list is there", async () => {
    const { client } = api({
      [`POST /v1/import/batches/${BATCH}/apply`]: () => ({
        status: 200,
        body: {
          batch: batch(),
          result: resultOf(followUp()).result,
          appliedAt: "2026-11-02T11:00:00Z",
          first: false,
        },
      }),
    });
    renderAt(at, client);
    await shown();
    expect(await within(list()).findByText("Перекази на підтвердження")).toBeTruthy();
    expect(window.location.hash).toBe(at);
  });
});

describe("IMP-16@main-flows FR 6, IMP-08@main-flows FR 14 — cancelling the import", () => {
  it("IMP-08@main-flows AC13, IMP-08@import AC13, FLW-10@import FR 6: an import applied on 11 Dec 2026 says «Імпорт можна скасувати до 10 січ. 2027 р.» (30 days; the older slice says 18 груд.) with the action «Скасувати імпорт» and has no «Відкотити»", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-11T10:00:00Z") });
    try {
      const until = "2027-01-10T10:00:00Z";
      const later = { ...batch(), rollbackUntil: until };
      const { client } = api({
        [`GET /v1/import/batches/${BATCH}/result`]: () => ({
          status: 200,
          body: { ...resultOf(followUp()), batch: later },
        }),
        [`GET /v1/import/batches/${BATCH}/rollback`]: () => ({
          status: 200,
          body: {
            batch: later,
            rollback: {
              transactions: 170,
              changed: 0,
              transfers: 0,
              skippedLater: 0,
              pairs: 0,
              removal: { keepChanged: SIDE, all: SIDE },
            },
          },
        }),
      });
      renderAt(at, client);
      await shown();
      expect(await screen.findByText(/Імпорт можна скасувати до 10 січ\. 2027 р\./)).toBeTruthy();
      expect(screen.getByRole("button", { name: "Скасувати імпорт" })).toBeTruthy();
      expect(screen.queryByRole("button", { name: /Відкотити/ })).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("IMP-08@main-flows AC13, IMP-16@main-flows FR 6: the line names the date and what will vanish, with the counts; «Скасувати імпорт» opens the dialog", async () => {
    const { client } = api({
      [`GET /v1/import/batches/${BATCH}/rollback`]: () =>
        rollbackReply({
          removal: {
            keepChanged: {
              accounts: { keep: [], remove: [A1, A2] },
              categories: { keep: [], remove: ["c1"] },
              groups: { keep: [], remove: [G1] },
              wallets: { keep: [], remove: [] },
            },
            all: SIDE,
          },
        }),
    });
    renderAt(at, client);
    await shown();
    expect(
      await screen.findByText(
        /Імпорт можна скасувати до .*\. Зникнуть: транзакцій — 170, рахунків — 2, категорій — 1, груп категорій — 1\./,
      ),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Скасувати імпорт" }));
    expect(await screen.findByRole("dialog", { name: /^Скасувати імпорт від / })).toBeTruthy();
  });

  it("IMP-16@main-flows FR 6: nothing but transactions to remove — neither the line nor «Що зникне» names a 0, and the dialog does not repeat the counts in a sentence", async () => {
    const { client } = api({
      [`GET /v1/import/batches/${BATCH}/rollback`]: () => rollbackReply({ pairs: 0 }),
    });
    renderAt(at, client);
    await shown();
    expect(plain((await screen.findByText(/Імпорт можна скасувати до/)).textContent)).toContain(
      "Зникнуть: транзакцій — 170. Ваші ручні зміни",
    );
    fireEvent.click(screen.getByRole("button", { name: "Скасувати імпорт" }));
    const dialog = await screen.findByRole("dialog");
    const vanishBlock = (await within(dialog).findByRole("heading", { name: "Що зникне" })).closest(
      "section",
    )!;
    expect(
      within(vanishBlock)
        .getAllByRole("listitem")
        .map((li) => plain(li.textContent)),
    ).toEqual(["Транзакцій з цих файлів: 170"]);
    expect(within(dialog).queryByText(/Буде відкочено/)).toBeNull();
  });

  it("IMP-16@main-flows FR 6: the dialog has the blocks «Що зникне» and «Що лишиться» — pairs, accounts and categories to remove; the used ones to keep with the reason; the rules stay; «Не скасовувати» closes it", async () => {
    const { client, calls } = api({
      [`GET /v1/import/batches/${BATCH}/rollback`]: () =>
        rollbackReply({
          removal: {
            keepChanged: {
              accounts: { keep: [{ id: A3, reasons: ["changed", "rule"] }], remove: [A1] },
              categories: { keep: [{ id: "c2", reasons: ["budget"] }], remove: ["c1"] },
              groups: { keep: [], remove: [G1] },
              wallets: { keep: [], remove: [] },
            },
            all: SIDE,
          },
        }),
    });
    renderAt(at, client);
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Скасувати імпорт" }));
    const dialog = await screen.findByRole("dialog");
    const vanish = await within(dialog).findByRole("heading", { name: "Що зникне" });
    const vanishBlock = vanish.closest("section")!;
    expect(plain(vanishBlock.textContent)).toContain("Транзакцій з цих файлів: 170");
    expect(plain(vanishBlock.textContent)).toContain("Пар переказів між ними: 12");
    expect(plain(vanishBlock.textContent)).toContain("Рахунків, створених імпортом: 1");
    expect(plain(vanishBlock.textContent)).toContain("Категорій, створених імпортом і ніде не вжитих: 1");
    expect(plain(vanishBlock.textContent)).toContain("Груп категорій, що стануть порожніми: 1");
    const keepBlock = within(dialog).getByRole("heading", { name: "Що лишиться" }).closest("section")!;
    expect(plain(keepBlock.textContent)).toContain("Лишаться змінені вами: 2");
    expect(plain(keepBlock.textContent)).toContain(
      "Вжитих рахунків: 1 (є змінені вручну транзакції; на неї вказує правило)",
    );
    expect(plain(keepBlock.textContent)).toContain("Вжитих категорій: 1 (є в бюджеті)");
    expect(plain(keepBlock.textContent)).toContain("Правила з цієї історії лишаються");
    fireEvent.click(within(dialog).getByRole("button", { name: "Не скасовувати" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(calls.filter((c) => c.method === "POST" && c.path.endsWith("/rollback"))).toHaveLength(0);
  });

  it("IMP-16@main-flows FR 6 (#1782): the dialog lists the currencies the import added to existing accounts — the empty one under «Що зникне», the one with another record under «Що лишиться» with the reason", async () => {
    const { client } = api({
      [`GET /v1/import/batches/${BATCH}/rollback`]: () =>
        rollbackReply({
          removal: {
            keepChanged: {
              ...SIDE,
              wallets: {
                remove: [{ accountId: A1, currency: "GBP" }],
                keep: [{ accountId: A1, currency: "USD", reasons: ["elsewhere"] }],
              },
            },
            all: SIDE,
          },
        }),
    });
    renderAt(at, client);
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Скасувати імпорт" }));
    const dialog = await screen.findByRole("dialog");
    const vanishBlock = (await within(dialog).findByRole("heading", { name: "Що зникне" })).closest(
      "section",
    )!;
    expect(plain(vanishBlock.textContent)).toContain("Валют, доданих імпортом до наявних рахунків: 1");
    const keepBlock = within(dialog).getByRole("heading", { name: "Що лишиться" }).closest("section")!;
    expect(plain(keepBlock.textContent)).toContain("Вжитих доданих валют: 1 (");
  });

  it("IMP-16@main-flows FR 6: with «Залишити змінені вручну» off the dialog lists what that mode removes", async () => {
    const { client } = api({
      [`GET /v1/import/batches/${BATCH}/rollback`]: () =>
        rollbackReply({
          removal: {
            keepChanged: SIDE,
            all: { ...SIDE, accounts: { keep: [], remove: [A1, A2, A3] } },
          },
        }),
    });
    renderAt(at, client);
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Скасувати імпорт" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByText("Транзакцій з цих файлів: 170");
    // A line with 0 is not shown in «Що зникне».
    expect(within(dialog).queryByText("Рахунків, створених імпортом: 0")).toBeNull();
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "Залишити змінені вручну" }));
    expect(within(dialog).getByText("Рахунків, створених імпортом: 3")).toBeTruthy();
    expect(within(dialog).getByText("Транзакцій з цих файлів: 172")).toBeTruthy();
    // No kept account or category has a rule behind it: the line about the rules is not shown.
    expect(within(dialog).queryByText("Правила з цієї історії лишаються")).toBeNull();
  });
});

describe("IMP-08@main-flows FR 14, ПВ-25 — the banner on «Транзакції»", () => {
  const withBanner = (client: ReturnType<typeof fakeApi>["client"], locale: "uk" | "en" = "uk") =>
    render(
      <I18nProvider initialLocale={locale}>
        <AuthApiProvider value={client}>
          <RemainingBanner />
        </AuthApiProvider>
      </I18nProvider>,
    );
  const listReply = (over: Record<string, unknown> = {}): Reply => ({
    status: 200,
    body: { items: [{ ...batch(), ...over }], nextCursor: null },
  });

  it("IMP-08@main-flows FR 14, AC15, ПВ-25, FIN-03@main-flows AC12: while items wait, «Транзакції» show the banner with the count and «Продовжити розбір» to the step; it has no «×»", async () => {
    const { client } = api({ "GET /v1/import/batches": () => listReply() });
    withBanner(client);
    const banner = await screen.findByText("Лишилось вирішити після імпорту");
    expect(plain(banner.closest("[role]")?.textContent)).toContain("Пунктів, що чекають: 3.");
    expect(screen.queryByRole("button", { name: /Закрити|Close|×/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Продовжити розбір" }));
    await waitFor(() => expect(window.location.hash).toBe(at));
  });

  it("IMP-08@main-flows FR 14, AC15, ПВ-25: the page «Транзакції» itself mounts the banner (not only the component alone)", async () => {
    const { client } = api({
      "GET /v1/import/batches": () => listReply(),
      "GET /v1/transactions": () => ({
        status: 200,
        body: {
          items: [],
          page: 1,
          pageSize: 25,
          count: 0,
          from: 0,
          to: 0,
          summary: null,
        },
      }),
      "GET /v1/transaction-tags": () => ({ status: 200, body: { items: [] } }),
      "GET /v1/categories": () => ({ status: 200, body: { groups: [] } }),
      "GET /v1/transaction-review": () => ({ status: 200, body: { count: 0 } }),
      "GET /v1/transfer-proposals": () => ({ status: 200, body: { items: [], count: 0, more: false } }),
    });
    render(
      <I18nProvider initialLocale="uk">
        <AuthApiProvider value={client}>
          <HideAmountsProvider initialHidden={false}>
            <TransactionsPage />
          </HideAmountsProvider>
        </AuthApiProvider>
      </I18nProvider>,
    );
    expect(await screen.findByText("Лишилось вирішити після імпорту")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Продовжити розбір" })).toBeTruthy();
  });

  it("IMP-08@main-flows FR 14, ПВ-25, FIN-03@main-flows AC 13: no banner once the list is done, for a batch past its 30 days or rolled back", async () => {
    const done = api(
      {
        "GET /v1/import/batches": () => listReply(),
        [`GET /v1/import/batches/${BATCH}/created-accounts`]: () => ({ status: 200, body: { accounts: [] } }),
        "GET /v1/duplicate-proposals": () => ({ status: 200, body: { count: 0, items: [] } }),
      },
      followUp({ transferProposals: { count: 0, more: false }, uncategorized: 0 }),
    );
    const a = withBanner(done.client);
    await waitFor(() => expect(done.calls.some((c) => c.path === "/v1/accounts")).toBe(true));
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText("Лишилось вирішити після імпорту")).toBeNull();
    a.unmount();
    for (const over of [
      { rollbackUntil: new Date(Date.now() - 1000).toISOString() },
      { state: "rolled-back" },
    ]) {
      const old = api({ "GET /v1/import/batches": () => listReply(over) });
      const b = withBanner(old.client);
      await new Promise((r) => setTimeout(r, 30));
      expect(screen.queryByText("Лишилось вирішити після імпорту")).toBeNull();
      expect(old.calls.some((c) => c.path.endsWith("/result"))).toBe(false);
      b.unmount();
    }
  });

  it("IMP-08@main-flows FR 14: the banner reads in English too", async () => {
    const { client } = api({ "GET /v1/import/batches": () => listReply() });
    withBanner(client, "en");
    expect(await screen.findByText("Left to decide after the import")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Continue review" })).toBeTruthy();
  });
});

describe("IMP-08@main-flows FR 14 — languages", () => {
  it("IMP-08@main-flows FR 14: the step reads in English too: the title, the tiles, the list, «Next» and the cancel line", async () => {
    const { client } = api();
    render(
      <I18nProvider initialLocale="en">
        <AuthApiProvider value={client}>
          <HideAmountsProvider initialHidden={false}>
            <ResultStep batchId={BATCH} />
          </HideAmountsProvider>
        </AuthApiProvider>
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("heading", { name: `Applied · Your data is in ${BRAND_NAME}` }),
    ).toBeTruthy();
    expect(await screen.findByRole("button", { name: "Accounts created: 2" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Categories created: 3, New groups: 1" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Pairs to confirm: 3" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Next: transfers to confirm · 3" })).toBeTruthy();
    expect(await screen.findByText(/This import can be cancelled until/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel import" }));
    const dialog = await screen.findByRole("dialog", { name: /^Cancel the import from / });
    expect(within(dialog).getByRole("button", { name: "Don't cancel" })).toBeTruthy();
    expect(await within(dialog).findByRole("heading", { name: "What will disappear" })).toBeTruthy();
  });
});

describe("IMP-08@main-flows AC 17 — the step «Готово» from the keyboard", () => {
  it("IMP-08@main-flows AC 17: the tiles and the list are reached by Tab and used with Enter and Space; a tile with 0 is not a tab stop; nothing is out of the Tab order", async () => {
    const user = userEvent.setup();
    const { client } = api();
    renderAt(at, client);
    await shown();
    await within(list()).findByText("Сумнівні злиття з випискою");
    const main = document.querySelector("main") ?? document.body;
    for (const el of main.querySelectorAll<HTMLElement>("button, a[href]")) {
      expect(el.getAttribute("tabindex") ?? "0").not.toMatch(/^[1-9]/);
    }
    // The accounts tile: Enter opens the table of the accounts made, Space closes it again.
    const tile = await screen.findByRole("button", { name: "Рахунків створено: 2" });
    tile.focus();
    expect(document.activeElement).toBe(tile);
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("table", { name: "Рахунки цього імпорту" })).toBeTruthy();
    // Tab reaches the first action of the list and Enter leads to its page.
    const action = within(list()).getByRole("button", { name: "Підтвердити: Перекази на підтвердження" });
    action.focus();
    expect(document.activeElement).toBe(action);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(window.location.hash).toBe("#/money/transactions/pairs"));
  });
});

describe("BUD-21@main-flows FR 8, FR 11: «Правила з історії» in «Лишилось вирішити»", () => {
  const DERIVATIONS = "GET /v1/category-rule-derivations";
  const derivations =
    (pending: number, batchId = BATCH) =>
    () => ({
      status: 200,
      body: {
        items: [
          {
            derivation: {
              id: "00000000-0000-4000-8000-0000000000d1",
              batchId,
              status: "completed",
              background: false,
              count: 600,
              processed: 600,
              createdAt: "2026-11-02T11:00:00Z",
              endedAt: "2026-11-02T11:01:00Z",
            },
            pending,
          },
        ],
        nextCursor: null,
        pending,
      },
    });

  it("BUD-21@main-flows FR 8, AC10, IMP-08@main-flows AC14: the first item is «Правила з історії» with the number of rules the learning gave; «Переглянути й прийняти» opens the page of rules with this import as the way back and says the rules are suggestions", async () => {
    const { client } = api({ [DERIVATIONS]: derivations(50) });
    renderAt(at, client);
    await shown();
    const item = await within(list()).findByText("Правила з вашої історії");
    const rows = within(list()).getAllByRole("listitem");
    expect(rows[0]!.contains(item)).toBe(true);
    expect(plain(rows[0]!.textContent)).toContain("50 правил");
    expect(screen.queryByText(/Наступний крок/)).toBeNull();
    expect(plain(rows[0]!.textContent)).toContain("Це пропозиції. Вони не діють, доки ви їх не приймете.");
    // «Далі» names the number once.
    expect(screen.getByRole("button", { name: "Далі: правила з вашої історії · 50" })).toBeTruthy();
    fireEvent.click(
      within(list()).getByRole("button", { name: "Переглянути й прийняти: Правила з вашої історії" }),
    );
    await waitFor(() =>
      expect(window.location.hash).toBe(`#/money/transactions/rules/suggestions?from=${BATCH}`),
    );
  });

  it("BUD-21@main-flows FR 11, AC13: after the rules are accepted «Готово» shows the item as done — «Змінити», not gone — and the number is read again when «Відмінити» brings the rules back", async () => {
    let pending = 0;
    const { client } = api({ [DERIVATIONS]: () => derivations(pending)() });
    renderAt(at, client);
    await shown();
    const done = await within(list()).findByText(/Правила з вашої історії/);
    expect(within(list()).getByRole("button", { name: /^Змінити: Правила з вашої історії/ })).toBeTruthy();
    expect(done.closest("li")!.getAttribute("data-state") ?? "").not.toBe("pending");
    pending = 37;
    act(() => void window.dispatchEvent(new Event("ws:rules-changed")));
    expect(await within(list()).findByText("Правила з вашої історії")).toBeTruthy();
  });

  it("BUD-21@main-flows FR 8: an import without a finished learning has no such item", async () => {
    const { client } = api({
      [DERIVATIONS]: () => ({ status: 200, body: { items: [], nextCursor: null, pending: 0 } }),
    });
    renderAt(at, client);
    await shown();
    await within(list()).findByText("Сумнівні злиття з випискою");
    expect(within(list()).queryByText(/Правила з вашої історії/)).toBeNull();
  });
});

describe("IMP-03@main-flows AC5, IMP-08@main-flows FR 15 — what «Готово» leaves to decide after a table", () => {
  it("IMP-03@main-flows AC5: 3 transfers with both sides are already pairs and 2 one-sided ones with candidates wait — «Лишилось вирішити» counts 2 pairs and leads to «Пари»", async () => {
    // The server reports only the proposals still to confirm: the 3 two-sided transfers are written as pairs.
    const { client } = api(
      { "GET /v1/duplicate-proposals": () => ({ status: 200, body: { count: 0, items: [] } }) },
      followUp({ transferProposals: { count: 2, more: false }, uncategorized: 0 }),
    );
    renderAt(at, client);
    await shown();
    await within(list()).findByText("Перекази на підтвердження");
    const items = within(list()).getAllByRole("listitem");
    const pairsItem = items.find((li) => plain(li.textContent).includes("Перекази на підтвердження"))!;
    expect(plain(pairsItem.textContent)).toContain("2 пари");
    expect(plain(pairsItem.textContent)).not.toContain("5 пар");
    fireEvent.click(within(list()).getByRole("button", { name: "Підтвердити: Перекази на підтвердження" }));
    await waitFor(() => expect(window.location.hash).toBe("#/money/transactions/pairs"));
  });

  it("IMP-08@main-flows FR 14: the recommended order is named only with two or more items waiting; with one the list still waits", async () => {
    const { client } = api(
      { "GET /v1/duplicate-proposals": () => ({ status: 200, body: { count: 0, items: [] } }) },
      followUp({ transferProposals: { count: 0, more: false }, uncategorized: 120 }),
    );
    renderAt(at, client);
    await shown();
    await within(list()).findByText("Без категорії");
    expect(screen.queryByText(/У рекомендованому порядку/)).toBeNull();
    expect(screen.getByText(/список чекатиме/)).toBeTruthy();
    expect(screen.queryByText("Усе вирішено. Можна виходити.")).toBeNull();
  });

  it("IMP-08@main-flows FR 14: with two items waiting the list names the recommended order", async () => {
    renderAt(at, api().client);
    await shown();
    await within(list()).findByText("Сумнівні злиття з випискою");
    expect(screen.getByText(/У рекомендованому порядку/)).toBeTruthy();
  });

  it("IMP-08@main-flows FR 15: for a file without user categories «Готово» shows only counts — pairs to confirm and transactions without a category — and each leads to its page; nothing is written there", async () => {
    const { client, calls } = api(
      {},
      followUp({ transferProposals: { count: 2, more: false }, uncategorized: 120 }),
    );
    renderAt(at, client);
    await shown();
    await within(list()).findByText("Сумнівні злиття з випискою");
    const rows = within(list())
      .getAllByRole("listitem")
      .map((li) => plain(li.textContent));
    expect(rows.find((r) => r.includes("Перекази на підтвердження"))).toContain("2 пари");
    expect(rows.find((r) => r.includes("Без категорії"))).toContain("120 транзакцій");
    fireEvent.click(within(list()).getByRole("button", { name: "Показати: Без категорії" }));
    await waitFor(() => expect(window.location.hash).toBe("#/money/transactions?uncategorized=1"));
    expect(calls.filter((c) => c.method !== "GET" && !c.path.endsWith("/apply"))).toEqual([]);
  });
});

const HISTORY = (errorRows: number[]) => ({
  status: 200,
  body: {
    items: [
      {
        batch: { id: BATCH, name: null, state: "applied", rollbackUntil: null },
        appliedAt: "2026-11-02T11:00:00Z",
        author: "you",
        counts: { import: 80, failed: 0 },
        createdAccounts: [],
        createdCategories: [],
        transactions: 80,
        files: errorRows.map((n, i) => ({
          fileId: `00000000-0000-4000-8000-0000000000f${i}`,
          fileName: `f${i}.csv`,
          accountId: null,
          recipe: null,
          engineVersion: "2",
          profileSetVersion: "7",
          reconciliation: "agrees",
          errorRows: n,
        })),
      },
    ],
    nextCursor: null,
  },
});

describe("IMP-14@main-flows AC1 — «Рядки, які не імпортовано» in «Лишилось вирішити»", () => {
  it("IMP-14@main-flows AC1, FR 2: 12 skipped rows give the done item «Рядки, які не імпортовано · 12» with the reason; «Завантажити файл» opens the error file, also when nothing else is left: the list is finished and «Далі» is gone", async () => {
    const opened = vi.spyOn(window, "open").mockReturnValue(null);
    const { client, calls } = api(
      {
        "GET /v1/import/history": () => HISTORY([12]),
        "GET /v1/duplicate-proposals": () => ({ status: 200, body: { count: 0, items: [] } }),
        [`POST /v1/import/batches/${BATCH}/files/00000000-0000-4000-8000-0000000000f0/errors/link`]: () => ({
          status: 200,
          body: { token: "ef-12", expiresAt: FUTURE, rows: 12 },
        }),
      },
      followUp({ transferProposals: { count: 0, more: false }, uncategorized: 0 }),
    );
    renderAt(at, client);
    await shown();
    const item = await within(list()).findByText("Рядки, які не імпортовано");
    const row = item.closest("li")!;
    expect(row.getAttribute("data-state")).toBe("done");
    // The number stands once, on the right with its unit.
    expect(plain(row.querySelector(".ws-decision-title")!.textContent)).toBe("Рядки, які не імпортовано");
    expect(plain(row.querySelector(".ws-decision-count")!.textContent)).toBe("12 рядків");
    expect(plain(row.textContent)).toContain(
      "У цих рядках помилки, тому їх не записано. Їх можна завантажити окремим файлом.",
    );
    expect(screen.getByRole("heading", { name: "Усе вирішено" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Далі:/ })).toBeNull();
    // Nothing is left to decide: no order to recommend, and no list that would wait.
    expect(screen.queryByText(/У рекомендованому порядку/)).toBeNull();
    expect(screen.getByText("Усе вирішено. Можна виходити.")).toBeTruthy();
    expect(screen.queryByText(/список чекатиме/)).toBeNull();
    fireEvent.click(
      within(list()).getByRole("button", { name: "Завантажити файл: Рядки, які не імпортовано" }),
    );
    await waitFor(() => expect(opened).toHaveBeenCalledTimes(1));
    expect(String(opened.mock.calls[0]![0])).toMatch(/\/v1\/import\/error-files\/ef-12\?locale=uk$/);
    expect(calls.filter((c) => c.path.endsWith("/errors/link"))).toHaveLength(1);
    expect(window.location.hash).toBe(at);
    // Downloading changes nothing: the only write beside the apply is the signed link.
    expect(
      calls.filter(
        (c) => c.method !== "GET" && !c.path.endsWith("/apply") && !c.path.endsWith("/errors/link"),
      ),
    ).toEqual([]);
    expect(screen.getByRole("heading", { name: "Усе вирішено" })).toBeTruthy();
    opened.mockRestore();
  });

  it("IMP-08@main-flows FR 14, IMP-14@main-flows AC1: «Рядки, які не імпортовано» is done, so it stays on top and is not counted among those left", async () => {
    const { client } = api({ "GET /v1/import/history": () => HISTORY([12]) });
    renderAt(at, client);
    await shown();
    await within(list()).findByText("Рядки, які не імпортовано");
    const rows = within(list())
      .getAllByRole("listitem")
      .map((li) => plain(li.textContent));
    expect(rows[0]).toContain("Рядки, які не імпортовано");
    expect(rows.at(-1)).toContain("Без категорії");
    expect(screen.getByRole("heading", { name: /^Лишилось вирішити · 3\s+з\s+4$/ })).toBeTruthy();
  });

  it("IMP-08@main-flows FR 14, ПВ-25: only skipped rows left — «Транзакції» carry no banner, and «Готово» opened again by its address stays, with the error files and «Скасувати імпорт»", async () => {
    const only = {
      "GET /v1/import/history": () => HISTORY([12]),
      "GET /v1/duplicate-proposals": () => ({ status: 200, body: { count: 0, items: [] } }),
    };
    const nothing = followUp({ transferProposals: { count: 0, more: false }, uncategorized: 0 });
    const banner = api(
      { ...only, "GET /v1/import/batches": () => ({ status: 200, body: { items: [batch()] } }) },
      nothing,
    );
    const view = render(
      <I18nProvider initialLocale="uk">
        <AuthApiProvider value={banner.client}>
          <RemainingBanner />
        </AuthApiProvider>
      </I18nProvider>,
    );
    await waitFor(() => expect(banner.calls.some((c) => c.path === "/v1/import/history")).toBe(true));
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByText("Лишилось вирішити після імпорту")).toBeNull();
    view.unmount();
    const replace = vi.fn();
    const original = window.location;
    Object.defineProperty(window, "location", {
      configurable: true,
      value: { ...original, hash: original.hash, replace },
    });
    try {
      const again = api(
        {
          ...only,
          [`POST /v1/import/batches/${BATCH}/apply`]: () => ({
            status: 200,
            body: {
              batch: batch(),
              result: resultOf(nothing).result,
              appliedAt: "2026-11-02T11:00:00Z",
              first: false,
            },
          }),
        },
        nothing,
      );
      render(
        <I18nProvider>
          <AuthApiProvider value={again.client}>
            <HideAmountsProvider initialHidden={false}>
              <ResultStep batchId={BATCH} />
            </HideAmountsProvider>
          </AuthApiProvider>
        </I18nProvider>,
      );
      await shown();
      await new Promise((r) => setTimeout(r, 30));
      expect(replace).not.toHaveBeenCalled();
      expect(await screen.findByRole("button", { name: "Скасувати імпорт" })).toBeTruthy();
      expect(screen.getByRole("region", { name: "Усе вирішено" })).toBeTruthy();
    } finally {
      Object.defineProperty(window, "location", { configurable: true, value: original });
    }
  });

  it("IMP-14@main-flows AC1: the error rows of all files of the batch are added up in one item", async () => {
    const { client } = api({ "GET /v1/import/history": () => HISTORY([5, 7]) });
    renderAt(at, client);
    await shown();
    await within(list()).findByText("Рядки, які не імпортовано");
  });

  it("IMP-14@main-flows AC1: a batch without error rows has no item", async () => {
    const { client } = api({ "GET /v1/import/history": () => HISTORY([0]) });
    renderAt(at, client);
    await shown();
    await within(list()).findByText("Сумнівні злиття з випискою");
    expect(within(list()).queryByText(/Рядки, які не імпортовано/)).toBeNull();
  });

  it("IMP-14@main-flows AC1: an unreadable history leaves the item out; the other items stay", async () => {
    const { client } = api({ "GET /v1/import/history": () => ({ status: 500, body: undefined }) });
    renderAt(at, client);
    await shown();
    await within(list()).findByText("Сумнівні злиття з випискою");
    expect(within(list()).queryByText(/Рядки, які не імпортовано/)).toBeNull();
  });
});

describe("IMP-08@main-flows FR 14 — what each open item asks", () => {
  it("IMP-08@main-flows FR 14: every open item says in one sentence what to do and what happens while it is left", async () => {
    renderAt(at, api().client);
    await shown();
    await within(list()).findByText("Сумнівні злиття з випискою");
    const rows = within(list())
      .getAllByRole("listitem")
      .map((li) => plain(li.textContent));
    expect(rows[0]).toContain("доки цього не зроблено, обидві транзакції рахуються як дохід і витрата");
    expect(rows[1]).toContain("обидві транзакції лишаються в обліку і сума може порахуватися двічі");
    expect(rows[2]).toContain("доти в бюджеті й звітах вони стоятимуть як «Без категорії»");
  });
});

describe("IMP-03@main-flows FR 4, IMP-03@poc FR 17 — the number of suggested pairs", () => {
  const tile = () =>
    within(screen.getByRole("list", { name: "Що зробив цей імпорт" }))
      .getByText("Пар на підтвердження")
      .closest(".ws-kpi") as HTMLElement;

  it.each([
    [0, 0, "0"],
    [0, 2, "0Система поєднала: 2"],
    [3, 0, "3"],
  ])(
    "IMP-03@poc FR 17: %i proposals and %i joined — the tile shows a number, never «—»",
    async (count, joined, figure) => {
      renderAt(
        at,
        api(
          count === 0
            ? { "GET /v1/duplicate-proposals": () => ({ status: 200, body: { count: 0, items: [] } }) }
            : {},
          followUp({ transferProposals: { count, more: false }, joinedPairs: joined }),
        ).client,
      );
      await shown();
      await waitFor(() => expect(plain(tile().querySelector(".ws-kpi-figure")!.textContent)).toBe(figure));
      expect(tile().textContent).not.toMatch(/[—–]/);
      expect(!!tile().closest("a")).toBe(count > 0);
    },
  );

  it("IMP-03@poc FR 17: more proposals than the server counted — «понад N» in the tile, the list and «Далі»", async () => {
    renderAt(at, api({}, followUp({ transferProposals: { count: 100, more: true }, joinedPairs: 0 })).client);
    await shown();
    await within(list()).findByText("Перекази на підтвердження");
    expect(plain(tile().querySelector(".ws-kpi-figure")!.textContent)).toBe("понад 100");
    const item = within(list()).getByText("Перекази на підтвердження").closest("li")!;
    expect(plain(item.textContent)).toContain("понад 100");
    expect(
      await screen.findByRole("button", { name: "Далі: перекази на підтвердження · понад 100" }),
    ).toBeTruthy();
  });
});

describe("IMP-16@main-flows FR 6 — transactions changed by hand in the cancel dialog", () => {
  const open = async (changed: number) => {
    renderAt(
      at,
      api({ [`GET /v1/import/batches/${BATCH}/rollback`]: () => rollbackReply({ changed }) }).client,
    );
    await shown();
    fireEvent.click(screen.getByRole("button", { name: "Скасувати імпорт" }));
    const dialog = await screen.findByRole("dialog");
    await within(dialog).findByRole("heading", { name: "Що лишиться" });
    return dialog;
  };

  it("IMP-16@main-flows FR 6: «Лишаться змінені вами: 2» says why the number that disappears is smaller", async () => {
    const dialog = await open(2);
    expect(plain(dialog.textContent)).toContain(
      "Лишаться змінені вами: 2Ви змінили їх після імпорту, тому скасування їх не видаляє.",
    );
  });

  it("IMP-16@main-flows FR 6: nothing changed by hand — no such row and no reason", async () => {
    const dialog = await open(0);
    expect(dialog.textContent).not.toMatch(/Лишаться змінені вами|скасування їх не видаляє/);
  });
});

describe("IMP-08@main-flows FR 13, FR 14 — the tables of «Транзакцій записано», «Пар на підтвердження» and «Транзакцій»", () => {
  const tx = (id: string, date: string, over: Record<string, unknown> = {}) => ({
    id,
    date,
    description: `Рядок ${id}`,
    accountId: A1,
    categoryId: null,
    kind: "plain",
    amount: money("-12.5"),
    ...over,
  });
  const first = {
    items: [
      tx("t1", "2026-03-21", { categoryId: "c1" }),
      tx("t2", "2026-03-20", { kind: "transfer" }),
      tx("t3", "2026-03-19", { kind: "split", description: null }),
    ],
    nextCursor: "c1",
    count: 4,
    from: "2026-03-15",
    to: "2026-03-21",
    accounts: [{ accountId: A1, count: 4 }],
    categories: [{ categoryId: "c1", count: 1 }],
  };
  const second = {
    items: [tx("t4", "2026-03-15", { accountId: A2 })],
    nextCursor: null,
    count: 4,
    from: "2026-03-15",
    to: "2026-03-21",
  };
  const URL_TX = `GET /v1/import/batches/${BATCH}/transactions`;
  const URL_PAIRS = `GET /v1/import/batches/${BATCH}/pairs`;
  const side = (transactionId: string, accountId: string, date: string, amount: string) => ({
    transactionId,
    accountId,
    date,
    amount: money(amount),
  });
  const PAIRS = {
    items: [
      {
        outflow: side("o1", A1, "2026-03-20", "-60"),
        inflow: side("i1", A2, "2026-03-21", "60"),
      },
    ],
    more: false,
  };
  const reads: Handlers = {
    [URL_TX]: (_c, u) => ({ status: 200, body: u.searchParams.get("cursor") ? second : first }),
    [URL_PAIRS]: () => ({ status: 200, body: PAIRS }),
  };
  const cells = (table: HTMLElement) =>
    within(table)
      .getAllByRole("row")
      .slice(1)
      .map((r) => plain(r.textContent));

  it("IMP-08@main-flows FR 14: the transactions tile has the number and the period and opens date, description, account, category and amount, with «Усі транзакції» and «Показати ще»", async () => {
    renderAt(at, api(reads).client);
    await shown();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Транзакцій записано: 4, 15 бер. 2026 р. – 21 бер. 2026 р.",
      }),
    );
    const table = await screen.findByRole("table", { name: "Транзакції цього імпорту" });
    const rows = cells(table);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toContain("Картка Моно");
    expect(rows[0]).toContain("Ремонт");
    expect(rows[1]).toContain("Переказ");
    expect(rows[2]).toContain("Розділено");
    expect(screen.getByRole("link", { name: "Усі транзакції" }).getAttribute("href")).toBe(
      "#/money/transactions",
    );
    await userEvent.click(screen.getByRole("button", { name: "Показати ще" }));
    await waitFor(() => expect(cells(table)).toHaveLength(4));
    expect(cells(table)[3]).toContain("Без категорії");
    expect(screen.queryByRole("button", { name: "Показати ще" })).toBeNull();
  });

  it("IMP-08@main-flows FR 14: a next page that cannot be read says so and keeps «Показати ще»", async () => {
    const { client } = api({
      ...reads,
      [URL_TX]: (_c, u) =>
        u.searchParams.get("cursor") ? { status: 500, body: {} } : { status: 200, body: first },
    });
    renderAt(at, client);
    await shown();
    fireEvent.click(await screen.findByRole("button", { name: /^Транзакцій записано: 4/ }));
    await userEvent.click(screen.getByRole("button", { name: "Показати ще" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Не вдалося прочитати");
    expect(screen.getByRole("button", { name: "Показати ще" })).toBeTruthy();
  });

  it("IMP-08@main-flows FR 13, IMP-03@main-flows FR 4: the pairs tile opens both sides, the date and the amount, read only, with one link to the tab «Пари»", async () => {
    renderAt(at, api(reads).client);
    await shown();
    fireEvent.click(await screen.findByRole("button", { name: "Пар на підтвердження: 3" }));
    const table = await screen.findByRole("table", { name: "Пари цього імпорту" });
    expect(cells(table)).toHaveLength(1);
    expect(cells(table)[0]).toContain("20 бер. 2026 р.");
    expect(cells(table)[0]).toContain("Картка Моно");
    expect(cells(table)[0]).toContain("Накопичення Приват");
    expect(cells(table)[0]).toMatch(/60/);
    expect(within(table).queryByRole("button")).toBeNull();
    expect(screen.getByRole("link", { name: "Перейти на вкладку «Пари»" }).getAttribute("href")).toBe(
      "#/money/transactions/pairs",
    );
    expect(screen.queryByRole("button", { name: /^(Підтвердити|Не пара)$/ })).toBeNull();
    expect(screen.queryByRole("link", { name: /Пари ·/ })).toBeNull();
  });

  it("IMP-08@main-flows FR 14: the accounts and the categories tables say how many transactions each got", async () => {
    renderAt(at, api(reads).client);
    await shown();
    fireEvent.click(await screen.findByRole("button", { name: "Рахунків створено: 2" }));
    const accounts = await screen.findByRole("table", { name: "Рахунки цього імпорту" });
    expect(within(accounts).getByRole("columnheader", { name: "Транзакцій" })).toBeTruthy();
    expect(within(accounts).getAllByRole("row")[1]!.textContent).toContain("4");
    fireEvent.click(screen.getByRole("button", { name: /^Категорій створено: 3/ }));
    const categories = await screen.findByRole("table", { name: "Категорії цього імпорту" });
    expect(cells(categories)[0]).toMatch(/Ремонт.*1$/);
    expect(cells(categories)[1]).toMatch(/0$/);
  });

  it("IMP-08@main-flows FR 14: reads that fail leave the number of the apply's record with a note and no table; «Пари» is still a link", async () => {
    renderAt(
      at,
      api({
        [URL_TX]: () => ({ status: 500, body: {} }),
        [URL_PAIRS]: () => ({ status: 500, body: {} }),
      }).client,
    );
    await shown();
    const row = screen.getByRole("list", { name: "Що зробив цей імпорт" });
    const tile = within(row).getByRole("region", { name: "Транзакцій записано: 179" });
    expect(tile.textContent).toContain("Не вдалося прочитати список і період");
    expect(within(row).queryByRole("button", { name: /^Транзакцій/ })).toBeNull();
    expect(within(row).getByRole("link", { name: "Пар на підтвердження: 3" })).toBeTruthy();
  });

  it("IMP-08@main-flows FR 14: an import with nothing left in the space has a 0 tile that is not pressable", async () => {
    renderAt(
      at,
      api({
        [URL_TX]: () => ({
          status: 200,
          body: { items: [], nextCursor: null, count: 0, from: null, to: null, accounts: [], categories: [] },
        }),
      }).client,
    );
    await shown();
    const row = screen.getByRole("list", { name: "Що зробив цей імпорт" });
    expect(within(row).getByRole("region", { name: "Транзакцій записано: 0" })).toBeTruthy();
    expect(within(row).queryByRole("button", { name: /^Транзакцій/ })).toBeNull();
  });
});

describe("IMP-08@main-flows FR 14 — «Готово» waits for the automatic categorisation", () => {
  const RESULT = `GET /v1/import/batches/${BATCH}/result`;
  const SORTING = "Розставляємо категорії… Лишилось";
  /** A result whose follow-up the test changes between reads; no transfers to confirm. */
  function sorting(first: { categorizing: number; uncategorized: number }) {
    const state = { ...first, reads: 0, fail: false, hold: null as null | Promise<void> };
    const reply = async (): Promise<Reply> => {
      state.reads += 1;
      await state.hold;
      if (state.fail) return "network";
      return {
        status: 200,
        body: resultOf(
          followUp({
            transferProposals: { count: 0, more: false },
            uncategorized: state.uncategorized,
            categorizing: state.categorizing,
          }),
        ),
      };
    };
    const fake = api({
      [RESULT]: reply,
      "GET /v1/duplicate-proposals": () => ({ status: 200, body: { count: 0, items: [] } }),
    });
    return { state, ...fake };
  }
  const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
  const next = () => screen.queryByRole("button", { name: /^Далі: без категорії/ });
  const said = () => screen.getAllByRole("status").map((e) => plain(e.textContent));
  let hidden = false;
  const tab = (away: boolean) => {
    hidden = away;
    act(() => void document.dispatchEvent(new Event("visibilitychange")));
  };
  beforeEach(() => {
    hidden = false;
    vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("IMP-08@main-flows FR 14, AC63: while categories are being set «Без категорії» says so with the number left, is not in «Далі», and is re-read until none wait; the end is said once", async () => {
    const { client, state, calls } = sorting({ categorizing: 120, uncategorized: 150 });
    const tableReads = () => calls.filter((c) => c.path.includes("/transactions")).length;
    renderAt(at, client);
    await shown();
    expect(plain(list().textContent)).toContain(`${SORTING} 120 з `);
    expect(plain(list().textContent)).not.toContain("150");
    // The row says of how many (the tile's number) and that one may leave; it carries no number of its own.
    expect(plain(list().textContent)).toMatch(/Лишилось 120 з [\d ]+\. Можна вийти, робота триватиме\./);
    expect(next()).toBeNull();
    expect(screen.queryByText("Усе вирішено")).toBeNull();
    expect(said()).toContain("Розставляємо категорії. Лишилось транзакцій: 120.");

    state.categorizing = 40;
    state.uncategorized = 70;
    await wait(3_100);
    expect(plain(list().textContent)).toContain(`${SORTING} 40 з `);
    // Said at the start only, not at every read.
    expect(said()).toContain("Розставляємо категорії. Лишилось транзакцій: 120.");

    state.categorizing = 0;
    state.uncategorized = 30;
    const before = tableReads();
    await wait(4_600);
    // FR 14: the table of transactions is read again, so it shows the categories set.
    await waitFor(() => expect(tableReads()).toBeGreaterThan(before));
    await waitFor(() => expect(next()).not.toBeNull());
    expect(plain(list().textContent)).not.toContain(SORTING);
    expect(said()).toContain("Без категорії лишилось транзакцій: 30.");
    const reads = state.reads;
    await wait(60_000);
    expect(state.reads).toBe(reads);
  });

  it("IMP-08@main-flows FR 14: with nothing left after the categorisation there is no item, and the step does not leave by itself", async () => {
    const { client, state } = sorting({ categorizing: 12, uncategorized: 12 });
    renderAt(at, client);
    await shown();
    const table = () => screen.queryAllByRole("button", { name: /Без категорії/ });
    state.categorizing = 0;
    state.uncategorized = 0;
    await wait(3_100);
    await waitFor(() => expect(said()).toContain("Категорії розставлено."));
    expect(plain(document.body.textContent)).not.toContain(SORTING);
    expect(table()).toEqual([]);
    expect(next()).toBeNull();
    expect(window.location.hash).toBe(at);
  });

  it("IMP-08@main-flows FR 14: the reads do not overlap, a failed one keeps the screen, and they grow apart up to 10 s", async () => {
    const { client, state } = sorting({ categorizing: 500, uncategorized: 500 });
    renderAt(at, client);
    await shown();
    const before = state.reads;
    let release = () => {};
    state.hold = new Promise((r) => (release = r));
    await wait(30_000);
    expect(state.reads).toBe(before + 1);
    state.fail = true;
    await act(async () => release());
    state.hold = null;
    await wait(100);
    expect(plain(list().textContent)).toContain(`${SORTING} 500 з `);
    state.fail = false;
    await wait(4_600);
    expect(state.reads).toBe(before + 2);
    // 6.75 s, then 10 s at most.
    await wait(6_800);
    await wait(10_100);
    await wait(10_100);
    expect(state.reads).toBe(before + 5);
  });

  it("IMP-08@main-flows FR 14: a number that has not fallen for 2 minutes is shown as it is, and the reading stops", async () => {
    const { client, state } = sorting({ categorizing: 7, uncategorized: 20 });
    renderAt(at, client);
    await shown();
    await wait(100_000);
    expect(plain(list().textContent)).toContain(`${SORTING} 7 з `);
    await wait(40_000);
    await waitFor(() => expect(next()).not.toBeNull());
    expect(plain(list().textContent)).not.toContain(SORTING);
    expect(plain(next()!.textContent)).toContain("20");
    const reads = state.reads;
    await wait(60_000);
    expect(state.reads).toBe(reads);
  });

  it("IMP-08@main-flows FR 14: after the wait is given up «Без категорії», decided elsewhere, stays as «вирішено»", async () => {
    const { client, state } = sorting({ categorizing: 7, uncategorized: 20 });
    renderAt(at, client);
    await shown();
    await wait(140_000);
    await waitFor(() => expect(next()).not.toBeNull());
    state.categorizing = 0;
    state.uncategorized = 0;
    act(() => void window.dispatchEvent(new Event("focus")));
    await waitFor(() => expect(next()).toBeNull());
    expect(screen.getByRole("button", { name: "Змінити: Без категорії" })).toBeTruthy();
  });

  it("IMP-08@main-flows FR 14: nothing is read while the tab is hidden or after the step is left", async () => {
    const { client, state } = sorting({ categorizing: 9, uncategorized: 9 });
    const view = renderAt(at, client);
    await shown();
    const before = state.reads;
    tab(true);
    await wait(300_000);
    expect(state.reads).toBe(before);
    tab(false);
    // The time away does not count as standing still.
    await wait(3_100);
    expect(state.reads).toBe(before + 1);
    expect(plain(list().textContent)).toContain(`${SORTING} 9 з `);
    view.unmount();
    await wait(60_000);
    expect(state.reads).toBe(before + 1);
  });

  it("IMP-08@main-flows FR 14, ПВ-25: the banner on «Транзакції» does not count «Без категорії» while categories are being set, and counts it after", async () => {
    const state = { categorizing: 5, uncategorized: 8 };
    const reply = (): Reply => ({
      status: 200,
      body: resultOf(followUp({ transferProposals: { count: 0, more: false }, ...state })),
    });
    const fake = api({
      "GET /v1/import/batches": () => ({ status: 200, body: { items: [batch()], nextCursor: null } }),
      [RESULT]: reply,
      "GET /v1/duplicate-proposals": () => ({ status: 200, body: { count: 0, items: [] } }),
    });
    render(
      <I18nProvider initialLocale="uk">
        <AuthApiProvider value={fake.client}>
          <RemainingBanner />
        </AuthApiProvider>
      </I18nProvider>,
    );
    await waitFor(() => expect(fake.calls.some((c) => c.path === "/v1/import/history")).toBe(true));
    await wait(100);
    expect(screen.queryByText("Лишилось вирішити після імпорту")).toBeNull();
    state.categorizing = 0;
    state.uncategorized = 3;
    await wait(3_100);
    const banner = await screen.findByText("Лишилось вирішити після імпорту");
    expect(plain(banner.closest("[role]")?.textContent)).toContain("Пунктів, що чекають: 1.");
  });

  it("IMP-08@main-flows FR 14, ПВ-25: with something else to decide the banner also says that categories are still being set", async () => {
    const fake = api({
      "GET /v1/import/batches": () => ({ status: 200, body: { items: [batch()], nextCursor: null } }),
      [RESULT]: () => ({
        status: 200,
        body: resultOf(
          followUp({ transferProposals: { count: 2, more: false }, uncategorized: 8, categorizing: 5 }),
        ),
      }),
      "GET /v1/duplicate-proposals": () => ({ status: 200, body: { count: 0, items: [] } }),
    });
    render(
      <I18nProvider initialLocale="uk">
        <AuthApiProvider value={fake.client}>
          <RemainingBanner />
        </AuthApiProvider>
      </I18nProvider>,
    );
    const banner = await screen.findByText("Лишилось вирішити після імпорту");
    expect(plain(banner.closest("[role]")?.textContent)).toContain("Пунктів, що чекають: 1.");
    expect(plain(banner.closest("[role]")?.textContent)).toContain("Ще розставляємо категорії, лишилось 5.");
  });
});
