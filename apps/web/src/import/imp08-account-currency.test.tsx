import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeApi, renderAt, resetAuthState, type Call, type Reply } from "../auth/testing.tsx";
import { importPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";

/**
 * IMP-08@main-flows FR 7: the currency of each account on the step «Рахунки» — said with its ground. The server part is a separate PR: every answer here is made up, synthetic data only.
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
const travel = (r = WRONG, over: Record<string, unknown> = {}) =>
  row("t1", "Подорожі", { ...r, currencies: ["EUR", "PLN"], ...over });
const family = row("t2", "Родинна", {
  ...reading(null, true, "column", "Валюта рахунку"),
  currencies: ["UAH", "EUR"],
});
const savings = row("t3", "Заощадження", { ...reading(null, false, "unknown"), currencies: ["EUR"] });

const space = { name: "Дім", dataRegion: "eu", reportingCurrency: "UAH", timeZone: "Europe/Kyiv" };

type Handlers = Record<string, (c: Call) => Reply | Promise<Reply>>;
function api(rows: () => unknown[], over: Handlers = {}, accounts: unknown[] = []) {
  return fakeApi({
    [`GET /v1/import/batches/${BATCH}`]: () => ({ status: 200, body: batch }),
    [`GET /v1/import/batches/${BATCH}/accounts`]: () => ({ status: 200, body: { accounts: rows() } }),
    [`POST /v1/import/batches/${BATCH}/decisions`]: () => ({ status: 200, body: { version: 4 } }),
    "GET /v1/accounts": () => ({ status: 200, body: { items: accounts, nextCursor: null } }),
    "GET /v1/space": () => ({ status: 200, body: space }),
    ...over,
  });
}

const posted = (calls: Call[], end: string) =>
  calls.filter((c) => c.method === "POST" && c.path.endsWith(end));
const decisions = (calls: Call[]) =>
  posted(calls, "/decisions").flatMap((c) => (c.body as { decisions: Record<string, unknown>[] }).decisions);
const rowOf = (name: string) => within(screen.getByRole("table")).getByText(name).closest("tr")!;
const next = () => screen.getByRole("button", { name: /^Далі: / });
const ready = () => screen.findByRole("heading", { name: "Рахунки з ваших файлів" });

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
});
afterEach(cleanup);

describe("IMP-08@main-flows FR 7: the currency of an account", () => {
  it("IMP-08@main-flows FR 7: every row says its currency and the ground; an inference is worded as one", async () => {
    const { client } = api(() => [travel(), family, savings]);
    renderAt(at, client);
    await ready();
    const one = within(rowOf("Подорожі"));
    expect(one.getByText("EUR · одна валюта")).toBeTruthy();
    expect(one.getByText("Припущення за заголовком колонки «Валюта операції»")).toBeTruthy();
    const several = within(rowOf("Родинна"));
    expect(several.getByText("UAH, EUR · кілька валют")).toBeTruthy();
    expect(several.getByText("За колонкою «Валюта рахунку»")).toBeTruthy();
    const none = within(rowOf("Заощадження"));
    expect(none.getByText("Валюту рахунку не визначено")).toBeTruthy();
    expect(none.getByText("Файл не називає валюту рахунку")).toBeTruthy();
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

  it("IMP-08@main-flows FR 7: while the server does not send the reading, the row has no currency line", async () => {
    const { client } = api(() => [row("t1", "Подорожі")]);
    renderAt(at, client);
    await ready();
    expect(screen.queryByText(/одна валюта|кілька валют|не визначено/)).toBeNull();
  });

  it("IMP-08@main-flows FR 7, FR 8: a «Створити» row of unknown currency is not sent, the others are, and «Далі» is unavailable", async () => {
    const { client, calls } = api(() => [travel(), family, savings]);
    renderAt(at, client);
    await ready();
    await waitFor(() => expect(decisions(calls)).toHaveLength(2));
    expect(decisions(calls).map((d) => d.account)).toEqual(expect.arrayContaining(["t1", "t2"]));
    expect(within(rowOf("Заощадження")).getByText("Вкажіть валюту, щоб створити рахунок.")).toBeTruthy();
    expect(next().getAttribute("aria-disabled")).toBe("true");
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
    cleanup();
    resetAuthState();
    const multi = api(() => [taken], {}, [account(["UAH", "EUR"])]);
    renderAt(at, multi.client);
    await ready();
    expect(within(rowOf("Подорожі")).getByText("UAH, EUR · кілька валют")).toBeTruthy();
  });

  it("IMP-08@main-flows AC49: «+ додати ще валюту» stays for «Це мій наявний», and with it the account reads as one in several currencies", async () => {
    const taken = travel(WRONG, { decision: "existing", accountId: ACC });
    const { client } = api(() => [taken], {}, [account(["UAH"])]);
    renderAt(at, client);
    await ready();
    const one = within(rowOf("Подорожі"));
    fireEvent.click(one.getByRole("checkbox", { name: "+ додати ще валюту EUR" }));
    expect(await one.findByText(/^UAH, EUR · кілька валют/)).toBeTruthy();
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

  it("IMP-08@main-flows AC50: an account in one currency asks its balance in that currency only, an account in several one per currency", async () => {
    const { client, calls } = api(() => [travel(), family]);
    renderAt(at, client);
    await ready();
    expect(within(rowOf("Подорожі")).getAllByRole("textbox")).toHaveLength(1);
    expect(within(rowOf("Подорожі")).queryByText("PLN")).toBeNull();
    expect(within(rowOf("Родинна")).getAllByRole("textbox")).toHaveLength(2);
    await waitFor(() => expect(decisions(calls)).toHaveLength(2));
    const type = (name: string, i: number, value: string) => {
      const field = within(rowOf(name)).getAllByRole("textbox")[i]!;
      fireEvent.change(field, { target: { value } });
      fireEvent.blur(field);
    };
    type("Подорожі", 0, "12");
    type("Родинна", 0, "34");
    type("Родинна", 1, "56");
    const sent = (key: string) =>
      decisions(calls)
        .filter((d) => d.account === key)
        .at(-1)!.balances;
    await waitFor(() => {
      expect(sent("t1")).toEqual([{ amount: "12.00", currency: "EUR" }]);
      expect(sent("t2")).toEqual([
        { amount: "34.00", currency: "UAH" },
        { amount: "56.00", currency: "EUR" },
      ]);
    });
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
    expect(rowOf("Подорожі").textContent).not.toContain("З виписки");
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
    expect(within(rowOf("Подорожі")).getAllByRole("textbox")).toHaveLength(1);
    expect(within(rowOf("Подорожі")).queryByRole("checkbox", { name: /додати ще валюту/ })).toBeNull();
    pick("Що зробити з рахунком Подорожі", "existing");
    pick("Наявний рахунок для Подорожі", ACC);
    expect(within(rowOf("Подорожі")).getByRole("checkbox", { name: "+ додати ще валюту PLN" })).toBeTruthy();
  });
});
