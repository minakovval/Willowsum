import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import {
  plain,
  problem,
  renderAt,
  resetAuthState,
  SUPPORT_ID,
  fakeApi,
  type Reply,
} from "../auth/testing.tsx";
import type { AccountDetail } from "./card.ts";

/**
 * FIN-12@poc FR 4 «Реквізити», the terms of a loan, on S-054 «Налаштування рахунку» (canvas V2-S054), with BUD-19 FR 9
 * «Ставка змінна». The other sections of S-054 are not built. Synthetic data only.
 */
const ID = "00000000-0000-4000-8000-000000000001";
const PAGE = `#/money/accounts/${ID}/settings`;
const CARD = `#/money/accounts/${ID}`;
const GET = `GET /v1/accounts/${ID}`;
const PATCH = `PATCH /v1/accounts/${ID}/details`;
const eur = (amount: string) => ({ amount, currency: "EUR" });

type Loan = NonNullable<AccountDetail["loan"]>;
const terms = (over: Partial<Loan> = {}): Loan =>
  ({
    annualRate: "9.9000",
    monthlyPayment: eur("310.00"),
    rateVariable: false,
    debt: eur("4100.00"),
    termsMissing: false,
    ...over,
  }) as Loan;

function detail(over: Partial<AccountDetail> = {}): AccountDetail {
  return {
    id: ID,
    kind: "loan",
    group: "credit",
    name: "Автокредит",
    institution: { name: "Ощадбанк", country: "UA" },
    number: { last4: "4417", masked: "••4417" },
    note: null,
    status: "active",
    closedOn: null,
    source: "manual",
    openedOn: "2024-03-14",
    owners: [],
    currencies: [{ currency: "EUR", balance: eur("-4100.00"), balanceDate: "2027-01-01", balanceSet: true }],
    adjustments: [],
    savings: null,
    deposit: null,
    creditCard: null,
    loan: terms(),
    ...over,
  } as AccountDetail;
}

function api(over: Partial<AccountDetail> = {}, handlers: Record<string, Reply> = {}) {
  const account = detail(over);
  return fakeApi({
    [GET]: { status: 200, body: account },
    [PATCH]: { status: 200, body: account },
    ...handlers,
  });
}
const patches = (calls: { method: string; body: unknown }[]) =>
  calls.filter((c) => c.method === "PATCH").map((c) => c.body);
const rate = () => screen.findByRole("textbox", { name: /^Ставка, % річних/ }) as Promise<HTMLInputElement>;
const payment = () => screen.getByRole("textbox", { name: /^Щомісячний платіж/ }) as HTMLInputElement;
const variable = () => screen.getByRole("checkbox", { name: "Ставка змінна" }) as HTMLInputElement;
const save = () => screen.getByRole("button", { name: "Зберегти" });
const type = (field: HTMLInputElement, value: string) => {
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
};

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});

describe("FIN-12@poc FR 4: «Реквізити» of a loan", () => {
  it("FIN-12@poc FR 4: «Кредит» shows the rate, the monthly payment in the account's currency, «Ставка змінна» and that the new rate and payment hold from today", async () => {
    renderAt(PAGE, api().client);
    expect((await rate()).value).toBe("9,9");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Налаштування рахунку");
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Реквізити");
    expect(plain(payment().value)).toBe("310,00");
    expect(screen.getByRole("main").textContent).toContain("€");
    expect(variable().checked).toBe(false);
    expect(screen.getByRole("main").textContent).toContain("Нові ставка і платіж діють від сьогодні.");
    const crumbs = screen.getByRole("navigation", { name: "Хлібні крихти" });
    expect(within(crumbs).getByRole("link", { name: "Автокредит" }).getAttribute("href")).toBe(CARD);
    expect(screen.getByRole("main").textContent).toContain("Автокредит · Ощадбанк · ··4417");
    expect(document.title).toContain("Налаштування рахунку");
    expect(screen.getByRole("link", { name: "Скасувати" }).getAttribute("href")).toBe(CARD);
    // Nothing is changed yet: «Зберегти» waits and the page says why (UX guide 7.7).
    expect(save().getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByRole("main").textContent).toContain("Змін немає");
  });

  it("FIN-12@poc AC10: 9,9 % → 8,5 % sends only the rate; the page says the new rate and payment hold from today", async () => {
    const fake = api({}, { [PATCH]: { status: 200, body: detail({ loan: terms({ annualRate: "8.5" }) }) } });
    renderAt(PAGE, fake.client);
    type(await rate(), "8,5");
    fireEvent.click(save());
    expect(await screen.findByText("Збережено. Нові ставка і платіж діють від сьогодні.")).toBeTruthy();
    expect(patches(fake.calls)).toEqual([{ annualRate: "8.5" }]);
    expect((await rate()).value).toBe("8,5");
    expect(save().getAttribute("aria-disabled")).toBe("true");
  });

  it("FIN-12@poc AC10: after the save «Борги» reads the debts again and shows 8,5 %", async () => {
    let now = "9.9";
    const fake = fakeApi({
      [GET]: () => ({ status: 200, body: detail({ loan: terms({ annualRate: now }) }) }),
      [PATCH]: () => {
        now = "8.5";
        return { status: 200, body: detail({ loan: terms({ annualRate: now }) }) };
      },
      "GET /v1/debts": () => ({
        status: 200,
        body: {
          debts: [
            {
              accountId: ID,
              kind: "loan",
              name: "Автокредит",
              balance: eur("4100.00"),
              annualRate: now,
              monthlyPayment: eur("310.00"),
              cardMonthlyAmount: null,
              note: null,
              termsMissing: false,
              base: {
                status: "paid",
                months: 15,
                payoffMonth: "2028-04",
                totalInterest: eur("262.10"),
                schedule: [],
                cappedOneOffs: [],
              },
              progress: { paidPercent: 34, remainingMonths: 15, plan: { status: "none", amount: null } },
              plan: null,
            },
          ],
        },
      }),
    });
    window.localStorage.setItem("ws.view.liabilities", "table");
    renderAt(PAGE, fake.client);
    type(await rate(), "8,5");
    fireEvent.click(save());
    await screen.findByText("Збережено. Нові ставка і платіж діють від сьогодні.");
    window.location.hash = "#/planning/debts";
    const row = (await screen.findByText("Автокредит", { selector: "td *, td, th *, th" })).closest("tr")!;
    expect(plain(within(row).getByText(/8,5/).textContent)).toBe("8,5 %");
  });

  it("FIN-12@poc FR 4: a new payment and «Ставка змінна» are sent as they are, without the rate", async () => {
    const fake = api();
    renderAt(PAGE, fake.client);
    await rate();
    type(payment(), "1 250,5");
    fireEvent.click(variable());
    fireEvent.click(save());
    await waitFor(() =>
      expect(patches(fake.calls)).toEqual([{ monthlyPayment: "1250.50", rateVariable: true }]),
    );
  });

  it("FIN-12@poc FR 4: the same rate written another way is not a change", async () => {
    renderAt(PAGE, api().client);
    type(await rate(), "9,90");
    expect(save().getAttribute("aria-disabled")).toBe("true");
  });

  it("FIN-12@poc FR 4: a loan without terms — «Додайте ставку і платіж», empty fields that can be filled one by one", async () => {
    const fake = api({ loan: terms({ annualRate: null, monthlyPayment: null, termsMissing: true }) });
    renderAt(PAGE, fake.client);
    expect((await rate()).value).toBe("");
    expect(payment().value).toBe("");
    expect(screen.getByRole("main").textContent).toContain("Додайте ставку і платіж");
    expect((await rate()).getAttribute("aria-required")).toBeNull();
    expect(screen.getByRole("main").textContent).toContain("Можна зберегти й одне з двох.");
    type(await rate(), "12");
    fireEvent.click(save());
    await waitFor(() => expect(patches(fake.calls)).toEqual([{ annualRate: "12" }]));
  });

  it("FIN-12@poc FR 4: a stored rate or payment cannot be cleared; a wrong value is told by its field and nothing is sent", async () => {
    const fake = api();
    renderAt(PAGE, fake.client);
    expect((await rate()).getAttribute("aria-required")).toBe("true");
    expect(payment().getAttribute("aria-required")).toBe("true");
    type(await rate(), "");
    type(payment(), "");
    expect(plain(screen.getByRole("main").textContent)).toContain("Ставку не можна прибрати");
    expect(plain(screen.getByRole("main").textContent)).toContain("Платіж не можна прибрати");
    fireEvent.click(save());
    type(await rate(), "101");
    type(payment(), "0");
    expect(plain(screen.getByRole("main").textContent)).toContain("Введіть ставку від 0 до 100");
    expect(plain(screen.getByRole("main").textContent)).toContain("Введіть платіж, більший за нуль.");
    fireEvent.click(save());
    expect(patches(fake.calls)).toEqual([]);
    expect(document.activeElement).toBe(await rate());
  });

  it("FIN-12@poc FR 4: «Зберегти» with a wrong payment alone moves the focus to the payment", async () => {
    renderAt(PAGE, api().client);
    await rate();
    type(payment(), "0");
    save().focus();
    fireEvent.click(save());
    expect(document.activeElement).toBe(payment());
  });

  it("FIN-12@poc FR 4: after the server's field errors the focus goes to the first field in error", async () => {
    const invalid = problem(400, "VALIDATION_FAILED") as Exclude<Reply, "network">;
    const refused = (...paths: string[]): Reply => ({
      ...invalid,
      body: { ...(invalid.body as object), errors: paths.map((path) => ({ path, issue: "invalid" })) },
    });
    let paths = ["annualRate", "monthlyPayment"];
    const fake = fakeApi({ [GET]: { status: 200, body: detail() }, [PATCH]: () => refused(...paths) });
    renderAt(PAGE, fake.client);
    type(await rate(), "8,5");
    type(payment(), "320");
    const first = await rate();
    save().focus();
    fireEvent.click(save());
    await waitFor(() => expect(document.activeElement).toBe(first));
    expect(first.getAttribute("aria-invalid")).toBe("true");

    paths = ["monthlyPayment"];
    save().focus();
    fireEvent.click(save());
    await waitFor(() => expect(document.activeElement).toBe(payment()));
    expect(payment().getAttribute("aria-invalid")).toBe("true");
  });

  it("FIN-12@poc FR 4: the server's field errors stand by their fields and what was typed stays", async () => {
    const invalid = problem(400, "VALIDATION_FAILED") as Exclude<Reply, "network">;
    const fake = api(
      {},
      {
        [PATCH]: {
          ...invalid,
          body: {
            ...(invalid.body as object),
            errors: [
              { path: "annualRate", issue: "invalid" },
              { path: "monthlyPayment", issue: "invalid" },
            ],
          },
        },
      },
    );
    renderAt(PAGE, fake.client);
    type(await rate(), "8,5");
    type(payment(), "320");
    fireEvent.click(save());
    await waitFor(() => expect(payment().getAttribute("aria-invalid")).toBe("true"));
    expect((await rate()).getAttribute("aria-invalid")).toBe("true");
    expect((await rate()).value).toBe("8,5");
    expect(plain(payment().value)).toBe("320,00");
  });

  it("FIN-12@poc FR 4: a failed save is told with its code, keeps the input and can be repeated", async () => {
    let fail = true;
    const fake = fakeApi({
      [GET]: { status: 200, body: detail() },
      [PATCH]: () =>
        fail
          ? problem(500, "INTERNAL")
          : { status: 200, body: detail({ loan: terms({ annualRate: "8.5" }) }) },
    });
    renderAt(PAGE, fake.client);
    type(await rate(), "8,5");
    fireEvent.click(save());
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Не вдалося зберегти");
    expect(alert.textContent).toContain(SUPPORT_ID);
    expect((await rate()).value).toBe("8,5");
    fail = false;
    fireEvent.click(save());
    expect(await screen.findByText("Збережено. Нові ставка і платіж діють від сьогодні.")).toBeTruthy();
  });

  it("FIN-12@poc FR 4: leaving with unsaved terms asks first; «Не зберігати» goes to the card", async () => {
    const fake = api();
    renderAt(PAGE, fake.client);
    type(await rate(), "8,5");
    // jsdom does not follow links: the address «Скасувати» names (checked above) is set here.
    window.location.hash = CARD;
    const dialog = await screen.findByRole("alertdialog", { name: "Зберегти зміни?" });
    expect(dialog.textContent).toContain("Рахунок не збережено.");
    fireEvent.click(within(dialog).getByRole("button", { name: "Не зберігати" }));
    await waitFor(() => expect(window.location.hash).toBe(CARD));
    expect(patches(fake.calls)).toEqual([]);
  });

  it("FIN-12@poc FR 4: «Зберегти» of the question saves and goes where the person was heading", async () => {
    const fake = api({}, { [PATCH]: { status: 200, body: detail({ loan: terms({ annualRate: "8.5" }) }) } });
    renderAt(PAGE, fake.client);
    type(await rate(), "8,5");
    window.location.hash = CARD;
    const dialog = await screen.findByRole("alertdialog", { name: "Зберегти зміни?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(window.location.hash).toBe(CARD));
    expect(patches(fake.calls)).toEqual([{ annualRate: "8.5" }]);
  });

  it("FIN-12@poc FR 4: loading shows a skeleton; a failed load offers a retry with the code", async () => {
    let fail = true;
    const fake = fakeApi({
      [GET]: () => (fail ? problem(500, "INTERNAL") : { status: 200, body: detail() }),
    });
    renderAt(PAGE, fake.client);
    expect(document.querySelector("[aria-busy='true']")).toBeTruthy();
    const retry = await screen.findByRole("button", { name: "Спробувати ще раз" });
    expect(screen.getByRole("main").textContent).toContain(SUPPORT_ID);
    fail = false;
    fireEvent.click(retry);
    expect((await rate()).value).toBe("9,9");
  });

  it("FIN-12@poc FR 4: an account that is not found is «Не знайдено»", async () => {
    renderAt(PAGE, fakeApi({ [GET]: problem(404, "NOT_FOUND") }).client);
    expect(await screen.findByRole("heading", { level: 1, name: /Не знайдено|не знайдено/ })).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
  });

  it("FIN-12@poc FR 4: a credit card has no rate here (BUD-19); one sentence and a link to «План погашення»", async () => {
    renderAt(PAGE, api({ kind: "credit-card", name: "Visa Gold", loan: null }).client);
    const link = await screen.findByRole("link", { name: "План погашення" });
    expect(link.getAttribute("href")).toBe("#/planning/debts/plan");
    expect(screen.getByRole("main").textContent).toContain(
      "Суму «Гасити щомісяця» задають у «Плані погашення».",
    );
    expect(screen.getByRole("main").textContent).not.toContain("Ставки для кредитної картки");
    expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Зберегти" })).toBeNull();
  });

  it("FIN-12@poc FR 4: another type has nothing to change here and links to the card of the account", async () => {
    renderAt(PAGE, api({ kind: "current", group: "cash", name: "Щоденний", loan: null }).client);
    const link = await screen.findByRole("link", { name: "Відкрити рахунок" });
    expect(link.getAttribute("href")).toBe(CARD);
    expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Зберегти" })).toBeNull();
  });

  it("FIN-12@poc FR 8: a closed loan shows its terms read only and says why", async () => {
    renderAt(PAGE, api({ status: "closed", closedOn: "2026-12-01" }).client);
    expect((await rate()).readOnly).toBe(true);
    expect(payment().readOnly).toBe(true);
    expect(variable().disabled).toBe(true);
    expect(screen.getByRole("main").textContent).toContain("Рахунок закрито");
    expect(screen.queryByRole("button", { name: "Зберегти" })).toBeNull();
  });
});

describe("FIN-12@poc FR 4: «Налаштування рахунку» in «…»", () => {
  const open = async () => {
    fireEvent.click(await screen.findByRole("button", { name: "Ще дії" }));
    return screen.getAllByRole("menuitem").map((i) => i.textContent);
  };

  it("FIN-12@poc FR 4: the card of a loan opens the settings from «…»", async () => {
    renderAt(CARD, api().client);
    expect((await open())[0]).toBe("Налаштування рахунку");
    fireEvent.click(screen.getByRole("menuitem", { name: "Налаштування рахунку" }));
    await waitFor(() => expect(window.location.hash).toBe(PAGE));
  });

  it("FIN-12@poc FR 4: other types have no such item while their sections are not built (UX-09@PoC FR 14)", async () => {
    renderAt(CARD, api({ kind: "current", group: "cash", loan: null }).client);
    expect(await open()).not.toContain("Налаштування рахунку");
  });
});
