import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeApi, problem, renderAt, resetAuthState, type Call, type Reply } from "../auth/testing.tsx";
import { importPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import { POLLING } from "./useImportStep.ts";

/**
 * IMP-08@main-flows FR 7: the currency of each account on the step «Рахунки» — said with its ground, changeable, with the
 * effect shown before it is saved. The server part is a separate PR: every answer here is made up, synthetic data only.
 */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const ACC = "00000000-0000-4000-8000-000000000a01";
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

const reading = (
  currency: string | null,
  multiCurrency: boolean,
  currencyBasis: string,
  currencyBasisColumn: string | null = null,
) => ({ currency, multiCurrency, currencyBasis, currencyBasisColumn });

const row = (key: string, name: string, over: Record<string, unknown> = {}) => ({
  parts: [{ fileId: F1, key }],
  name,
  source: "column",
  currency: "UAH",
  currencies: ["UAH"],
  period: { from: "2023-01-10", to: "2025-11-20" },
  rowCount: 240,
  decision: null,
  accountId: null,
  into: null,
  awaitsConfirmation: false,
  ...over,
});

const WRONG = reading("EUR", false, "header", "Валюта операції");
const CHOSEN = reading("UAH", false, "chosen");
const travel = (r = WRONG, over: Record<string, unknown> = {}) =>
  row("t1", "Подорожі", { ...r, currencies: ["EUR", "PLN"], ...over });
const family = row("t2", "Родинна", {
  ...reading(null, true, "column", "Валюта рахунку"),
  currencies: ["UAH", "EUR"],
});
const savings = row("t3", "Заощадження", { ...reading(null, false, "unknown"), currencies: ["EUR"] });

const money = (amount: string, currency = "UAH") => ({ amount, currency });
const effect = (over: Record<string, unknown> = {}) => ({
  previous: WRONG,
  next: CHOSEN,
  rowsChanged: 12,
  rowsToAsk: 2,
  balanceCheck: "matches",
  examples: [
    {
      date: "2025-10-04",
      description: "Квитки",
      before: money("-48.00", "EUR"),
      after: money("-2236.80"),
      purchase: money("-48.00", "EUR"),
    },
    { date: "2025-10-19", description: "Готель", before: money("96.00", "EUR"), after: null, purchase: null },
  ],
  ...over,
});

const space = { name: "Дім", dataRegion: "eu", reportingCurrency: "UAH", timeZone: "Europe/Kyiv" };

type Handlers = Record<string, (c: Call) => Reply | Promise<Reply>>;
function api(rows: () => unknown[], over: Handlers = {}, accounts: unknown[] = []) {
  return fakeApi({
    [`GET /v1/import/batches/${BATCH}`]: () => ({ status: 200, body: batch }),
    [`GET /v1/import/batches/${BATCH}/accounts`]: () => ({ status: 200, body: { accounts: rows() } }),
    [`POST /v1/import/batches/${BATCH}/decisions`]: () => ({ status: 200, body: { version: 4 } }),
    [`POST /v1/import/batches/${BATCH}/account-currency/preview`]: () => ({ status: 200, body: effect() }),
    "GET /v1/accounts": () => ({ status: 200, body: { items: accounts, nextCursor: null } }),
    [`GET /v1/import/batches/${BATCH}/parse`]: () => ({
      status: 200,
      body: {
        batch: { id: BATCH, state: "needs-review" },
        progress: { pending: 0, parsed: 1, failed: 0 },
        files: [],
      },
    }),
    "GET /v1/space": () => ({ status: 200, body: space }),
    ...over,
  });
}

const posted = (calls: Call[], end: string) =>
  calls.filter((c) => c.method === "POST" && c.path.endsWith(end));
const decisions = (calls: Call[]) =>
  posted(calls, "/decisions").flatMap((c) => (c.body as { decisions: Record<string, unknown>[] }).decisions);
const rowOf = (name: string) => within(screen.getByRole("table")).getByText(name).closest("tr")!;
const closed = (button: HTMLElement) => button.getAttribute("aria-disabled") === "true";
/** The action of the currency line, by its real name (AC44 shows it is there when the currency can be changed). */
const CHANGE = /^(Змінити|Вказати) валюту рахунку/;
const next = () => screen.getByRole("button", { name: /^Далі: / });
const ready = () => screen.findByRole("heading", { name: "Рахунки з ваших файлів" });

async function openDialog(name: string, button = "Змінити") {
  await ready();
  const opener = screen.getByRole("button", { name: `${button} валюту рахунку ${name}` });
  opener.focus();
  fireEvent.click(opener);
  return { dialog: within(screen.getByRole("dialog")), opener };
}
type InDialog = ReturnType<typeof within>;
const pickOne = (dialog: InDialog) => fireEvent.click(dialog.getByRole("radio", { name: /В одній валюті/ }));
const openCurrencies = (dialog: InDialog) =>
  fireEvent.click(dialog.getByRole("button", { name: /^Валюта рахунку/ }));
function choose(dialog: InDialog, code: string) {
  pickOne(dialog);
  openCurrencies(dialog);
  // The list is long: the search narrows it first.
  fireEvent.change(document.querySelector('dialog input[role="combobox"]')!, { target: { value: code } });
  fireEvent.click(screen.getByRole("option", { name: new RegExp(`\\b${code}\\b`) }));
}

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
});
afterEach(cleanup);

describe("IMP-08@main-flows FR 7: the currency of an account", () => {
  it("IMP-08@main-flows AC44: every row says its currency and the ground, with «Змінити», for unknown «Вказати»; an inference is worded as one", async () => {
    const { client } = api(() => [travel(), family, savings]);
    renderAt(at, client);
    await ready();
    const one = within(rowOf("Подорожі"));
    expect(one.getByText("EUR · одна валюта")).toBeTruthy();
    expect(one.getByText("Припущення за заголовком колонки «Валюта операції»")).toBeTruthy();
    expect(one.getByRole("button", { name: "Змінити валюту рахунку Подорожі" })).toBeTruthy();
    const several = within(rowOf("Родинна"));
    expect(several.getByText("UAH, EUR · кілька валют")).toBeTruthy();
    expect(several.getByText("За колонкою «Валюта рахунку»")).toBeTruthy();
    expect(several.getByRole("button", { name: "Змінити валюту рахунку Родинна" })).toBeTruthy();
    const none = within(rowOf("Заощадження"));
    expect(none.getByText("Валюту рахунку не визначено")).toBeTruthy();
    expect(none.getByText("Файл не називає валюту рахунку")).toBeTruthy();
    expect(none.getByRole("button", { name: "Вказати валюту рахунку Заощадження" })).toBeTruthy();
  });

  it.each([
    ["equal-amounts", "EUR", null, "Припущення: суми в рядках збігаються"],
    ["header", "EUR", null, "Припущення за заголовком колонки"],
    ["column", "EUR", null, "За колонкою файлу"],
    ["chosen", "EUR", null, "Вказали ви"],
  ])("IMP-08@main-flows FR 7: the ground «%s» is worded", async (basis, currency, column, words) => {
    const { client } = api(() => [travel(reading(currency, false, basis, column))]);
    renderAt(at, client);
    await ready();
    expect(within(rowOf("Подорожі")).getByText(words)).toBeTruthy();
  });

  it("IMP-08@main-flows FR 7: while the server does not send the reading, the row has no currency line and no button", async () => {
    const { client } = api(() => [row("t1", "Подорожі")]);
    renderAt(at, client);
    await ready();
    expect(screen.queryByText(/одна валюта|кілька валют|не визначено/)).toBeNull();
    expect(screen.queryByRole("button", { name: CHANGE })).toBeNull();
  });

  it("IMP-08@main-flows AC45: an unknown currency has nothing preselected; the file's, the space's and every other supported currency are offered", async () => {
    const card = row("t1", "Картка", {
      ...reading(null, false, "unknown"),
      currency: null,
      currencies: ["EUR"],
    });
    const { client, calls } = api(() => [card]);
    renderAt(at, client);
    const { dialog } = await openDialog("Картка", "Вказати");
    expect(dialog.getAllByRole("radio").every((r) => r.getAttribute("aria-checked") !== "true")).toBe(true);
    expect(closed(dialog.getByRole("button", { name: "Перечитати файл з цим вибором" }))).toBe(true);
    expect(dialog.getAllByText(/^Щоб перечитати файл, виберіть/).length).toBeGreaterThan(0);
    pickOne(dialog);
    const field = dialog.getByRole("button", { name: /^Валюта рахунку/ });
    expect(field.textContent).not.toMatch(/EUR|UAH/);
    openCurrencies(dialog);
    const codes = within(screen.getByRole("listbox"))
      .getAllByRole("option")
      .map((o) => o.textContent!.match(/\b[A-Z]{3}\b/)![0]);
    expect(codes.slice(0, 2)).toEqual(["EUR", "UAH"]);
    expect(codes).toEqual(expect.arrayContaining(["USD", "PLN", "GBP", "CHF"]));
    expect(new Set(codes).size).toBe(codes.length);
    expect(posted(calls, "/preview")).toHaveLength(0);
  });

  it("ENG-05@engine FR 3: the codes of the column names are offered first, in the server's order, and none is selected", async () => {
    const card = row("t1", "Картка", {
      ...reading(null, false, "unknown"),
      currency: null,
      currencies: [],
      currencyHints: ["UAH", "EUR"],
    });
    const { client } = api(() => [card], {
      "GET /v1/space": () => ({ status: 200, body: { ...space, reportingCurrency: "CHF" } }),
    });
    renderAt(at, client);
    const { dialog } = await openDialog("Картка", "Вказати");
    const apply = () => dialog.getByRole("button", { name: "Перечитати файл з цим вибором" });
    expect(closed(apply())).toBe(true);
    pickOne(dialog);
    expect(dialog.getByRole("button", { name: /^Валюта рахунку/ }).textContent).not.toMatch(/UAH|EUR|CHF/);
    openCurrencies(dialog);
    const codes = within(screen.getByRole("listbox"))
      .getAllByRole("option")
      .map((o) => o.textContent!.match(/\b[A-Z]{3}\b/)![0]);
    expect(codes.slice(0, 3)).toEqual(["UAH", "EUR", "CHF"]);
    expect(codes.filter((c) => c === "UAH")).toHaveLength(1);
    expect(closed(apply())).toBe(true);
  });

  it("ENG-05@engine FR 3: a code of a column name a person cannot choose (XAU, BTC) is not offered first", async () => {
    const card = row("t1", "Картка", {
      ...reading(null, false, "unknown"),
      currency: null,
      currencies: [],
      currencyHints: ["XAU", "BTC", "EUR"],
    });
    const { client } = api(() => [card]);
    renderAt(at, client);
    const { dialog } = await openDialog("Картка", "Вказати");
    pickOne(dialog);
    openCurrencies(dialog);
    const codes = within(screen.getByRole("listbox"))
      .getAllByRole("option")
      .map((o) => o.textContent!.match(/\b[A-Z]{3}\b/)![0]);
    expect(codes[0]).toBe("EUR");
    expect(codes).not.toContain("XAU");
    expect(codes).not.toContain("BTC");
  });

  it("IMP-08@main-flows FR 7: a currency of a row added to this one is among the file's in the dialog and in the row's line", async () => {
    const card = row("t1", "Картка", { ...reading(null, true, "column"), currencies: ["EUR"] });
    const added = row("t2", "Злоті", { currency: "PLN", currencies: ["PLN"], decision: "merge", into: "t1" });
    const { client } = api(() => [card, added]);
    renderAt(at, client);
    await ready();
    expect(within(rowOf("Картка")).getByText("EUR, PLN · кілька валют")).toBeTruthy();
    const { dialog } = await openDialog("Картка");
    pickOne(dialog);
    openCurrencies(dialog);
    const codes = within(screen.getByRole("listbox"))
      .getAllByRole("option")
      .map((o) => o.textContent!.match(/\b[A-Z]{3}\b/)![0]);
    expect(codes.slice(0, 3)).toEqual(["EUR", "PLN", "UAH"]);
  });

  it("IMP-08@main-flows AC46: the choice shows what changes, samples, why, how it is read now, the balance and the questions; nothing is saved, «Скасувати» changes nothing", async () => {
    const { client, calls } = api(() => [travel()]);
    renderAt(at, client);
    const { dialog, opener } = await openDialog("Подорожі");
    await waitFor(() => expect(decisions(calls).length).toBeGreaterThan(0));
    const before = decisions(calls).length;
    choose(dialog, "UAH");
    await dialog.findByText("Зміниться транзакцій: 12 з 240");
    expect(posted(calls, "/preview")[0]!.body).toEqual({
      fileId: F1,
      account: "t1",
      currency: "UAH",
      multiCurrency: false,
    });
    const examples = within(dialog.getByRole("list", { name: "Приклади змін" })).getAllByRole("listitem");
    expect(examples).toHaveLength(2);
    expect(examples[0]!.textContent).toMatch(/Квитки.*48,00.*2\s236,80.*Покупка:.*48,00/);
    // What changed is highlighted, the purchase line is not.
    expect(examples[0]!.querySelector("del")!.textContent).toMatch(/^було .48,00/);
    expect(examples[0]!.querySelector("ins")!.textContent).toMatch(/^стало .?2\s236,80/);
    expect(examples[1]!.querySelector("del")!.textContent).toMatch(/^було ./);
    expect(examples[1]!.querySelector("ins")!.textContent).toBe("стало стане питанням");
    expect(dialog.getByText(/спиралася на заголовок колонки «Валюта операції»/)).toBeTruthy();
    expect(dialog.getByText("UAH · одна валюта. Вказали ви.")).toBeTruthy();
    expect(dialog.getByText("Залишок із файлу сходиться з новим прочитанням.")).toBeTruthy();
    expect(dialog.getByText("Рядків, що стануть питаннями на кроці «Перевірка»: 2")).toBeTruthy();
    // The order the person reads in: the count, why it was wrong, how it is read now, then the samples and the checks.
    const order = [
      dialog.getByText("Зміниться транзакцій: 12 з 240"),
      dialog.getByText("Чому було інакше:"),
      dialog.getByText("Тепер:"),
      dialog.getByRole("list", { name: "Приклади змін" }),
      dialog.getByText("Залишок із файлу сходиться з новим прочитанням."),
      dialog.getByText("Рядків, що стануть питаннями на кроці «Перевірка»: 2"),
    ];
    for (let i = 1; i < order.length; i++)
      expect(
        order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    fireEvent.click(dialog.getByRole("button", { name: "Скасувати" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(decisions(calls)).toHaveLength(before);
    expect(within(rowOf("Подорожі")).getByText("EUR · одна валюта")).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  it.each([
    ["differs", "Залишок із файлу не сходиться з новим прочитанням. Перевірте вибір."],
    ["unknown", "У файлі немає залишку, щоб перевірити вибір."],
  ])("IMP-08@main-flows AC46: the balance check %s is said", async (balanceCheck, words) => {
    const { client } = api(() => [travel()], {
      [`POST /v1/import/batches/${BATCH}/account-currency/preview`]: () => ({
        status: 200,
        body: effect({ balanceCheck }),
      }),
    });
    renderAt(at, client);
    const { dialog } = await openDialog("Подорожі");
    choose(dialog, "UAH");
    expect(await dialog.findByText(words)).toBeTruthy();
  });

  it("IMP-08@main-flows AC46: «У кількох валютах» is previewed without a currency; a choice that changes nothing says so", async () => {
    const same = effect({ previous: CHOSEN, next: CHOSEN, rowsChanged: 0, rowsToAsk: 0, examples: [] });
    const { client, calls } = api(() => [travel()], {
      [`POST /v1/import/batches/${BATCH}/account-currency/preview`]: () => ({ status: 200, body: same }),
    });
    renderAt(at, client);
    const { dialog } = await openDialog("Подорожі");
    fireEvent.click(dialog.getByRole("radio", { name: /У кількох валютах/ }));
    expect(await dialog.findByText("Транзакції не зміняться")).toBeTruthy();
    expect(dialog.queryByText("Чому було інакше:")).toBeNull();
    expect(posted(calls, "/preview")[0]!.body).toMatchObject({ currency: null, multiCurrency: true });
  });

  it("IMP-08@main-flows FR 7: the dialog shows that it counts, and after a failure offers to try again", async () => {
    let answer: (r: Reply) => void = () => {};
    let calls = 0;
    const { client } = api(() => [travel()], {
      [`POST /v1/import/batches/${BATCH}/account-currency/preview`]: () => {
        calls += 1;
        return calls === 1 ? new Promise<Reply>((r) => (answer = r)) : { status: 200, body: effect() };
      },
    });
    renderAt(at, client);
    const { dialog } = await openDialog("Подорожі");
    choose(dialog, "UAH");
    expect(await dialog.findByText("Рахуємо, що зміниться")).toBeTruthy();
    answer(problem(500, "INTERNAL"));
    expect(await dialog.findByText("Не вдалося порахувати, що зміниться")).toBeTruthy();
    expect(closed(dialog.getByRole("button", { name: "Перечитати файл з цим вибором" }))).toBe(true);
    fireEvent.click(dialog.getByRole("button", { name: "Спробувати ще раз" }));
    expect(await dialog.findByText("Зміниться транзакцій: 12 з 240")).toBeTruthy();
  });

  it.each([
    ["ACCOUNT_CURRENCY_MISMATCH", "У наявного рахунку інша валюта, і змінити її тут не можна"],
    ["SOMETHING_ELSE", "Цей вибір не підходить до файлу. Виберіть інший"],
  ])("IMP-08@main-flows FR 7: the refusal %s is said in plain words", async (issue, words) => {
    const { client } = api(() => [travel()], {
      [`POST /v1/import/batches/${BATCH}/account-currency/preview`]: () => {
        const refused = problem(422, "VALIDATION_FAILED") as { status: number; body: object };
        return { ...refused, body: { ...refused.body, errors: [{ pointer: "/currency", issue }] } };
      },
    });
    renderAt(at, client);
    const { dialog } = await openDialog("Подорожі");
    choose(dialog, "UAH");
    expect(await dialog.findByText(words)).toBeTruthy();
    expect(dialog.queryByText(issue)).toBeNull();
    expect(closed(dialog.getByRole("button", { name: "Перечитати файл з цим вибором" }))).toBe(true);
  });

  it("IMP-08@main-flows AC47: «Застосувати» saves the choice, reads the rows again, keeps the other rows' decisions, says «Вказали ви» and returns focus", async () => {
    let applied = false;
    const { client, calls } = api(() => [travel(applied ? CHOSEN : WRONG), family], {
      [`POST /v1/import/batches/${BATCH}/decisions`]: (c) => {
        const list = (c.body as { decisions: { kind: string }[] }).decisions;
        if (list.some((d) => d.kind === "account-currency")) applied = true;
        return { status: 200, body: { version: 4 } };
      },
    });
    renderAt(at, client);
    await ready();
    fireEvent.change(within(rowOf("Родинна")).getByRole("combobox", { name: /Що зробити з рахунком/ }), {
      target: { value: "skip" },
    });
    const { dialog, opener } = await openDialog("Подорожі");
    choose(dialog, "UAH");
    await dialog.findByText("Зміниться транзакцій: 12 з 240");
    fireEvent.click(dialog.getByRole("button", { name: "Перечитати файл з цим вибором" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(decisions(calls)).toContainEqual({
      kind: "account-currency",
      fileId: F1,
      account: "t1",
      currency: "UAH",
      multiCurrency: false,
    });
    const after = within(rowOf("Подорожі"));
    expect(after.getByText("UAH · одна валюта")).toBeTruthy();
    expect(after.getByText("Вказали ви")).toBeTruthy();
    const other = within(rowOf("Родинна")).getByRole("combobox", { name: /Що зробити з рахунком/ });
    expect((other as HTMLSelectElement).value).toBe("skip");
    await waitFor(() => expect(document.activeElement).toBe(opener));
  });

  /** The server while it reads a file again: the parse says `pending`, the rows answer 409 until it is done. */
  function reading_(until: () => number) {
    let left = 0;
    let asked = 0;
    const start = () => (left = until());
    const handlers: Handlers = {
      [`GET /v1/import/batches/${BATCH}/parse`]: () => {
        const pending = left > 0 ? 1 : 0;
        if (left > 0) left -= 1;
        return {
          status: 200,
          body: {
            batch: { id: BATCH, state: "needs-review" },
            progress: { pending, parsed: 1 - pending, failed: 0 },
            files: [],
          },
        };
      },
      [`GET /v1/import/batches/${BATCH}/accounts`]: () => {
        asked += 1;
        return left > 0
          ? problem(409, "BATCH_STATE_CONFLICT")
          : { status: 200, body: { accounts: [travel(applied ? CHOSEN : WRONG)] } };
      },
      [`POST /v1/import/batches/${BATCH}/decisions`]: (c) => {
        const list = (c.body as { decisions: { kind: string }[] }).decisions;
        if (list.some((d) => d.kind === "account-currency")) {
          applied = true;
          start();
        }
        return { status: 200, body: { version: 4 } };
      },
    };
    let applied = false;
    return { handlers, start, asked: () => asked };
  }
  async function applyUah() {
    const { dialog } = await openDialog("Подорожі");
    choose(dialog, "UAH");
    await dialog.findByText("Зміниться транзакцій: 12 з 240");
    fireEvent.click(dialog.getByRole("button", { name: "Перечитати файл з цим вибором" }));
  }
  const loadError = () => screen.queryByRole("button", { name: /Спробувати|Повторити/ });

  it("IMP-08@main-flows FR 7: while the server reads the file again after «Застосувати», the step waits and then shows the rows, with no error", async () => {
    POLLING.ms = 5;
    const server = reading_(() => 3);
    const { client } = api(() => [], server.handlers);
    renderAt(at, client);
    await ready();
    await applyUah();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(await screen.findByText("Вказали ви")).toBeTruthy();
    expect(loadError()).toBeNull();
  });

  it("IMP-08@main-flows FR 7: a read that does not end is the load error with a retry", async () => {
    POLLING.ms = 0;
    const server = reading_(() => Number.POSITIVE_INFINITY);
    const { client } = api(() => [], server.handlers);
    renderAt(at, client);
    await ready();
    await applyUah();
    await waitFor(() => expect(loadError()).toBeTruthy());
  });

  it("IMP-08@main-flows FR 7: a failed parse request after «Застосувати» ends the wait with the load error", async () => {
    POLLING.ms = 5;
    const server = reading_(() => Number.POSITIVE_INFINITY);
    let polls = 0;
    const at_ = `GET /v1/import/batches/${BATCH}/parse`;
    const parse = server.handlers[at_]!;
    let failing = false;
    server.handlers[at_] = (c) => {
      if (!failing) return parse(c);
      polls += 1;
      return problem(500, "INTERNAL");
    };
    const { client } = api(() => [], server.handlers);
    renderAt(at, client);
    await ready();
    failing = true;
    await applyUah();
    await waitFor(() => expect(loadError()).toBeTruthy());
    expect(polls).toBe(1);
  });

  it("IMP-08@main-flows FR 7: a parse answer that names nothing pending closes the dialog after «Застосувати»", async () => {
    // No `progress` at all: nothing is named as still being read.
    const { client } = api(() => [travel(WRONG)], {
      [`GET /v1/import/batches/${BATCH}/parse`]: () => ({ status: 200, body: { files: [] } }),
    });
    renderAt(at, client);
    await ready();
    await applyUah();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(loadError()).toBeNull();
  });

  it("IMP-08@main-flows FR 7: rows that cannot be read after the saved choice are the load error, not a failed save", async () => {
    let applied = false;
    const { client } = api(() => [travel()], {
      [`GET /v1/import/batches/${BATCH}/accounts`]: () => ({
        status: 200,
        body: applied ? {} : { accounts: [travel()] },
      }),
      [`POST /v1/import/batches/${BATCH}/decisions`]: (c) => {
        const list = (c.body as { decisions: { kind: string }[] }).decisions;
        if (list.some((d) => d.kind === "account-currency")) applied = true;
        return { status: 200, body: { version: 4 } };
      },
    });
    renderAt(at, client);
    await ready();
    await applyUah();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(loadError()).toBeTruthy());
    expect(screen.queryByText(/не вдалося зберегти вибір/)).toBeNull();
  });

  it("IMP-08@main-flows FR 6: «Рахунки» entered while a file is still read waits for it, with no error", async () => {
    POLLING.ms = 5;
    const server = reading_(() => 3);
    server.start();
    const { client } = api(() => [], server.handlers);
    renderAt(at, client);
    await ready();
    expect(screen.getByText("Подорожі")).toBeTruthy();
    expect(loadError()).toBeNull();
  });

  it("IMP-08@main-flows FR 6: leaving the step ends the wait: nothing more is asked", async () => {
    POLLING.ms = 20;
    const server = reading_(() => Number.POSITIVE_INFINITY);
    server.start();
    const { client, calls } = api(() => [], server.handlers);
    const polls = () => calls.filter((c) => c.path.endsWith("/parse")).length;
    renderAt(at, client);
    // It is waiting: the parse is asked again and again.
    await waitFor(() => expect(polls()).toBeGreaterThan(3));
    cleanup();
    await new Promise((r) => setTimeout(r, 50));
    const total = calls.length;
    await new Promise((r) => setTimeout(r, 100));
    expect(calls.length).toBe(total);
  });

  it("IMP-08@main-flows AC47: a save that fails keeps the dialog open with the reason and the row unchanged", async () => {
    const { client } = api(() => [travel()], {
      [`POST /v1/import/batches/${BATCH}/decisions`]: (c) =>
        (c.body as { decisions: { kind: string }[] }).decisions[0]!.kind === "account-currency"
          ? problem(500, "INTERNAL")
          : { status: 200, body: { version: 4 } },
    });
    renderAt(at, client);
    const { dialog } = await openDialog("Подорожі");
    choose(dialog, "UAH");
    await dialog.findByText("Зміниться транзакцій: 12 з 240");
    fireEvent.click(dialog.getByRole("button", { name: "Перечитати файл з цим вибором" }));
    expect(await dialog.findByText("Помилка: не вдалося зберегти вибір. Спробуйте ще раз.")).toBeTruthy();
    expect(within(rowOf("Подорожі")).getByText("EUR · одна валюта")).toBeTruthy();
  });

  it("IMP-08@main-flows AC48: a «Створити» row of unknown currency is not sent, the others are, and «Далі» names the reason and the action", async () => {
    const { client, calls } = api(() => [travel(), family, savings]);
    renderAt(at, client);
    await ready();
    await waitFor(() => expect(decisions(calls)).toHaveLength(2));
    expect(decisions(calls).map((d) => d.account)).toEqual(expect.arrayContaining(["t1", "t2"]));
    expect(within(rowOf("Заощадження")).getByText("Вкажіть валюту, щоб створити рахунок.")).toBeTruthy();
    expect(next().getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByText("Вкажіть валюту рахунку (Заощадження): кнопка «Вказати» в рядку")).toBeTruthy();
  });

  const account = (currencies: string[]) => ({
    id: ACC,
    kind: "current",
    group: "cash",
    name: "Мій рахунок",
    institution: null,
    number: null,
    status: "active",
    closedOn: null,
    source: "manual",
    updatedOn: "2026-11-01",
    favourite: false,
    hidden: false,
    includeInNetWorth: true,
    state: "active",
    inProfileCurrency: { total: null, approximate: false, unavailableCount: 0 },
    currencies: currencies.map((currency) => ({ currency })),
    creditCard: null,
  });

  it("IMP-08@main-flows AC49: «Це мій наявний» with a one-currency account takes its currency and says it cannot be replaced; a multi-currency one reads as several", async () => {
    const taken = travel(WRONG, { decision: "existing", accountId: ACC });
    const { client } = api(() => [taken], {}, [account(["UAH"])]);
    renderAt(at, client);
    await ready();
    const one = within(rowOf("Подорожі"));
    expect(one.getByText("UAH · одна валюта")).toBeTruthy();
    expect(one.getByText("Валюта наявного рахунку, замінити її не можна")).toBeTruthy();
    expect(one.queryByRole("button", { name: CHANGE })).toBeNull();
    cleanup();
    resetAuthState();
    const multi = api(() => [taken], {}, [account(["UAH", "EUR"])]);
    renderAt(at, multi.client);
    await ready();
    expect(within(rowOf("Подорожі")).getByText("UAH, EUR · кілька валют")).toBeTruthy();
    expect(screen.queryByRole("button", { name: CHANGE })).toBeNull();
  });

  it("IMP-08@main-flows AC49: «+ додати ще валюту» stays for «Це мій наявний», and with it the account reads as one in several currencies", async () => {
    const taken = travel(WRONG, { decision: "existing", accountId: ACC });
    const { client } = api(() => [taken], {}, [account(["UAH"])]);
    renderAt(at, client);
    await ready();
    const one = within(rowOf("Подорожі"));
    fireEvent.click(one.getByRole("checkbox", { name: "+ додати ще валюту EUR" }));
    expect(await one.findByText(/^UAH, EUR · кілька валют/)).toBeTruthy();
    expect(one.queryByRole("button", { name: CHANGE })).toBeNull();
  });

  it("IMP-08@main-flows AC49: a refused replacement of the existing account's currency is named in its row", async () => {
    const taken = travel(WRONG, { decision: "existing", accountId: ACC });
    const { client } = api(
      () => [taken],
      {
        [`POST /v1/import/batches/${BATCH}/decisions`]: () => ({
          status: 422,
          headers: { "content-type": "application/problem+json" },
          body: {
            type: "urn:willowsum:problem:import-decision-invalid",
            title: "Server text",
            code: "IMPORT_DECISION_INVALID",
            status: 422,
            errors: [{ in: "body", path: "decisions[0]", issue: "ACCOUNT_CURRENCY_MISMATCH" }],
          },
        }),
      },
      [account(["UAH"])],
    );
    renderAt(at, client);
    await ready();
    fireEvent.click(within(rowOf("Подорожі")).getByRole("checkbox", { name: "+ додати ще валюту EUR" }));
    await waitFor(() =>
      expect(rowOf("Подорожі").textContent).toContain(
        "у наявного рахунку інша валюта, і замінити її тут не можна",
      ),
    );
  });

  it("IMP-08@main-flows AC50: an account in one currency or in several asks no balance and sends none", async () => {
    const { client, calls } = api(() => [travel(), family]);
    renderAt(at, client);
    await ready();
    for (const name of ["Подорожі", "Родинна"]) {
      expect(within(rowOf(name)).queryAllByRole("textbox")).toEqual([]);
      expect(within(rowOf(name)).getByText("Залишок порахуємо з операцій")).toBeTruthy();
    }
    await waitFor(() => expect(decisions(calls)).toHaveLength(2));
    for (const d of decisions(calls)) expect(d).not.toHaveProperty("balances");
  });

  it("IMP-08@main-flows FR 7: the currencies of a row are said once, in its currency line; the decision says what will be made", async () => {
    const { client } = api(() => [family]);
    renderAt(at, client);
    await ready();
    const one = within(rowOf("Родинна"));
    expect(one.getByText("Буде створено один рахунок із залишком у кожній валюті.")).toBeTruthy();
    expect(rowOf("Родинна").textContent!.match(/UAH, EUR/g)).toHaveLength(1);
    expect(one.getByRole("radio", { name: "Один рахунок з гаманцями" })).toBeTruthy();
  });

  it("IMP-08@main-flows FR 7, FR 8: a balance in another currency than the account's one is neither offered nor sent", async () => {
    const offered = travel(WRONG, {
      suggestedBalance: { amount: "10.00", currency: "UAH", source: "statement", date: "2025-11-20" },
    });
    const { client, calls } = api(() => [offered]);
    renderAt(at, client);
    await ready();
    await waitFor(() => expect(decisions(calls)).toHaveLength(1));
    expect(decisions(calls)[0]).not.toHaveProperty("balances");
    expect(rowOf("Подорожі").textContent).not.toContain("З файлу");
  });

  it("IMP-08@main-flows AC49: «+ додати ще валюту» covers the currency of a row added to this one", async () => {
    const taken = travel(WRONG, { decision: "existing", accountId: ACC, currencies: ["EUR"] });
    const other = row("t2", "Злоті", { currency: "PLN", currencies: ["PLN"], decision: "merge", into: "t1" });
    const { client } = api(() => [taken, other], {}, [account(["EUR"])]);
    renderAt(at, client);
    await ready();
    expect(within(rowOf("Подорожі")).getByRole("checkbox", { name: "+ додати ще валюту PLN" })).toBeTruthy();
  });

  const taken = travel(WRONG, { decision: "existing", accountId: ACC, currencies: ["EUR"] });
  const added = (key: string, name: string, currency: string) =>
    row(key, name, { currency, currencies: [currency], decision: "merge", into: "t1" });

  it("IMP-08@main-flows AC49: «+ додати ще валюту» covers the currencies of every row added to this one", async () => {
    const { client } = api(() => [taken, added("t2", "Злоті", "PLN"), added("t3", "Долари", "USD")], {}, [
      account(["EUR"]),
    ]);
    renderAt(at, client);
    await ready();
    const one = within(rowOf("Подорожі"));
    expect(one.getByRole("checkbox", { name: "+ додати ще валюту PLN" })).toBeTruthy();
    expect(one.getByRole("checkbox", { name: "+ додати ще валюту USD" })).toBeTruthy();
  });

  it("IMP-08@main-flows AC49, AC50: a row with an added one, changed to «Створити», asks its one currency; back to the account, the added currency returns", async () => {
    const { client, calls } = api(() => [taken, added("t2", "Злоті", "PLN")], {}, [account(["EUR"])]);
    renderAt(at, client);
    await ready();
    const pick = (label: string, value: string) =>
      fireEvent.change(screen.getByRole("combobox", { name: label }), { target: { value } });
    pick("Що зробити з рахунком Подорожі", "create");
    await waitFor(() => expect(decisions(calls).at(-1)).toMatchObject({ account: "t1", action: "create" }));
    expect(rowOf("Подорожі").textContent).toContain("Злоті");
    expect(within(rowOf("Подорожі")).getByText("Залишок порахуємо з операцій")).toBeTruthy();
    expect(within(rowOf("Подорожі")).queryByRole("checkbox", { name: /додати ще валюту/ })).toBeNull();
    pick("Що зробити з рахунком Подорожі", "existing");
    pick("Наявний рахунок для Подорожі", ACC);
    expect(within(rowOf("Подорожі")).getByRole("checkbox", { name: "+ додати ще валюту PLN" })).toBeTruthy();
  });

  const closing = (amount: string, currency: string) => ({
    suggestedBalance: { amount, currency, source: "statement", date: "2025-11-20" },
  });
  it.each([
    ["another currency", travel(WRONG, closing("10.00", "EUR")), "Змінити"],
    ["an unknown currency", travel(reading(null, false, "unknown"), { currency: null }), "Вказати"],
  ])(
    "IMP-08@main-flows FR 7, FR 8: after %s is replaced, the file's closing balance in the chosen currency is offered and sent",
    async (_, first, button) => {
      let applied = false;
      const { client, calls } = api(
        () => [applied ? travel(CHOSEN, { currency: "UAH", ...closing("2500.00", "UAH") }) : first],
        {
          [`POST /v1/import/batches/${BATCH}/decisions`]: (c) => {
            const list = (c.body as { decisions: { kind: string }[] }).decisions;
            if (list.some((d) => d.kind === "account-currency")) applied = true;
            return { status: 200, body: { version: 4 } };
          },
        },
      );
      renderAt(at, client);
      const { dialog } = await openDialog("Подорожі", button);
      choose(dialog, "UAH");
      await dialog.findByText("Зміниться транзакцій: 12 з 240");
      fireEvent.click(dialog.getByRole("button", { name: "Перечитати файл з цим вибором" }));
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await waitFor(() =>
        expect(decisions(calls).at(-1)).toMatchObject({
          kind: "file-account",
          action: "create",
          balances: [{ currency: "UAH", amount: "2500.00" }],
        }),
      );
      expect(rowOf("Подорожі").textContent).toContain("З файлу");
    },
  );

  it("IMP-08@main-flows AC46: a late answer about the choice before is not shown for the new one", async () => {
    const answers: ((r: Reply) => void)[] = [];
    const { client } = api(() => [travel()], {
      [`POST /v1/import/batches/${BATCH}/account-currency/preview`]: () =>
        new Promise<Reply>((r) => answers.push(r)),
    });
    renderAt(at, client);
    const { dialog } = await openDialog("Подорожі");
    choose(dialog, "UAH");
    await waitFor(() => expect(answers).toHaveLength(1));
    fireEvent.click(dialog.getByRole("radio", { name: /У кількох валютах/ }));
    await waitFor(() => expect(answers).toHaveLength(2));
    answers[1]!({ status: 200, body: effect({ rowsChanged: 7 }) });
    await dialog.findByText("Зміниться транзакцій: 7 з 240");
    answers[0]!({ status: 200, body: effect({ rowsChanged: 12 }) });
    await new Promise((r) => setTimeout(r, 150));
    expect(dialog.getByText("Зміниться транзакцій: 7 з 240")).toBeTruthy();
  });

  it("IMP-08@main-flows AC48: the reason names a row without a name as the row does", async () => {
    const bare = row("t1", "", {
      name: null,
      ...reading(null, false, "unknown"),
      currencies: ["EUR"],
      decision: "create",
    });
    const { client } = api(() => [bare]);
    renderAt(at, client);
    await ready();
    expect(screen.getByText(/^Вкажіть валюту рахунку \([^)]+\)/)).toBeTruthy();
  });
});
