import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { HideAmountsProvider } from "@willowsum/ui";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider } from "../auth/api.ts";
import {
  fakeApi,
  plain,
  problem,
  renderAt,
  resetAuthState,
  type Call,
  type Reply,
} from "../auth/testing.tsx";
import { RECURRING } from "../routing/routes.ts";
import { findLoadError } from "../testing/findError.ts";
import { dateText, pickDate } from "../testing/pickDate.ts";
import { EditRecurringPaymentPage } from "./EditRecurringPaymentPage.tsx";

/**
 * BUD-07@poc FR 23: «Змінити платіж» (the approved picture of 2026-12-31, «Додати сторінку зміни»). Synthetic data;
 * today is 2026-12-31 in Kyiv.
 */
const ID = "d0000000-0000-4000-8000-000000000001";
const ACC_CARD = "9b0e7a6e-0000-4000-8000-000000000001";
const ACC_CURRENT = "9b0e7a6e-0000-4000-8000-000000000002";
const ACC_CLOSED = "9b0e7a6e-0000-4000-8000-000000000004";
const CAT_SUBS = "c0000000-0000-4000-8000-000000000001";
const CAT_HIDDEN = "c0000000-0000-4000-8000-000000000002";
const CAT_SALARY = "c0000000-0000-4000-8000-000000000003";

const LIST = "#/planning/recurring";
const EDIT = `#/planning/recurring/${ID}/edit`;

function payment(over: Record<string, unknown> = {}) {
  return {
    id: ID,
    name: "Спортзал",
    type: "expense",
    frequency: "month",
    expectedAmount: { amount: "42", currency: "EUR" },
    anchorDate: "2026-12-31",
    nextDate: "2027-01-31",
    endDate: null,
    categoryId: null,
    accountId: ACC_CURRENT,
    merchantId: null,
    source: "manual",
    subscription: false,
    variable: false,
    createdOn: "2026-11-01",
    version: 3,
    ...over,
  };
}

function account(id: string, name: string, last4: string, over: Record<string, unknown> = {}) {
  return {
    id,
    name,
    kind: "current",
    status: "active",
    number: { last4 },
    currencies: [{ currency: "EUR" }],
    loan: null,
    ...over,
  };
}

const category = (id: string, name: string, kind: string, hidden = false) => ({ id, name, kind, hidden });

type Handler = Reply | ((call: Call) => Reply | Promise<Reply>);
function api(
  current: Record<string, unknown> = {},
  over: Record<string, Handler> = {},
  accounts: unknown[] = [],
) {
  return fakeApi({
    [`GET /v1/recurring/payments/${ID}`]: { status: 200, body: payment(current) },
    [`PATCH /v1/recurring/payments/${ID}`]: { status: 200, body: payment(current) },
    "GET /v1/recurring/payments": { status: 200, body: { items: [payment(current)] } },
    "GET /v1/recurring/proposals": { status: 200, body: { items: [], more: false, noCounterparty: false } },
    "GET /v1/recurring/statuses": { status: 200, body: { items: [] } },
    "GET /v1/accounts": {
      status: 200,
      body: {
        items: [account(ACC_CARD, "Кредитна", "9021"), account(ACC_CURRENT, "Поточний", "4417"), ...accounts],
        nextCursor: null,
      },
    },
    "GET /v1/categories": {
      status: 200,
      body: {
        groups: [
          {
            categories: [
              category(CAT_SUBS, "Підписки", "expense"),
              category(CAT_HIDDEN, "Стара категорія", "expense", true),
              category(CAT_SALARY, "Зарплата", "income"),
            ],
          },
        ],
      },
    },
    ...over,
  });
}

const open = async (client: ReturnType<typeof fakeApi>["client"]) => {
  renderAt(EDIT, client);
  await screen.findByRole("button", { name: "Зберегти" });
};
const field = (name: RegExp) => screen.getByRole<HTMLInputElement>("textbox", { name });
const select = (name: RegExp) => screen.getByRole<HTMLSelectElement>("combobox", { name });
const chosen = (name: RegExp) => select(name).selectedOptions[0]?.textContent ?? "";
const type = (name: RegExp, value: string) => fireEvent.change(field(name), { target: { value } });
const save = () => fireEvent.click(screen.getByRole("button", { name: "Зберегти" }));
const patches = (calls: Call[]) => calls.filter((c) => c.method === "PATCH");
const back = () => waitFor(() => expect(window.location.hash).toBe(LIST));

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-12-31T10:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("BUD-07@poc FR 23: «Змінити платіж»", () => {
  it("BUD-07@poc FR 23: the page has its crumbs, heading, the filled form and the sentence about future charges", async () => {
    await open(api().client);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Змінити платіж «Спортзал»");
    const crumbs = within(screen.getByRole("navigation", { name: "Хлібні крихти" })).getAllByRole("listitem");
    expect(crumbs.map((c) => c.textContent)).toEqual([
      "Планування",
      "Регулярні платежі",
      "Змінити платіж «Спортзал»",
    ]);
    expect(field(/^Назва/).value).toBe("Спортзал");
    expect(field(/^Сума/).value).toBe("42,00");
    expect(field(/^Валюта/).value).toBe("EUR");
    expect(screen.getByRole<HTMLInputElement>("radio", { name: "Витрата" }).checked).toBe(true);
    expect(select(/^Частота/).value).toBe("month");
    expect(plain(dateText("Рахувати списання від"))).toContain("31 груд. 2026");
    expect(select(/^Категорія/).value).toBe("");
    expect(chosen(/^Рахунок/)).toBe("Поточний ··4417");
    const note = screen.getByText("Зміни діють для майбутніх списань. Уже сплачені лишаться як були.");
    const button = screen.getByRole("button", { name: "Зберегти" });
    expect(note.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("BUD-07@poc FR 23: in English the amount is filled as «42.00»", async () => {
    window.location.hash = EDIT;
    const child = { id: "editRecurring", parent: RECURRING, path: "", title: "page.editRecurring" } as const;
    render(
      <I18nProvider initialLocale="en">
        <HideAmountsProvider initialHidden={false}>
          <AuthApiProvider value={api().client}>
            <EditRecurringPaymentPage child={child} />
          </AuthApiProvider>
        </HideAmountsProvider>
      </I18nProvider>,
    );
    await screen.findByRole("button", { name: "Save" });
    expect(field(/^Amount/).value).toBe("42.00");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Edit payment “Спортзал”");
  });

  it("BUD-07@poc FR 23: a saved change sends only the changed field and the version read, then the list says so", async () => {
    const { client, calls } = api();
    await open(client);
    type(/^Сума/, "45,00");
    save();
    await back();
    expect(patches(calls)).toEqual([
      expect.objectContaining({ body: { amount: { amount: "45.00", currency: "EUR" }, version: 3 } }),
    ]);
    expect(await screen.findByText("«Спортзал» змінено.")).toBeTruthy();
  });

  it("BUD-07@poc FR 23: a new anchor date, frequency and no account are sent alone", async () => {
    const { client, calls } = api();
    await open(client);
    pickDate("Рахувати списання від", "2027-01-15");
    fireEvent.change(select(/^Частота/), { target: { value: "year" } });
    fireEvent.change(select(/^Рахунок/), { target: { value: "" } });
    save();
    await back();
    expect(patches(calls)[0]!.body).toEqual({
      anchorDate: "2027-01-15",
      frequency: "year",
      accountId: null,
      version: 3,
    });
  });

  it.each([
    ["nothing was touched", () => undefined],
    ["the same amount was typed another way", () => type(/^Сума/, "42")],
    [
      "the type was switched there and back",
      () => {
        fireEvent.click(screen.getByRole("radio", { name: "Дохід" }));
        fireEvent.click(screen.getByRole("radio", { name: "Витрата" }));
      },
    ],
  ])("BUD-07@poc FR 23: «Зберегти» returns to the list without a request when %s", async (_name, act) => {
    const { client, calls } = api({ categoryId: CAT_SUBS });
    await open(client);
    act();
    save();
    await back();
    expect(patches(calls)).toEqual([]);
    expect(screen.queryByText("«Спортзал» змінено.")).toBeNull();
  });

  it("BUD-07@poc FR 23: a hidden category and a closed account stay chosen and are not sent", async () => {
    const { client, calls } = api({ categoryId: CAT_HIDDEN, accountId: ACC_CLOSED }, {}, [
      account(ACC_CLOSED, "Старий", "1111", { status: "closed" }),
    ]);
    await open(client);
    expect(chosen(/^Категорія/)).toBe("Стара категорія");
    expect(chosen(/^Рахунок/)).toBe("Старий ··1111");
    type(/^Назва/, "Басейн");
    save();
    await back();
    expect(patches(calls)[0]!.body).toEqual({ name: "Басейн", version: 3 });
  });

  it("BUD-07@poc FR 23: a category and an account the lists do not have are still shown as chosen", async () => {
    const { client } = api({ categoryId: "c0000000-0000-4000-8000-000000000099", accountId: ACC_CLOSED });
    await open(client);
    expect(select(/^Категорія/).value).toBe("c0000000-0000-4000-8000-000000000099");
    expect(chosen(/^Категорія/)).toBe("Теперішня категорія");
    expect(select(/^Рахунок/).value).toBe(ACC_CLOSED);
    expect(chosen(/^Рахунок/)).toBe("Теперішній рахунок");
  });

  it("BUD-07@poc FR 23: an untouched amount with three decimals and an odd currency do not block a new name", async () => {
    // The list after the save is empty: showing such a currency there is not what is checked here.
    const { client, calls } = api(
      { expectedAmount: { amount: "12.345", currency: "XBTC" } },
      { "GET /v1/recurring/payments": { status: 200, body: { items: [] } } },
    );
    await open(client);
    expect(field(/^Сума/).value).toBe("12,345");
    type(/^Назва/, "Басейн");
    save();
    await back();
    expect(patches(calls)[0]!.body).toEqual({ name: "Басейн", version: 3 });
  });

  it("BUD-07@poc FR 23: a touched amount is checked as in «Додати вручну»", async () => {
    const { client, calls } = api();
    await open(client);
    type(/^Сума/, "12,345");
    // As on «Додати вручну»: the button waits, the reason names the field, and the field says so once left.
    const button = screen.getByRole("button", { name: "Зберегти" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(button.getAttribute("aria-describedby")!)!.textContent).toContain(
      "Щоб продовжити, виправте: Сума",
    );
    fireEvent.blur(field(/^Сума/));
    await waitFor(() => expect(field(/^Сума/).getAttribute("aria-invalid")).toBe("true"));
    save();
    expect(patches(calls)).toEqual([]);
  });

  it("BUD-07@poc FR 23: a field the server refuses is marked and keeps what was typed", async () => {
    const refusal = problem(400, "VALIDATION_FAILED");
    Object.assign((refusal as { body: object }).body, { errors: [{ path: "name", code: "invalid" }] });
    await open(api({}, { [`PATCH /v1/recurring/payments/${ID}`]: refusal }).client);
    type(/^Назва/, "Басейн");
    save();
    await waitFor(() => expect(field(/^Назва/).getAttribute("aria-invalid")).toBe("true"));
    expect(field(/^Назва/).value).toBe("Басейн");
    expect(screen.getByText("Вкажіть назву до 60 символів.")).toBeTruthy();
    expect(window.location.hash).toBe(EDIT);
  });

  it("BUD-07@poc FR 23: a version conflict is said; «Оновити» re-reads, keeps the typed input and saves on the new version", async () => {
    let version = 3;
    const { client, calls } = api(
      {},
      {
        [`GET /v1/recurring/payments/${ID}`]: () => ({
          status: 200,
          body: payment(version === 3 ? {} : { version, frequency: "quarter" }),
        }),
        [`PATCH /v1/recurring/payments/${ID}`]: (call) =>
          (call.body as { version: number }).version === 5
            ? { status: 200, body: payment({ version: 6 }) }
            : problem(409, "VERSION_CONFLICT"),
      },
    );
    await open(client);
    type(/^Сума/, "45,00");
    version = 5;
    save();
    const alert = await screen.findByRole("alert");
    expect(plain(alert.textContent)).toContain(
      "Платіж змінено в іншому вікні. Оновіть дані: введене вами лишиться.",
    );
    expect(field(/^Сума/).value).toBe("45,00");
    fireEvent.click(within(alert).getByRole("button", { name: "Оновити" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(field(/^Сума/).value).toBe("45,00");
    expect(select(/^Частота/).value).toBe("quarter");
    expect(
      screen.getByText(
        "Дані оновлено. Ваші незбережені зміни лишилися, перевірте й збережіть. Змінено в іншому вікні: Частота.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Взяти збережене/ })).toBeNull();
    save();
    await back();
    expect(patches(calls).at(-1)!.body).toEqual({
      amount: { amount: "45.00", currency: "EUR" },
      version: 5,
    });
  });

  /** Another window saves `other` while the person edits; «Зберегти» meets the conflict, then «Оновити». */
  const conflictWith = async (other: Record<string, unknown>, edit: () => void) => {
    let saved: Record<string, unknown> = {};
    const made = api(
      {},
      {
        [`GET /v1/recurring/payments/${ID}`]: () => ({ status: 200, body: payment(saved) }),
        [`PATCH /v1/recurring/payments/${ID}`]: (call) =>
          (call.body as { version: number }).version === 5
            ? { status: 200, body: payment({ version: 6 }) }
            : problem(409, "VERSION_CONFLICT"),
      },
    );
    await open(made.client);
    edit();
    saved = { version: 5, ...other };
    save();
    fireEvent.click(within(await screen.findByRole("alert")).getByRole("button", { name: "Оновити" }));
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    return made;
  };
  const savedLine = () => plain(document.querySelector(".rec-form-saved")?.textContent ?? "");
  const take = (name: string) =>
    fireEvent.click(screen.getByRole("button", { name: `Взяти збережене: ${name}` }));

  it("BUD-07@poc FR 23: a field changed here and elsewhere shows the saved value and takes it on request", async () => {
    const { calls } = await conflictWith(
      { name: "Басейн", expectedAmount: { amount: "47", currency: "EUR" } },
      () => {
        type(/^Сума/, "45,00");
        type(/^Назва/, "Йога");
      },
    );
    expect(field(/^Сума/).value).toBe("45,00");
    expect(field(/^Назва/).value).toBe("Йога");
    const lines = [...document.querySelectorAll(".rec-form-saved")].map((e) => plain(e.textContent));
    expect(lines).toEqual(["Збережено: БасейнВзяти збережене", "Збережено: 47,00 €Взяти збережене"]);
    expect(
      screen.getByText("Дані оновлено. Ваші незбережені зміни лишилися, перевірте й збережіть."),
    ).toBeTruthy();
    take("Сума");
    expect(field(/^Сума/).value).toBe("47,00");
    expect(screen.queryByRole("button", { name: "Взяти збережене: Сума" })).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(field(/^Сума/)));
    expect(field(/^Назва/).value).toBe("Йога");
    save();
    await back();
    expect(patches(calls).at(-1)!.body).toEqual({ name: "Йога", version: 5 });
  });

  it("BUD-07@poc FR 23: the amount and the currency are one value: both are taken together", async () => {
    await conflictWith({ expectedAmount: { amount: "42", currency: "USD" } }, () => type(/^Сума/, "45,00"));
    expect(savedLine()).toContain("42,00 $");
    expect(field(/^Валюта/).value).toBe("EUR");
    take("Сума");
    expect(field(/^Сума/).value).toBe("42,00");
    expect(field(/^Валюта/).value).toBe("USD");
  });

  it("BUD-07@poc FR 23: a choice changed in both windows is named by its words", async () => {
    await conflictWith({ frequency: "quarter", accountId: null }, () => {
      fireEvent.change(select(/^Частота/), { target: { value: "year" } });
      fireEvent.change(select(/^Рахунок/), { target: { value: ACC_CARD } });
    });
    const lines = [...document.querySelectorAll(".rec-form-saved")].map((e) => plain(e.textContent));
    expect(lines).toEqual([
      "Збережено: щокварталуВзяти збережене",
      "Збережено: Рахунок не вказаноВзяти збережене",
    ]);
    take("Частота");
    expect(select(/^Частота/).value).toBe("quarter");
    expect(select(/^Рахунок/).value).toBe(ACC_CARD);
  });

  it("BUD-07@poc FR 23: the same change made in both windows asks nothing", async () => {
    await conflictWith({ expectedAmount: { amount: "45", currency: "EUR" } }, () => {
      type(/^Сума/, "45,00");
      type(/^Назва/, "Йога");
    });
    expect(document.querySelector(".rec-form-saved")).toBeNull();
    expect(
      screen.getByText("Дані оновлено. Ваші незбережені зміни лишилися, перевірте й збережіть."),
    ).toBeTruthy();
  });

  it("BUD-07@poc FR 23: the form says which fields are required", async () => {
    await open(api().client);
    expect(plain(document.querySelector(".rec-form .ws-form-hint")?.textContent ?? "")).toBe(
      "Поля з * обов’язкові.",
    );
  });

  it("BUD-07@poc FR 23: «Змінити» is the first action of the row menu", async () => {
    renderAt(
      LIST,
      api(
        {},
        {
          "GET /v1/recurring/statuses": {
            status: 200,
            body: {
              items: [
                {
                  paymentId: ID,
                  state: "possibly-cancelled",
                  hold: null,
                  expectedAmount: { amount: "42", currency: "EUR" },
                  amountChange: null,
                  missesInRow: 2,
                  approximate: false,
                  lastCharge: null,
                  nextCharge: null,
                },
              ],
            },
          },
        },
      ).client,
    );
    const row = (await screen.findByRole("rowheader", { name: /Спортзал/ })).closest("tr")!;
    fireEvent.click(within(row).getByRole("button", { name: "Ще дії" }));
    expect(screen.getAllByRole("menuitem").map((i) => i.textContent)).toEqual([
      "Змінити",
      "Позначити скасованим",
      "Залишити в регулярних",
    ]);
  });

  it("BUD-07@poc FR 23: a failed «Оновити» says so and keeps the input", async () => {
    let fail = false;
    await open(
      api(
        {},
        {
          [`GET /v1/recurring/payments/${ID}`]: () =>
            fail ? problem(500, "INTERNAL") : { status: 200, body: payment() },
          [`PATCH /v1/recurring/payments/${ID}`]: problem(409, "VERSION_CONFLICT"),
        },
      ).client,
    );
    type(/^Назва/, "Басейн");
    save();
    const alert = await screen.findByRole("alert");
    fail = true;
    fireEvent.click(within(alert).getByRole("button", { name: "Оновити" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Не вдалося оновити дані."));
    expect(field(/^Назва/).value).toBe("Басейн");
    expect(within(screen.getByRole("alert")).getByRole("button", { name: "Оновити" })).toBeTruthy();
  });

  it("BUD-07@poc FR 23: loading shows a skeleton and no form", async () => {
    renderAt(
      EDIT,
      api({}, { [`GET /v1/recurring/payments/${ID}`]: () => new Promise<Reply>(() => undefined) }).client,
    );
    expect((await screen.findByRole("heading", { level: 1 })).textContent).toBe("Змінити платіж");
    expect(document.querySelector(".rec-form-card .ws-skeleton")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Зберегти" })).toBeNull();
  });

  it("BUD-07@poc FR 23: a payment that is not there is said, with a link to the list", async () => {
    renderAt(EDIT, api({}, { [`GET /v1/recurring/payments/${ID}`]: problem(404, "NOT_FOUND") }).client);
    expect(await screen.findByText("Платіж не знайдено")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Відкрити регулярні платежі" }).getAttribute("href")).toBe(LIST);
  });

  it("BUD-07@poc FR 23: a failed read is said and «Спробувати ще раз» reads again", async () => {
    let fail = true;
    renderAt(
      EDIT,
      api(
        {},
        {
          [`GET /v1/recurring/payments/${ID}`]: () =>
            fail ? problem(500, "INTERNAL") : { status: 200, body: payment() },
        },
      ).client,
    );
    const alert = await findLoadError();
    expect(alert.textContent).toContain("Не вдалося завантажити платіж.");
    const retry = within(alert).getByRole("button", { name: "Спробувати ще раз" });
    fail = false;
    fireEvent.click(retry);
    expect(await screen.findByRole("button", { name: "Зберегти" })).toBeTruthy();
  });

  it("BUD-07@poc FR 23: leaving with a changed field asks first", async () => {
    await open(api().client);
    type(/^Назва/, "Басейн");
    fireEvent.click(screen.getByRole("button", { name: "Скасувати" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog.textContent).toContain("Регулярний платіж не збережено.");
  });

  it("BUD-07@poc FR 23: the loan hint of FR 22 is shown as in «Додати вручну»", async () => {
    await open(
      api({}, {}, [
        account(ACC_CLOSED, "Іпотека", "7700", {
          kind: "loan",
          loan: { monthlyPayment: { amount: "650.00", currency: "EUR" } },
        }),
      ]).client,
    );
    expect(screen.getByRole("note").textContent).toContain(
      "Щомісячний платіж кредиту вже враховано автоматично",
    );
  });

  it.each([null, "paused", "cancelled"])(
    "BUD-07@poc FR 23: the row menu has «Змінити» (%s) and opens the page of the payment",
    async (hold) => {
      renderAt(
        LIST,
        api(
          {},
          {
            "GET /v1/recurring/statuses": {
              status: 200,
              body: {
                items: [
                  {
                    paymentId: ID,
                    state: "active",
                    hold,
                    expectedAmount: { amount: "42", currency: "EUR" },
                    amountChange: null,
                    missesInRow: 0,
                    approximate: false,
                    lastCharge: null,
                    nextCharge: null,
                  },
                ],
              },
            },
          },
        ).client,
      );
      const row = (await screen.findByRole("rowheader", { name: /Спортзал/ })).closest("tr")!;
      fireEvent.click(within(row).getByRole("button", { name: /Змінити|Ще дії/ }));
      const item = screen.queryByRole("menuitem", { name: "Змінити" });
      if (item) fireEvent.click(item);
      await waitFor(() => expect(window.location.hash).toBe(EDIT));
    },
  );
});
