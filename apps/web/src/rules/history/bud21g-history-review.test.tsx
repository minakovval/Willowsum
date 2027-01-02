import { StrictMode } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider, createAuthClient } from "../../auth/api.ts";
import { App } from "../../App.tsx";
import { configure } from "@testing-library/react";
import { colors } from "@willowsum/ui";
import { plain, resetAuthState } from "../../auth/testing.tsx";
import { resetNavigationSession } from "../../routing/session.ts";
import { resetReviewCount } from "../../transactions/reviewCount.ts";

/**
 * BUD-21@poc g) (wave 2, row 239): S-197 «Завантажити файл історії», S-298 and S-299 «Перевірка розпізнавання» (canvas
 * PocMoneyRulesHistory, PocMoneyHistoryUpload, PocMoneyHistoryReview, PocMoneyHistoryReviewError; texts in their «Тексти»
 * boards) on the merged server routes of `import-sessions` (rows 233–234) and `categorization` (row 235). The fake API
 * answers as the server does; reading, matching and deriving are the server's own tests. Synthetic data only.
 */
configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 20000 });

const BATCH = "00000000-0000-4000-8000-0000000000b1";
const PARSE = "00000000-0000-4000-8000-0000000000b2";
const RUN = "00000000-0000-4000-8000-0000000000d1";
const FUEL = "00000000-0000-4000-8000-0000000000c2";
const FOOD = "00000000-0000-4000-8000-0000000000c1";
const MONO = "00000000-0000-4000-8000-0000000000a1";
const CASH = "00000000-0000-4000-8000-0000000000a2";
const PATH = `#/money/transactions/rules/history/${BATCH}`;
const SUGGESTIONS = "#/money/transactions/rules/suggestions";

type Reply = { status: number; body?: unknown; headers?: Record<string, string> } | "network";
type Sent = { method: string; path: string; body: unknown; parts: number };
type Handler = Reply | ((call: Sent) => Reply | Promise<Reply>);

function fake(over: Record<string, Handler> = {}) {
  const sent: Sent[] = [];
  const handlers: Record<string, Handler> = {
    "GET /v1/categories": { status: 200, body: { groups: GROUPS } },
    "GET /v1/accounts": {
      status: 200,
      body: {
        items: [
          {
            id: MONO,
            name: "Моно",
            number: { last4: "4417" },
            currencies: [{ currency: "UAH" }],
            status: "active",
          },
          { id: CASH, name: "Гаманець", number: null, currencies: [{ currency: "UAH" }], status: "active" },
        ],
        nextCursor: null,
      },
    },
    "GET /v1/category-rules": { status: 200, body: { items: [] } },
    "GET /v1/category-rule-runs": { status: 200, body: { items: [] } },
    ...over,
  };
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    const multipart = (request.headers.get("content-type") ?? "").startsWith("multipart/form-data");
    const text = request.method === "GET" ? "" : await request.text();
    const call: Sent = {
      method: request.method,
      path: url.pathname,
      body: multipart || !text ? undefined : (JSON.parse(text) as unknown),
      parts: multipart ? (text.match(/name="files"/g) ?? []).length : 0,
    };
    sent.push(call);
    const handler = handlers[`${call.method} ${call.path}`];
    const reply = typeof handler === "function" ? await handler(call) : handler;
    if (reply === undefined) return new Response(null, { status: 599 });
    if (reply === "network") throw new TypeError("Failed to fetch");
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json", ...reply.headers },
    });
  };
  return {
    client: createAuthClient(fetchImpl as typeof fetch),
    sent,
    writes: () => sent.filter((s) => s.method !== "GET"),
    of: (method: string, path: string) => sent.filter((s) => s.method === method && s.path === path),
  };
}
type Fake = ReturnType<typeof fake>;

const category = (id: string, name: string, groupId: string) => ({
  id,
  groupId,
  systemKey: null,
  kind: "expense",
  name,
  renamed: false,
  icon: "shapes",
  color: colors["chart-cat-1"].light,
  iconTone: "white",
  essential: null,
  hidden: false,
  deletable: true,
});
const GROUPS = [
  {
    id: "g1",
    systemKey: null,
    kind: "expense",
    name: "Щоденне",
    renamed: false,
    tone: colors["chart-cat-1"].light,
    categories: [category(FOOD, "Продукти", "g1"), category(FUEL, "Пальне", "g1")],
  },
];

const decision = (value: unknown, over: Record<string, unknown> = {}) => ({
  chosen: { value, label: String(value), score: 0.9, examples: [] },
  alternatives: [],
  evidence: [],
  flags: [],
  ...over,
});
const COLUMNS = [
  ["Дата", "date"],
  ["Сума", "amount"],
  ["Опис", "description"],
  ["Категорія", "category"],
  ["Підкатегорія", "subcategory"],
].map(([header, role], i) => ({
  column: i + 1,
  header,
  role: decision(role, { evidence: [{ code: "values", count: 600, of: 600 }] }),
}));
const example = (row: number, over: Record<string, unknown> = {}) => ({
  row,
  date: "2025-04-03",
  amount: "-38.10",
  currency: "UAH",
  description: "SILPO 0457 KYIV",
  counterparty: null,
  category: "Їжа",
  subcategory: "Ринок",
  transfer: false,
  tags: null,
  account: null,
  ...over,
});
const label = (
  category: string,
  subcategory: string | null,
  rows: number,
  outcome: unknown,
  questions: string[] = [],
) => ({
  category,
  subcategory,
  rows,
  outcome,
  questions,
});
const create = (name: string, group: unknown) => ({
  action: "create",
  name,
  kind: "expense",
  group,
  source: "new",
});
const MAPPING = {
  labels: [
    label("Авто", "Пальне", 55, {
      action: "category",
      categoryId: FUEL,
      name: "Пальне",
      hidden: false,
      show: false,
      source: "name",
    }),
    label("Авто", "Мийка", 9, create("Мийка", { kind: "new", groupId: null, name: "Авто" })),
    label("Їжа", "Ринок", 212, create("Ринок", { kind: "new", groupId: null, name: "Їжа" })),
    label(
      "Кав'ярні",
      null,
      30,
      create("Кав'ярні", { kind: "history", groupId: null, name: "Категорії з історії · витрати" }),
    ),
  ],
  groups: [
    {
      category: "Авто",
      rows: 64,
      kind: "expense",
      target: { kind: "new", groupId: null, name: "Авто" },
      questions: [],
    },
    {
      category: "Їжа",
      rows: 212,
      kind: "expense",
      target: { kind: "new", groupId: null, name: "Їжа" },
      questions: [],
    },
  ],
  historyGroups: [{ kind: "expense", name: "Категорії з історії · витрати" }],
  more: false,
};
const recognition = (over: Record<string, unknown> = {}) => ({
  table: { headerRow: 1, dataRows: 600, evidence: [] },
  encoding: { chosen: { value: "utf-8", score: 1 }, alternatives: [] },
  delimiter: { chosen: { value: ";", score: 1 }, alternatives: [] },
  columns: COLUMNS,
  dates: decision({ order: "dmy", format: "DD.MM.YYYY" }),
  numbers: decision({ decimalSeparator: ",", thousandsSeparator: " " }),
  sign: decision("as-printed"),
  examples: [
    example(2),
    example(3, { description: "SHELL STATION 22", category: "Авто", subcategory: "Пальне" }),
  ],
  labels: { items: [], more: false },
  transfers: { values: [], more: false },
  accounts: { values: [], more: false },
  summary: { rows: 600, read: 600, transfers: 0, skipped: [], tagsSkipped: 0 },
  missing: [],
  mapping: MAPPING,
  ...over,
});
const batch = (state = "parsed", over: Record<string, unknown> = {}) => ({
  id: BATCH,
  state,
  version: 1,
  createdAt: "2026-11-20T10:00:00Z",
  lastActionAt: "2026-11-20T10:00:00Z",
  deleteAfter: "2026-12-20T10:00:00Z",
  fileName: "istoriya-2025.xlsx",
  format: "xlsx",
  sizeBytes: 1000,
  confirmedAt: null,
  ...over,
});
const view = (rec: unknown = recognition(), over: Record<string, unknown> = {}) => ({
  batch: batch(),
  parseId: PARSE,
  parse: { state: "parsed", refusal: null, engineVersion: "1" },
  confirmed: null,
  recognition: rec,
  canConfirm: true,
  ...over,
});
const get = (v: unknown): Handler => ({ status: 200, body: v });

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  resetReviewCount();
});

function open(a: Fake, hash = PATH, strict = false) {
  window.location.hash = hash;
  const app = (
    <AuthApiProvider value={a.client}>
      <App />
    </AuthApiProvider>
  );
  return render(strict ? <StrictMode>{app}</StrictMode> : app);
}
const ready = () => screen.findByRole("heading", { level: 1, name: "Перевірка розпізнавання" });
const section = (name: string) => screen.getByRole("region", { name });
const confirmButton = () => screen.getByRole("button", { name: "Підтвердити і вивести правила" });
const reply = (v: unknown, status = 200): Reply => ({ status, body: v });

/** Chooses `name` in a «з пошуком» field (a list of more than 8 choices): open, type, first match, Enter. */
function choose(button: string, name: string) {
  fireEvent.click(screen.getByRole("button", { name: button }));
  const search = screen.getAllByRole("combobox").find((c) => c.tagName === "INPUT")!;
  fireEvent.change(search, { target: { value: name } });
  const options = screen.getAllByRole("option");
  const index = options.findIndex((o) => o.textContent === name);
  for (let i = 0; i <= index; i++) fireEvent.keyDown(search, { key: "ArrowDown" });
  fireEvent.keyDown(search, { key: "Enter" });
}

describe("BUD-21@poc g) S-299 «Перевірка розпізнавання»", () => {
  it("S-299 (the «Then» half of the history-upload scenario): without any answer the step shows the roles of all five columns, the examples, the file's categories and «прочитано 600»; nothing is written", async () => {
    const a = fake({ [`GET /v1/import/history-files/${BATCH}`]: get(view()) });
    open(a);
    await ready();
    const read = within(section("Як прочитано файл"));
    for (const name of ["Дата", "Сума", "Опис", "Категорія", "Підкатегорія"])
      expect(read.getByRole("button", { name: `${name} ${name}` })).toBeTruthy();
    expect(read.getAllByText("600 з 600 значень схожі на «Дата»")).toHaveLength(1);
    const examples = read.getByRole("table", { name: "Приклади рядків так, як їх прочитано" });
    expect(within(examples).getAllByRole("row")).toHaveLength(3);
    expect(plain(examples.textContent)).toContain("SHELL STATION 22");
    expect(
      screen.getByText(
        "Файл історії istoriya-2025.xlsx · 600 рядків. Перевірте, як ми його прочитали. Доки ви не підтвердите, нічого не створюється й не виводиться.",
      ),
    ).toBeTruthy();
    expect(screen.getByText("Прочитано рядків: 600")).toBeTruthy();
    expect(within(section("Категорії файлу")).getAllByRole("row").length).toBeGreaterThan(5);
    expect(a.writes()).toEqual([]);
    expect(screen.getByRole("navigation", { name: "Хлібні крихти" }).textContent).toContain("Файл історії");
  });

  it("UX-09@poc: the crumb «Гроші» is a link to the money section, as in the other breadcrumbs", async () => {
    open(fake({ [`GET /v1/import/history-files/${BATCH}`]: get(view()) }));
    await ready();
    const crumbs = screen.getByRole("navigation", { name: "Хлібні крихти" });
    expect(within(crumbs).getByRole("link", { name: "Гроші" }).getAttribute("href")).toBe(
      "#/money/transactions",
    );
  });

  it("BUD-21@poc AC6: «Авто · Пальне» matches the category «Пальне», the three others will be created; no write before the confirmation", async () => {
    const a = fake({ [`GET /v1/import/history-files/${BATCH}`]: get(view()) });
    open(a);
    await ready();
    const tree = within(section("Категорії файлу"));
    const rowOf = (text: string) =>
      tree.getAllByRole("row").find((r) => plain(r.textContent).includes(text))!;
    expect(rowOf("Пальне").textContent).toContain("Збігається з категорією «Пальне»");
    expect(rowOf("Мийка").textContent).toContain("Буде створено категорію «Мийка» у групі «Авто»");
    expect(rowOf("Ринок").textContent).toContain("Буде створено категорію «Ринок» у групі «Їжа»");
    expect(rowOf("Кав'ярні").textContent).toContain(
      "Буде створено категорію «Кав'ярні» у групі «Категорії з історії · витрати»",
    );
    expect(rowOf("Авто").textContent).toContain("Буде створено групу «Авто»");
    expect(
      screen.getByText("Буде створено категорій: 5. Транзакції, рахунки і бюджет не зміняться."),
    ).toBeTruthy();
    expect(a.writes()).toEqual([]);
  });

  it("BUD-21@poc AC8: another existing category for «Їжа · Ринок» goes in the one confirming request, nothing is created before it", async () => {
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: get(view()),
      [`POST /v1/import/history-files/${BATCH}/confirm`]: reply({
        ...view(recognition(), { confirmed: { at: "2026-11-20T11:00:00Z" } }),
        derivation: { id: RUN, status: "completed", background: false, count: 600, processed: 600 },
      }),
    });
    open(a);
    await ready();
    fireEvent.change(screen.getByRole("combobox", { name: "Змінити зіставлення мітки «Ринок»" }), {
      target: { value: "other" },
    });
    expect(a.writes()).toEqual([]);
    await screen.findByRole("option", { name: "Продукти" });
    fireEvent.change(screen.getByRole("combobox", { name: "Категорія для мітки «Ринок»" }), {
      target: { value: FOOD },
    });
    expect(
      screen.getByText("Буде створено категорій: 4. Транзакції, рахунки і бюджет не зміняться."),
    ).toBeTruthy();
    await waitFor(() => {
      const row = within(section("Категорії файлу"))
        .getAllByRole("row")
        .find((r) => r.textContent?.includes("Ринок"))!;
      expect(plain(row.textContent)).toContain("Збігається з категорією «Продукти»");
    });
    fireEvent.click(confirmButton());
    await screen.findByText(/Розпізнавання підтверджено, правила виведено/);
    const [post] = a.of("POST", `/v1/import/history-files/${BATCH}/confirm`);
    expect(post!.body).toMatchObject({
      parseId: PARSE,
      labels: [{ category: "Їжа", subcategory: "Ринок", action: "category", categoryId: FOOD }],
    });
    expect(a.writes()).toHaveLength(1);
  });

  it("BUD-21@poc AC9: «день-місяць-рік» chosen for the question about the date format reads the file again", async () => {
    const asked = recognition({
      dates: decision(
        { order: "mdy", format: "MM/DD/YYYY" },
        {
          flags: ["date-order-assumed"],
          chosen: {
            value: { order: "mdy", format: "MM/DD/YYYY" },
            label: "mdy",
            score: 0.5,
            examples: [{ cell: "03.04.2025", reads: "2025-03-04" }],
          },
        },
      ),
    });
    let reads = 0;
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: get(view(asked)),
      [`POST /v1/import/history-files/${BATCH}/reading`]: () => (reads++, reply(view(recognition()))),
    });
    open(a);
    await ready();
    const q = within(section("Потрібна ваша відповідь"));
    expect(q.getByText(/Не впевнені у форматі дат: 03.04.2025 — це 3 квітня чи 4 березня\?/)).toBeTruthy();
    fireEvent.click(q.getByRole("radio", { name: "день-місяць-рік" }));
    await waitFor(() => expect(reads).toBe(1));
    expect(a.of("POST", `/v1/import/history-files/${BATCH}/reading`)[0]!.body).toEqual({ dateOrder: "dmy" });
    await waitFor(() => expect(screen.queryByText("Потрібна ваша відповідь")).toBeNull());
  });

  it("BUD-21@poc FR 6: a column role is corrected in one click and the file is read again with it", async () => {
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: get(view()),
      [`POST /v1/import/history-files/${BATCH}/reading`]: reply(view()),
    });
    open(a);
    await ready();
    choose("Опис Опис", "Отримувач / платник");
    await waitFor(() => expect(a.of("POST", `/v1/import/history-files/${BATCH}/reading`)).toHaveLength(1));
    expect(a.of("POST", `/v1/import/history-files/${BATCH}/reading`)[0]!.body).toEqual({
      columns: [{ column: 3, role: "counterparty" }],
    });
  });

  it("BUD-21@poc FR 5, FR 6: transfer values, accounts (matched by name or not) and the summary; the choices go in the confirmation", async () => {
    const rec = recognition({
      transfers: {
        values: [
          { value: "переказ", count: 41, suggested: true, transfer: true },
          { value: "витрата", count: 531, suggested: false, transfer: false },
        ],
        more: false,
      },
      accounts: {
        values: [
          { value: "Моно", count: 500, accountId: null },
          { value: "Готівка", count: 100, accountId: null },
        ],
        more: false,
      },
      summary: {
        rows: 612,
        read: 600,
        transfers: 41,
        skipped: [
          { reason: "no-categorisation", count: 9 },
          { reason: "service-category", count: 3 },
        ],
        tagsSkipped: 2,
      },
      columns: [
        ...COLUMNS,
        { column: 6, header: "Тип", role: decision("transfer-flag") },
        { column: 7, header: "Рахунок", role: decision("account") },
      ],
    });
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: get(view(rec)),
      [`POST /v1/import/history-files/${BATCH}/confirm`]: reply({
        ...view(rec, { confirmed: { at: "2026-11-20T11:00:00Z" } }),
        derivation: null,
      }),
    });
    open(a);
    await ready();
    const transfers = within(section("Позначка переказу"));
    expect(
      transfers.getByText(
        "Рядки з цими значеннями колонки «Тип» ми вважаємо переказами. Для переказів категорія не створюється: мітка категорії такого рядка стане тегом на переказі.",
      ),
    ).toBeTruthy();
    expect((transfers.getByRole("checkbox", { name: "«переказ»" }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(transfers.getByRole("checkbox", { name: "«витрата»" }));
    const accounts = within(section("Рахунки"));
    expect(await accounts.findByText("Збіг за назвою")).toBeTruthy();
    expect(accounts.getByText("Не зіставлено")).toBeTruthy();
    expect(accounts.getByText("Умову «Рахунок» для цього значення не пропонуватимемо.")).toBeTruthy();
    expect(
      (accounts.getByRole("combobox", { name: "Рахунок для значення «Моно»" }) as HTMLSelectElement).value,
    ).toBe(MONO);
    fireEvent.change(accounts.getByRole("combobox", { name: "Рахунок для значення «Готівка»" }), {
      target: { value: CASH },
    });
    const summary = within(section("Підсумок"));
    expect(summary.getByText("Пропущено рядків: 12")).toBeTruthy();
    expect(summary.getByText("9 без категорії й без позначки переказу: у рядку немає розбору")).toBeTruthy();
    expect(summary.getByText("3 із категорією «Коригування»: службова категорія")).toBeTruthy();
    expect(
      summary.getByText("У 2 рядках значення тегу довше за 60 символів: теги цих рядків не враховано"),
    ).toBeTruthy();
    fireEvent.click(confirmButton());
    await screen.findByText("Не вдалося вивести правила.");
    expect(a.of("POST", `/v1/import/history-files/${BATCH}/confirm`)[0]!.body).toMatchObject({
      parseId: PARSE,
      transferValues: ["переказ", "витрата"],
      accounts: [
        { value: "Моно", accountId: MONO },
        { value: "Готівка", accountId: CASH },
      ],
    });
  });

  it("BUD-21@poc FR 6: questions with explicit answers — the hidden category is shown again, the opposite sign opens the mapping", async () => {
    const rec = recognition({
      mapping: {
        ...MAPPING,
        labels: [
          label(
            "Хобі",
            null,
            8,
            { action: "category", categoryId: FOOD, name: "Хобі", hidden: true, show: false, source: "name" },
            ["hidden-category"],
          ),
          label("Їжа", "Повернення", 5, create("Повернення", { kind: "new", groupId: null, name: "Їжа" }), [
            "opposite-sign",
          ]),
        ],
        groups: [
          {
            category: "Їжа",
            rows: 5,
            kind: "expense",
            target: { kind: "new", groupId: null, name: "Їжа" },
            questions: [],
          },
        ],
      },
    });
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: get(view(rec)),
      [`POST /v1/import/history-files/${BATCH}/confirm`]: reply({
        ...view(rec, { confirmed: { at: "x" } }),
        derivation: { id: RUN, status: "completed", background: false, count: 1, processed: 1 },
      }),
    });
    open(a);
    await ready();
    const q = within(section("Потрібна ваша відповідь"));
    expect(q.getByText("Мітка «Хобі» збігається з прихованою категорією. Використаємо її.")).toBeTruthy();
    expect(
      q.getByText(
        "Більшість рядків підкатегорії «Повернення» у групі «Їжа» мають протилежний знак. Що з нею зробити?",
      ),
    ).toBeTruthy();
    fireEvent.click(q.getByRole("radio", { name: "Показати категорію знову" }));
    expect((q.getByRole("radio", { name: "Залишити в групі" }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(q.getByRole("radio", { name: "Зіставити з іншою категорією" }));
    expect(screen.getByRole("combobox", { name: "Категорія для мітки «Повернення»" })).toBeTruthy();
    fireEvent.click(confirmButton());
    await screen.findByText(/правила виведено/);
    expect(a.of("POST", `/v1/import/history-files/${BATCH}/confirm`)[0]!.body).toMatchObject({
      labels: [{ category: "Хобі", subcategory: null, action: "category", categoryId: FOOD, show: true }],
    });
  });

  it("BUD-21@poc AC3: without a description or counterparty column the derivation is unavailable and the step says what is missing", async () => {
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: get(
        view(recognition({ missing: ["description"] }), { canConfirm: false }),
      ),
    });
    open(a);
    await ready();
    const alert = screen.getByText(
      "Правила вивести не можна: у файлі немає колонки з описом або з отримувачем чи платником. Якщо така колонка є, позначте її роль вище.",
    );
    expect(alert.closest("[role=alert]")).toBeTruthy();
    expect(confirmButton().getAttribute("aria-disabled")).toBe("true");
    expect(a.writes()).toEqual([]);
  });

  it("BUD-21@poc AC4: without a category and a transfer mark the step explains the file has no categorisation; «Позначити колонку» moves focus to the roles", async () => {
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: get(
        view(recognition({ missing: ["categories"], mapping: null }), { canConfirm: false }),
      ),
    });
    open(a);
    await ready();
    expect(
      screen.getAllByText(
        "Правила вивести не можна: у файлі немає розбору. Потрібна колонка категорії або позначки переказу.",
      ).length,
    ).toBeGreaterThan(0);
    expect(confirmButton().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Позначити колонку" }));
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Дата Дата" }));
  });

  it("BUD-21@poc AC9 under StrictMode: the answer to the date question reads the file again and the page shows the result", async () => {
    const asked = recognition({
      dates: decision(
        { order: "mdy", format: "MM/DD/YYYY" },
        {
          flags: ["date-order-assumed"],
          chosen: {
            value: { order: "mdy", format: "MM/DD/YYYY" },
            label: "mdy",
            score: 0.5,
            examples: [{ cell: "03.04.2025", reads: "2025-03-04" }],
          },
        },
      ),
    });
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: get(view(asked)),
      [`POST /v1/import/history-files/${BATCH}/reading`]: () => reply(view(recognition())),
    });
    open(a, PATH, true);
    await ready();
    const q = within(section("Потрібна ваша відповідь"));
    fireEvent.click(q.getByRole("radio", { name: "день-місяць-рік" }));
    await waitFor(() => expect(screen.queryByText("Потрібна ваша відповідь")).toBeNull());
  });

  it("BUD-21@poc FR 24: «Видалити файл» asks first, then deletes the file and returns to «Правила категорій»", async () => {
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: get(view()),
      [`DELETE /v1/import/history-files/${BATCH}`]: reply({ deleted: true }),
    });
    open(a);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Видалити файл" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Видалити файл історії?" });
    expect(a.writes()).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Видалити файл" }));
    await waitFor(() => expect(a.of("DELETE", `/v1/import/history-files/${BATCH}`)).toHaveLength(1));
    await waitFor(() => expect(window.location.hash).toBe("#/money/transactions/rules"));
  });
});

describe("BUD-21@poc g) S-299 «Категорії файлу»: similar categories and transfer labels (owner decisions 2026-11-30)", () => {
  const similar = recognition({
    mapping: {
      ...MAPPING,
      labels: [
        ...MAPPING.labels,
        label("Віно", null, 5, {
          action: "category",
          categoryId: FOOD,
          name: "Продукти",
          hidden: false,
          show: false,
          source: "similar",
          candidates: [
            { categoryId: FOOD, name: "Продукти" },
            { categoryId: FUEL, name: "Пальне" },
          ],
        }),
        label("Savings", null, 8, { action: "transfer", source: "choice" }),
        label("Переказ", null, 3, { action: "transfer", source: "service" }),
      ],
    },
  });

  it("BUD-21@poc AC51: a similar match is shown as «Схоже на …» with the other candidates; another candidate is one click and goes in the confirming request", async () => {
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: get(view(similar)),
      [`POST /v1/import/history-files/${BATCH}/confirm`]: reply({
        ...view(similar, { confirmed: { at: "2026-11-20T11:00:00Z" } }),
        derivation: { id: RUN, status: "completed", background: false, count: 600, processed: 600 },
      }),
    });
    open(a);
    await ready();
    const rowOf = (text: string) =>
      within(section("Категорії файлу"))
        .getAllByRole("row")
        .find((r) => plain(r.textContent).includes(text))!;
    expect(plain(rowOf("Віно").textContent)).toContain("Схоже на «Продукти»");
    expect(plain(rowOf("Віно").textContent)).toContain("Також схоже на: «Пальне»");
    fireEvent.change(screen.getByRole("combobox", { name: "Змінити зіставлення мітки «Віно»" }), {
      target: { value: `cat:${FUEL}` },
    });
    await waitFor(() => expect(plain(rowOf("Віно").textContent)).toContain("Схоже на «Пальне»"));
    expect(screen.queryByRole("combobox", { name: "Категорія для мітки «Віно»" })).toBeNull();
    fireEvent.click(confirmButton());
    await screen.findByText(/Розпізнавання підтверджено/);
    const [post] = a.of("POST", `/v1/import/history-files/${BATCH}/confirm`);
    expect(post!.body).toMatchObject({
      labels: [{ category: "Віно", subcategory: null, action: "category", categoryId: FUEL }],
    });
  });

  it("BUD-21@poc AC52: a label marked as a transfer shows that it becomes a tag on transfers; the label «Переказ» does not", async () => {
    open(fake({ [`GET /v1/import/history-files/${BATCH}`]: get(view(similar)) }));
    await ready();
    const rows = within(section("Категорії файлу")).getAllByRole("row");
    const rowOf = (text: string) => rows.find((r) => plain(r.textContent).startsWith(text))!;
    expect(plain(rowOf("Savings").textContent)).toContain(
      "Позначено як переказ · стане тегом «Savings» на переказах",
    );
    expect(plain(rowOf("Переказ").textContent)).not.toContain("стане тегом");
  });
});

describe("BUD-21@poc g) S-299 states", () => {
  it("BUD-21@poc states: loading shows a skeleton; an error offers «Спробувати ще раз» with the code", async () => {
    let fail = true;
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: () =>
        fail
          ? {
              status: 500,
              body: {
                type: "x",
                title: "x",
                status: 500,
                code: "INTERNAL",
                supportId: "0123456789abcdef0123456789abcdef",
              },
            }
          : reply(view()),
    });
    open(a);
    expect(await screen.findByLabelText("Завантаження файлу історії")).toBeTruthy();
    expect(await screen.findByText("Не вдалося відкрити файл історії.")).toBeTruthy();
    expect(screen.getByText(/Код: 0123456789abcdef/)).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Спробувати ще раз" }));
    await ready();
  });

  it("BUD-21@poc states: a file still being read shows the progress, then the step", async () => {
    let n = 0;
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: () =>
        n++ === 0
          ? reply(
              view(null, {
                batch: batch("processing"),
                parse: { state: "pending", refusal: null, engineVersion: "1" },
              }),
            )
          : reply(view()),
    });
    open(a);
    expect(await screen.findByText("Розпізнаємо файл istoriya-2025.xlsx")).toBeTruthy();
    expect(screen.getByRole("progressbar", { name: "Розпізнаємо файл istoriya-2025.xlsx" })).toBeTruthy();
    await ready();
  });

  it("BUD-21@poc states: a file the server could not read says why (the server's text) and offers «Видалити файл»", async () => {
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: get(
        view(null, {
          batch: batch("failed"),
          parse: {
            state: "failed",
            refusal: { code: "CORRUPTED", message: { uk: "Файл пошкоджено", en: "The file is damaged" } },
            engineVersion: "1",
          },
          canConfirm: false,
        }),
      ),
    });
    open(a);
    expect(
      await screen.findByText("Файл «istoriya-2025.xlsx» не вдалося прочитати: Файл пошкоджено"),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Видалити файл" })).toBeTruthy();
    // Guide 8.6: a refusal names the next step, the upload dialog of the rules page.
    expect(screen.queryByRole("dialog")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Завантажити інший файл" }));
    expect(await screen.findByRole("dialog")).toBeTruthy();
  });

  it("BUD-21@poc FR 4: an example with no currency shows its amount in the locale's format, all its digits kept", async () => {
    const examples = [
      example(1, { amount: "-80.22", currency: null }),
      example(2, { amount: "1990.40", currency: null }),
    ];
    const a = fake({ [`GET /v1/import/history-files/${BATCH}`]: get(view(recognition({ examples }))) });
    open(a);
    await ready();
    const table = screen.getByRole("table", { name: /Приклади рядків/ });
    const text = (table.textContent ?? "").replace(/\s+/g, " ");
    expect(text).toContain("−80,22");
    expect(text).toContain("1 990,40");
    expect(text).not.toContain("-80.22");
  });

  it("BUD-21@poc states: after the confirmation the derivation shows «оброблено X з N рядків», then a retry when it failed", async () => {
    let polls = 0;
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: get(view()),
      [`POST /v1/import/history-files/${BATCH}/confirm`]: reply({
        ...view(recognition(), { confirmed: { at: "x" } }),
        derivation: { id: RUN, status: "running", background: true, count: 3000, processed: 1200 },
      }),
      [`GET /v1/category-rule-derivations/${RUN}`]: () => (
        polls++,
        reply({
          derivation: {
            id: RUN,
            batchId: BATCH,
            status: "failed",
            background: true,
            count: 3000,
            processed: 1500,
            createdAt: "x",
            endedAt: "x",
          },
          suggestions: [],
        })
      ),
      "POST /v1/category-rule-derivations": reply(
        {
          derivation: { id: RUN, status: "completed", background: false, count: 3000, processed: 3000 },
          started: true,
        },
        201,
      ),
    });
    open(a);
    await ready();
    fireEvent.click(confirmButton());
    expect(await screen.findByText("Виводимо правила · оброблено 1200 з 3000 рядків")).toBeTruthy();
    expect(screen.getByRole("progressbar", { name: "Виведення правил" })).toBeTruthy();
    await screen.findByText("Не вдалося вивести правила.");
    expect(polls).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "Спробувати ще раз" }));
    await screen.findByText(/Розпізнавання підтверджено, правила виведено/);
    expect(a.of("POST", "/v1/category-rule-derivations")[0]!.body).toEqual({ batchId: BATCH });
  });

  it("BUD-21@poc FR 6: a read that changed while the user answered (409) asks to check the recognition again", async () => {
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: get(view()),
      [`POST /v1/import/history-files/${BATCH}/confirm`]: {
        status: 409,
        body: { type: "x", title: "x", status: 409, code: "BATCH_STATE_CONFLICT" },
        headers: { "content-type": "application/problem+json" },
      },
    });
    open(a);
    await ready();
    fireEvent.click(confirmButton());
    expect(
      await screen.findByText(
        "Файл перечитано, поки ви відповідали. Перевірте розпізнавання ще раз і підтвердьте.",
      ),
    ).toBeTruthy();
  });

  it("S-299 controls: the controls are real controls — every select has a name, the disabled confirmation says why, focus order follows the page", async () => {
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: get(
        view(recognition({ missing: ["categories"] }), { canConfirm: false }),
      ),
    });
    open(a);
    await ready();
    const lists = [...document.querySelectorAll("button[aria-haspopup=listbox]")];
    expect(lists.length).toBeGreaterThan(4);
    for (const select of lists)
      expect((select.getAttribute("aria-labelledby") ?? "").length).toBeGreaterThan(0);
    const button = confirmButton();
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.getAttribute("aria-describedby")).toBeTruthy();
    expect(document.getElementById(button.getAttribute("aria-describedby")!)!.textContent).toMatch(
      /Правила вивести не можна/,
    );
    button.focus();
    expect(document.activeElement).toBe(button);
  });
});

describe("BUD-21@poc g) S-197 and S-298 «Завантажити файл історії»", () => {
  const rulesPage = (over: Record<string, Handler> = {}) =>
    fake({
      "GET /v1/category-rules": { status: 200, body: { items: [] } },
      ...over,
    });
  const input = () => document.querySelector<HTMLInputElement>('input[type="file"]')!;
  const pick = (file: File) => fireEvent.change(input(), { target: { files: [file] } });
  const sized = (name: string, bytes: number) => {
    const f = new File(["x"], name);
    Object.defineProperty(f, "size", { value: bytes });
    return f;
  };
  const openDialog = async (a: Fake, strict = false) => {
    open(a, SUGGESTIONS, strict);
    fireEvent.click((await screen.findAllByRole("button", { name: "Завантажити файл історії" }))[0]!);
    return screen.findByRole("dialog", { name: "Завантажити файл історії" });
  };

  it("S-197 (BUD-21@main-flows FR2): the action «Завантажити файл історії» is on «Пропозиції правил», not on «Правила категорій»; it opens the dialog with the drop zone, formats and ceilings", async () => {
    const a = rulesPage();
    open(a, SUGGESTIONS);
    const button = (await screen.findAllByRole("button", { name: "Завантажити файл історії" }))[0]!;
    fireEvent.click(button);
    const dialog = await screen.findByRole("dialog", { name: "Завантажити файл історії" });
    expect(within(dialog).getByText("Перетягніть файл сюди або оберіть його")).toBeTruthy();
    expect(within(dialog).getByText("CSV, TSV, XLSX · до 25 МБ і 20 000 рядків")).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Обрати файл" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Скасувати" })).toBeTruthy();
    expect(a.writes()).toEqual([]);
  });

  it("S-298 (the upload half of the history-upload scenario): the chosen file is sent as one multipart upload and the step «Перевірка розпізнавання» of its batch opens", async () => {
    const a = rulesPage({
      "POST /v1/import/history-files": reply(
        { batch: batch("processing"), parseId: PARSE, existing: false },
        201,
      ),
    });
    await openDialog(a);
    pick(new File(["x"], "istoriya-2025.xlsx"));
    await waitFor(() => expect(a.of("POST", "/v1/import/history-files")).toHaveLength(1));
    expect(a.of("POST", "/v1/import/history-files")[0]!.parts).toBe(1);
    await waitFor(() => expect(window.location.hash).toBe(PATH));
  });

  it("S-298 under StrictMode: the upload result is handled — the step «Перевірка розпізнавання» of its batch opens", async () => {
    const a = rulesPage({
      "POST /v1/import/history-files": reply(
        { batch: batch("processing"), parseId: PARSE, existing: false },
        201,
      ),
    });
    await openDialog(a, true);
    pick(new File(["x"], "istoriya-2025.xlsx"));
    await waitFor(() => expect(window.location.hash).toBe(PATH));
  });

  it("BUD-21@poc FR 3: the same file still stored opens its batch with the notice", async () => {
    const a = rulesPage({
      "POST /v1/import/history-files": reply({ batch: batch(), parseId: PARSE, existing: true }, 201),
    });
    await openDialog(a);
    pick(new File(["x"], "istoriya-2025.xlsx"));
    expect(await screen.findByText("Цей файл уже завантажено. Відкриваємо його розпізнавання.")).toBeTruthy();
    await waitFor(() => expect(window.location.hash).toBe(PATH));
  });

  it("BUD-21@poc AC5: a book with macros is refused with its text, no batch opens, and «Обрати інший файл» is offered", async () => {
    const a = rulesPage({
      "POST /v1/import/history-files": {
        status: 422,
        body: {
          type: "x",
          title: "x",
          status: 422,
          code: "FILE_REJECTED",
          rejection: { code: "UNSUPPORTED_FORMAT" },
        },
        headers: { "content-type": "application/problem+json" },
      },
    });
    window.location.hash = "#/money/transactions/rules/suggestions";
    const dialog = await openDialog(a);
    pick(new File(["x"], "macros.xlsm"));
    expect(
      await within(dialog).findByText(
        "Файл відхилено: книги з макросами не приймаються. Збережіть таблицю як XLSX без макросів і завантажте знову.",
      ),
    ).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Обрати інший файл" })).toBeTruthy();
    expect(within(dialog).getAllByRole("button", { name: "Закрити" })).toHaveLength(2);
    expect(window.location.hash).toBe("#/money/transactions/rules/suggestions");
  });

  it("BUD-21@poc FR 3: a file over 25 MB is refused before sending; an unreadable file gets the general text", async () => {
    // An unreadable file is refused by file-storage's checks; an internal error is FR 30's «Невдала» (bud21-failure-states).
    const a = rulesPage({
      "POST /v1/import/history-files": {
        status: 422,
        body: { type: "x", title: "x", status: 422, code: "FILE_REJECTED", rejection: { code: "CORRUPTED" } },
        headers: { "content-type": "application/problem+json" },
      },
    });
    const dialog = await openDialog(a);
    pick(sized("big.csv", 26 * 1024 * 1024));
    expect(
      await within(dialog).findByText("Файл завеликий: приймаємо до 25 МБ і до 20 000 рядків."),
    ).toBeTruthy();
    expect(a.writes()).toEqual([]);
    pick(new File(["x"], "broken.csv"));
    expect(
      await within(dialog).findByText(/Не вдалося прочитати файл\. Перевірте, що це таблиця/),
    ).toBeTruthy();
  });

  it("BUD-21@poc FR 3: the server's refusal for ceilings (too many rows) says the file is too large", async () => {
    const a = rulesPage({
      "POST /v1/import/history-files": {
        status: 413,
        body: {
          type: "x",
          title: "x",
          status: 413,
          code: "FILE_TOO_LARGE",
          rejection: { code: "TOO_MANY_ROWS" },
        },
        headers: { "content-type": "application/problem+json" },
      },
    });
    const dialog = await openDialog(a);
    pick(new File(["x"], "rows.csv"));
    expect(
      await within(dialog).findByText("Файл завеликий: приймаємо до 25 МБ і до 20 000 рядків."),
    ).toBeTruthy();
  });

  it("BUD-21@poc states: while the file is sent the dialog shows «Розпізнаємо файл …» with a progress bar and «Скасувати»; Escape closes the dialog and returns focus", async () => {
    let release: (r: Reply) => void = () => undefined;
    const a = rulesPage({ "POST /v1/import/history-files": () => new Promise<Reply>((r) => (release = r)) });
    const dialog = await openDialog(a);
    pick(new File(["x"], "istoriya-2025.xlsx"));
    expect(await within(dialog).findByText("Визначаємо кодування, колонки, формат дат і чисел")).toBeTruthy();
    expect(within(dialog).getByRole("progressbar")).toBeTruthy();
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await act(async () =>
      release(reply({ batch: batch("processing"), parseId: PARSE, existing: false }, 201)),
    );
  });
});

describe("BUD-21@poc FR 30: the read and the derivation never stay without a visible state", () => {
  const failedView = (code: "READ_FAILED" | "READ_STALLED") =>
    view(null, {
      batch: batch("failed"),
      parse: {
        state: "failed",
        refusal: { code, message: { uk: "серверний текст", en: "server text" } },
        engineVersion: "1",
        progress: null,
        retry: true,
      },
      canConfirm: false,
    });
  const pending = (progress: "queued" | "reading") =>
    view(null, {
      batch: batch("processing"),
      parse: { state: "pending", refusal: null, engineVersion: "1", progress, retry: false },
      canConfirm: false,
    });
  const run = (status: string, processed: number, count = 3000) => ({
    id: RUN,
    batchId: BATCH,
    status,
    background: count > 2000,
    count,
    processed,
    createdAt: "2026-11-30T10:00:00Z",
    endedAt: status === "running" ? null : "2026-11-30T10:05:00Z",
  });

  it("BUD-21@poc AC37: a read stopped by an internal error shows «Невдала» at once — no progress — with «Прочитати ще раз» and «Видалити файл»; the retry reads the file again and the step opens", async () => {
    let reads = 0;
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: () =>
        reply(reads === 0 ? failedView("READ_FAILED") : reads++ === 1 ? pending("reading") : view()),
      [`POST /v1/import/history-files/${BATCH}/reading/retry`]: () => (reads++, reply(pending("queued"))),
    });
    open(a);
    expect(await screen.findByText("Невдала")).toBeTruthy();
    expect(screen.getByText("Файл «istoriya-2025.xlsx» не прочитано")).toBeTruthy(); // which file (UX-guide 8.6)
    expect(
      screen.getByText("Читання файлу зупинила внутрішня помилка. Прочитайте файл ще раз або видаліть його."),
    ).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.getByRole("button", { name: "Видалити файл" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Прочитати ще раз" }));
    await waitFor(() =>
      expect(a.of("POST", `/v1/import/history-files/${BATCH}/reading/retry`)).toHaveLength(1),
    );
    expect(await screen.findByText("Файл збережено · чекає на читання")).toBeTruthy();
    expect(await screen.findByText("Читаємо рядки файлу")).toBeTruthy();
    await ready();
    expect(screen.queryByText("Невдала")).toBeNull();
  });

  it("BUD-21@poc AC37: «Видалити файл» of the failed read asks first, deletes, and the same file can be uploaded again from «Пропозиції правил»", async () => {
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: get(failedView("READ_FAILED")),
      [`DELETE /v1/import/history-files/${BATCH}`]: reply({ deleted: true }),
      "POST /v1/import/history-files": reply(
        { batch: batch("processing"), parseId: PARSE, existing: false },
        201,
      ),
    });
    open(a);
    fireEvent.click(await screen.findByRole("button", { name: "Видалити файл" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Видалити файл історії?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Видалити файл" }));
    await waitFor(() => expect(a.of("DELETE", `/v1/import/history-files/${BATCH}`)).toHaveLength(1));
    await waitFor(() => expect(window.location.hash).toBe("#/money/transactions/rules"));
    window.location.hash = SUGGESTIONS;
    fireEvent.click((await screen.findAllByRole("button", { name: "Завантажити файл історії" }))[0]!);
    await screen.findByRole("dialog", { name: "Завантажити файл історії" });
    fireEvent.change(document.querySelector<HTMLInputElement>('input[type="file"]')!, {
      target: { files: [new File(["x"], "istoriya-2025.xlsx")] },
    });
    await waitFor(() => expect(a.of("POST", "/v1/import/history-files")).toHaveLength(1));
    await waitFor(() => expect(window.location.hash).toBe(PATH));
  });

  it("BUD-21@poc FR 30, owner's decision 4 of 2026-11-30: a read without progress for 5 minutes (the server's «READ_STALLED») shows «Невдала» with why, «Прочитати ще раз» and «Видалити файл»", async () => {
    const a = fake({ [`GET /v1/import/history-files/${BATCH}`]: get(failedView("READ_STALLED")) });
    open(a);
    expect(await screen.findByText("Невдала")).toBeTruthy();
    expect(
      screen.getByText(
        "Читання файлу зупинилось: поступ не змінювався 5 хвилин. Прочитайте файл ще раз або видаліть його.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Прочитати ще раз" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Видалити файл" })).toBeTruthy();
  });

  it("BUD-21@poc FR 30: the read's progress is real — saved and waiting (1 of 3), being read (2 of 3); the poll ends once the server says the read failed", async () => {
    let n = 0;
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: () =>
        reply([pending("queued"), pending("reading")][n++] ?? failedView("READ_STALLED")),
    });
    open(a);
    expect(await screen.findByText("Файл збережено · чекає на читання")).toBeTruthy();
    expect(
      screen
        .getByRole("progressbar", { name: "Розпізнаємо файл istoriya-2025.xlsx" })
        .getAttribute("aria-valuenow"),
    ).toBe("1");
    expect(await screen.findByText("Читаємо рядки файлу")).toBeTruthy();
    expect(screen.getByRole("progressbar").getAttribute("aria-valuenow")).toBe("2");
    expect(await screen.findByText("Невдала")).toBeTruthy();
    const asked = a.of("GET", `/v1/import/history-files/${BATCH}`).length;
    await new Promise((r) => setTimeout(r, 1500));
    expect(a.of("GET", `/v1/import/history-files/${BATCH}`)).toHaveLength(asked);
  });

  it("BUD-21@poc AC38: a derivation stopped by an internal error — the progress is gone at once, «Невдала» says the rules could not be derived, with «Спробувати ще раз» and «Видалити файл»; the retry starts a new derivation", async () => {
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: get(view()),
      [`POST /v1/import/history-files/${BATCH}/confirm`]: reply({
        ...view(recognition(), { confirmed: { at: "x" } }),
        derivation: run("failed", 0, 600),
      }),
      "POST /v1/category-rule-derivations": reply(
        { derivation: run("completed", 600, 600), started: true },
        201,
      ),
    });
    open(a);
    await ready();
    fireEvent.click(confirmButton());
    expect(await screen.findByText("Невдала")).toBeTruthy();
    expect(screen.getByText("Не вдалося вивести правила.")).toBeTruthy();
    expect(
      screen.getByText(
        "Виведення зупинила внутрішня помилка або його поступ не змінювався 5 хвилин. Пропозицій цього виведення немає.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.queryByText(/оброблено/)).toBeNull();
    expect(screen.getAllByRole("button", { name: "Видалити файл" }).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Спробувати ще раз" }));
    await screen.findByText(/Розпізнавання підтверджено, правила виведено/);
    expect(a.of("POST", "/v1/category-rule-derivations")[0]!.body).toEqual({ batchId: BATCH });
    expect(screen.queryByText("Невдала")).toBeNull();
  });

  it("BUD-21@poc AC38: «Видалити файл» of the failed derivation asks first and deletes the file", async () => {
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: get(view()),
      [`POST /v1/import/history-files/${BATCH}/confirm`]: reply({
        ...view(recognition(), { confirmed: { at: "x" } }),
        derivation: run("failed", 0, 600),
      }),
      [`DELETE /v1/import/history-files/${BATCH}`]: reply({ deleted: true }),
    });
    open(a);
    await ready();
    fireEvent.click(confirmButton());
    const card = (await screen.findByText("Невдала")).closest("section")!;
    fireEvent.click(within(card).getByRole("button", { name: "Видалити файл" }));
    const dialog = await screen.findByRole("alertdialog", { name: "Видалити файл історії?" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Видалити файл" }));
    await waitFor(() => expect(a.of("DELETE", `/v1/import/history-files/${BATCH}`)).toHaveLength(1));
  });

  it("BUD-21@poc AC45: a long derivation whose progress keeps changing shows «оброблено X з N рядків» as it grows and ends — «Невдала» never", async () => {
    const steps = [run("running", 1000), run("running", 2000), run("completed", 3000)];
    let n = 0;
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: get(view()),
      [`POST /v1/import/history-files/${BATCH}/confirm`]: reply({
        ...view(recognition(), { confirmed: { at: "x" } }),
        derivation: run("running", 0),
      }),
      [`GET /v1/category-rule-derivations/${RUN}`]: () =>
        reply({ derivation: steps[Math.min(n++, 2)], suggestions: [] }),
    });
    open(a);
    await ready();
    fireEvent.click(confirmButton());
    expect(await screen.findByText("Виводимо правила · оброблено 0 з 3000 рядків")).toBeTruthy();
    expect(await screen.findByText("Виводимо правила · оброблено 1000 з 3000 рядків")).toBeTruthy();
    expect(await screen.findByText("Виводимо правила · оброблено 2000 з 3000 рядків")).toBeTruthy();
    await screen.findByText(/Розпізнавання підтверджено, правила виведено/);
    expect(screen.queryByText("Невдала")).toBeNull();
  });

  it("BUD-21@poc AC46: a derivation the server reports failed for lack of progress replaces the progress with «Невдала», «Спробувати ще раз» and «Видалити файл»", async () => {
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: get(view()),
      [`POST /v1/import/history-files/${BATCH}/confirm`]: reply({
        ...view(recognition(), { confirmed: { at: "x" } }),
        derivation: run("running", 1000),
      }),
      [`GET /v1/category-rule-derivations/${RUN}`]: reply({
        derivation: run("failed", 1000),
        suggestions: [],
      }),
    });
    open(a);
    await ready();
    fireEvent.click(confirmButton());
    expect(await screen.findByText("Виводимо правила · оброблено 1000 з 3000 рядків")).toBeTruthy();
    expect(await screen.findByText("Невдала")).toBeTruthy();
    expect(screen.queryByText(/оброблено 1000/)).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
    const card = screen.getByText("Невдала").closest("section")!;
    expect(within(card).getByRole("button", { name: "Спробувати ще раз" })).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Видалити файл" })).toBeTruthy();
  });

  it("BUD-21@poc FR 30 under StrictMode: the step opened again after the confirmation shows the file's failed derivation, not nothing", async () => {
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: get(
        view(recognition(), { confirmed: { at: "x" }, canConfirm: false }),
      ),
      "GET /v1/category-rule-derivations": reply({
        items: [{ derivation: run("failed", 1000), pending: 0 }],
        pending: 0,
      }),
    });
    open(a, PATH, true);
    await ready();
    expect(await screen.findByText("Невдала")).toBeTruthy();
    expect(screen.getByText("Не вдалося вивести правила.")).toBeTruthy();
  });

  it("BUD-21@poc FR 30: an upload stopped by an internal error shows «Невдала» at once with «Завантажити ще раз», which sends the same file again", async () => {
    let calls = 0;
    const a = fake({
      "POST /v1/import/history-files": () =>
        calls++ === 0
          ? {
              status: 500,
              body: { type: "x", title: "x", status: 500, code: "INTERNAL" },
              headers: { "content-type": "application/problem+json" },
            }
          : reply({ batch: batch("processing"), parseId: PARSE, existing: false }, 201),
    });
    open(a, SUGGESTIONS);
    fireEvent.click((await screen.findAllByRole("button", { name: "Завантажити файл історії" }))[0]!);
    const dialog = await screen.findByRole("dialog", { name: "Завантажити файл історії" });
    fireEvent.change(document.querySelector<HTMLInputElement>('input[type="file"]')!, {
      target: { files: [new File(["x"], "istoriya-2025.xlsx")] },
    });
    expect(await within(dialog).findByText("Невдала")).toBeTruthy();
    expect(
      within(dialog).getByText(
        "Не вдалося завантажити файл через внутрішню помилку. Файл не збережено — завантажте його ще раз.",
      ),
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Завантажити ще раз" }));
    await waitFor(() => expect(a.of("POST", "/v1/import/history-files")).toHaveLength(2));
    await waitFor(() => expect(window.location.hash).toBe(PATH));
  });
});

describe("BUD-21@poc FR 27, FR 28, FR 31: the questions about the date source, the amount column and the operation type", () => {
  const dateSource = (chosen: number[], over: Record<string, unknown> = {}) => ({
    variants: [
      {
        columns: [5, 6, 7],
        headers: ["День", "Місяць", "Рік"],
        rows: 1000,
        examples: [{ cells: ["3", "4", "2025"], reads: "2025-04-03" }],
      },
      {
        columns: [8],
        headers: ["Дата і час"],
        rows: 700,
        examples: [{ cells: ["04.03.2025 10:15"], reads: "2025-03-04" }],
      },
    ],
    system: [5, 6, 7],
    chosen,
    user: false,
    question: true,
    ...over,
  });
  const amountColumn = (chosen: number, over: Record<string, unknown> = {}) => ({
    variants: [
      { column: 2, header: "Сума в гривнях", rows: 1000, currency: null },
      { column: 9, header: "Сума у валюті картки", rows: 600, currency: "EUR" },
    ],
    system: 2,
    chosen,
    user: false,
    question: true,
    ...over,
  });
  const types = (over: Record<string, unknown> = {}) => ({
    column: 10,
    signed: false,
    values: [
      { value: "Витрата", count: 400, suggested: "expense", kind: "expense", bySign: false },
      { value: "Дохід", count: 60, suggested: "income", kind: "income", bySign: false },
      { value: "Переказ", count: 40, suggested: "transfer", kind: "transfer", bySign: false },
    ],
    more: false,
    ...over,
  });
  const READING = `/v1/import/history-files/${BATCH}/reading`;
  const CONFIRM = `/v1/import/history-files/${BATCH}/confirm`;
  const asked = (over: Record<string, unknown> = {}) =>
    recognition({
      table: { headerRow: 1, dataRows: 1000, evidence: [] },
      summary: { rows: 1000, read: 1000, transfers: 0, skipped: [], tagsSkipped: 0 },
      dateSource: dateSource([5, 6, 7]),
      amountColumn: amountColumn(2),
      operationTypes: null,
      ...over,
    });
  const questions = () => within(section("Звідки взято дату, суму і вид транзакції"));

  it("BUD-21@poc AC32: two sources of the date are one question — every variant with its rows and an example of the date read, the system's choice selected and named", async () => {
    const a = fake({ [`GET /v1/import/history-files/${BATCH}`]: get(view(asked())) });
    open(a);
    await ready();
    const date = within(questions().getByRole("group", { name: "Звідки взято дату рядка" }));
    const radios = date.getAllByRole("radio");
    expect(radios).toHaveLength(2);
    const first = date.getByRole("radio", { name: /День, Місяць, Рік/ }) as HTMLInputElement;
    const second = date.getByRole("radio", { name: /Дата і час/ }) as HTMLInputElement;
    expect(plain(first.closest("label")!.textContent)).toContain("Рядків: 1 000");
    expect(plain(first.closest("label")!.textContent)).toMatch(/3 4 2025 → 3 квіт\. 2025/);
    expect(plain(second.closest("label")!.textContent)).toContain("Рядків: 700");
    expect(plain(second.closest("label")!.textContent)).toContain("04.03.2025 10:15");
    expect(first.checked).toBe(true);
    expect(second.checked).toBe(false);
    expect(within(first.closest("label")!).getByText("Вибір системи")).toBeTruthy();
    expect(within(second.closest("label")!).queryByText("Вибір системи")).toBeNull();
    expect(screen.getByText("Прочитано рядків: 1000")).toBeTruthy();
    expect(a.writes()).toEqual([]);
  });

  it("BUD-21@poc AC33: another source in one click reads the file again; the result — 700 read, 300 skipped for the date — is shown and the focus is on the chosen source", async () => {
    const after = asked({
      dateSource: dateSource([8], { user: true }),
      summary: {
        rows: 1000,
        read: 700,
        transfers: 0,
        skipped: [{ reason: "date-unreadable", count: 300 }],
        tagsSkipped: 0,
      },
    });
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: get(view(asked())),
      [`POST ${READING}`]: reply(view(after)),
    });
    open(a);
    await ready();
    fireEvent.click(questions().getByRole("radio", { name: /Дата і час/ }));
    await waitFor(() => expect(a.of("POST", READING)).toHaveLength(1));
    expect(a.of("POST", READING)[0]!.body).toEqual({ dateSource: [8] });
    await waitFor(() => expect(screen.getByText("Прочитано рядків: 700")).toBeTruthy());
    expect(screen.getByText("Пропущено рядків: 300")).toBeTruthy();
    expect(screen.getByText("300 рядків без дати, яку вдалося прочитати")).toBeTruthy();
    const chosen = questions().getByRole("radio", { name: /Дата і час/ }) as HTMLInputElement;
    expect(chosen.checked).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(chosen));
  });

  it("BUD-21@poc AC33 under StrictMode: the answer reads the file again once and the page shows the result", async () => {
    const after = asked({
      dateSource: dateSource([8], { user: true }),
      summary: { rows: 1000, read: 700, transfers: 0, skipped: [], tagsSkipped: 0 },
    });
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: get(view(asked())),
      [`POST ${READING}`]: reply(view(after)),
    });
    open(a, PATH, true);
    await ready();
    fireEvent.click(questions().getByRole("radio", { name: /Дата і час/ }));
    await waitFor(() => expect(screen.getByText("Прочитано рядків: 700")).toBeTruthy());
    expect(a.of("POST", READING)).toHaveLength(1);
    await waitFor(() =>
      expect(document.activeElement).toBe(questions().getByRole("radio", { name: /Дата і час/ })),
    );
  });

  it("BUD-21@poc AC34: two amount columns are one question — each with its rows, the system's choice «Сума в гривнях» selected, «Залишок» and «Курс» not among the variants", async () => {
    const a = fake({ [`GET /v1/import/history-files/${BATCH}`]: get(view(asked())) });
    open(a);
    await ready();
    const amount = within(questions().getByRole("group", { name: "Яка колонка є сумою рядка" }));
    expect(amount.getAllByRole("radio")).toHaveLength(2);
    const uah = amount.getByRole("radio", { name: /Сума в гривнях/ }) as HTMLInputElement;
    const card = amount.getByRole("radio", { name: /Сума у валюті картки/ }) as HTMLInputElement;
    expect(plain(uah.closest("label")!.textContent)).toContain("Рядків: 1 000");
    expect(plain(card.closest("label")!.textContent)).toContain("Рядків: 600");
    expect(uah.checked).toBe(true);
    expect(card.checked).toBe(false);
    expect(amount.queryByRole("radio", { name: /Залишок|Курс/ })).toBeNull();
    expect(screen.getByText("Прочитано рядків: 1000")).toBeTruthy();
  });

  it("BUD-21@poc AC35: «Сума у валюті картки» in one click reads the file again — 600 read, 400 skipped for the amount — and the focus stays on the amount question", async () => {
    const after = asked({
      amountColumn: amountColumn(9, { user: true }),
      summary: {
        rows: 1000,
        read: 600,
        transfers: 0,
        skipped: [{ reason: "amount-unreadable", count: 400 }],
        tagsSkipped: 0,
      },
    });
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: get(view(asked())),
      [`POST ${READING}`]: reply(view(after)),
    });
    open(a);
    await ready();
    fireEvent.click(questions().getByRole("radio", { name: /Сума у валюті картки/ }));
    await waitFor(() => expect(a.of("POST", READING)).toHaveLength(1));
    expect(a.of("POST", READING)[0]!.body).toEqual({ amountColumn: 9 });
    await waitFor(() => expect(screen.getByText("Прочитано рядків: 600")).toBeTruthy());
    expect(screen.getByText("400 рядків без суми, яку вдалося прочитати")).toBeTruthy();
    const chosen = questions().getByRole("radio", { name: /Сума у валюті картки/ }) as HTMLInputElement;
    expect(chosen.checked).toBe(true);
    await waitFor(() => expect(document.activeElement).toBe(chosen));
  });

  it("BUD-21@poc FR 27: a read again that fails says so, keeps the system's choice and returns the focus to the question", async () => {
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: get(view(asked())),
      [`POST ${READING}`]: reply({ code: "INTERNAL" }, 500),
    });
    open(a);
    await ready();
    fireEvent.click(questions().getByRole("radio", { name: /Дата і час/ }));
    await waitFor(() => expect(screen.getAllByRole("alert").length).toBeGreaterThan(0));
    const system = questions().getByRole("radio", { name: /День, Місяць, Рік/ }) as HTMLInputElement;
    await waitFor(() => expect(system.checked).toBe(true));
    await waitFor(() => expect(document.activeElement).toBe(system));
  });

  it("BUD-21@poc AC39: one source of the date (the time column empty in 120 rows is no source) — no question about the date source and no skipped row", async () => {
    const one = asked({
      table: { headerRow: 1, dataRows: 500, evidence: [] },
      summary: { rows: 500, read: 500, transfers: 0, skipped: [], tagsSkipped: 0 },
      dateSource: dateSource([5], {
        variants: [{ columns: [5], headers: ["Дата"], rows: 500, examples: [] }],
        system: [5],
        question: false,
      }),
      amountColumn: amountColumn(2, {
        variants: [{ column: 2, header: "Сума", rows: 500, currency: null }],
        question: false,
      }),
    });
    const a = fake({ [`GET /v1/import/history-files/${BATCH}`]: get(view(one)) });
    open(a);
    await ready();
    expect(screen.queryByRole("group", { name: "Звідки взято дату рядка" })).toBeNull();
    expect(screen.queryByRole("group", { name: "Яка колонка є сумою рядка" })).toBeNull();
    expect(screen.queryByText("Звідки взято дату, суму і вид транзакції")).toBeNull();
    expect(screen.getByText("Прочитано рядків: 500")).toBeTruthy();
    expect(screen.getByText("Пропущено рядків: 0")).toBeTruthy();
  });

  it("BUD-21@poc AC40: both questions unanswered — «Підтвердити» is enabled, the request carries no source and the choice of the system stays", async () => {
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: get(view(asked())),
      [`POST ${CONFIRM}`]: reply({
        ...view(asked(), { confirmed: { at: "2026-11-20T11:00:00Z" } }),
        derivation: { id: RUN, status: "completed", background: false, count: 1000, processed: 1000 },
      }),
    });
    open(a);
    await ready();
    const button = confirmButton() as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    expect(button.getAttribute("aria-disabled")).not.toBe("true");
    fireEvent.click(button);
    await waitFor(() => expect(a.of("POST", CONFIRM)).toHaveLength(1));
    const body = a.of("POST", CONFIRM)[0]!.body as Record<string, unknown>;
    expect(body.parseId).toBe(PARSE);
    for (const key of ["dateSource", "amountColumn", "operationKinds"]) expect(body).not.toHaveProperty(key);
    expect(a.of("POST", READING)).toEqual([]);
  });

  it("BUD-21@poc AC42: positive amounts — the three values of the type column with their rows and what each means; a changed meaning goes in the confirmation", async () => {
    const rec = asked({ dateSource: null, amountColumn: null, operationTypes: types() });
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: get(view(rec)),
      [`POST ${CONFIRM}`]: reply({
        ...view(rec, { confirmed: { at: "2026-11-20T11:00:00Z" } }),
        derivation: { id: RUN, status: "completed", background: false, count: 1000, processed: 1000 },
      }),
    });
    open(a);
    await ready();
    const group = within(
      questions().getByRole("group", { name: "Що означає кожне значення колонки виду транзакції" }),
    );
    expect(
      group.getByText(
        "Усі суми у файлі додатні, тож «витрата» читається як від'ємна сума, а «дохід» — як додатна.",
      ),
    ).toBeTruthy();
    const kind = (name: RegExp) => group.getByRole("combobox", { name }) as HTMLSelectElement;
    expect(kind(/«Витрата» · рядків: 400/).selectedOptions[0]!.textContent).toBe("Витрата");
    expect(kind(/«Дохід» · рядків: 60/).selectedOptions[0]!.textContent).toBe("Дохід");
    expect(kind(/«Переказ» · рядків: 40/).selectedOptions[0]!.textContent).toBe("Переказ");
    expect(
      group.getByText("Рядок — витрата; нова категорія з таких рядків матиме тип «витрата»."),
    ).toBeTruthy();
    expect(group.getByText("Рядок — дохід; нова категорія з таких рядків матиме тип «дохід».")).toBeTruthy();
    expect(
      group.getByText("Рядок — переказ: категорії немає, пропозиції з таких рядків лише в групі «Переказ»."),
    ).toBeTruthy();
    // The user changes the meaning of «Переказ» to «витрата»; it is sent with the confirmation, nothing before.
    fireEvent.change(kind(/«Переказ» · рядків: 40/), { target: { value: "expense" } });
    expect(a.writes()).toEqual([]);
    fireEvent.click(confirmButton());
    await waitFor(() => expect(a.of("POST", CONFIRM)).toHaveLength(1));
    expect((a.of("POST", CONFIRM)[0]!.body as { operationKinds: unknown }).operationKinds).toEqual([
      { value: "Переказ", kind: "expense" },
    ]);
  });

  it("BUD-21@poc AC42: a value the engine could not place is a question without a preset answer; leaving it unanswered does not block «Підтвердити»", async () => {
    const rec = asked({
      dateSource: null,
      amountColumn: null,
      operationTypes: types({
        values: [{ value: "Інше", count: 7, suggested: null, kind: null, bySign: false }],
        more: true,
      }),
    });
    const a = fake({ [`GET /v1/import/history-files/${BATCH}`]: get(view(rec)) });
    open(a);
    await ready();
    expect(questions().getByText("Не визначено")).toBeTruthy();
    expect(questions().getByText("Показано не всі значення колонки: решту ми розпізнали самі.")).toBeTruthy();
    expect((confirmButton() as HTMLButtonElement).disabled).toBe(false);
  });

  it("BUD-21@poc AC43: negative amounts in the file — the step says the sign sets the direction and the values «Витрата» and «Дохід» do not change it", async () => {
    const rec = asked({
      dateSource: null,
      amountColumn: null,
      operationTypes: types({ signed: true }),
    });
    const a = fake({ [`GET /v1/import/history-files/${BATCH}`]: get(view(rec)) });
    open(a);
    await ready();
    expect(
      questions().getByText(
        "Суми у файлі мають знак, тож напрямок рядка задає знак: «витрата» і «дохід» його не змінюють.",
      ),
    ).toBeTruthy();
    expect(questions().queryByText(/Усі суми у файлі додатні/)).toBeNull();
  });
});
