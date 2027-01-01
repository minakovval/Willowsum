import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { BRAND_NAME, I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AuthApiProvider } from "../../auth/api.ts";
import { fakeApi, plain, resetAuthState, type Reply } from "../../auth/testing.tsx";
import { ReimportScreen } from "./ReimportScreen.tsx";
import type { SheetRowInput } from "./reimportApi.ts";
import { decisionsOf as decisionsOfShown } from "./reimportModel.ts";

/**
 * G19 part 2 (IMP-04@main-flows FR 3, FR 4, AC5, AC7, AC9; IMP-18@main-flows AC1): the screen of the re-import of a
 * table on the server's plan (`POST /v1/import/sheet-comparison`, read only) and the one apply
 * (`POST /v1/import/sheet-decisions`). The fake API answers as the server does. Synthetic data only. The board for this
 * screen is not recorded as approved in docs/design/ARTIFACTS.md: the layout is CMP-26's comparison variant.
 */
const ACC = "00000000-0000-4000-8000-000000000001";
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const eur = (amount: string) => ({ amount, currency: "EUR" });
const row = (n: number, date: string, amount: string, description: string, category: string | null = null) =>
  ({ row: n, date, amount: eur(amount), description, category }) satisfies SheetRowInput;

const ROWS: SheetRowInput[] = [
  row(1, "2025-11-03", "-65.00", "Кава", "Їжа"),
  row(2, "2025-11-04", "-12.00", "Хліб", "Їжа"),
  row(3, "2025-11-25", "-321.90", "APTEKA DOBROHO DNIA", "Здоров'я"),
  row(4, "2025-11-18", "-2499.00", "Rozetka", "Дім › Побут"),
  row(5, "2025-11-07", "-185.00", "Кафе Львівська", "Їжа"),
  row(6, "2025-11-30", "-40.00", "Нова кава", "Їжа"),
  row(7, "2025-11-30", "-41.00", "Нова булка", "Їжа"),
];
const T_APT = id(10);
const T_ROZ = id(11);
const T_CAFE = id(12);
const T_NETFLIX = id(13);
const FP = (n: number) => `s1:aaaaaaaaaa:2025113${n}:bbbbbbbbbb:cccccccccc:dddddddddd:1`;

const plan = {
  rows: [
    { row: 1, fingerprint: FP(1), kind: "unchanged", of: id(20) },
    { row: 2, fingerprint: FP(2), kind: "unchanged", of: id(21) },
    {
      row: 3,
      fingerprint: FP(3),
      kind: "changed",
      of: T_APT,
      field: "amount",
      take: "bank",
      yourChange: false,
    },
    {
      row: 4,
      fingerprint: FP(4),
      kind: "changed",
      of: T_ROZ,
      field: "category",
      take: "as-is",
      yourChange: true,
    },
    {
      row: 5,
      fingerprint: FP(5),
      kind: "changed",
      of: T_CAFE,
      field: "amount",
      take: "sheet",
      yourChange: false,
    },
    { row: 6, fingerprint: FP(6), kind: "new" },
    { row: 7, fingerprint: FP(7), kind: "new" },
  ],
  missing: [{ transactionId: T_NETFLIX, decision: "keep" }],
  counts: { all: 8, changed: 3, new: 2, missing: 1, unchanged: 2 },
};

const books: Record<string, unknown> = {
  [T_APT]: {
    id: T_APT,
    accountId: ACC,
    amount: eur("-312.90"),
    date: "2025-11-25",
    counterparty: null,
    description: "APTEKA DOBROHO DNIA",
  },
  [T_ROZ]: {
    id: T_ROZ,
    accountId: ACC,
    amount: eur("-2499.00"),
    date: "2025-11-18",
    counterparty: "Rozetka",
    description: null,
  },
  [T_CAFE]: {
    id: T_CAFE,
    accountId: ACC,
    amount: eur("-180.00"),
    date: "2025-11-07",
    counterparty: "Кафе Львівська",
    description: null,
  },
  [T_NETFLIX]: {
    id: T_NETFLIX,
    accountId: ACC,
    amount: eur("-8.99"),
    date: "2025-11-04",
    counterparty: "Netflix",
    description: null,
  },
};

function space(over: Record<string, Reply | (() => Reply)> = {}, comparison: unknown = plan) {
  const handlers: Record<string, Reply | (() => Reply)> = {
    "POST /v1/import/sheet-comparison": { status: 200, body: comparison },
    "POST /v1/import/bank-merge-plan": {
      status: 200,
      body: { auto: [{ first: "row:6", second: id(30) }], doubtful: [], unpaired: ["row:7"] },
    },
    "POST /v1/import/sheet-decisions": { status: 200, body: { applied: 3 } },
    ...Object.fromEntries(
      Object.entries(books).map(([k, v]) => [`GET /v1/transactions/${k}`, { status: 200, body: v } as Reply]),
    ),
    ...over,
  };
  return fakeApi(handlers);
}

const show = (api: ReturnType<typeof fakeApi>, locale: "uk" | "en" = "uk", rows: SheetRowInput[] = ROWS) =>
  render(
    <I18nProvider initialLocale={locale}>
      <AuthApiProvider value={api.client}>
        <ReimportScreen accountId={ACC} rows={rows} />
      </AuthApiProvider>
    </I18nProvider>,
  );
const sent = (api: ReturnType<typeof fakeApi>) =>
  api.calls.filter((c) => c.method === "POST" && c.path === "/v1/import/sheet-decisions");
const decisionsOf = (api: ReturnType<typeof fakeApi>) =>
  (sent(api)[0]?.body as { decisions: Record<string, unknown>[] }).decisions;
const rowOf = (label: string): HTMLElement => {
  const n = label.replace("Рядок ", "");
  const found = [...document.querySelectorAll<HTMLElement>("tbody tr")].find(
    (tr) => tr.querySelector('td[data-label="№"] .imp-reimport-row > span:first-child')?.textContent === n,
  );
  if (!found) throw new Error(`no row ${n}`);
  return found;
};
beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
});
afterEach(cleanup);

describe("IMP-04@main-flows FR 3: the pills of the comparison", () => {
  it("IMP-04@main-flows FR 3: the pills «Усі», «Змінені», «Нові», «Зниклі з таблиці», «Без змін» carry the server's counts; a pill filters the rows", async () => {
    const api = space();
    show(api);
    const tabs = await screen.findByRole("tablist", { name: "Які рядки показати" });
    const names = within(tabs)
      .getAllByRole("tab")
      .map((x) => x.getAttribute("aria-label"));
    expect(names).toEqual(["Усі, 8", "Змінені, 3", "Нові, 2", "Зниклі з таблиці, 1", "Без змін, 2"]);
    fireEvent.click(within(tabs).getByRole("tab", { name: "Зниклі з таблиці, 1" }));
    expect(screen.getAllByRole("row").length).toBe(1 + 1 + 1);
    expect(screen.getByText("Netflix")).toBeTruthy();
    fireEvent.click(within(tabs).getByRole("tab", { name: "Без змін, 2" }));
    expect(screen.queryByText("Netflix")).toBeNull();
    expect(screen.getByText("Хліб")).toBeTruthy();
  });

  it("IMP-18@main-flows AC1: a row known by its fingerprint is «Без змін» and the apply sends nothing for it", async () => {
    const api = space(
      {},
      {
        rows: [{ row: 1, fingerprint: FP(1), kind: "unchanged", of: id(20) }],
        missing: [],
        counts: { all: 1, changed: 0, new: 0, missing: 0, unchanged: 1 },
      },
    );
    show(api, "uk", [ROWS[0]!]);
    await screen.findByRole("tablist");
    expect(plain(screen.getByTestId("reimport-status").textContent)).toBe(
      "Додамо 0 · зіллємо з випискою 0 · оновимо 0 · 1 без змін пропустимо",
    );
    await act(async () => screen.getByRole("button", { name: "Застосувати" }).click());
    await waitFor(() => expect(sent(api).length).toBe(1));
    expect(decisionsOf(api)).toEqual([]);
  });

  it("IMP-04@main-flows FR 3: no rows at all — «Рядків немає», no table", async () => {
    const api = space(
      {},
      { rows: [], missing: [], counts: { all: 0, changed: 0, new: 0, missing: 0, unchanged: 0 } },
    );
    show(api, "uk", []);
    expect(await screen.findByText("Рядків немає")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });
});

describe("IMP-04@main-flows FR 4: the changed rows and the decision «Взяти»", () => {
  it("IMP-04@main-flows FR 4: a changed row shows «У таблиці тепер» on the left and «У Willowsum» on the right, the differing amount marked, the default «Як у таблиці»", async () => {
    const api = space();
    show(api);
    await screen.findByRole("tablist");
    expect(screen.getByText("У таблиці тепер")).toBeTruthy();
    expect(screen.getByText(`У ${BRAND_NAME}`)).toBeTruthy();
    await waitFor(() => expect(within(rowOf("Рядок 5")).getByText(/180,00/)).toBeTruthy());
    const cafe = rowOf("Рядок 5");
    expect(plain(within(cafe).getByText(/185,00/).textContent)).toContain("185,00");
    const marked = [...cafe.querySelectorAll<HTMLElement>('[data-diff="true"]')].map(
      (c) => c.dataset["label"],
    );
    expect(marked).toEqual(["Сума", "Сума"]);
    expect((within(cafe).getByRole("combobox", { name: "Взяти" }) as HTMLSelectElement).value).toBe("sheet");
  });

  it("IMP-04@main-flows FR 4: the value from the bank is offered as «Як у Willowsum» with the mark «з банку» and is the default (AC7)", async () => {
    const api = space();
    show(api);
    await screen.findByRole("tablist");
    await waitFor(() => expect(within(rowOf("Рядок 3")).getByText(/312,90/)).toBeTruthy());
    const select = within(rowOf("Рядок 3")).getByRole("combobox", { name: "Взяти" }) as HTMLSelectElement;
    expect(select.value).toBe("bank");
    expect([...select.options].map((o) => o.textContent)).toEqual([
      "Оберіть…",
      "Як у таблиці",
      `Як у ${BRAND_NAME}`,
    ]);
    expect([...select.options].map((o) => o.value)).toEqual(["", "sheet", "bank"]);
    expect(within(rowOf("Рядок 3")).getByText("з банку")).toBeTruthy();
    expect(within(rowOf("Рядок 5")).queryByText("з банку")).toBeNull();
  });

  it("IMP-04@main-flows AC7: applied with the default of a value from the bank — the request keeps the amount (no value sent) and carries the new fingerprint, so the change is not shown next time", async () => {
    const api = space();
    show(api);
    await screen.findByRole("tablist");
    await act(async () => screen.getByRole("button", { name: "Застосувати" }).click());
    await waitFor(() => expect(sent(api).length).toBe(1));
    expect(decisionsOf(api)).toContainEqual({
      kind: "take",
      transactionId: T_APT,
      fingerprint: FP(3),
      take: "bank",
    });
  });

  it("IMP-04@main-flows AC5: the category the user set by hand is «Як у Willowsum» with the mark «ваша зміна», the category cell is highlighted and the apply sends «as-is»", async () => {
    const api = space();
    show(api);
    await screen.findByRole("tablist");
    await waitFor(() => expect(within(rowOf("Рядок 4")).getByText("ваша зміна")).toBeTruthy());
    const roz = rowOf("Рядок 4");
    expect(
      [...roz.querySelectorAll<HTMLElement>('[data-diff="true"]')].map((c) => c.dataset["label"]),
    ).toEqual(["Категорія"]);
    expect((within(roz).getByRole("combobox", { name: "Взяти" }) as HTMLSelectElement).value).toBe("as-is");
    expect(within(roz).queryByText("з банку")).toBeNull();
    await act(async () => screen.getByRole("button", { name: "Застосувати" }).click());
    await waitFor(() => expect(sent(api).length).toBe(1));
    expect(decisionsOf(api)).toContainEqual({
      kind: "take",
      transactionId: T_ROZ,
      fingerprint: FP(4),
      take: "as-is",
    });
  });

  it("IMP-04@main-flows FR 4: «Як у таблиці» sends the table's amount of the one differing field with the fingerprint; a change of the choice is the user's, not a second request", async () => {
    const api = space();
    show(api);
    await screen.findByRole("tablist");
    await waitFor(() => expect(within(rowOf("Рядок 5")).getByText(/180,00/)).toBeTruthy());
    await act(async () => screen.getByRole("button", { name: "Застосувати" }).click());
    await waitFor(() => expect(sent(api).length).toBe(1));
    expect(decisionsOf(api)).toContainEqual({
      kind: "take",
      transactionId: T_CAFE,
      fingerprint: FP(5),
      take: "sheet",
      amount: eur("-185.00"),
    });
    expect(await screen.findByTestId("reimport-applied")).toBeTruthy();
    expect(plain(screen.getByTestId("reimport-applied").textContent)).toBe("Рішення застосовано: 3.");
  });

  it("IMP-04@main-flows FR 4: the status line counts what the apply does — the new rows less the merges with the bank, the merges, the rows taken from the table, the unchanged ones; it follows a changed choice", async () => {
    const api = space();
    show(api);
    await screen.findByRole("tablist");
    const line = () => plain(screen.getByTestId("reimport-status").textContent);
    await waitFor(() =>
      expect(line()).toBe("Додамо 1 · зіллємо з випискою 1 · оновимо 1 · 2 без змін пропустимо"),
    );
    await waitFor(() => expect(within(rowOf("Рядок 5")).getByText(/180,00/)).toBeTruthy());
    fireEvent.change(within(rowOf("Рядок 5")).getByRole("combobox", { name: "Взяти" }), {
      target: { value: "as-is" },
    });
    expect(line()).toBe("Додамо 1 · зіллємо з випискою 1 · оновимо 0 · 2 без змін пропустимо");
  });
});

describe("IMP-04@main-flows AC6 and #1702: «Взяти» carries the table's category and split", () => {
  const CAT_TAXI = id(40);
  const CAT_FOOD = id(41);
  const CAT_HOME = id(42);
  const T_UKLON = id(50);
  const T_SPLIT = id(51);
  const FILE_ROWS: SheetRowInput[] = [
    { ...row(1, "2025-11-22", "-210.00", "Uklon", "Транспорт › Таксі"), categoryId: CAT_TAXI },
    {
      ...row(2, "2025-11-23", "-100.00", "Сільпо", null),
      parts: [
        { category: "Їжа", categoryId: CAT_FOOD, amount: eur("-60.00") },
        { category: "Дім", categoryId: CAT_HOME, amount: eur("-40.00") },
      ],
    },
  ];
  const filePlan = (take: string) => ({
    rows: [
      {
        row: 1,
        fingerprint: FP(1),
        kind: "changed",
        of: T_UKLON,
        field: "category",
        take,
        yourChange: false,
      },
      {
        row: 2,
        fingerprint: FP(2),
        kind: "changed",
        of: T_SPLIT,
        field: "category",
        take: "sheet",
        yourChange: false,
      },
    ],
    missing: [],
    counts: { all: 2, changed: 2, new: 0, missing: 0, unchanged: 0 },
  });
  const tx = (tid: string, amount: string) => ({
    status: 200,
    body: {
      id: tid,
      accountId: ACC,
      amount: eur(amount),
      date: "2025-11-22",
      counterparty: null,
      description: null,
    },
  });
  const fileApi = (take = "sheet") =>
    space(
      {
        [`GET /v1/transactions/${T_UKLON}`]: tx(T_UKLON, "-210.00"),
        [`GET /v1/transactions/${T_SPLIT}`]: tx(T_SPLIT, "-90.00"),
      },
      filePlan(take),
    );

  it("IMP-04@main-flows AC6: a category the table has and Willowsum lacks is taken with the default decision — the request carries categoryId (the category «з файлу»)", async () => {
    const api = fileApi();
    show(api, "uk", FILE_ROWS);
    await screen.findByRole("tablist");
    const select = within(rowOf("Рядок 1")).getByRole("combobox", { name: "Взяти" }) as HTMLSelectElement;
    expect(select.value).toBe("sheet");
    await act(async () => screen.getByRole("button", { name: "Застосувати" }).click());
    await waitFor(() => expect(sent(api).length).toBe(1));
    expect(decisionsOf(api)).toContainEqual({
      kind: "take",
      transactionId: T_UKLON,
      fingerprint: FP(1),
      take: "sheet",
      categoryId: CAT_TAXI,
      split: null,
    });
  });

  it("IMP-04@main-flows AC6: «Як у Willowsum» for a category sends no categoryId and no split", async () => {
    const api = fileApi("as-is");
    show(api, "uk", FILE_ROWS);
    await screen.findByRole("tablist");
    await act(async () => screen.getByRole("button", { name: "Застосувати" }).click());
    await waitFor(() => expect(sent(api).length).toBe(1));
    expect(decisionsOf(api)).toContainEqual({
      kind: "take",
      transactionId: T_UKLON,
      fingerprint: FP(1),
      take: "as-is",
    });
  });

  it("IMP-04@main-flows FR 4: a split row of the table is carried — «Як у таблиці» sends split with the parts' category ids and amounts, and a whole row sends split null", async () => {
    const api = fileApi();
    show(api, "uk", FILE_ROWS);
    await screen.findByRole("tablist");
    await act(async () => screen.getByRole("button", { name: "Застосувати" }).click());
    await waitFor(() => expect(sent(api).length).toBe(1));
    expect(decisionsOf(api)).toContainEqual({
      kind: "take",
      transactionId: T_SPLIT,
      fingerprint: FP(2),
      take: "sheet",
      split: {
        mode: "categories",
        parts: [
          { categoryId: CAT_FOOD, amount: "-60.00" },
          { categoryId: CAT_HOME, amount: "-40.00" },
        ],
      },
    });
  });

  it("IMP-04@main-flows FR 4: a part whose category has no id sends no split (Willowsum's split stays) and never a guessed one", async () => {
    const api = fileApi();
    const rows = [FILE_ROWS[0]!, { ...FILE_ROWS[1]!, parts: [{ category: "Їжа", amount: eur("-100.00") }] }];
    show(api, "uk", rows);
    await screen.findByRole("tablist");
    await act(async () => screen.getByRole("button", { name: "Застосувати" }).click());
    await waitFor(() => expect(sent(api).length).toBe(1));
    // AC6: without every part's id the category cannot be taken, so no decision for the row is sent at all — no split,
    // and the fingerprint is not renewed (the table's split can be taken once the ids are known).
    expect(decisionsOf(api).filter((x) => x["transactionId"] === T_SPLIT)).toEqual([]);
  });

  // that describe. On head 526b43b8 it fails (split: null and categoryId are sent); remove `.fails` with the patch.
  it("IMP-04@main-flows FR 4, BR 1 «ні оновлена таблиця не перезаписують ручних змін»: «Як у таблиці» of a changed date, amount or description sends no split and no categoryId — a split Willowsum has (a person's own) stays", async () => {
    const changedField = (row: number, of: string, field: string) => ({
      row,
      fingerprint: FP(row),
      kind: "changed",
      of,
      field,
      take: "sheet",
      yourChange: false,
    });
    const api = space(
      {
        [`GET /v1/transactions/${T_UKLON}`]: tx(T_UKLON, "-210.00"),
        [`GET /v1/transactions/${T_SPLIT}`]: tx(T_SPLIT, "-100.00"),
      },
      {
        rows: [changedField(1, T_UKLON, "date"), changedField(2, T_SPLIT, "description")],
        missing: [],
        counts: { all: 2, changed: 2, new: 0, missing: 0, unchanged: 0 },
      },
    );
    show(api, "uk", FILE_ROWS);
    await screen.findByRole("tablist");
    await act(async () => screen.getByRole("button", { name: "Застосувати" }).click());
    await waitFor(() => expect(sent(api).length).toBe(1));
    expect(decisionsOf(api)).toEqual([
      { kind: "take", transactionId: T_UKLON, fingerprint: FP(1), take: "sheet", date: "2025-11-22" },
      { kind: "take", transactionId: T_SPLIT, fingerprint: FP(2), take: "sheet", description: "Сільпо" },
    ]);
  });
});

describe("#1702: the table's split in the decisions of the model", () => {
  it("IMP-04@main-flows FR 4: «Як у таблиці» of a category whose split has a part without a category id sends no split, never a partial one", () => {
    const sheet: SheetRowInput = {
      ...row(2, "2025-11-23", "-100.00", "Сільпо", null),
      categoryId: id(41),
      parts: [
        { category: "Їжа", categoryId: id(41), amount: eur("-60.00") },
        { category: "Дім", amount: eur("-40.00") },
      ],
    };
    const shown = [
      { id: "row:2", group: "changed", sheet, transactionId: id(51), field: "category", fingerprint: FP(2) },
    ] as const;
    expect(decisionsOfShown(shown, new Map([["row:2", "sheet"]]))).toEqual([
      { kind: "take", transactionId: id(51), fingerprint: FP(2), take: "sheet", categoryId: id(41) },
    ]);
  });
});

describe("IMP-04@main-flows AC6: a changed category without its id", () => {
  it("IMP-04@main-flows AC6: a category the table changed whose id is unknown sends no decision, so its fingerprint is not renewed and the category can be taken later", () => {
    const sheet: SheetRowInput = row(1, "2025-11-20", "-82.00", "Uklon", "Транспорт › Таксі");
    const shown = [
      { id: "row:1", group: "changed", sheet, transactionId: id(50), field: "category", fingerprint: FP(1) },
    ] as const;
    expect(decisionsOfShown(shown, new Map([["row:1", "as-is"]]))).toEqual([]);
    expect(decisionsOfShown(shown, new Map())).toEqual([]);
  });
});

describe("IMP-04@main-flows FR 3: the rows gone from the table", () => {
  it("IMP-04@main-flows AC9: «Зниклі з таблиці» — «Лишити» is the default and sends nothing; «Прибрати» sends a remove of that transaction", async () => {
    const api = space();
    show(api);
    await screen.findByRole("tablist");
    await act(async () => screen.getByRole("button", { name: "Застосувати" }).click());
    await waitFor(() => expect(sent(api).length).toBe(1));
    expect(decisionsOf(api).some((d) => d["kind"] === "remove")).toBe(false);
    cleanup();

    const again = space();
    show(again);
    await screen.findByRole("tablist");
    fireEvent.click(screen.getByRole("tab", { name: "Зниклі з таблиці, 1" }));
    await waitFor(() => expect(screen.getByText("Netflix")).toBeTruthy());
    const select = screen.getByRole("combobox", { name: "Взяти" }) as HTMLSelectElement;
    expect(select.value).toBe("keep");
    fireEvent.change(select, { target: { value: "remove" } });
    await act(async () => screen.getByRole("button", { name: "Застосувати" }).click());
    await waitFor(() => expect(sent(again).length).toBe(1));
    expect(decisionsOf(again)).toContainEqual({ kind: "remove", transactionId: T_NETFLIX });
  });
});

describe("IMP-04@main-flows FR 4: failures and the texts", () => {
  it("IMP-04@main-flows FR 3: a plan that cannot be read shows the error with «Спробувати ще раз», and the retry shows the table", async () => {
    let ok = false;
    const api = space({
      "POST /v1/import/sheet-comparison": () =>
        ok ? { status: 200, body: plan } : { status: 500, body: {} },
    });
    show(api);
    expect(await screen.findByText(`Помилка. Не вдалося порівняти таблицю з ${BRAND_NAME}`)).toBeTruthy();
    ok = true;
    await act(async () => screen.getByRole("button", { name: /Спробувати ще раз|Повторити/ }).click());
    expect(await screen.findByRole("tablist")).toBeTruthy();
  });

  it("IMP-04@main-flows FR 4: a refused apply says so, keeps the choices and sends nothing twice on its own", async () => {
    const api = space({ "POST /v1/import/sheet-decisions": { status: 500, body: {} } });
    show(api);
    await screen.findByRole("tablist");
    await act(async () => screen.getByRole("button", { name: "Застосувати" }).click());
    expect((await screen.findByRole("alert")).textContent).toContain("Не вдалося застосувати рішення");
    expect(sent(api).length).toBe(1);
    expect(screen.queryByTestId("reimport-applied")).toBeNull();
  });

  it("IMP-04@main-flows FR 4: more decisions than the server takes at once are refused here and nothing is sent", async () => {
    const many = Array.from({ length: 501 }, (_, i) => row(i + 1, "2025-11-07", "-1.00", `Рядок ${i + 1}`));
    const comparison = {
      rows: many.map((r) => ({
        row: r.row,
        fingerprint: FP(1),
        kind: "changed",
        of: id(1000 + r.row),
        field: "amount",
        take: "sheet",
        yourChange: false,
      })),
      missing: [],
      counts: { all: 501, changed: 501, new: 0, missing: 0, unchanged: 0 },
    };
    const api = space({}, comparison);
    show(api, "uk", many);
    await screen.findByRole("tablist");
    await act(async () => screen.getByRole("button", { name: "Застосувати" }).click());
    expect((await screen.findByRole("alert")).textContent).toContain("не більше 500");
    expect(sent(api).length).toBe(0);
  });

  it("IMP-04@main-flows FR 3: the texts exist in English", async () => {
    const api = space();
    show(api, "en");
    const tabs = await screen.findByRole("tablist", { name: "Which rows to show" });
    expect(
      within(tabs)
        .getAllByRole("tab")
        .map((x) => x.getAttribute("aria-label")),
    ).toEqual(["All, 8", "Changed, 3", "New, 2", "Missing from the table, 1", "Unchanged, 2"]);
    expect(screen.getByText("In the table now")).toBeTruthy();
    expect(screen.getByText(`In ${BRAND_NAME}`)).toBeTruthy();
    expect(plain(screen.getByTestId("reimport-status").textContent)).toContain(
      "Add 1 · merge with the statement 1",
    );
    expect(screen.getByRole("button", { name: "Apply" })).toBeTruthy();
  });
});

describe("IMP-04@main-flows FR 3 (guide 8.2): the comparison says that nothing is written yet", () => {
  const UK = "Нічого ще не записано: це станеться лише після «Застосувати».";
  const EN = "Nothing has been written yet: that happens only after “Apply”.";

  it("IMP-04@main-flows FR 3: it stands by the line under the table and goes once the decisions are applied", async () => {
    const api = space();
    show(api);
    await screen.findByRole("tablist");
    expect(screen.getByText(UK)).toBeTruthy();
    await act(async () => screen.getByRole("button", { name: "Застосувати" }).click());
    await screen.findByTestId("reimport-applied");
    expect(screen.queryByText(UK)).toBeNull();
  });

  it("IMP-04@main-flows FR 3: in English", async () => {
    show(space(), "en");
    await screen.findByRole("tablist");
    expect(screen.getByText(EN)).toBeTruthy();
  });
});

describe("IMP-04@main-flows FR 4: «Взяти» is named as the columns, in English too", () => {
  it("IMP-04@main-flows FR 4: «As in the table» / «As in {brand}», the bank's value marked “from the bank”", async () => {
    show(space(), "en");
    await screen.findByRole("tablist");
    const selects = screen.getAllByRole("combobox", { name: "Take" }) as HTMLSelectElement[];
    const bank = selects.find((s) => s.value === "bank")!;
    expect([...bank.options].map((o) => o.textContent).slice(1)).toEqual([
      "As in the table",
      `As in ${BRAND_NAME}`,
    ]);
    expect(screen.getByText("from the bank")).toBeTruthy();
  });
});

describe("IMP-04@main-flows FR 3, guide 3.6: the summary says the period and the account of the sheet's rows", () => {
  const scope = () => plain(screen.getByTestId("reimport-scope").textContent);

  it("IMP-04@main-flows FR 3: the dates of the rows and the account's name", async () => {
    const api = space({
      "GET /v1/accounts": {
        status: 200,
        body: { items: [{ id: ACC, name: "Готівка", number: null }], nextCursor: null },
      },
    });
    show(api);
    await screen.findByRole("tablist");
    await waitFor(() => expect(scope()).toMatch(/^Рядки таблиці за .+ · рахунок: Готівка$/));
  });

  it("IMP-04@main-flows FR 3: the names cannot be read — the period alone", async () => {
    show(space());
    await screen.findByRole("tablist");
    expect(scope()).toMatch(/^Рядки таблиці за [^·]+$/);
  });
});
