import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { createAuthClient } from "../auth/api.ts";
import { plain, problem, renderAt, resetAuthState, type Reply, withTestSpace } from "../auth/testing.tsx";
import type { Account } from "./api.ts";
import type { AccountDetail } from "./card.ts";

/**
 * FIN-12@poc FR 12 (UI) — S-055 «Об'єднати рахунки» (canvas PocMoneyMergeAcc and its «Тексти» board) on
 * `POST /v1/accounts/{id}/merge`: the menu item of the card, the choice of the duplicate, the choice of the opening
 * balance (owner decision 2026-11-28) and the warning about transfers that stop being transfers. Synthetic data only.
 */
const eur = (amount: string) => ({ amount, currency: "EUR" });
const KEPT_ID = "00000000-0000-4000-8000-000000000001";
const DUP_ID = "00000000-0000-4000-8000-000000000002";
const OTHER_KIND_ID = "00000000-0000-4000-8000-000000000003";
const CREDIT_ID = "00000000-0000-4000-8000-000000000004";
const TODAY = "2026-11-28";
const at = `#/money/accounts/${KEPT_ID}`;

function detail(over: Partial<AccountDetail> = {}): AccountDetail {
  return {
    id: KEPT_ID,
    kind: "current",
    group: "cash",
    name: "Поточний",
    institution: { name: "monobank", country: "UA" },
    number: { last4: "4417", masked: "••4417" },
    note: null,
    status: "active",
    closedOn: null,
    source: "manual",
    openedOn: "2021-03-14",
    owners: [],
    currencies: [{ currency: "EUR", balance: eur("5200.00"), balanceDate: TODAY }],
    adjustments: [],
    savings: null,
    deposit: null,
    creditCard: null,
    loan: null,
    ...over,
  } as AccountDetail;
}

function row(id: string, name: string, over: Partial<Account> = {}): Account {
  return {
    id,
    kind: "current",
    group: "cash",
    name,
    institution: { name: "ПриватБанк", country: "UA" },
    number: { last4: "1180", masked: "••1180" },
    status: "active",
    closedOn: null,
    source: "import",
    updatedOn: TODAY,
    inProfileCurrency: { total: eur("18400.00"), approximate: false, unavailableCount: 0 },
    currencies: [{ currency: "EUR", amount: eur("18400.00"), equivalent: null }],
    creditCard: null,
    loan: null,
    ...over,
  } as Account;
}

type Handler = Reply | ((url: URL, body: unknown) => Reply | Promise<Reply>);
interface Sent {
  readonly method: string;
  readonly url: URL;
  readonly body: unknown;
}

function api(over: Record<string, Handler> = {}) {
  const sent: Sent[] = [];
  const handlers: Record<string, Handler> = {
    [`GET /v1/accounts/${KEPT_ID}`]: { status: 200, body: detail() },
    "GET /v1/transactions": {
      status: 200,
      body: { items: [], page: 1, pageSize: 25, count: 0, from: 0, to: 0, summary: null },
    },
    "GET /v1/recurring/payments": { status: 200, body: { items: [] } },
    "GET /v1/accounts": {
      status: 200,
      body: {
        items: [
          row(KEPT_ID, "Поточний", { source: "manual" }),
          row(DUP_ID, "Дубль з виписки"),
          row(OTHER_KIND_ID, "Ощадний", { kind: "savings" }),
          row(CREDIT_ID, "Картка", { kind: "credit-card", group: "credit" }),
        ],
        nextCursor: null,
      },
    },
    [`POST /v1/accounts/${KEPT_ID}/merge`]: { status: 200, body: { account: detail(), warnings: [] } },
    ...over,
  };
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    const text = request.method === "GET" ? "" : await request.text();
    const body: unknown = text ? JSON.parse(text) : undefined;
    sent.push({ method: request.method, url, body });
    const handler = handlers[`${request.method} ${url.pathname}`];
    const reply = typeof handler === "function" ? await handler(url, body) : handler;
    if (reply === undefined || reply === "network") return new Response(null, { status: 599 });
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json", ...reply.headers },
    });
  };
  return { client: createAuthClient(withTestSpace(fetchImpl as typeof fetch)), sent };
}

const merges = (sent: readonly Sent[]) =>
  sent.filter((s) => s.method === "POST" && s.url.pathname.endsWith("/merge"));

async function openMerge() {
  fireEvent.click(await screen.findByRole("button", { name: "Ще дії" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Об’єднати з іншим рахунком" }));
  return screen.findByRole("dialog", { name: "Об’єднати «Поточний» з…" });
}

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});

describe("FIN-12@poc FR 12 S-055 «Об'єднати рахунки»", () => {
  it("FIN-12@poc FR 12: the dialog lists only active accounts of the same group and kind; the kept account is not offered", async () => {
    renderAt(at, api().client);
    const dialog = await openMerge();
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    const radios = await within(dialog).findAllByRole("radio");
    expect(radios).toHaveLength(1);
    expect(plain(dialog.textContent)).toContain("Дубль з виписки ··1180");
    expect(plain(dialog.textContent)).toContain("ПриватБанк · EUR · 18 400,00 €");
    expect(plain(dialog.textContent)).toContain("Можна об’єднати лише рахунки тієї ж групи (готівкові).");
    expect(within(dialog).queryByText(/Ощадний/)).toBeNull();
    expect(within(dialog).queryByText(/Картка/)).toBeNull();
  });

  it("FIN-12@poc FR 12: while the accounts are read the dialog shows rows of the list (Е-5 rule 5), not bars of text", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((r) => (release = r));
    renderAt(
      at,
      api({
        "GET /v1/accounts": async () => {
          await gate;
          return {
            status: 200,
            body: { items: [row(KEPT_ID, "Поточний", { source: "manual" })], nextCursor: null },
          };
        },
      }).client,
    );
    const dialog = await openMerge();
    expect(dialog.querySelectorAll(".ws-skeleton-row")).toHaveLength(3);
    expect(dialog.querySelector("[aria-busy='true']")).toBeTruthy();
    release();
    expect(await within(dialog).findByText(/Немає іншого активного рахунку/)).toBeTruthy();
    expect(dialog.querySelector(".ws-skeleton-row")).toBeNull();
  });

  it("FIN-12@poc FR 12: a pair with no other account of the group and kind says so and cannot be merged", async () => {
    renderAt(
      at,
      api({
        "GET /v1/accounts": { status: 200, body: { items: [row(KEPT_ID, "Поточний")], nextCursor: null } },
      }).client,
    );
    const dialog = await openMerge();
    await within(dialog).findByText("Немає іншого активного рахунку тієї ж групи й типу.");
    expect(within(dialog).queryByRole("button", { name: "Об’єднати" })).toBeNull();
  });

  it("FIN-12@poc FR 12: «Об'єднати» without a chosen account sends nothing and asks to choose", async () => {
    const fake = api();
    renderAt(at, fake.client);
    const dialog = await openMerge();
    await within(dialog).findAllByRole("radio");
    fireEvent.click(within(dialog).getByRole("button", { name: "Об’єднати" }));
    expect(await within(dialog).findByText(/Оберіть рахунок, з яким об’єднати\./)).toBeTruthy();
    expect(merges(fake.sent)).toHaveLength(0);
  });

  it("FIN-12@poc AC8: the chosen duplicate is merged into the open account in one request and the card reads again", async () => {
    const fake = api();
    renderAt(at, fake.client);
    const dialog = await openMerge();
    fireEvent.click(await within(dialog).findByRole("radio"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Об’єднати" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(merges(fake.sent).map((s) => s.body)).toEqual([{ mergeAccountId: DUP_ID }]);
    await waitFor(() =>
      expect(
        fake.sent.filter((s) => s.method === "GET" && s.url.pathname === `/v1/accounts/${KEPT_ID}`),
      ).toHaveLength(2),
    );
  });

  it("FIN-12@poc AC20: different opening balances of a manual and an imported account — the dialog asks, «manual» is the default", async () => {
    const fake = api({
      [`POST /v1/accounts/${KEPT_ID}/merge`]: (_url, body) =>
        (body as { openingBalance?: string }).openingBalance
          ? { status: 200, body: { account: detail(), warnings: [] } }
          : problem(409, "ACCOUNT_MERGE_OPENING_CHOICE_REQUIRED"),
    });
    renderAt(at, fake.client);
    const dialog = await openMerge();
    fireEvent.click(await within(dialog).findByRole("radio"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Об’єднати" }));
    const question = await within(dialog).findByRole("group", {
      name: "Початкові залишки рахунків різні. Який залишити?",
    });
    const options = within(question).getAllByRole("radio") as HTMLInputElement[];
    expect(options.map((o) => plain(o.closest("label")?.textContent))).toEqual([
      "Залишок рахунку, створеного вручну",
      "Залишок рахунку з імпорту",
      "Сума обох залишків",
    ]);
    expect(options.map((o) => o.checked)).toEqual([true, false, false]);
    fireEvent.click(options[2]!);
    fireEvent.click(within(dialog).getByRole("button", { name: "Об’єднати" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(merges(fake.sent).map((s) => s.body)).toEqual([
      { mergeAccountId: DUP_ID },
      { mergeAccountId: DUP_ID, openingBalance: "sum" },
    ]);
  });

  const withAmounts = (openingChoices: unknown, over: Record<string, Handler> = {}) => {
    const refusal = problem(409, "ACCOUNT_MERGE_OPENING_CHOICE_REQUIRED");
    if (typeof refusal === "string") throw new Error(refusal);
    return api({
      [`POST /v1/accounts/${KEPT_ID}/merge`]: (_url, body) =>
        (body as { openingBalance?: string }).openingBalance
          ? problem(500, "INTERNAL")
          : { ...refusal, body: { ...(refusal.body as object), openingChoices } },
      ...over,
    });
  };
  const ask = async () => {
    const dialog = await openMerge();
    fireEvent.click(await within(dialog).findByRole("radio"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Об’єднати" }));
    const question = await within(dialog).findByRole("group", {
      name: "Початкові залишки рахунків різні. Який залишити?",
    });
    return { dialog, question };
  };

  it("FIN-12@PoC AC20: each choice shows its own amount and «Сума обох залишків» the ready result; after a failed merge they stay", async () => {
    renderAt(
      at,
      withAmounts([
        { choice: "manual", amounts: [eur("-1000")] },
        { choice: "import", amounts: [eur("1200.5")] },
        { choice: "sum", amounts: [eur("200.5")] },
      ]).client,
    );
    const { dialog, question } = await ask();
    const names = ["Залишок рахунку, створеного вручну", "Залишок рахунку з імпорту", "Сума обох залишків"];
    const amounts = ["−1 000,00 €", "1 200,50 €", "200,50 €"];
    const shown = () =>
      within(question)
        .getAllByRole("radio")
        .map((o) =>
          [...o.closest("label")!.querySelectorAll("b, .amerge-amount")].map((e) => plain(e.textContent)),
        );
    expect(shown()).toEqual(names.map((n, i) => [n, amounts[i]]));
    // The amount is part of the choice's accessible name.
    expect(within(question).getByRole("radio", { name: /Сума обох залишків\s+200,50\s€/ })).toBeTruthy();
    fireEvent.click(within(question).getByRole("radio", { name: /Сума обох/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Об’єднати" }));
    await within(dialog).findByText("Помилка. Не вдалося об’єднати рахунки. Спробуйте ще раз.");
    expect(shown()).toEqual(names.map((n, i) => [n, amounts[i]]));
    expect((within(question).getByRole("radio", { name: /Сума обох/ }) as HTMLInputElement).checked).toBe(
      true,
    );
  });

  it("FIN-12@PoC AC20: accounts that share several currencies — every currency's amount under its choice", async () => {
    const usd = (amount: string) => ({ amount, currency: "USD" });
    renderAt(
      at,
      withAmounts([
        { choice: "manual", amounts: [eur("10"), usd("7")] },
        { choice: "import", amounts: [eur("0"), usd("7")] },
        { choice: "sum", amounts: [eur("10"), usd("14")] },
      ]).client,
    );
    const { question } = await ask();
    expect(
      [...question.querySelectorAll(".amerge-amounts")].map((e) =>
        [...e.querySelectorAll(".amerge-amount")].map((x) => plain(x.textContent)),
      ),
    ).toEqual([
      ["10,00 €", "7,00 $"],
      ["0,00 €", "7,00 $"],
      ["10,00 €", "14,00 $"],
    ]);
  });

  it("FIN-12@PoC AC8: once an account is picked the dialog says which one stays, which leaves the list, and that it cannot be undone", async () => {
    renderAt(at, api().client);
    const dialog = await openMerge();
    const radio = await within(dialog).findByRole("radio");
    expect(plain(dialog.textContent)).not.toContain("зникне зі списку");
    fireEvent.click(radio);
    expect(plain(dialog.textContent)).toContain(
      "Лишиться «Поточний ··4417», а «Дубль з виписки ··1180» зникне зі списку рахунків. Скасувати об’єднання не можна.",
    );
  });

  it("FIN-12@PoC FR 12: the balance in an account's row is marked as today's; an unknown one is a dash without the mark", async () => {
    renderAt(
      at,
      api({
        "GET /v1/accounts": {
          status: 200,
          body: {
            items: [
              row(DUP_ID, "Дубль з виписки"),
              row(OTHER_KIND_ID, "Без суми", {
                inProfileCurrency: { total: null, approximate: false, unavailableCount: 1 },
              }),
            ],
            nextCursor: null,
          },
        },
      }).client,
    );
    const dialog = await openMerge();
    await within(dialog).findAllByRole("radio");
    expect(
      [...dialog.querySelectorAll(".aclose-option-body .ws-muted")].map((e) => plain(e.textContent)),
    ).toEqual(["ПриватБанк · EUR · 18 400,00 € зараз", "ПриватБанк · EUR · —"]);
  });

  it.each([
    ["manual", "import", ["Поточний ··4417", "Дубль з виписки ··1180", ""]],
    ["import", "manual", ["Дубль з виписки ··1180", "Поточний ··4417", ""]],
  ] as const)(
    "FIN-12@PoC AC20: the open account is «%s», the other «%s» — «manual» and «import» name their account, the sum none",
    async (kept, merged, expected) => {
      renderAt(
        at,
        withAmounts([], {
          [`GET /v1/accounts/${KEPT_ID}`]: { status: 200, body: detail({ source: kept }) },
          "GET /v1/accounts": {
            status: 200,
            body: { items: [row(DUP_ID, "Дубль з виписки", { source: merged })], nextCursor: null },
          },
        }).client,
      );
      const { question } = await ask();
      const described = within(question)
        .getAllByRole("radio")
        .map((o) => {
          const id = o.getAttribute("aria-describedby");
          return id ? plain(document.getElementById(id)?.textContent) : "";
        });
      expect(described).toEqual(expected);
    },
  );

  describe("FIN-12@PoC AC20: the answer belongs to the account it was sent for", () => {
    const SECOND_ID = "00000000-0000-4000-8000-000000000005";
    /** Two duplicates; every merge request waits for its `answer`. */
    const held = () => {
      const answers: ((reply: Reply) => void)[] = [];
      const fake = api({
        "GET /v1/accounts": {
          status: 200,
          body: {
            items: [row(DUP_ID, "Дубль з виписки"), row(SECOND_ID, "Інший дубль")],
            nextCursor: null,
          },
        },
        [`POST /v1/accounts/${KEPT_ID}/merge`]: () => new Promise<Reply>((resolve) => answers.push(resolve)),
      });
      return { ...fake, answers };
    };
    const question = () => {
      const refusal = problem(409, "ACCOUNT_MERGE_OPENING_CHOICE_REQUIRED");
      if (typeof refusal === "string") throw new Error(refusal);
      const openingChoices = [
        { choice: "manual", amounts: [eur("1000")] },
        { choice: "import", amounts: [eur("1200.5")] },
      ];
      return { ...refusal, body: { ...(refusal.body as object), openingChoices } };
    };
    const radio = (dialog: HTMLElement, name: RegExp) =>
      within(dialog).getByRole("radio", { name }) as HTMLInputElement;
    /** A person's click: unlike `fireEvent`, `click()` does nothing on a disabled control, as in a browser. */
    const press = (el: HTMLElement) => act(() => el.click());
    /** Sends the merge with the first duplicate, then tries to pick the second while the request runs. */
    const switchInFlight = async (fake: ReturnType<typeof held>) => {
      renderAt(at, fake.client);
      const dialog = await openMerge();
      fireEvent.click(await within(dialog).findByRole("radio", { name: /Дубль з виписки/ }));
      fireEvent.click(within(dialog).getByRole("button", { name: "Об’єднати" }));
      await waitFor(() => expect(fake.answers).toHaveLength(1));
      press(radio(dialog, /Інший дубль/));
      return dialog;
    };

    it("FIN-12@PoC AC20: another account cannot be picked while the request runs, so the amounts stand under their own pair; after it, a new pick asks anew", async () => {
      const fake = held();
      const dialog = await switchInFlight(fake);
      fake.answers[0]!(question());
      const first = await within(dialog).findByRole("radio", { name: /створеного вручну/ });
      expect(plain(dialog.textContent)).toContain("а «Дубль з виписки ··1180» зникне");
      expect(plain(first.closest("label")?.textContent)).toContain("1 000,00 €");

      // The opening balance cannot change under a running merge either.
      fireEvent.click(within(dialog).getByRole("button", { name: "Об’єднати" }));
      await waitFor(() => expect(fake.answers).toHaveLength(2));
      press(radio(dialog, /з імпорту/));
      expect(radio(dialog, /створеного вручну/).checked).toBe(true);
      fake.answers[1]!(problem(500, "INTERNAL"));
      await within(dialog).findByText(/Не вдалося об’єднати рахунки/);

      press(radio(dialog, /Інший дубль/));
      expect(radio(dialog, /Інший дубль/).checked).toBe(true);
      expect(plain(dialog.textContent)).not.toContain("1 000,00 €");
      fireEvent.click(within(dialog).getByRole("button", { name: "Об’єднати" }));
      await waitFor(() => expect(fake.answers).toHaveLength(3));
      expect(merges(fake.sent).map((s) => s.body)).toEqual([
        { mergeAccountId: DUP_ID },
        { mergeAccountId: DUP_ID, openingBalance: "manual" },
        { mergeAccountId: SECOND_ID },
      ]);
    });

    it("FIN-12@PoC AC20: a refusal that arrives late names the account it was sent for", async () => {
      const fake = held();
      const dialog = await switchInFlight(fake);
      fake.answers[0]!({
        status: 400,
        body: {
          type: "x",
          title: "x",
          status: 400,
          code: "VALIDATION_FAILED",
          errors: [{ path: "mergeAccountId", issue: "other_entries" }],
        },
      });
      const alert = await within(dialog).findByRole("alert");
      expect(plain(alert.textContent)).toContain("Дубль з виписки");
      expect(plain(alert.textContent)).not.toContain("Інший дубль");
    });

    it("FIN-12@PoC AC20: a success that arrives late is about the account the dialog still shows", async () => {
      const fake = held();
      const dialog = await switchInFlight(fake);
      expect(radio(dialog, /Дубль з виписки/).checked).toBe(true);
      fake.answers[0]!({
        status: 200,
        body: { account: detail(), warnings: [{ code: "internal_transfers_dissolved", count: 1 }] },
      });
      const done = await screen.findByRole("dialog", { name: "Рахунки об’єднано" });
      expect(plain(done.textContent)).toContain("Дубль з виписки");
    });
  });

  it("FIN-12@poc AC20: two accounts of one source name the choices by role — «kept» (default), «merged», «sum»", async () => {
    renderAt(
      at,
      api({
        "GET /v1/accounts": {
          status: 200,
          body: {
            items: [
              row(KEPT_ID, "Поточний", { source: "manual" }),
              row(DUP_ID, "Другий", { source: "manual" }),
            ],
            nextCursor: null,
          },
        },
        [`POST /v1/accounts/${KEPT_ID}/merge`]: problem(409, "ACCOUNT_MERGE_OPENING_CHOICE_REQUIRED"),
      }).client,
    );
    const dialog = await openMerge();
    fireEvent.click(await within(dialog).findByRole("radio"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Об’єднати" }));
    const question = await within(dialog).findByRole("group", {
      name: "Початкові залишки рахунків різні. Який залишити?",
    });
    const options = within(question).getAllByRole("radio") as HTMLInputElement[];
    expect(options.map((o) => plain(o.closest("label")?.textContent))).toEqual([
      "Залишок рахунку «Поточний», що лишається",
      "Залишок рахунку «Другий», що зливається",
      "Сума обох залишків",
    ]);
    expect(options[0]!.checked).toBe(true);
  });

  it("FIN-12@poc FR 12: the dialog warns that a transfer between the two accounts stops being a transfer", async () => {
    renderAt(at, api().client);
    const dialog = await openMerge();
    fireEvent.click(await within(dialog).findByRole("radio"));
    const notes = within(dialog)
      .getAllByRole("note")
      .map((n) => plain(n.textContent));
    expect(notes).toContain(
      "Переказ між цими двома рахунками перестане бути переказом: обидві його сторони опиняться на одному рахунку. Інші перекази рахунку «Дубль з виписки» перейдуть на рахунок, що лишається.",
    );
  });

  it("FIN-12@poc FR 12: dissolved transfers reported by the server are shown with their count before the dialog is closed", async () => {
    renderAt(
      at,
      api({
        [`POST /v1/accounts/${KEPT_ID}/merge`]: {
          status: 200,
          body: { account: detail(), warnings: [{ code: "internal_transfers_dissolved", count: 3 }] },
        },
      }).client,
    );
    const dialog = await openMerge();
    fireEvent.click(await within(dialog).findByRole("radio"));
    fireEvent.click(within(dialog).getByRole("button", { name: "Об’єднати" }));
    const done = await screen.findByRole("dialog", { name: "Рахунки об’єднано" });
    expect(plain(done.textContent)).toContain(
      "Перекази між цими рахунками перестали бути переказами. Їх було: 3.",
    );
    fireEvent.click(within(done).getByRole("button", { name: "Готово" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("FIN-12@poc FR 12: a refusal is shown in the dialog (pending postings, unmovable records, any other) and the dialog stays", async () => {
    const reply: { current: Reply } = { current: problem(409, "ACCOUNT_POSTINGS_PENDING") };
    renderAt(at, api({ [`POST /v1/accounts/${KEPT_ID}/merge`]: () => reply.current }).client);
    const dialog = await openMerge();
    fireEvent.click(await within(dialog).findByRole("radio"));
    const go = () => fireEvent.click(within(dialog).getByRole("button", { name: "Об’єднати" }));
    go();
    await within(dialog).findByText(
      "Помилка. Частина транзакцій рахунків ще проводиться — спробуйте за хвилину.",
    );
    reply.current = {
      status: 400,
      body: {
        type: "x",
        title: "x",
        status: 400,
        code: "VALIDATION_FAILED",
        errors: [{ path: "mergeAccountId", issue: "other_entries" }],
      },
    };
    go();
    await within(dialog).findByText(/є події активів, іпотеки чи оренди, які не переносяться/);
    reply.current = problem(500, "INTERNAL");
    go();
    await within(dialog).findByText("Помилка. Не вдалося об’єднати рахунки. Спробуйте ще раз.");
    expect(within(dialog).getByText(/Код:/)).toBeTruthy();
    expect(screen.getByRole("dialog")).toBe(dialog);
  });

  it("FIN-12@poc FR 12: Escape closes the dialog and the focus returns to «Ще дії»", async () => {
    renderAt(at, api().client);
    const more = await screen.findByRole("button", { name: "Ще дії" });
    await openMerge();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(more));
  });
});

describe("FIN-12@poc FR 12: nothing to merge with", () => {
  it("FIN-12@poc FR 12: with no account to merge with the dialog says what is missing and what to do, and does not explain merging", async () => {
    renderAt(
      at,
      api({
        "GET /v1/accounts": { status: 200, body: { items: [row(KEPT_ID, "Поточний")], nextCursor: null } },
      }).client,
    );
    const dialog = await openMerge();
    await within(dialog).findByText(/виберіть «Закрити рахунок» у меню «…»/);
    expect(plain(dialog.textContent)).toContain("Немає іншого активного рахунку тієї ж групи й типу.");
    expect(plain(dialog.textContent)).not.toContain("Можна об’єднати лише");
    expect(plain(dialog.textContent)).not.toContain("Перекази між");
    expect(within(dialog).queryByRole("button", { name: "Об’єднати" })).toBeNull();
  });
});
