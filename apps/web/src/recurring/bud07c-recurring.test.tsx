import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { colors, contrastRatio, HideAmountsProvider } from "@willowsum/ui";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider, createAuthClient } from "../auth/api.ts";
import { CHILDREN } from "../routing/routes.ts";
import { NewRecurringPaymentPage } from "./NewRecurringPaymentPage.tsx";
import { dateText, dateTrigger, pickDate } from "../testing/pickDate.ts";
import { amountChangeMark, chargeMark } from "./status.tsx";
import { BRAND_NAME, I18nProvider, translate, type Translate } from "@willowsum/i18n";
import {
  fakeApi,
  plain,
  problem,
  renderAt,
  resetAuthState,
  SUPPORT_ID,
  type Call,
  type Reply,
  withTestSpace,
} from "../auth/testing.tsx";
import { findLoadError } from "../testing/findError.ts";

/**
 * BUD-07@poc c) (wave 2, row 130): S-141 «Регулярні платежі» on the recurring API of #309 and #324
 * (boards PocPlanRecurring, PocPlanRecurringEmpty). Today is 2026-11-16 in Kyiv.
 */
const ACC_CARD = "9b0e7a6e-0000-4000-8000-000000000001";
const ACC_CURRENT = "9b0e7a6e-0000-4000-8000-000000000002";
const ACC_LOAN = "9b0e7a6e-0000-4000-8000-000000000003";
const CAT_SUBS = "c0000000-0000-4000-8000-000000000001";
const CAT_UTIL = "c0000000-0000-4000-8000-000000000002";
const CAT_SALARY = "c0000000-0000-4000-8000-000000000003";

const money = (amount: string, currency = "EUR") => ({ amount, currency });

function payment(over: Record<string, unknown>) {
  return {
    id: "p0000000-0000-4000-8000-000000000000",
    name: "Spotify",
    type: "expense",
    frequency: "month",
    expectedAmount: money("17.99"),
    anchorDate: "2026-08-03",
    nextDate: "2026-12-03",
    endDate: null,
    categoryId: CAT_SUBS,
    accountId: ACC_CARD,
    merchantId: null,
    source: "manual",
    subscription: true,
    variable: false,
    createdOn: "2026-11-01",
    version: 1,
    ...over,
  };
}

const PAYMENTS = [
  payment({ id: "p1", name: "YouTube", nextDate: "2026-11-18" }),
  payment({ id: "p2", name: "Spotify", nextDate: "2026-12-03" }),
  payment({
    id: "p3",
    name: "Квартплата",
    subscription: false,
    variable: true,
    expectedAmount: money("90.00"),
    categoryId: CAT_UTIL,
    accountId: ACC_CURRENT,
    nextDate: "2026-11-28",
  }),
  payment({
    id: "p4",
    name: "Зарплата · Олена",
    type: "income",
    subscription: false,
    expectedAmount: money("3400.00"),
    categoryId: CAT_SALARY,
    accountId: ACC_CURRENT,
    nextDate: "2026-12-01",
  }),
];

const PROPOSAL = {
  key: "m1|expense|EUR|month|2026-08-20",
  merchant: { id: "m0000000-0000-4000-8000-000000000001", name: "Megogo" },
  type: "expense",
  frequency: "month",
  variable: false,
  expectedAmount: money("5.99"),
  nextDate: "2026-11-20",
  anchorDate: "2026-08-20",
  lastDate: "2026-10-20",
  accountId: ACC_CARD,
  transactionIds: ["t1", "t2", "t3"],
  origin: "current",
  dataEndsOn: null,
};

const VARIABLE_PROPOSAL = {
  ...PROPOSAL,
  key: "m2|expense|EUR|month|2026-06-28",
  merchant: { id: "m0000000-0000-4000-8000-000000000002", name: "Квартплата" },
  variable: true,
  expectedAmount: money("90.00"),
  nextDate: "2026-11-28",
  accountId: ACC_CURRENT,
  transactionIds: ["t4", "t5", "t6", "t7", "t8", "t9"],
};

function account(id: string, name: string, last4: string, kind = "current", status = "active") {
  return {
    id,
    name,
    kind,
    status,
    group: kind === "loan" ? "credit" : "cash",
    number: { last4, masked: `··${last4}` },
    currencies: [{ currency: "EUR" }],
    closedOn: null,
    creditCard: null,
    inProfileCurrency: { approximate: false, total: null, unavailableCount: 0 },
    institution: null,
    loan: null,
    source: "manual",
    updatedOn: "2026-11-01T10:00:00Z",
  };
}

const ACCOUNTS = {
  status: 200,
  body: {
    items: [
      account(ACC_CARD, "Кредитна", "9021", "credit-card"),
      account(ACC_CURRENT, "Поточний", "4417"),
      account(ACC_LOAN, "Іпотека", "7700", "loan"),
    ],
    nextCursor: null,
  },
};

const category = (id: string, name: string, kind: string) => ({
  id,
  name,
  kind,
  hidden: false,
  color: "chart-cat-1",
  deletable: true,
  essential: null,
  groupId: `g-${kind}`,
  icon: "other",
  iconTone: "white",
  renamed: false,
  systemKey: null,
});
const CATEGORIES = {
  status: 200,
  body: {
    groups: [
      {
        id: "g-expense",
        kind: "expense",
        name: "Витрати",
        renamed: false,
        systemKey: null,
        tone: "chart-cat-1",
        categories: [category(CAT_SUBS, "Підписки", "expense"), category(CAT_UTIL, "Комунальні", "expense")],
      },
      {
        id: "g-income",
        kind: "income",
        name: "Доходи",
        renamed: false,
        systemKey: null,
        tone: "chart-cat-2",
        categories: [category(CAT_SALARY, "Зарплата", "income")],
      },
    ],
  },
};

type Handler = Reply | ((call: Call) => Reply | Promise<Reply>);
function api(over: Record<string, Handler> = {}) {
  return fakeApi({
    "GET /v1/recurring/payments": { status: 200, body: { items: PAYMENTS } },
    "GET /v1/recurring/proposals": {
      status: 200,
      body: { items: [PROPOSAL], more: false, noCounterparty: false },
    },
    "GET /v1/accounts": ACCOUNTS,
    "GET /v1/categories": CATEGORIES,
    ...over,
  });
}

/** A reply that waits until the test lets it go. */
function held(reply: Reply) {
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => {
    release = r;
  });
  return { handler: async () => (await gate, reply), release: () => release() };
}

const PAGE = "#/planning/recurring";
const FORM = "#/planning/recurring/new";
const rowOf = (name: string) => screen.getByRole("rowheader", { name: new RegExp(name) }).closest("tr")!;
const cells = (row: HTMLElement) =>
  within(row)
    .getAllByRole("cell")
    .map((c) => plain(c.textContent));

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-16T10:00:00Z"));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("BUD-07@poc c) S-141 «Регулярні платежі»", () => {
  it("GRID-04@poc FR 5: the calendar takes 8 columns, the totals and nearest charges 4, the details 12", async () => {
    renderAt(PAGE, api().client);
    await screen.findByRole("list", { name: "Знайдено в транзакціях" });
    const grid = document.querySelector<HTMLElement>("[data-plan-page='recurring']")!;
    const region = (name: string) => grid.querySelector<HTMLElement>(`[data-plan-region='${name}']`)!;
    expect([...grid.children].map((c) => c.getAttribute("data-plan-region"))).toEqual([
      "calendar",
      "side",
      "details",
    ]);
    expect(region("calendar").className).toContain("plan-span-8");
    expect(region("side").className).toContain("plan-span-4");
    expect(region("details").className).toContain("plan-span-12");
    expect(within(region("calendar")).getByRole("grid", { name: "Календар" })).toBeTruthy();
    expect([...region("side").children].map((c) => c.getAttribute("data-plan-region"))).toEqual([
      "summary",
      "upcoming",
    ]);
    // The details of FR 7 stay in the 12-column region.
    expect(within(region("details")).getByRole("rowheader", { name: /YouTube/ })).toBeTruthy();
  });

  it("BUD-07@poc FR 4, AC1: a proposal shows its frequency, expected amount and next date with «Не регулярний» and «Підтвердити»", async () => {
    renderAt(
      PAGE,
      api({
        "GET /v1/recurring/proposals": {
          status: 200,
          body: { items: [PROPOSAL, VARIABLE_PROPOSAL], more: false, noCounterparty: false },
        },
      }).client,
    );
    const list = await screen.findByRole("list", { name: "Знайдено в транзакціях" });
    const [megogo, flat] = within(list).getAllByRole("listitem");
    expect(plain(megogo!.textContent)).toContain("Megogo");
    expect(plain(megogo!.textContent)).toContain(
      "щомісяця · наступне 20 лист. · Кредитна ··9021 · 3 витрати",
    );
    expect(plain(megogo!.textContent)).toContain("5,99 €");
    expect(within(megogo!).getByRole("button", { name: "Не регулярний: Megogo" })).toBeTruthy();
    expect(within(megogo!).getByRole("button", { name: "Підтвердити: Megogo" })).toBeTruthy();
    // FR 3: a variable series is said in words and its amount is approximate.
    expect(plain(flat!.textContent)).toContain(
      "щомісяця · змінна · наступне 28 лист. · Поточний ··4417 · 6 витрат",
    );
    expect(plain(flat!.textContent)).toContain("≈ −90,00 €");
    expect(plain(screen.getByText(/· підтвердьте або відхиліть/).textContent)).toBe(
      "2 пропозиції · підтвердьте або відхиліть",
    );
  });

  it("BUD-07@poc FR 4: «Підтвердити» sends the proposal's key once with an idempotency key; the list reloads and says so", async () => {
    let confirmed = false;
    const { client, calls } = api({
      "POST /v1/recurring/proposals/confirm": () => {
        confirmed = true;
        return { status: 201, body: payment({ id: "p9", name: "Megogo", source: "proposal" }) };
      },
      "GET /v1/recurring/proposals": () => ({
        status: 200,
        body: { items: confirmed ? [] : [PROPOSAL], more: false, noCounterparty: false },
      }),
    });
    renderAt(PAGE, client);
    const button = await screen.findByRole("button", { name: "Підтвердити: Megogo" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(await screen.findByText("«Megogo» додано до регулярних платежів.")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Підтвердити: Megogo" })).toBeNull());
    const posts = calls.filter((c) => c.method === "POST");
    expect(posts).toEqual([
      expect.objectContaining({ path: "/v1/recurring/proposals/confirm", body: { key: PROPOSAL.key } }),
    ]);
    expect(document.getElementById("rec-notice")!.getAttribute("role")).toBe("status");
  });

  it("BUD-07@poc FR 4: «Не регулярний» rejects the series and it is not proposed again", async () => {
    let rejected = false;
    const { client, calls } = api({
      "POST /v1/recurring/proposals/reject": () => {
        rejected = true;
        return { status: 201, body: {} };
      },
      "GET /v1/recurring/proposals": () => ({
        status: 200,
        body: { items: rejected ? [] : [PROPOSAL], more: false, noCounterparty: false },
      }),
    });
    renderAt(PAGE, client);
    fireEvent.click(await screen.findByRole("button", { name: "Не регулярний: Megogo" }));
    expect(await screen.findByText("«Megogo» більше не пропонуватиметься.")).toBeTruthy();
    await waitFor(() => expect(screen.queryByText("Знайдено в транзакціях")).toBeNull());
    expect(calls.find((c) => c.method === "POST")).toMatchObject({
      path: "/v1/recurring/proposals/reject",
      body: { key: PROPOSAL.key },
    });
  });

  it("BUD-07@poc FR 4: a proposal already gone (409 RECURRING_PROPOSAL_GONE) is said plainly and the list is read again", async () => {
    const { client, calls } = api({
      "POST /v1/recurring/proposals/confirm": problem(409, "RECURRING_PROPOSAL_GONE"),
    });
    renderAt(PAGE, client);
    fireEvent.click(await screen.findByRole("button", { name: "Підтвердити: Megogo" }));
    expect(await screen.findByText(/Цієї пропозиції вже немає/)).toBeTruthy();
    await waitFor(() => expect(calls.filter((c) => c.path === "/v1/recurring/proposals").length).toBe(2));
  });

  it("BUD-07@poc FR 4: another failure keeps the proposal and shows what failed with its code", async () => {
    renderAt(PAGE, api({ "POST /v1/recurring/proposals/reject": problem(500, "INTERNAL") }).client);
    fireEvent.click(await screen.findByRole("button", { name: "Не регулярний: Megogo" }));
    const alert = await screen.findByRole("alert");
    expect(plain(alert.textContent)).toContain("Не вдалося зберегти рішення.");
    expect(plain(alert.textContent)).toContain(`Код: ${SUPPORT_ID}`);
    expect(screen.getByRole("button", { name: "Не регулярний: Megogo" })).toBeTruthy();
  });

  it("BUD-07@poc S-141 list (the list part of the seventh item): «Підписки», other payments and income, each by the next date, with frequency, account and amount", async () => {
    renderAt(PAGE, api().client);
    const table = await screen.findByRole("table");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Регулярні платежі");
    expect(
      screen.getByText(
        (_, el) => el?.tagName === "P" && plain(el.textContent) === "4 платежі · листопад 2026",
      ),
    ).toBeTruthy();
    const head = within(table.querySelector("thead")!)
      .getAllByRole("columnheader")
      .map((h) => plain(h.textContent));
    expect(head).toEqual(["Платіж", "Частота", "Наступне", "Рахунок", "Сума", "Остання витрата", "Дії"]);
    const order = screen.getAllByRole("rowheader").map((h) => plain(h.textContent));
    expect(order).toEqual([
      "YYouTubeПідписки",
      "SSpotifyПідписки",
      "ККвартплатаКомунальні · змінна сума",
      "ЗОЗарплата · ОленаЗарплата",
    ]);
    const groups = [...table.querySelectorAll("tbody")].map((b) =>
      plain(b.querySelector("th[scope='colgroup']")?.textContent),
    );
    expect(groups).toEqual(["Підписки · 2", "Інші платежі · 1", "Доходи · 1"]);
    expect(cells(rowOf("^YouTube"))).toEqual([
      "щомісяця",
      "18 лист.",
      "Кредитна ··9021",
      "−17,99 €",
      "",
      "Змінити",
    ]);
    expect(cells(rowOf("^Квартплата"))).toEqual([
      "щомісяця",
      "28 лист.",
      "Поточний ··4417",
      "≈ −90,00 €",
      "",
      "Змінити",
    ]);
    expect(cells(rowOf("^Зарплата"))).toEqual([
      "щомісяця",
      "1 груд.",
      "Поточний ··4417",
      "+3 400,00 €",
      "",
      "Змінити",
    ]);
    expect(screen.getByRole("link", { name: "Додати вручну" }).getAttribute("href")).toBe(FORM);
  });

  it("BUD-07@poc S-141 list (the list part of the seventh item): without account and category names (their lists failed) the payments still show", async () => {
    renderAt(
      PAGE,
      api({ "GET /v1/accounts": problem(500, "INTERNAL"), "GET /v1/categories": "network" }).client,
    );
    await screen.findByRole("table");
    expect(cells(rowOf("^YouTube"))).toEqual([
      "щомісяця",
      "18 лист.",
      "Рахунок не вказано",
      "−17,99 €",
      "",
      "Змінити",
    ]);
    expect(plain(rowOf("^YouTube").textContent)).toContain("Без категорії");
  });

  it("BUD-07@poc «Стани інтерфейсу» empty: «Регулярних платежів ще немає» with «Додати вручну» and the proposals", async () => {
    renderAt(PAGE, api({ "GET /v1/recurring/payments": { status: 200, body: { items: [] } } }).client);
    // The proposals stand under the shared empty state, in the same card.
    const empty = (await screen.findByRole("region", { name: "Регулярних платежів ще немає" }))
      .parentElement!;
    expect(within(empty).getByRole("link", { name: "Додати вручну" }).getAttribute("href")).toBe(FORM);
    expect(within(empty).getByRole("button", { name: "Підтвердити: Megogo" })).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(plain(screen.getByText(/листопад 2026/).textContent)).toBe("листопад 2026");
  });

  it("BUD-07@poc «Стани інтерфейсу» empty without proposals: only the empty state", async () => {
    renderAt(
      PAGE,
      api({
        "GET /v1/recurring/payments": { status: 200, body: { items: [] } },
        "GET /v1/recurring/proposals": {
          status: 200,
          body: { items: [], more: false, noCounterparty: false },
        },
      }).client,
    );
    await screen.findByText("Регулярних платежів ще немає");
    expect(screen.queryByText("Знайдено в транзакціях")).toBeNull();
  });

  it("BUD-07@poc «Стани інтерфейсу» loading: a skeleton of the list, announced once", async () => {
    const gate = held({ status: 200, body: { items: PAYMENTS } });
    renderAt(PAGE, api({ "GET /v1/recurring/payments": gate.handler }).client);
    expect((await screen.findAllByText("Завантаження")).length).toBe(1);
    expect(document.querySelector("[aria-busy='true']")).not.toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    await act(async () => gate.release());
    await screen.findByRole("table");
  });

  it("BUD-07@poc «Стани інтерфейсу» loading: the skeleton repeats the page layout — the calendar 8, «Підсумок» and «Найближчі» 4, the table 12 — and the loaded page has the same regions", async () => {
    const gate = held({ status: 200, body: { items: PAYMENTS } });
    renderAt(PAGE, api({ "GET /v1/recurring/payments": gate.handler }).client);
    await screen.findAllByText("Завантаження");
    const shape = () =>
      [...document.querySelectorAll<HTMLElement>("[data-plan-page='recurring'] [data-plan-region]")].map(
        (e) => `${e.dataset.planRegion}:${e.className.match(/plan-span-(\d+)/)?.[1]}`,
      );
    const loading = shape();
    expect(loading).toEqual(["calendar:8", "side:4", "summary:12", "upcoming:12", "details:12"]);
    // The shapes inside are those of the content: the day grid, list rows, the rows of the table.
    expect(document.querySelectorAll(".rec-skeleton-days > .ws-skeleton")).toHaveLength(35);
    expect(document.querySelector("[data-plan-region='upcoming'] .ws-skeleton-row")).not.toBeNull();
    expect(document.querySelector("[data-plan-region='details'] .ws-skeleton-row")).not.toBeNull();
    await act(async () => gate.release());
    await screen.findByRole("table");
    expect(shape()).toEqual(loading);
  });

  it("BUD-07@poc «Стани інтерфейсу» error: «Не вдалося завантажити регулярні платежі», the code and «Спробувати ще раз» reads again", async () => {
    let fail = true;
    renderAt(
      PAGE,
      api({
        "GET /v1/recurring/payments": () =>
          fail ? problem(500, "INTERNAL") : { status: 200, body: { items: PAYMENTS } },
      }).client,
    );
    const alert = await findLoadError();
    expect(alert.textContent).toContain("✕ Помилка");
    expect(alert.textContent).toContain("Не вдалося завантажити регулярні платежі.");
    expect(plain(alert.textContent)).toContain(`Код: ${SUPPORT_ID}`);
    fail = false;
    fireEvent.click(within(alert).getByRole("button", { name: "Спробувати ще раз" }));
    await screen.findByRole("table");
  });

  it("BUD-07@poc «Ліміти плану»: the function switched off for the space (404) is said plainly, nothing breaks", async () => {
    renderAt(PAGE, api({ "GET /v1/recurring/payments": problem(404, "NOT_FOUND") }).client);
    const alert = await findLoadError();
    expect(plain(alert.textContent)).toContain("Не вдалося завантажити регулярні платежі.");
    expect(plain(alert.textContent)).not.toContain("Реєстрація");
  });

  it("DS-24@ui-base FR 1: in English the date fields of «Додати вручну» say «Count charges from», «· today» and «No date»", async () => {
    window.history.pushState({}, "", "/?lang=en");
    try {
      renderAt(FORM, api().client);
      await screen.findByRole("heading", { level: 1, name: "New regular payment" });
      expect(dateText(/^Count charges from/)).toMatch(/16 Nov/);
      expect(dateText(/^Count charges from/)).toContain("· today");
      expect(dateText(/^End date/)).toContain("No date");
    } finally {
      window.history.pushState({}, "", "/");
    }
  });

  it("CMP-02@ds AC31, AC32: «Сума» takes only the amount from a pasted text and says so; a text without one stays with the error and its example (FR 17)", async () => {
    const { client } = api();
    renderAt(FORM, client);
    await screen.findByRole("combobox", { name: "Рахунок" });
    const amount = screen.getByRole<HTMLInputElement>("textbox", { name: /^Сума/ });
    const paste = (text: string) => fireEvent.paste(amount, { clipboardData: { getData: () => text } });
    const under = () => plain(amount.closest(".auth-field")!.textContent);
    paste("Абонплата 250,00 € щомісяця");
    expect(amount.value).toBe("250,00");
    expect(under()).toContain("Взято зі вставленого: 250,00");
    paste("Абонплата за 2 місяці");
    expect(amount.value).toBe("Абонплата за 2 місяці");
    expect(under()).toContain("Помилка. Введіть суму числом, наприклад 1 200,50.");
    expect(amount.getAttribute("aria-invalid")).toBe("true");
    // Two pasted cells stay apart: never 48 250,00.
    paste("48\t250,00");
    expect(amount.value).toBe("48 / 250,00");
    // An account brings its own currency: the word about another currency goes with the old one.
    fireEvent.change(screen.getByRole("textbox", { name: /^Валюта/ }), { target: { value: "USD" } });
    paste("100,00 €");
    expect(amount.getAttribute("aria-invalid")).toBe("true");
    fireEvent.change(screen.getByRole("combobox", { name: "Рахунок" }), { target: { value: ACC_CURRENT } });
    expect(amount.getAttribute("aria-invalid")).toBeNull();
    // Typed words are said the same way on leaving the field.
    fireEvent.change(amount, { target: { value: "сто" } });
    fireEvent.blur(amount);
    expect(under()).toContain("Введіть суму числом, наприклад 1 200,50.");
  });

  it("CMP-02@ds AC32: with no currency chosen «Сума» takes nothing from a pasted text, so hryvnias are never saved as euros (FR 12, FR 17)", async () => {
    const { client, calls } = api({
      "POST /v1/recurring/payments": { status: 201, body: payment({ id: "p5", name: "Абонплата" }) },
    });
    renderAt(FORM, client);
    await screen.findByRole("combobox", { name: "Рахунок" });
    const amount = screen.getByRole<HTMLInputElement>("textbox", { name: /^Сума/ });
    const currency = screen.getByRole("textbox", { name: /^Валюта/ });
    const text = "Абонплата 250,00 грн щомісяця";
    fireEvent.change(screen.getByRole("textbox", { name: /^Назва/ }), { target: { value: "Абонплата" } });
    fireEvent.change(currency, { target: { value: "" } });
    // Not handled by the field: the browser puts the text in as it is.
    if (fireEvent.paste(amount, { clipboardData: { getData: () => text } }))
      fireEvent.change(amount, { target: { value: text } });
    fireEvent.change(currency, { target: { value: "EUR" } });
    fireEvent.blur(amount);
    fireEvent.click(screen.getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(amount.getAttribute("aria-invalid")).toBe("true"));
    expect(amount.value).toBe(text);
    expect(calls.filter((c) => c.method === "POST")).toEqual([]);
    // Two pasted cells stay apart here too: never 48 250,00.
    fireEvent.change(currency, { target: { value: "" } });
    fireEvent.paste(amount, { clipboardData: { getData: () => "48\t250,00" } });
    expect(amount.value).toBe("48 / 250,00");
  });

  it("CMP-02@ds AC31: in English «Amount» takes «1,250.00 €» without grouping and saves it; the note is read with the field (FR 17)", async () => {
    const { client, calls } = api({
      "POST /v1/recurring/payments": { status: 201, body: payment({ id: "p5", name: "Rent" }) },
    });
    window.location.hash = FORM;
    render(
      <I18nProvider initialLocale="en">
        <HideAmountsProvider initialHidden={false}>
          <AuthApiProvider value={client}>
            <NewRecurringPaymentPage child={CHILDREN.find((c) => c.id === "newRecurring")!} />
          </AuthApiProvider>
        </HideAmountsProvider>
      </I18nProvider>,
    );
    await screen.findByRole("combobox", { name: "Account" });
    const amount = screen.getByRole<HTMLInputElement>("textbox", { name: /^Amount/ });
    fireEvent.change(screen.getByRole("textbox", { name: /^Name/ }), { target: { value: "Rent" } });
    fireEvent.paste(amount, { clipboardData: { getData: () => "Total 1,250.00 € per month" } });
    expect(amount.value).toBe("1250.00");
    const said = (amount.getAttribute("aria-describedby") ?? "")
      .split(" ")
      .map((id) => document.getElementById(id)?.textContent)
      .join(" ");
    expect(said).toContain("1,250.00");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(calls.filter((c) => c.method === "POST")).toHaveLength(1));
    expect(JSON.stringify(calls.find((c) => c.method === "POST"))).toContain("1250.00");
  });

  it("BUD-07@poc FR 6: «Додати вручну» sends name, amount, frequency, anchor date, category, account, end date, type, «Підписка», «Змінна сума»", async () => {
    const { client, calls } = api({
      "POST /v1/recurring/payments": { status: 201, body: payment({ id: "p5", name: "Воля · інтернет" }) },
    });
    renderAt(FORM, client);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Новий регулярний платіж");
    const nav = screen.getByRole("navigation", { name: "Хлібні крихти" });
    expect(within(nav).getByRole("link", { name: "Регулярні платежі" }).getAttribute("href")).toBe(PAGE);
    const account = await screen.findByRole("combobox", { name: "Рахунок" });
    // A loan is not offered (the API refuses it); the account's currency becomes the payment's.
    expect(within(account).queryByRole("option", { name: /Іпотека/ })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: /^Назва/ }), {
      target: { value: " Воля · інтернет " },
    });
    fireEvent.change(screen.getByRole("textbox", { name: /^Сума/ }), { target: { value: "14,00" } });
    fireEvent.change(screen.getByRole("combobox", { name: /^Частота/ }), { target: { value: "month" } });
    expect(dateText(/^Рахувати списання від/)).toContain("16 лист. 2026");
    pickDate(/^Рахувати списання від/, "2026-11-25");
    expect(dateText(/^Рахувати списання від/)).toContain("25 лист. 2026");
    fireEvent.change(screen.getByRole("combobox", { name: "Категорія" }), { target: { value: CAT_SUBS } });
    fireEvent.change(account, { target: { value: ACC_CURRENT } });
    pickDate(/^Дата завершення/, "2027-11-25");
    fireEvent.click(screen.getByRole("checkbox", { name: "Підписка" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "Змінна сума" }));
    fireEvent.click(screen.getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(window.location.hash).toBe(PAGE));
    expect(calls.find((c) => c.method === "POST")).toMatchObject({
      path: "/v1/recurring/payments",
      body: {
        name: "Воля · інтернет",
        amount: { amount: "14.00", currency: "EUR" },
        frequency: "month",
        anchorDate: "2026-11-25",
        type: "expense",
        categoryId: CAT_SUBS,
        accountId: ACC_CURRENT,
        endDate: "2027-11-25",
        subscription: true,
        variable: true,
      },
    });
  });

  it("CMP-02@ds FR 11: «14,00 €» is sent as 14.00; «1.250» and «1.250 €» stay an error and nothing is sent", async () => {
    const { client, calls } = api({
      "POST /v1/recurring/payments": { status: 201, body: payment({ id: "p5", name: "Воля" }) },
    });
    renderAt(FORM, client);
    await screen.findByRole("combobox", { name: "Рахунок" });
    fireEvent.change(screen.getByRole("textbox", { name: /^Назва/ }), { target: { value: "Воля" } });
    const amount = screen.getByRole("textbox", { name: /^Сума/ });
    for (const refused of ["1.250", "1,250", "1.250 €"]) {
      fireEvent.change(amount, { target: { value: refused } });
      fireEvent.blur(amount);
      fireEvent.click(screen.getByRole("button", { name: "Зберегти" }));
      expect(amount.getAttribute("aria-invalid"), refused).toBe("true");
    }
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    fireEvent.change(amount, { target: { value: "14,00 €" } });
    fireEvent.click(screen.getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(window.location.hash).toBe(PAGE));
    expect(calls.find((c) => c.method === "POST")).toMatchObject({
      body: { amount: { amount: "14.00", currency: "EUR" } },
    });
  });

  it("CMP-02@ds AC42: nothing is saved while «Дата завершення» holds a refused text", async () => {
    const { client, calls } = api();
    renderAt(FORM, client);
    const account = await screen.findByRole("combobox", { name: "Рахунок" });
    fireEvent.change(screen.getByRole("textbox", { name: /^Назва/ }), { target: { value: "Воля" } });
    fireEvent.change(screen.getByRole("textbox", { name: /^Сума/ }), { target: { value: "14,00" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Категорія" }), { target: { value: CAT_SUBS } });
    fireEvent.change(account, { target: { value: ACC_CURRENT } });
    const end = screen.getByRole("textbox", { name: /^Дата завершення/ });
    fireEvent.change(end, { target: { value: "31022027" } });
    fireEvent.keyDown(end, { key: "Enter" });
    const save = screen.getByRole("button", { name: "Зберегти" });
    expect(save.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(save.getAttribute("aria-describedby")!)!.textContent).toContain(
      "Щоб продовжити, виправте дату.",
    );
    fireEvent.click(save);
    fireEvent.submit(save.closest("form")!);
    expect(calls.some((c) => c.method === "POST")).toBe(false);
    expect((end as HTMLInputElement).value).toBe("31.02.2027");
  });

  it("BUD-07@poc FR 6: type «Дохід» offers only income categories", async () => {
    renderAt(FORM, api().client);
    const categoryBox = await screen.findByRole("combobox", { name: "Категорія" });
    await within(categoryBox).findByRole("option", { name: "Підписки" });
    fireEvent.click(screen.getByRole("radio", { name: "Дохід" }));
    expect(within(categoryBox).queryByRole("option", { name: "Підписки" })).toBeNull();
    expect(within(categoryBox).getByRole("option", { name: "Зарплата" })).toBeTruthy();
  });

  it("BUD-07 FR22: a space with a «Кредит» account with a monthly payment shows the hint on «Додати вручну»; saving still works unchanged", async () => {
    const loan = {
      ...account(ACC_LOAN, "Іпотека", "7700", "loan"),
      loan: {
        annualRate: "4.5",
        debt: money("90000.00"),
        monthlyPayment: money("650.00"),
        rateVariable: false,
        termsMissing: false,
      },
    };
    const { client, calls } = api({
      "GET /v1/accounts": {
        status: 200,
        body: { items: [account(ACC_CURRENT, "Поточний", "4417"), loan], nextCursor: null },
      },
      "POST /v1/recurring/payments": {
        status: 201,
        body: payment({ id: "p6", name: "Іпотека з поточного" }),
      },
    });
    renderAt(FORM, client);
    await screen.findByRole("combobox", { name: "Рахунок" });
    const hint = await screen.findByRole("note");
    expect(plain(hint.textContent)).toBe(
      "Щомісячний платіж кредиту вже враховано автоматично. Платіж за той самий кредит, доданий вручну, рахуватиметься ще раз.",
    );
    // Not colour alone: an icon and the words; tied to the form for a screen reader.
    expect(hint.querySelector("svg")).not.toBeNull();
    const form = hint.closest("form")!;
    expect(form.getAttribute("aria-describedby")).toBe(hint.id);
    expect(hint.id).not.toBe("");
    fireEvent.change(screen.getByRole("textbox", { name: /^Назва/ }), {
      target: { value: "Іпотека з поточного" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: /^Сума/ }), { target: { value: "650" } });
    fireEvent.click(screen.getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(window.location.hash).toBe(PAGE));
    expect(calls.find((c) => c.method === "POST")?.body).toMatchObject({
      name: "Іпотека з поточного",
      amount: { amount: "650", currency: "EUR" },
    });
  });

  it("BUD-07 FR22: without a «Кредит» account with a monthly payment there is no hint (a loan without a payment does not count)", async () => {
    renderAt(FORM, api().client);
    await screen.findByRole("combobox", { name: "Рахунок" });
    expect(screen.queryByRole("note")).toBeNull();
    expect(document.querySelector("form")?.getAttribute("aria-describedby")).toBeNull();
  });

  const save = () => screen.getByRole("button", { name: "Зберегти" });
  const reasonLine = () => plain(document.querySelector(".ws-dialog-note")!.textContent);
  const nameBox = () => screen.getByRole("textbox", { name: /^Назва/ });
  const amountBox = () => screen.getByRole("textbox", { name: /^Сума/ });
  const underField = (el: HTMLElement) => plain(el.closest(".auth-field")!.textContent);

  it("BUD-07@poc AC17: the empty form says «Поля з * обов’язкові.», shows no error, keeps «Зберегти» inactive and names what to fill above it (FR 6)", async () => {
    const { client, calls } = api();
    renderAt(FORM, client);
    await screen.findByRole("combobox", { name: "Рахунок" });
    expect(plain(document.querySelector("form .ws-form-hint")!.textContent)).toBe("Поля з * обов’язкові.");
    for (const box of [nameBox(), amountBox()]) {
      expect(box.getAttribute("aria-invalid")).toBeNull();
      expect(underField(box)).not.toContain("Помилка");
    }
    expect(save().getAttribute("aria-disabled")).toBe("true");
    expect(reasonLine()).toBe("Щоб продовжити, заповніть: Назва, Сума");
    expect(document.getElementById(save().getAttribute("aria-describedby")!)!.textContent).toContain("Назва");
    fireEvent.click(save());
    fireEvent.submit(save().closest("form")!);
    expect(calls.some((c) => c.method === "POST")).toBe(false);

    fireEvent.change(nameBox(), { target: { value: "Воля" } });
    expect(reasonLine()).toBe("Щоб продовжити, заповніть: Сума");
    fireEvent.change(amountBox(), { target: { value: "14" } });
    expect(save().getAttribute("aria-disabled")).toBeNull();
    expect(save().getAttribute("type")).toBe("submit");
    expect(document.querySelector(".ws-dialog-note[data-empty]")).not.toBeNull();
  });

  it("BUD-07@poc AC18: a field is checked when it is left, and the error goes once it is right (FR 6)", async () => {
    renderAt(FORM, api().client);
    await screen.findByRole("combobox", { name: "Рахунок" });
    fireEvent.blur(nameBox());
    expect(nameBox().getAttribute("aria-invalid")).toBe("true");
    expect(underField(nameBox())).toContain("Помилка. Вкажіть назву.");
    expect(amountBox().getAttribute("aria-invalid")).toBeNull();
    fireEvent.change(nameBox(), { target: { value: "Воля" } });
    expect(nameBox().getAttribute("aria-invalid")).toBeNull();
    // A wrong value is silent while it is typed, then said; the line above the buttons asks to correct it.
    fireEvent.change(amountBox(), { target: { value: "0" } });
    expect(amountBox().getAttribute("aria-invalid")).toBeNull();
    expect(reasonLine()).toBe("Щоб продовжити, виправте: Сума");
    fireEvent.blur(amountBox());
    expect(underField(amountBox())).toContain("Помилка. Вкажіть суму більше нуля");
    fireEvent.change(amountBox(), { target: { value: "5" } });
    expect(amountBox().getAttribute("aria-invalid")).toBeNull();
    pickDate(/^Дата завершення/, "2026-11-01");
    expect(dateTrigger(/^Дата завершення/).getAttribute("aria-invalid")).toBe("true");
    expect(reasonLine()).toBe("Щоб продовжити, виправте: Дата завершення");
    expect(save().getAttribute("aria-disabled")).toBe("true");
  });

  it("BUD-07@poc AC19: «Скасувати» stands first and «Зберегти» last, in the bar of every form (FR 6)", async () => {
    renderAt(FORM, api().client);
    await screen.findByRole("combobox", { name: "Рахунок" });
    const bar = document.querySelector("form .ws-dialog-actions[data-bar='form']")!;
    expect([...bar.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Скасувати", "Зберегти"]);
    fireEvent.click(within(bar as HTMLElement).getByRole("button", { name: "Скасувати" }));
    await waitFor(() => expect(window.location.hash).toBe(PAGE));
  });

  it("BUD-07@poc FR 6: the server's refusal of a merged category is shown at the field", async () => {
    const refusal: Reply = {
      ...(problem(400, "VALIDATION_FAILED") as { status: number; body: Record<string, unknown> }),
    };
    (refusal as { body: Record<string, unknown> }).body["errors"] = [
      { in: "body", path: "categoryId", issue: "merged" },
    ];
    renderAt(FORM, api({ "POST /v1/recurring/payments": refusal }).client);
    await screen.findByRole("combobox", { name: "Рахунок" });
    fireEvent.change(screen.getByRole("textbox", { name: /^Назва/ }), { target: { value: "Воля" } });
    fireEvent.change(screen.getByRole("textbox", { name: /^Сума/ }), { target: { value: "14" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Категорія" }), { target: { value: CAT_SUBS } });
    fireEvent.click(screen.getByRole("button", { name: "Зберегти" }));
    const box = screen.getByRole("combobox", { name: "Категорія" });
    await waitFor(() => expect(box.getAttribute("aria-invalid")).toBe("true"));
    expect(window.location.hash).toBe(FORM);
  });

  it("BUD-07@poc FR 6: after an asynchronous 400 VALIDATION_FAILED the focus moves to the refused field", async () => {
    const refusal = problem(400, "VALIDATION_FAILED") as { status: number; body: Record<string, unknown> };
    refusal.body["errors"] = [{ in: "body", path: "name", issue: "invalid" }];
    const reply = held(refusal);
    renderAt(FORM, api({ "POST /v1/recurring/payments": reply.handler }).client);
    await screen.findByRole("combobox", { name: "Рахунок" });
    const name = screen.getByRole("textbox", { name: /^Назва/ });
    fireEvent.change(name, { target: { value: "Воля" } });
    fireEvent.change(screen.getByRole("textbox", { name: /^Сума/ }), { target: { value: "14" } });
    const save = screen.getByRole("button", { name: "Зберегти" });
    save.focus();
    fireEvent.click(save);
    reply.release();
    await waitFor(() => expect(name.getAttribute("aria-invalid")).toBe("true"));
    await waitFor(() => expect(document.activeElement).toBe(name));
  });

  it("BUD-07@poc FR 6: a repeated save of the same request keeps its idempotency key; a changed one takes a new key", async () => {
    const keys: string[] = [];
    const replies: Record<string, Reply> = {
      "GET /v1/accounts": ACCOUNTS,
      "GET /v1/categories": CATEGORIES,
      "POST /v1/recurring/payments": problem(500, "INTERNAL"),
    };
    const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const request = input instanceof Request ? input : new Request(input, init);
      const key = request.headers.get("Idempotency-Key");
      if (key) keys.push(key);
      const reply = replies[`${request.method} ${new URL(request.url).pathname}`];
      if (!reply || reply === "network") return new Response(null, { status: 599 });
      return new Response(JSON.stringify(reply.body), { status: reply.status, headers: reply.headers ?? {} });
    };
    renderAt(FORM, createAuthClient(withTestSpace(fetchImpl as typeof fetch)));
    await screen.findByRole("combobox", { name: "Рахунок" });
    fireEvent.change(screen.getByRole("textbox", { name: /^Назва/ }), { target: { value: "Воля" } });
    fireEvent.change(screen.getByRole("textbox", { name: /^Сума/ }), { target: { value: "14" } });
    fireEvent.click(screen.getByRole("button", { name: "Зберегти" }));
    expect(plain((await screen.findByRole("alert")).textContent)).toContain("Не вдалося зберегти платіж.");
    fireEvent.click(screen.getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(keys.length).toBe(2));
    fireEvent.change(screen.getByRole("textbox", { name: /^Сума/ }), { target: { value: "15" } });
    fireEvent.click(screen.getByRole("button", { name: "Зберегти" }));
    await waitFor(() => expect(keys.length).toBe(3));
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it("NFR-08@poc: the text pairs of the screen keep 4.5 : 1 in the light theme; actions are buttons and links by name", async () => {
    const pairs: [keyof typeof colors, keyof typeof colors][] = [
      ["ink", "surface-200"],
      ["ink-muted", "surface-200"],
      ["ink-muted", "surface-100"],
      ["ink", "surface-300"],
      ["loss", "surface-200"],
    ];
    for (const [fg, bg] of pairs)
      expect(contrastRatio(colors[fg].light, colors[bg].light), `${fg}/${bg}`).toBeGreaterThanOrEqual(4.5);
    renderAt(PAGE, api().client);
    await screen.findByRole("table");
    for (const b of screen.getAllByRole("button", { name: /Megogo/ })) expect(b.tagName).toBe("BUTTON");
    // The initials tile is decorative: the name is read once, from the text.
    expect(rowOf("^YouTube").querySelector(".rec-tile")!.getAttribute("aria-hidden")).toBe("true");
  });
});

const charge = (over: Record<string, unknown>) => ({
  dueOn: "2026-11-05",
  expectedAmount: money("17.99"),
  status: "expected",
  transactionId: null,
  paidOn: null,
  amount: null,
  overdueDays: null,
  markedOn: null,
  approximate: false,
  amountChange: null,
  ...over,
});

const status = (paymentId: string, over: Record<string, unknown>) => ({
  paymentId,
  state: "active",
  expectedAmount: money("17.99"),
  amountChange: null,
  missesInRow: 0,
  approximate: false,
  lastCharge: null,
  nextCharge: null,
  ...over,
});

const OVERDUE = charge({ dueOn: "2026-11-10", status: "overdue", overdueDays: 6 });
const STATUSES = [
  status("p1", {
    lastCharge: charge({ dueOn: "2026-10-18", status: "paid", paidOn: "2026-10-18" }),
    amountChange: { from: money("15.99"), to: money("17.99"), on: "2026-10-18", transactionId: "t1" },
  }),
  status("p2", { lastCharge: charge({ dueOn: "2026-11-03", status: "paid-late", paidOn: "2026-11-12" }) }),
  status("p3", { state: "possibly-cancelled", lastCharge: OVERDUE, missesInRow: 2 }),
  status("p4", {
    lastCharge: charge({
      dueOn: "2026-11-10",
      status: "overdue",
      overdueDays: 6,
      expectedAmount: money("3400.00"),
    }),
  }),
];
const CHARGES: Record<string, unknown[]> = {
  p3: [charge({ dueOn: "2026-10-10", status: "skipped", markedOn: "2026-11-01" }), OVERDUE],
  p4: [charge({ dueOn: "2026-11-10", status: "overdue", overdueDays: 6 })],
};
function statusApi(over: Record<string, Handler> = {}) {
  const handlers: Record<string, Handler> = {
    "GET /v1/recurring/statuses": { status: 200, body: { items: STATUSES } },
    ...over,
  };
  for (const p of PAYMENTS)
    handlers[`GET /v1/recurring/payments/${p.id}/charges`] = {
      status: 200,
      body: { paymentId: p.id, items: CHARGES[p.id] ?? [] },
    };
  return api(handlers);
}

describe("BUD-07@poc c) S-141 statuses, calendar and actions", () => {
  it("BUD-07@poc FR 9, AC13: «Остання витрата» shows only the payment; a change of the amount is a mark beside the amount with its tooltip", async () => {
    renderAt(PAGE, statusApi().client);
    await screen.findByRole("table");
    const youtube = cells(rowOf("^YouTube"));
    expect(youtube[3]).toBe("−17,99 €▲2,00 €Статус: Сума зросла з 15,99 € (18 жовт.)");
    expect(youtube[4]).toBe("✓Сплачено 18 жовт.Статус: Сплачено 18 жовт.");
    expect(cells(rowOf("^Spotify"))[4]).toContain("Сплачено із запізненням · 12 лист.");
    expect(cells(rowOf("^Квартплата"))[4]).toContain("Прострочено на 6 дн.");
    expect(cells(rowOf("^Зарплата"))[4]).toContain("Дохід не надійшов · 6 дн.");
    expect(within(rowOf("^YouTube")).getByTitle("Сума зросла з 15,99 € (18 жовт.)")).toBeTruthy();
  });

  it("BUD-07@poc FR 9, FR 10, AC4: a payment «Можливо, скасований» has the badge beside its name", async () => {
    renderAt(PAGE, statusApi().client);
    await screen.findByRole("table");
    expect(within(rowOf("^Квартплата")).getByText("Можливо, скасований")).toBeTruthy();
    expect(within(rowOf("^YouTube")).queryByText("Можливо, скасований")).toBeNull();
  });

  it("CMP-61@poc AC10, BUD-07@poc FR 10: three actions of an overdue, possibly cancelled payment are one «…» that does not wait for a hover", async () => {
    renderAt(PAGE, statusApi().client);
    await screen.findByRole("table");
    const more = within(rowOf("^Квартплата")).getByRole("button", { name: "Ще дії" });
    expect(more.closest(".ws-row-actions--reveal")).toBeNull();
    fireEvent.click(more);
    expect(screen.getAllByRole("menuitem").length).toBeGreaterThanOrEqual(3);
  });

  it("BUD-07@poc FR 10, FR 21: «Залишити в регулярних» and «Позначити пропущеним» have different icons", async () => {
    renderAt(PAGE, statusApi().client);
    await screen.findByRole("table");
    fireEvent.click(within(rowOf("^Квартплата")).getByRole("button", { name: "Ще дії" }));
    const icon = async (name: string) =>
      (await screen.findByRole("menuitem", { name })).querySelector("svg")!.innerHTML;
    const icons = [
      await icon("Залишити в регулярних"),
      await icon("Позначити пропущеним"),
      await icon("Позначити скасованим"),
    ];
    expect(new Set(icons).size).toBe(3);
  });

  it("BUD-07@poc FR 10: «Залишити в регулярних» keeps the payment and the list is read again", async () => {
    const keep = vi.fn(() => ({ status: 200, body: PAYMENTS[2] }));
    const { client, calls } = statusApi({ "POST /v1/recurring/payments/p3/keep": keep });
    renderAt(PAGE, client);
    await screen.findByRole("table");
    fireEvent.click(within(rowOf("^Квартплата")).getByRole("button", { name: "Ще дії" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Залишити в регулярних" }));
    await waitFor(() => expect(keep).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(calls.filter((c) => c.path === "/v1/recurring/payments").length).toBeGreaterThan(1),
    );
    expect(document.getElementById("rec-notice")!.textContent).toBe(
      "«Квартплата» лишається в регулярних платежах.",
    );
  });

  it("BUD-07@poc AC8: «Позначити скасованим» opens a modal dialog with the title, the app-only explanation and two buttons; «Не позначати» changes nothing, «Позначити скасованим» marks the payment", async () => {
    const cancel = vi.fn(() => ({ status: 200, body: PAYMENTS[2] }));
    const { client, calls } = statusApi({ "POST /v1/recurring/payments/p3/cancel": cancel });
    renderAt(PAGE, client);
    await screen.findByRole("table");
    fireEvent.click(within(rowOf("^Квартплата")).getByRole("button", { name: "Ще дії" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Позначити скасованим" }));
    const dialog = await screen.findByRole("dialog", { name: "Позначити «Квартплата» скасованим?" });
    // A modal dialog (a dimmed page behind it), not a popover.
    expect(dialog.tagName).toBe("DIALOG");
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(dialog.hasAttribute("popover")).toBe(false);
    const text = plain(dialog.textContent);
    expect(text).toContain(`Позначка діє лише в ${BRAND_NAME}.`);
    expect(text).toContain("Саму підписку ми не скасовуємо — це робиться в самого постачальника.");
    // Guide: two short paragraphs, and the payment is named once, in the title.
    expect(text.split("Квартплата")).toHaveLength(2);
    expect([...dialog.querySelectorAll(".rec-cancel-part")].map((part) => plain(part.textContent))).toEqual([
      `Позначка діє лише в ${BRAND_NAME}. Саму підписку ми не скасовуємо — це робиться в самого постачальника.`,
      "Сума зникне з плану з поточного періоду. Історія платежів залишиться; відновити платіж можна будь-коли.",
    ]);
    expect(
      within(dialog)
        .getAllByRole("button")
        .map((b) => b.textContent)
        .filter((n) => n === "Не позначати" || n === "Позначити скасованим"),
    ).toEqual(["Не позначати", "Позначити скасованим"]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Не позначати" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /скасованим\?/ })).toBeNull());
    expect(cancel).not.toHaveBeenCalled();
    fireEvent.click(within(rowOf("^Квартплата")).getByRole("button", { name: "Ще дії" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Позначити скасованим" }));
    fireEvent.click(
      within(await screen.findByRole("dialog", { name: /скасованим\?/ })).getByRole("button", {
        name: "Позначити скасованим",
      }),
    );
    await waitFor(() => expect(cancel).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(calls.filter((c) => c.path === "/v1/recurring/payments").length).toBeGreaterThan(1),
    );
    expect(document.getElementById("rec-notice")!.textContent).toBe("«Квартплата» позначено скасованим.");
  });

  it("BUD-07@poc FR 21, AC16: «Позначити пропущеним» is offered only for an overdue charge and sends its date", async () => {
    const skip = vi.fn(() => ({ status: 200, body: charge({ dueOn: "2026-11-10", status: "skipped" }) }));
    const { client } = statusApi({ "POST /v1/recurring/payments/p4/charges/2026-11-10/skip": skip });
    renderAt(PAGE, client);
    await screen.findByRole("table");
    expect(within(rowOf("^YouTube")).queryByRole("button", { name: "Ще дії" })).toBeNull();
    // CMP-61: the one action of the row is a visible button, no «…».
    expect(within(rowOf("^Зарплата")).queryByRole("button", { name: "Ще дії" })).toBeNull();
    fireEvent.click(within(rowOf("^Зарплата")).getByRole("button", { name: "Позначити пропущеним" }));
    await waitFor(() => expect(skip).toHaveBeenCalledTimes(1));
    expect(plain(document.getElementById("rec-notice")!.textContent)).toBe(
      "Витрату «Зарплата · Олена» за 10 лист. позначено пропущеною.",
    );
  });

  it("BUD-07@poc FR 21: a refused «Позначити пропущеним» is said and nothing else changes", async () => {
    const { client } = statusApi({
      "POST /v1/recurring/payments/p4/charges/2026-11-10/skip": problem(409, "RECURRING_CHARGE_NOT_OVERDUE"),
    });
    renderAt(PAGE, client);
    await screen.findByRole("table");
    // CMP-61: the one action of the row is a visible button, no «…».
    expect(within(rowOf("^Зарплата")).queryByRole("button", { name: "Ще дії" })).toBeNull();
    fireEvent.click(within(rowOf("^Зарплата")).getByRole("button", { name: "Позначити пропущеним" }));
    await waitFor(() =>
      expect(document.getElementById("rec-notice")!.textContent).toContain("Не вдалося зберегти рішення."),
    );
  });

  it("GRID-04@poc AC 4: a skipped payment is «Пропущено» in the calendar, by word and marker", async () => {
    vi.setSystemTime(new Date("2026-10-16T10:00:00Z"));
    renderAt(PAGE, statusApi().client);
    await screen.findByRole("table");
    const cell = document.querySelector("[role='gridcell'][data-date='2026-10-10']") as HTMLElement;
    expect(cell).toBeTruthy();
    expect(within(cell).getByText("Квартплата")).toBeTruthy();
    expect(plain(cell.textContent)).toContain("!");
    expect(within(cell).getByText("Статус: Пропущено")).toBeTruthy();
  });

  it("BUD-07@poc S-141 calendar (the calendar part of the seventh item), FR 9: the calendar shows the charges of the month and the legend has three groups", async () => {
    renderAt(PAGE, statusApi().client);
    await screen.findByRole("table");
    const grid = screen.getByRole("grid", { name: "Календар" });
    const cell = grid.querySelector("[data-date='2026-11-10']") as HTMLElement;
    // A day shows its first payment; the second one of the day is in the list of «ще 1».
    fireEvent.click(within(cell).getByRole("button", { name: "ще 1" }));
    const day = within(screen.getByRole("dialog", { name: /^Платежі 10\s/ }));
    expect(day.getByText("Зарплата · Олена")).toBeTruthy();
    expect(day.getByText("Статус: Дохід не надійшов · 6 днів")).toBeTruthy();
    expect(grid.querySelector("[data-today]")?.getAttribute("data-date")).toBe("2026-11-16");
    const legend = document.querySelector(".rec-legend") as HTMLElement;
    const titles = [...legend.querySelectorAll(".rec-legend-group > .rec-label")].map((e) => e.textContent);
    expect(titles).toEqual(["Статус оплати", "Зміна суми", "Стан платежу"]);
  });

  it("BUD-07@poc FR 9, guide 5.7: the amount of a day cell takes the small digits and is never cut", () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../app.css"), "utf8");
    const rule = /\n\.rec-cal-items > \.rec-cal-item > \.rec-cal-amount \{([^}]*)\}/.exec(css)![1]!;
    expect(rule).toContain("font-size: var(--ws-text-badge-size)");
    expect(rule).not.toContain("overflow");
  });

  it("BUD-07@poc FR 9: the legend names each status in plain words, with no placeholders", async () => {
    renderAt(PAGE, statusApi().client);
    await screen.findByRole("table");
    const words = [...document.querySelectorAll(".rec-legend-group .ws-status-word")].map(
      (e) => e.textContent,
    );
    for (const word of [
      "Сплачено",
      "Сплачено із запізненням",
      "Очікується",
      "Прострочено",
      "Пропущено",
      "Отримано",
      "Дохід не надійшов",
    ])
      expect(words).toContain(word);
    expect(words.join(" ")).not.toMatch(/дата|\bN\b|дн\./);
  });

  it("BUD-07@poc FR 9: the summary counts the overdue charges and lists the nearest ones of the 30 days", async () => {
    renderAt(PAGE, statusApi().client);
    await screen.findByRole("table");
    const summary = screen.getByRole("region", { name: "Підсумок" });
    expect(plain(summary.textContent)).toContain("Прострочено · 1");
    expect(plain(summary.textContent)).toContain("Дохід не надійшов · 1");
    const nearest = screen.getByRole("region", { name: "Найближчі" });
    expect(plain(nearest.textContent)).toContain("наступні 30 днів · 4");
    expect(within(nearest).getAllByRole("listitem")[0]?.textContent).toContain("YouTube");
  });

  it("BUD-07@poc S-141: when the statuses and the charges fail the payments still show, without status", async () => {
    renderAt(PAGE, api().client);
    await screen.findByRole("table");
    expect(cells(rowOf("^YouTube"))[4]).toBe("");
    expect(within(screen.getByRole("table")).queryByText("Можливо, скасований")).toBeNull();
    expect(screen.queryByText("Прострочених платежів немає.")).toBeNull();
    expect(screen.getByRole("note").textContent).toMatch(/^Витрати не завантажено для: .*YouTube.*\.$/);
  });

  it("BUD-07@poc FR 9: with the statuses loaded and nothing overdue the summary says so; a variable amount of the nearest charges has «≈»", async () => {
    const { client } = statusApi({
      "GET /v1/recurring/statuses": { status: 200, body: { items: [status("p1", {})] } },
    });
    renderAt(PAGE, client);
    await screen.findByRole("table");
    expect(screen.getByText("Прострочених платежів немає.")).toBeTruthy();
    // Every payment's charges loaded: no «не завантажено» note above the calendar.
    expect(screen.queryByText(/Списання не завантажено/)).toBeNull();
    expect(plain(screen.getByRole("region", { name: "Найближчі" }).textContent)).toContain("≈ −90,00 €");
  });

  it("BUD-07@poc FR 3: a variable expected amount has «≈» in the calendar as in the list; a paid amount does not", async () => {
    renderAt(PAGE, statusApi().client);
    await screen.findByRole("table");
    const variable = PAYMENTS.filter((p) => p.variable);
    expect(variable.length).toBeGreaterThan(0);
    const grid = screen.getByRole("grid", { name: "Календар" });
    const amounts = [...grid.querySelectorAll(".rec-cal-amount")].map((e) => plain(e.textContent));
    expect(amounts.some((a) => a.startsWith("≈ "))).toBe(true);
    for (const item of grid.querySelectorAll(".rec-cal-item")) {
      const name = item.querySelector(".rec-cal-name")!.textContent;
      const expected = !/paid|received/i.test(item.getAttribute("data-status")!);
      const amount = plain(item.querySelector(".rec-cal-amount")!.textContent);
      expect(amount.startsWith("≈ ")).toBe(expected && variable.some((p) => p.name === name));
    }
  });

  it("BUD-07@poc FR 21: every overdue charge of a payment can be marked skipped by its date (the API takes any overdue charge)", async () => {
    const skip = vi.fn(() => ({ status: 200, body: charge({ dueOn: "2026-10-10", status: "skipped" }) }));
    const before = CHARGES.p3;
    onTestFinished(() => {
      CHARGES.p3 = before!;
    });
    CHARGES.p3 = [charge({ dueOn: "2026-10-10", status: "overdue", overdueDays: 37 }), OVERDUE];
    const { client } = statusApi({ "POST /v1/recurring/payments/p3/charges/2026-10-10/skip": skip });
    renderAt(PAGE, client);
    await screen.findByRole("table");
    fireEvent.click(within(rowOf("^Квартплата")).getByRole("button", { name: "Ще дії" }));
    expect(await screen.findByRole("menuitem", { name: /Позначити пропущеним: 10\s+лист/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: /Позначити пропущеним: 10\s+жовт/ }));
    await waitFor(() => expect(skip).toHaveBeenCalledTimes(1));
  }, 20000);

  it("BUD-07@poc FR 14: a payment belongs to the whole space: no share and no «Хто компенсує» anywhere on the screen", async () => {
    renderAt(PAGE, statusApi().client);
    await screen.findByRole("table");
    const page = plain(document.body.textContent);
    expect(page).not.toMatch(/Хто компенсує|частка|Частка/);
  });

  it("BUD-07@poc FR 18: the screen has no notification setting or control for regular payments", async () => {
    renderAt(PAGE, statusApi().client);
    await screen.findByRole("table");
    expect(screen.queryByRole("checkbox", { name: /сповіщ/i })).toBeNull();
    expect(screen.queryByRole("switch", { name: /сповіщ/i })).toBeNull();
    // The header has the bell of every page (UX-09@ds FR 25); the screen itself has no notification control.
    expect(within(screen.getByRole("main")).queryByRole("button", { name: /сповіщ/i })).toBeNull();
  });
});

describe("BUD-07@poc FR 9 (reviewer): the words of income charges and the one-currency guard of the change mark", () => {
  it("BUD-07@poc FR 9, AC13: income is «Отримано», «Отримано із запізненням», «Очікується», «Пропущено»; expense keeps its words", () => {
    const id = (type: "income" | "expense", over: Record<string, unknown>) =>
      chargeMark("uk", type, charge(over) as never).id;
    expect(id("income", { status: "paid", paidOn: "2026-11-01" })).toBe("e.received");
    expect(id("income", { status: "paid-late", paidOn: "2026-11-12" })).toBe("e.receivedLate");
    expect(id("income", { status: "expected" })).toBe("e.expected");
    expect(id("income", { status: "skipped" })).toBe("e.skipped");
    expect(id("expense", { status: "paid", paidOn: "2026-11-01" })).toBe("d.paid");
    expect(id("expense", { status: "paid-late", paidOn: "2026-11-12" })).toBe("d.paidLate");
  });

  it("BUD-07@poc FR 9: a change across currencies shows no figure", () => {
    const t: Translate = (key, params) => translate("uk", key, params);
    const change = { from: money("9.99", "GBP"), to: money("11.99"), on: "2026-10-30", transactionId: "t1" };
    expect(amountChangeMark(t, "uk", "expense", change)).toBeNull();
    expect(amountChangeMark(t, "uk", "expense", { ...change, from: money("9.99") })?.amount).toMatch(
      /^2,00\s€$/,
    );
  });
});

describe("BUD-07@poc: a full day of the calendar and the account of a payment", () => {
  it("BUD-07@poc: a day with 10 payments offers «ще N» — a button with the whole list of the day; Esc closes it and returns the focus", async () => {
    const items = Array.from({ length: 10 }, (_, i) =>
      payment({ id: `d${i}`, name: `Платіж ${i + 1}`, anchorDate: "2026-08-18", nextDate: "2026-11-18" }),
    );
    const charges = Object.fromEntries(
      items.map((p) => [
        `GET /v1/recurring/payments/${p.id}/charges`,
        { status: 200, body: { paymentId: p.id, items: [charge({ dueOn: "2026-11-18" })] } },
      ]),
    );
    renderAt(
      PAGE,
      api({ "GET /v1/recurring/payments": { status: 200, body: { items } }, ...charges }).client,
    );
    const calendar = await screen.findByRole("grid", { name: "Календар" });
    const more = await within(calendar).findByRole("button", { name: /^ще \d+$/ });
    const day = more.closest<HTMLElement>('[role="gridcell"]')!;
    expect(
      within(day)
        .getAllByRole("listitem")
        .filter((li) => li.matches(".rec-cal-item")),
    ).toHaveLength(1);
    expect(within(day).getByText("Платіж 1")).toBeTruthy();
    expect(more.textContent).toBe("ще 9");
    fireEvent.click(more);
    const dialog = screen.getByRole("dialog", { name: /^Платежі 18\s/ });
    expect(within(dialog).getAllByRole("listitem")).toHaveLength(10);
    const close = within(dialog).getByRole("button", { name: "Закрити" });
    expect(document.activeElement).toBe(close);
    fireEvent.keyDown(close, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(more);
  });

  it("BUD-07@poc: a day with one payment has no «ще N» button", async () => {
    vi.setSystemTime(new Date("2026-10-16T10:00:00Z"));
    renderAt(PAGE, statusApi().client);
    await screen.findByRole("table");
    const calendar = screen.getByRole("grid", { name: "Календар" });
    const day = calendar.querySelector<HTMLElement>("[data-date='2026-10-10']")!;
    expect(within(day).getByText("Квартплата")).toBeTruthy();
    expect(within(day).queryByRole("button")).toBeNull();
  });

  it("DS-01@poc: the account number stands on its own line under the account name and both are still read", async () => {
    renderAt(PAGE, api().client);
    await screen.findByRole("rowheader", { name: /YouTube/ });
    const cell = rowOf("YouTube").querySelector(".rec-account")!;
    const mask = cell.querySelector(".ws-tx-account-mask")!;
    expect(mask.textContent).toMatch(/^··\d{4}$/);
    expect(plain(cell.textContent)).toBe(
      `${cell.querySelector(".ws-tx-account-name")!.textContent} ${mask.textContent}`,
    );
  });
});

describe("CMP-03@poc: the selects of «Новий регулярний платіж» are the shared ones", () => {
  it("CMP-03@poc AC4: «Частота», «Категорія» and «Рахунок» are the shared select", async () => {
    renderAt(FORM, api().client);
    for (const name of [/^Частота/, /^Категорія$/, /^Рахунок$/]) {
      const box = await screen.findByRole("combobox", { name });
      expect(box.className).toContain("ws-select-control");
    }
  });
});
