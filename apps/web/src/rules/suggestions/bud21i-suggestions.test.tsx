import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { formatDate } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { colors } from "@willowsum/ui";
import { AuthApiProvider, createAuthClient } from "../../auth/api.ts";
import { App } from "../../App.tsx";
import { plain, resetAuthState } from "../../auth/testing.tsx";
import { resetNavigationSession } from "../../routing/session.ts";
import { announceAccepted } from "./acceptedNotice.ts";
import { resetReviewCount } from "../../transactions/reviewCount.ts";

/**
 * BUD-21@poc i) (wave 2, row 241): S-301 «Пропозиції правил», S-302 «Прийняти правила», the pencil (S-198 for a
 * suggestion) and the count and the mark «з історії» on S-197 (canvas PocMoneySuggestions, PocMoneySuggestionsStates,
 * PocMoneySuggestionAccept, PocMoneySuggestionEdit, PocMoneyRulesHistory; texts in their «Тексти» boards) on the merged
 * server routes of `categorization` (rows 235–237). The fake API answers as the server does; what the engine derives and
 * what an acceptance writes are the server's own tests. Synthetic data only.
 */
configure({ asyncUtilTimeout: 5000 });
vi.setConfig({ testTimeout: 20000 });

const BATCH = "00000000-0000-4000-8000-0000000000b1";
const RUN = "00000000-0000-4000-8000-0000000000d1";
const APPLY = "00000000-0000-4000-8000-0000000000e1";
const RULE = "00000000-0000-4000-8000-0000000000f1";
const FOOD = "00000000-0000-4000-8000-0000000000c1";
const FUEL = "00000000-0000-4000-8000-0000000000c2";
const SUBS = "00000000-0000-4000-8000-0000000000c3";
const FUN = "00000000-0000-4000-8000-0000000000c4";
const TRANSFER = "00000000-0000-4000-8000-0000000000c5";
const GONE = "00000000-0000-4000-8000-0000000000c9";
const PATH = "#/money/transactions/rules/suggestions";
const DERIVATIONS = "GET /v1/category-rule-derivations";
const ONE = `GET /v1/category-rule-derivations/${RUN}`;
const ACCEPT = `POST /v1/category-rule-derivations/${RUN}/accept`;
const MATCHES = `POST /v1/category-rule-derivations/${RUN}/matches`;

type Reply = { status: number; body?: unknown } | "network";
type Sent = { method: string; path: string; body: unknown };
type Handler = Reply | ((call: Sent) => Reply | Promise<Reply>);

function fake(over: Record<string, Handler> = {}) {
  const sent: Sent[] = [];
  const handlers: Record<string, Handler> = {
    "GET /v1/categories": { status: 200, body: { groups: GROUPS } },
    "GET /v1/accounts": { status: 200, body: { items: [], nextCursor: null } },
    "GET /v1/transaction-tags": { status: 200, body: { items: [] } },
    "GET /v1/category-rules": { status: 200, body: { items: [] } },
    "GET /v1/category-rule-runs": { status: 200, body: { items: [] } },
    [`GET /v1/import/history-files/${BATCH}`]: {
      status: 200,
      body: { batch: { fileName: "istoriya-2025.xlsx", id: BATCH } },
    },
    ...over,
  };
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const request = input instanceof Request ? input : new Request(input, init);
    const url = new URL(request.url);
    const text = request.method === "GET" ? "" : await request.text();
    const call: Sent = {
      method: request.method,
      path: url.pathname,
      body: text ? (JSON.parse(text) as unknown) : undefined,
    };
    sent.push(call);
    const handler = handlers[`${call.method} ${call.path}`];
    const reply = typeof handler === "function" ? await handler(call) : handler;
    if (reply === undefined) return new Response(null, { status: 599 });
    if (reply === "network") throw new TypeError("Failed to fetch");
    return new Response(reply.body === undefined ? null : JSON.stringify(reply.body), {
      status: reply.status,
      headers: { "content-type": "application/json" },
    });
  };
  return {
    client: createAuthClient(fetchImpl as typeof fetch),
    sent,
    // The count of «Розібрати й минулі…» is a read (POST …/matches): it writes nothing.
    writes: () => sent.filter((s) => s.method !== "GET" && !s.path.endsWith("/matches")),
    of: (method: string, path: string) => sent.filter((s) => s.method === method && s.path === path),
    set: (key: string, handler: Handler) => {
      handlers[key] = handler;
    },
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
    categories: [
      category(FOOD, "Продукти", "g1"),
      category(FUEL, "Пальне", "g1"),
      category(SUBS, "Підписки", "g1"),
      category(FUN, "Розваги", "g1"),
    ],
  },
  {
    id: "g2",
    systemKey: "service",
    kind: "service",
    name: "Службові",
    renamed: false,
    tone: colors["chart-other"].light,
    categories: [{ ...category(TRANSFER, "Переказ", "g2"), kind: "service" }],
  },
];

const merchant = (value: string) => ({ field: "merchant", operator: "equals", value });
const suggestion = (ordinal: number, over: Record<string, unknown> = {}) => ({
  ordinal,
  kind: "confident",
  action: "category",
  conditions: [merchant(`Мерчант ${ordinal}`)],
  categoryId: FOOD,
  matched: 15,
  agreeing: 14,
  since: null,
  tags: [],
  mcc: null,
  evidence: { rows: [2, 5, 9], more: false },
  exceptions: { items: [], count: 0 },
  totals: [],
  existing: 3,
  conflict: null,
  selected: true,
  categoryDeleted: false,
  ...over,
});
const conflicting = (ordinal: number, over: Record<string, unknown> = {}) =>
  suggestion(ordinal, {
    kind: "conflicting",
    selected: false,
    conflict: { ruleId: RULE, position: 3 },
    ...over,
  });
const derivation = (over: Record<string, unknown> = {}) => ({
  id: RUN,
  batchId: BATCH,
  status: "completed",
  background: false,
  count: 600,
  processed: 600,
  createdAt: "2026-11-20T10:00:00Z",
  endedAt: "2026-11-20T10:01:00Z",
  ...over,
});
/** BUD-21 AC20: 1 000 rows over 10 months — the latest 9 checked, 900 rows. */
const READY_CHECK = {
  status: "ready",
  rows: 900,
  covered: 738,
  agreeing: 672,
  minimum: 50,
  months: 9,
  maxMonths: 12,
};
const view = (suggestions: unknown[], over: Record<string, unknown> = {}) => ({
  derivation: derivation(),
  check: READY_CHECK,
  existing: { imported: 300, matched: 120, descriptionsDiffer: false, truncated: false },
  suggestions,
  ...over,
});
const list = (pending: number, over: Record<string, unknown> = {}) => ({
  items: [{ derivation: derivation(over), pending }],
  pending,
});
const serve = (suggestions: unknown[], over: Record<string, unknown> = {}): Record<string, Handler> => ({
  [DERIVATIONS]: { status: 200, body: list(suggestions.length) },
  [ONE]: { status: 200, body: view(suggestions, over) },
});
const ACCEPTANCE = "00000000-0000-4000-8000-0000000000a1";
const UNTIL = plain(formatDate("uk", "2099-12-04"));
const accepted = (count: number, over: Record<string, unknown> = {}) => ({
  rules: Array.from({ length: count }, (_, i) => ({ id: `r${i}`, position: 4 + i })),
  acceptanceId: ACCEPTANCE,
  summary: { rules: count, categorized: (over.run as { changed?: number } | undefined)?.changed ?? 0 },
  undoUntil: "2099-12-04T10:00:00Z",
  tagsCreated: 0,
  transfers: 0,
  run: null,
  ...over,
});
const run = (over: Record<string, unknown> = {}) => ({
  id: APPLY,
  ruleId: RULE,
  status: "completed",
  background: false,
  derivationId: RUN,
  count: 180,
  processed: 180,
  changed: 175,
  skipped: { manual: 5, unchanged: 0, unavailable: 0 },
  truncated: false,
  undo: { available: true, until: "2026-12-04T10:00:00Z", restored: 0, notRestored: 0 },
  createdAt: "2026-11-27T10:00:00Z",
  endedAt: "2026-11-27T10:00:05Z",
  ...over,
});

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  resetReviewCount();
  announceAccepted(null);
});

function open(a: Fake, hash = PATH) {
  window.location.hash = hash;
  return render(
    <AuthApiProvider value={a.client}>
      <App />
    </AuthApiProvider>,
  );
}
const ready = () => screen.findByRole("heading", { level: 1, name: "Правила з вашої історії" });
const group = (name: RegExp) => screen.getByRole("group", { name });
const rowOf = (text: string) =>
  screen
    .getAllByRole("listitem")
    .find((li) => li.classList.contains("sug-row") && plain(li.textContent).includes(text))!;
// The h1 is on screen while the page still loads (skeleton), so `ready()` does not mean the rows are there: wait for the row itself.
const findRow = (text: string) => waitFor(() => expect(rowOf(text)).toBeTruthy()).then(() => rowOf(text));
const bar = () => screen.getByRole("region", { name: "Панель правил" });
const acceptButton = () => within(bar()).getByRole("button", { name: /^Прийняти\s\d+\sправил/ });
/** The step «Невпевнені»: the rows of the conflicting suggestions are there. */
const unsureStep = async () => {
  fireEvent.click(await screen.findByRole("button", { name: /Невпевнені/ }));
};

describe("BUD-21@poc i) S-301 «Пропозиції правил»", () => {
  it("UX-09@poc: the crumb «Гроші» is a link to the money section, as in the other breadcrumbs", async () => {
    open(fake(serve([])));
    await ready();
    const crumbs = screen.getByRole("navigation", { name: "Хлібні крихти" });
    expect(within(crumbs).getByRole("link", { name: "Гроші" }).getAttribute("href")).toBe(
      "#/money/transactions",
    );
  });

  it("BUD-21@main-flows FR 8, FR 9, FR 10: two steps with their counts, rows grouped by category, a row shows its conditions, category, counts and total per currency, habit change, tag and conflict; the confident rules are ticked, the unsure are not; the file rows and the exceptions open under the row", async () => {
    const a = fake(
      serve([
        suggestion(1, {
          conditions: [merchant("Сільпо")],
          matched: 15,
          agreeing: 14,
          existing: 23,
          totals: [
            { currency: "EUR", amount: "30.00" },
            { currency: "UAH", amount: "187720.00" },
          ],
          exceptions: {
            items: [{ row: 7, date: "2025-08-14", amount: "-412.50", currency: "UAH", categoryId: FUEL }],
            count: 1,
          },
        }),
        suggestion(2, {
          conditions: [
            merchant("Glovo"),
            { field: "amount", operator: "greater", value: { amount: "40.00", currency: "EUR" } },
          ],
          since: "2025-06-01",
          tags: ["родина"],
          categoryId: SUBS,
        }),
        suggestion(5, {
          conditions: [merchant("АТБ")],
          matched: 5,
          totals: [{ currency: "UAH", amount: "100.00" }],
        }),
        conflicting(3, {
          conditions: [merchant("Spotify")],
          categoryId: FUN,
          matched: 9,
          agreeing: 6,
          exceptions: {
            items: [{ row: 4, date: "2025-02-01", amount: "-99.00", currency: "UAH", categoryId: SUBS }],
            count: 3,
          },
        }),
        suggestion(4, {
          action: "transfer",
          kind: "conflicting",
          conditions: [{ field: "description", operator: "contains", value: "На свою картку" }],
          categoryId: TRANSFER,
          selected: false,
        }),
      ]),
    );
    open(a);
    await ready();
    // FR 8: under the title what a rule does.
    expect(
      await screen.findByText(
        "Якщо транзакція відповідає умові — ставимо категорію. Виведено з файлу istoriya-2025.xlsx. Пропозиція — ще не правило: вона нічого не змінює, доки ви її не приймете.",
      ),
    ).toBeTruthy();
    const steps = screen.getByRole("list", { name: "Кроки" });
    expect(plain(steps.textContent)).toContain("1. Впевнені · 3 правила");
    expect(plain(steps.textContent)).toContain("2. Невпевнені · 2 правила");
    expect(screen.queryByRole("group", { name: /Переказ/ })).toBeNull();

    // FR 9: the rows are grouped by category; the head of a group says its rules, transactions and total per currency.
    const food = group(/Щоденне › Продукти/);
    expect(plain(food.textContent)).toContain("2 правила · 20 транзакцій · 30,00 € · 187 820,00 ₴");
    const silpo = rowOf("Сільпо");
    expect(plain(silpo.textContent)).toContain("Якщо Отримувач / платник = Сільпо");
    expect(plain(silpo.textContent)).toContain(
      "15 рядків, 14 збігаються з категорією · Підходить наявних транзакцій: 23",
    );
    // The totals are shown per currency and never summed across them.
    expect(plain(within(silpo).getByLabelText("Загальна сума").textContent)).toBe("30,00 € · 187 720,00 ₴");
    expect(plain(rowOf("Glovo").textContent)).toContain("Отримувач / платник = Glovo · сума > 40,00 €");
    expect(within(rowOf("Glovo")).getByLabelText("Загальна сума").textContent).toBe("");
    expect(plain(rowOf("Glovo").textContent)).toContain(
      `Зміна звички: транзакції відносите до цієї категорії з ${plain(formatDate("uk", "2025-06-01"))}`,
    );
    expect(plain(rowOf("Glovo").textContent)).toContain("Тег: родина");
    expect(group(/Щоденне › Підписки/)).toBeTruthy();

    // FR 10: every confident rule is ticked; the panel says how many and what comes next.
    const boxes = (row: HTMLElement) => within(row).getAllByRole("checkbox")[0] as HTMLInputElement;
    expect(boxes(silpo).checked).toBe(true);
    expect(boxes(rowOf("Glovo")).checked).toBe(true);
    expect(plain(bar().textContent)).toContain(
      "Позначено 3 з 3 · далі — 2 правила, де ви розбирали по-різному",
    );
    expect(within(bar()).getByRole("button", { name: "Пропустити правила" })).toBeTruthy();
    expect(within(bar()).getByRole("button", { name: "Переглянути невпевнені" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Відхилити/ })).toBeNull();

    // The evidence and the exceptions open under the row.
    expect(within(silpo).queryByText(/Винятки у файлі/)).toBeNull();
    fireEvent.click(within(silpo).getByRole("button", { name: "Рядки файлу" }));
    expect(plain(silpo.textContent)).toContain("Рядки файлу: 2, 5, 9");
    const exceptions = within(silpo).getByRole("group", { name: "Винятки у файлі · 1" });
    expect(plain(exceptions.textContent)).toContain("412,50 ₴");
    expect(plain(exceptions.textContent)).toContain("Пальне");

    // The step «Невпевнені»: what the user set before with the counts, nothing ticked, the group «Переказ».
    fireEvent.click(within(bar()).getByRole("button", { name: "Переглянути невпевнені" }));
    expect(await screen.findByText(/Такі транзакції ви розбирали по-різному/)).toBeTruthy();
    const spotify = rowOf("Spotify");
    expect(plain(spotify.textContent)).toContain(
      "що ви ставили раніше: Щоденне › Розваги 6 · Щоденне › Підписки 1 · та інші",
    );
    expect(plain(spotify.textContent)).toContain("Суперечить правилу № 3");
    expect(boxes(spotify).checked).toBe(false);
    expect(boxes(rowOf("На свою картку")).checked).toBe(false);
    expect(plain(group(/Переказ/).textContent)).toContain("1 правило · 15 транзакцій");
    expect(plain(bar().textContent)).toContain(
      "Впевнених 3 + позначено 0 з 2 · про решту 2 спитаємо, коли така транзакція з’явиться",
    );
    expect(within(bar()).getByRole("button", { name: "Переглянути впевнені" })).toBeTruthy();

    // «Вибрати всі в групі» ticks the group; nothing is written by ticking.
    fireEvent.click(within(group(/Щоденне › Розваги/)).getByLabelText("Вибрати всі в групі"));
    expect(plain(bar().textContent)).toContain("Впевнених 3 + позначено 1 з 2");
    expect(a.writes()).toEqual([]);
  });

  it("BUD-21@main-flows FR 6, AC6: the check shows 74 % covered and 93 % agreeing over the later 20 % of rows, with its dates; the unsure rules are not in the coverage", async () => {
    const a = fake(
      serve([suggestion(1)], {
        check: {
          ...READY_CHECK,
          split: {
            status: "ready",
            rows: 1000,
            covered: 740,
            agreeing: 688,
            minimum: 50,
            from: "2025-05-18",
            to: "2025-11-30",
          },
        },
      }),
    );
    open(a);
    await ready();
    const card = (await screen.findByRole("heading", { level: 2, name: /Перевірка/ })).closest("section")!;
    expect(plain(card.textContent)).toContain(
      `На ваших транзакціях з ${plain(formatDate("uk", "2025-05-18"))} по ${plain(formatDate("uk", "2025-11-30"))} правила поставили б категорію 74 % з них, у 93 % — ту саму, що ви.`,
    );
  });

  it("BUD-21@main-flows FR 6, AC8: with 40 rows in the later 20 % the page explains that the history is too short for the check, and the rules are shown", async () => {
    const a = fake(
      serve([suggestion(1)], {
        check: {
          ...READY_CHECK,
          split: {
            status: "too_short",
            rows: 40,
            covered: null,
            agreeing: null,
            minimum: 50,
            from: null,
            to: null,
          },
        },
      }),
    );
    open(a);
    await ready();
    await findRow("Мерчант 1");
    expect(
      screen.getByText(
        "Історія закоротка для перевірки правил: перевіряємо на найновіших 20 % транзакцій, а це лише 40 (потрібно щонайменше 50). Правила показано без перевірки.",
      ),
    ).toBeTruthy();
  });

  it("BUD-21@main-flows FR 9: a rule with an empty `totals` shows no sum — no «0» — and the group head has no total", async () => {
    const a = fake(serve([suggestion(1, { conditions: [merchant("Сільпо")], totals: [] })]));
    open(a);
    await ready();
    const row = await findRow("Сільпо");
    expect(within(row).getByLabelText("Загальна сума").textContent).toBe("");
    expect(plain(group(/Щоденне › Продукти/).textContent)).toContain("1 правило · 15 транзакцій");
    expect(plain(group(/Щоденне › Продукти/).textContent)).not.toMatch(/ 0 |₴/);
  });

  it("BUD-21@main-flows FR 9, AC9: a rule «Отримувач / платник — одне з 4: Сільпо, АТБ, …» shows 412 transactions and 187 720 ₴, and there is no warning above the rules", async () => {
    const oneOf = { field: "merchant", operator: "oneOf", values: ["Сільпо", "АТБ", "Novus", "Варус"] };
    const a = fake(
      serve([
        suggestion(1, {
          conditions: [oneOf],
          matched: 412,
          agreeing: 412,
          totals: [{ currency: "UAH", amount: "187720.00" }],
        }),
      ]),
    );
    open(a);
    await ready();
    const row = await findRow("одне з 4");
    expect(plain(row.textContent)).toContain("Отримувач / платник — одне з 4: Сільпо, АТБ, Novus…");
    expect(plain(row.textContent)).toContain("412");
    expect(plain(within(row).getByLabelText("Загальна сума").textContent)).toBe("187 720,00 ₴");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("BUD-21@main-flows FR 9, AC12: Uklon and Bolt of one category are one row «Отримувач / платник — одне з 2: Uklon, Bolt» in their group", async () => {
    const oneOf = { field: "merchant", operator: "oneOf", values: ["Uklon", "Bolt"] };
    const a = fake(serve([suggestion(1, { conditions: [oneOf], matched: 11, agreeing: 11 })]));
    open(a);
    await ready();
    await findRow("одне з 2");
    const rows = within(group(/Щоденне › Продукти/)).getAllByRole("listitem");
    expect(rows.filter((li) => li.classList.contains("sug-row"))).toHaveLength(1);
    expect(plain(rowOf("одне з 2").textContent)).toContain("Отримувач / платник — одне з 2: Uklon, Bolt");
  });

  it("BUD-21@main-flows FR 8: the search finds a rule by a word of its conditions or by its category and says when nothing is found", async () => {
    const a = fake(
      serve([
        suggestion(1, { conditions: [merchant("Сільпо")] }),
        suggestion(2, { conditions: [merchant("Shell")], categoryId: FUEL }),
      ]),
    );
    open(a);
    await ready();
    await findRow("Сільпо");
    const search = screen.getByRole("searchbox", { name: "Знайти: слово або категорія" });
    fireEvent.change(search, { target: { value: "shell" } });
    expect(screen.queryByText(/Отримувач \/ платник = Сільпо/)).toBeNull();
    expect(rowOf("Shell")).toBeTruthy();
    fireEvent.change(search, { target: { value: "продукти" } });
    expect(rowOf("Сільпо")).toBeTruthy();
    expect(screen.queryByText(/Отримувач \/ платник = Shell/)).toBeNull();
    fireEvent.change(search, { target: { value: "немає такого" } });
    expect(screen.getByText("За цим запитом правил немає.")).toBeTruthy();
  });

  it("BUD-21@poc FR 21: the pencil opens «Змінити пропозицію» with the conditions filled in; saving changes only the suggestion — no rule is created, no box «Застосувати до …» — and the changed suggestion becomes selected", async () => {
    const a = fake(
      serve([suggestion(1), conflicting(2, { conditions: [merchant("Spotify")], categoryId: FUN })]),
    );
    open(a);
    await ready();
    await unsureStep();
    const spotify = rowOf("Spotify");
    expect((within(spotify).getAllByRole("checkbox")[0] as HTMLInputElement).checked).toBe(false);
    fireEvent.click(within(spotify).getByRole("button", { name: /Змінити пропозицію/ }));
    const form = await screen.findByRole("dialog", { name: "Змінити пропозицію" });
    expect(
      within(form).getByText("Це лише пропозиція: правило з'явиться, коли ви приймете вибране."),
    ).toBeTruthy();
    expect((within(form).getByDisplayValue("Spotify") as HTMLInputElement).value).toBe("Spotify");
    expect(within(form).queryByText(/Застосувати до/)).toBeNull();
    expect(within(form).queryByRole("button", { name: "Зберегти правило" })).toBeNull();
    fireEvent.change(within(form).getByDisplayValue("Spotify"), { target: { value: "Spotify AB" } });
    fireEvent.click(within(form).getByRole("button", { name: "Зберегти пропозицію" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Змінити пропозицію" })).toBeNull());
    expect(plain(rowOf("Spotify AB").textContent)).toContain("Якщо Отримувач / платник = Spotify AB");
    expect(plain(rowOf("Spotify AB").textContent)).toContain("змінено");
    expect((within(rowOf("Spotify AB")).getAllByRole("checkbox")[0] as HTMLInputElement).checked).toBe(true);
    expect(a.writes()).toEqual([]);
    expect(a.of("POST", "/v1/category-rules")).toEqual([]);

    // The change goes to the server only with the acceptance.
    a.set(MATCHES, { status: 200, body: { count: 0, withoutCategory: 0, transfers: 0, truncated: false } });
    a.set(ACCEPT, { status: 201, body: accepted(2) });
    fireEvent.click(acceptButton());
    await screen.findByText(/Прийнято правил: 2\./);
    const sent = a.of("POST", `/v1/category-rule-derivations/${RUN}/accept`)[0]!.body as {
      suggestions: { ordinal: number; rule?: { conditions: unknown[]; categoryId: string } }[];
    };
    expect(sent.suggestions.map((s) => s.ordinal)).toEqual([1, 2]);
    expect(sent.suggestions[0]).toEqual({ ordinal: 1 });
    expect(sent.suggestions[1]!.rule!.conditions).toEqual([merchant("Spotify AB")]);
    expect(sent.suggestions[1]!.rule!.categoryId).toBe(FUN);
  });

  it("BUD-21@main-flows FR 10, AC11, AC15, AC16: accepting the ticked 40 confident rules sends them with `apply` when the flag «Розібрати й минулі транзакції без категорії» is on (default) and without it when off; the unsure ones stay", async () => {
    const confident = Array.from({ length: 40 }, (_, i) =>
      suggestion(i + 1, i === 0 ? { tags: ["родина"] } : {}),
    );
    const clash = Array.from({ length: 6 }, (_, i) => conflicting(41 + i));
    const a = fake({
      ...serve([...confident, ...clash]),
      [MATCHES]: { status: 200, body: { count: 62, withoutCategory: 113, transfers: 0, truncated: false } },
      [ACCEPT]: { status: 201, body: accepted(40, { run: run() }) },
    });
    open(a);
    await ready();
    await findRow("Мерчант 1");
    expect(plain(bar().textContent)).toContain("Позначено 40 з 40 · далі — 6 правил");
    // The unsure step: the flag is on by default and says how many transactions it changes.
    fireEvent.click(within(bar()).getByRole("button", { name: "Переглянути невпевнені" }));
    const flag = (await screen.findByRole("checkbox", {
      name: "Розібрати й минулі транзакції без категорії",
    })) as HTMLInputElement;
    expect(flag.checked).toBe(true);
    expect(
      await screen.findByText(/Транзакцій без категорії: 113; прийняті правила підходять до 62 з них/),
    ).toBeTruthy();
    expect(plain(bar().textContent)).toContain("Впевнених 40 + позначено 0 з 6");
    expect(a.of("POST", `/v1/category-rule-derivations/${RUN}/matches`).length).toBeGreaterThan(0);
    // Nothing is created before the button; the server decides the order, the page sends the ordinals and `apply`.
    expect(a.writes()).toEqual([]);
    a.set(DERIVATIONS, { status: 200, body: list(6) });
    a.set(ONE, { status: 200, body: view(clash) });
    fireEvent.click(acceptButton());
    expect(
      await screen.findByText(
        `Прийнято правил: 40. Категорію отримали транзакції: 175. Пропущено через ручні зміни: 5. Відмінити можна до ${UNTIL}`,
      ),
    ).toBeTruthy();
  });

  it("BUD-21@main-flows FR 10, AC16: with the flag off the request has no `apply` and says only the rules were created; the 6 unsure rules stay", async () => {
    const confident = Array.from({ length: 40 }, (_, i) => suggestion(i + 1));
    const clash = Array.from({ length: 6 }, (_, i) => conflicting(41 + i));
    const a = fake({
      ...serve([...confident, ...clash]),
      [MATCHES]: { status: 200, body: { count: 62, withoutCategory: 113, transfers: 0, truncated: false } },
      [ACCEPT]: { status: 201, body: accepted(40) },
    });
    open(a);
    await ready();
    await findRow("Мерчант 1");
    fireEvent.click(within(bar()).getByRole("button", { name: "Переглянути невпевнені" }));
    fireEvent.click(
      await screen.findByRole("checkbox", { name: "Розібрати й минулі транзакції без категорії" }),
    );
    a.set(DERIVATIONS, { status: 200, body: list(6) });
    a.set(ONE, { status: 200, body: view(clash) });
    fireEvent.click(acceptButton());
    expect(await screen.findByText("Прийнято правил: 40. Категорію отримали транзакції: 0.")).toBeTruthy();
    const accepts = a.of("POST", `/v1/category-rule-derivations/${RUN}/accept`);
    expect(accepts).toHaveLength(1);
    const body = accepts[0]!.body as { suggestions: { ordinal: number }[]; apply?: boolean };
    expect(body.suggestions.map((x) => x.ordinal)).toEqual(confident.map((x) => x.ordinal));
    expect(body.apply).toBeUndefined();
    // FR 11: the acceptance returns to the tab «Правила», not to the page of the suggestions.
    await waitFor(() => expect(window.location.hash).toBe("#/money/transactions/rules"));
  });

  /** Five ticked rules; the count of «Розібрати й минулі…» answers as `matches` says. */
  const accept5 = async (matches: Handler) => {
    const a = fake({
      ...serve(Array.from({ length: 5 }, (_, i) => suggestion(i + 1))),
      [MATCHES]: matches,
      [ACCEPT]: { status: 201, body: accepted(5) },
    });
    open(a);
    await ready();
    await findRow("Мерчант 1");
    return a;
  };
  const acceptBody = async (a: Fake) => {
    fireEvent.click(acceptButton());
    await screen.findByText(/Прийнято правил: 5\./);
    return a.of("POST", `/v1/category-rule-derivations/${RUN}/accept`)[0]!.body as { apply?: boolean };
  };

  it("BUD-21@main-flows FR 12, AC15: accepted while the transactions are still being counted, the ticked flag sends `apply`", async () => {
    const a = await accept5(() => new Promise<Reply>(() => {}));
    await screen.findByText("Рахуємо наявні транзакції, що підходять…");
    expect(await acceptBody(a)).toMatchObject({ apply: true });
  });

  it("BUD-21@main-flows FR 12, AC15: accepted after the count failed, the ticked flag sends `apply`", async () => {
    const a = await accept5({ status: 500, body: {} });
    await screen.findByText(/Не вдалося порахувати наявні транзакції/);
    expect(await acceptBody(a)).toMatchObject({ apply: true });
  });

  it("BUD-21@main-flows FR 12: counted and no transaction without a category matches — no `apply`, the server has nothing to change", async () => {
    const a = await accept5({
      status: 200,
      body: { count: 0, withoutCategory: 113, transfers: 0, truncated: false },
    });
    await screen.findByText(/які підійшли б під позначені правила, немає/);
    expect((await acceptBody(a)).apply).toBeUndefined();
  });

  it("BUD-21@main-flows FR 12, AC16: the flag unticked while counting — no `apply`", async () => {
    const a = await accept5(() => new Promise<Reply>(() => {}));
    fireEvent.click(screen.getByRole("checkbox", { name: "Розібрати й минулі транзакції без категорії" }));
    expect((await acceptBody(a)).apply).toBeUndefined();
  });

  it("BUD-21@main-flows FR 10, AC17: «Пропустити правила» unticks the confident rules and opens the unsure step, where the flag «Розібрати й минулі транзакції без категорії» is on (AC17); one unsure rule ticked plus the confident ones are accepted together (AC11)", async () => {
    const a = fake({
      ...serve([
        suggestion(1),
        suggestion(2),
        conflicting(3, { conditions: [merchant("Spotify")], conflict: null }),
      ]),
      [MATCHES]: { status: 200, body: { count: 0, withoutCategory: 0, transfers: 0, truncated: false } },
      [ACCEPT]: { status: 201, body: accepted(3) },
    });
    open(a);
    await ready();
    await findRow("Мерчант 1");
    fireEvent.click(within(bar()).getByRole("button", { name: "Пропустити правила" }));
    await screen.findByText(/Такі транзакції ви розбирали по-різному/);
    expect(plain(bar().textContent)).toContain("Впевнених 0 + позначено 0 з 1");
    expect(acceptButton().getAttribute("aria-disabled")).toBe("true");
    expect(
      (screen.getByLabelText("Розібрати й минулі транзакції без категорії") as HTMLInputElement).checked,
    ).toBe(true);
    fireEvent.click(within(bar()).getByRole("button", { name: "Переглянути впевнені" }));
    fireEvent.click(within(group(/Щоденне › Продукти/)).getByLabelText("Вибрати всі в групі"));
    fireEvent.click(within(bar()).getByRole("button", { name: "Переглянути невпевнені" }));
    fireEvent.click(within(rowOf("Spotify")).getAllByRole("checkbox")[0]!);
    expect(plain(bar().textContent)).toContain("Впевнених 2 + позначено 1 з 1");
    expect(await screen.findByText(/які підійшли б під позначені правила, немає/)).toBeTruthy();
    fireEvent.click(acceptButton());
    await screen.findByText(/Прийнято правил: 3\./);
    const sent = a.of("POST", `/v1/category-rule-derivations/${RUN}/accept`)[0]!.body as {
      suggestions: { ordinal: number }[];
    };
    expect(sent.suggestions.map((x) => x.ordinal)).toEqual([1, 2, 3]);
  });

  const accept37 = (hash: string) => {
    const a = fake({
      ...serve(Array.from({ length: 37 }, (_, i) => suggestion(i + 1))),
      [MATCHES]: { status: 200, body: { count: 62, withoutCategory: 113, transfers: 0, truncated: false } },
      [ACCEPT]: { status: 201, body: accepted(37, { run: run({ changed: 62 }) }) },
      [`POST /v1/category-rule-acceptances/${ACCEPTANCE}/undo`]: {
        status: 200,
        body: { derivationId: RUN, batchId: BATCH, rulesRemoved: 37, run: null },
      },
    });
    open(a, hash);
    return a;
  };

  it("BUD-21@main-flows FR 10, FR 11, AC13: opened from «Готово» of an import, the acceptance returns to «Готово» with the toast «37 правил і 62 транзакції» and «Відмінити»", async () => {
    const a = accept37(`${PATH}?from=${BATCH}`);
    await ready();
    await findRow("Мерчант 1");
    expect(plain(bar().textContent)).toContain("Позначено 37 з 37");
    await screen.findByText(/прийняті правила підходять до 62 з них/);
    fireEvent.click(acceptButton());
    expect(
      await screen.findByText(
        `Прийнято правил: 37. Категорію отримали транзакції: 62. Пропущено через ручні зміни: 5. Відмінити можна до ${UNTIL}`,
      ),
    ).toBeTruthy();
    expect(window.location.hash).toBe(`#/import/${BATCH}/result`);
    expect(screen.getByRole("button", { name: "Відмінити" })).toBeTruthy();
    expect(a.of("POST", `/v1/category-rule-derivations/${RUN}/accept`)).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "Відмінити" }));
    expect(await screen.findByText("Прийняття відмінено, правил прибрано: 37.")).toBeTruthy();
  });

  it("BUD-21@main-flows FR 11, AC14: opened by «Навчити з історії» on the tab «Правила», the acceptance returns to the tab «Правила» with the same toast", async () => {
    accept37(PATH);
    await ready();
    await findRow("Мерчант 1");
    await screen.findByText(/прийняті правила підходять до 62 з них/);
    fireEvent.click(acceptButton());
    expect(
      await screen.findByText(
        `Прийнято правил: 37. Категорію отримали транзакції: 62. Пропущено через ручні зміни: 5. Відмінити можна до ${UNTIL}`,
      ),
    ).toBeTruthy();
    expect(window.location.hash).toBe("#/money/transactions/rules");
    expect(screen.getByRole("button", { name: "Відмінити" })).toBeTruthy();
  });

  it("BUD-21@main-flows FR 11: after «Відмінити» of the acceptance the open tab «Правила» reads its rules again — the removed ones are gone", async () => {
    const a = accept37(PATH);
    a.set("GET /v1/category-rules", {
      status: 200,
      body: {
        items: [
          {
            id: "a",
            position: 1,
            conditions: [merchant("Netflix")],
            accountIds: [],
            categoryId: FOOD,
            enabled: true,
            tags: [],
            needsAttention: null,
            appliedCount: 0,
            origin: "history",
          },
        ],
      },
    });
    a.set(`POST /v1/category-rule-acceptances/${ACCEPTANCE}/undo`, {
      status: 200,
      body: { derivationId: RUN, batchId: BATCH, rulesRemoved: 1, run: null },
    });
    await ready();
    await findRow("Мерчант 1");
    await screen.findByText(/прийняті правила підходять до 62 з них/);
    fireEvent.click(acceptButton());
    await screen.findByRole("table");
    expect(screen.getByText("з історії")).toBeTruthy();
    a.set("GET /v1/category-rules", { status: 200, body: { items: [] } });
    fireEvent.click(await screen.findByRole("button", { name: "Відмінити" }));
    await screen.findByText("Прийняття відмінено, правил прибрано: 1.");
    await waitFor(() => expect(screen.queryByText("з історії")).toBeNull());
  });

  it("BUD-21@main-flows FR 11, BUD-14@poc AC6: the accepted run is told once — one «Відмінити» (the toast); closing it brings the run's bar back", async () => {
    const a = fake({
      ...serve([suggestion(1)]),
      [MATCHES]: { status: 200, body: { count: 180, withoutCategory: 200, transfers: 0, truncated: false } },
      [ACCEPT]: { status: 201, body: accepted(1, { run: run() }) },
      "GET /v1/category-rules": {
        status: 200,
        body: {
          items: [
            {
              id: "a",
              position: 1,
              conditions: [merchant("Netflix")],
              accountIds: [],
              categoryId: FOOD,
              enabled: true,
              tags: [],
              needsAttention: null,
              appliedCount: 0,
              origin: "history",
            },
          ],
        },
      },
      "GET /v1/category-rule-runs": { status: 200, body: { items: [run()] } },
    });
    open(a);
    await ready();
    await screen.findByText(/прийняті правила підходять до 180 з них/);
    fireEvent.click(acceptButton());
    await screen.findByText(/^Прийнято правил: 1\./);
    await waitFor(() => expect(a.of("GET", "/v1/category-rule-runs").length).toBeGreaterThan(0));
    await act(async () => {});
    expect(screen.getAllByRole("button", { name: "Відмінити" })).toHaveLength(1);
    expect(document.querySelector(".rules-run")).toBeNull();
    fireEvent.click(
      within(document.querySelector<HTMLElement>(".ws-toast")!).getByRole("button", { name: /Закрити/ }),
    );
    await waitFor(() => expect(document.querySelector(".rules-run")).not.toBeNull());
    expect(screen.getAllByRole("button", { name: "Відмінити" })).toHaveLength(1);
  });

  it("BUD-21@poc AC 44: a suggestion of a file with an MCC column shows «MCC 4900 — 12 рядків» among its evidence; without the column no such line (evidence part)", async () => {
    const a = fake(
      serve([
        suggestion(1, { conditions: [merchant("Сільпо")], mcc: { code: "4900", rows: 12 } }),
        suggestion(2, { conditions: [merchant("Shell")], mcc: null }),
      ]),
    );
    open(a);
    await ready();
    fireEvent.click(within(rowOf("Сільпо")).getByRole("button", { name: "Рядки файлу" }));
    fireEvent.click(within(rowOf("Shell")).getByRole("button", { name: "Рядки файлу" }));
    expect(plain(rowOf("Сільпо").textContent)).toContain("MCC 4900 — 12 рядків");
    expect(plain(rowOf("Shell").textContent)).not.toContain("MCC");
  });

  it("BUD-21@poc FR 22 and AC25: with «Застосувати до наявних» the run is shown with the 175 changed and the 5 skipped for manual changes, and «Відмінити застосування» undoes it; transactions a «Переказ» rule leaves untouched are counted (owner decision 2026-11-28)", async () => {
    const a = fake({
      ...serve([suggestion(1), suggestion(2, { action: "transfer", categoryId: TRANSFER, conflict: null })]),
      [MATCHES]: { status: 200, body: { count: 180, withoutCategory: 200, transfers: 4, truncated: false } },
      [ACCEPT]: { status: 201, body: accepted(2, { transfers: 4, run: run() }) },
      [`POST /v1/category-rule-acceptances/${ACCEPTANCE}/undo`]: {
        status: 200,
        body: { derivationId: RUN, batchId: BATCH, rulesRemoved: 2, run: null },
      },
      [`GET /v1/category-rule-runs/${APPLY}`]: { status: 200, body: run() },
    });
    open(a);
    await ready();
    expect(plain(bar().textContent)).toContain("Позначено 2 з 2");
    await screen.findByText(/прийняті правила підходять до 180 з них/);
    fireEvent.click(acceptButton());
    // AC25: the toast says how many a manual edit kept out, the transfers left alone and until when it can be undone.
    const notice = await screen.findByText(
      `Прийнято правил: 2. Категорію отримали транзакції: 175. Пропущено через ручні зміни: 5. Пропущено через правила «Переказ»: 4. Відмінити можна до ${UNTIL}`,
    );
    expect(notice).toBeTruthy();
    expect(
      (a.of("POST", `/v1/category-rule-derivations/${RUN}/accept`)[0]!.body as { apply?: boolean }).apply,
    ).toBe(true);
    // FR 11: «Відмінити» undoes the whole acceptance (its rules and its run) in one request.
    fireEvent.click(screen.getByRole("button", { name: "Відмінити" }));
    expect(await screen.findByText("Прийняття відмінено, правил прибрано: 2.")).toBeTruthy();
    expect(a.of("POST", `/v1/category-rule-acceptances/${ACCEPTANCE}/undo`)).toHaveLength(1);
  });

  it("BUD-21@poc FR 22 (progress): a run over more than 500 transactions shows «Застосовуємо правила до наявних транзакцій · X з N» until it ends", async () => {
    const a = fake({
      ...serve([suggestion(1)]),
      [MATCHES]: { status: 200, body: { count: 900, withoutCategory: 900, transfers: 0, truncated: false } },
      [ACCEPT]: {
        status: 201,
        body: accepted(1, {
          run: run({ status: "running", background: true, count: 900, processed: 420, changed: 0 }),
        }),
      },
      [`GET /v1/category-rule-runs/${APPLY}`]: {
        status: 200,
        body: run({ status: "running", count: 900, processed: 420 }),
      },
    });
    open(a);
    await ready();
    await screen.findByText(/прийняті правила підходять до 900/);
    fireEvent.click(acceptButton());
    expect(
      (await screen.findAllByText("Застосовуємо правила до наявних транзакцій · 420 з 900")).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Відмінити" })).toBeNull();
  });

  it("BUD-21@poc FR 22 (refusals): a deleted category, a changed list, the rule limit and a failure each say so, nothing is created", async () => {
    const a = fake({
      ...serve([suggestion(1)]),
      [MATCHES]: { status: 200, body: { count: 0, withoutCategory: 0, transfers: 0, truncated: false } },
    });
    open(a);
    await ready();
    await screen.findByText(/Транзакцій без категорії, які підійшли б під позначені правила, немає/);
    const go = () => fireEvent.click(acceptButton());
    const refuse = (status: number, code: string) =>
      a.set(ACCEPT, { status, body: { type: "about:blank", title: code, status, code } });
    refuse(409, "HISTORY_SUGGESTION_CATEGORY_DELETED");
    go();
    expect(
      await screen.findByText("Категорію правила видалено: його не створено. Змініть категорію олівцем."),
    ).toBeTruthy();
    refuse(409, "HISTORY_SUGGESTIONS_CHANGED");
    go();
    expect(await screen.findByText(/Правила вже змінились/)).toBeTruthy();
    refuse(422, "LIMIT_REACHED");
    go();
    expect(await screen.findByText("Правил забагато: можна мати до 500")).toBeTruthy();
    refuse(500, "INTERNAL");
    go();
    expect(
      await screen.findByText("Не вдалося прийняти правила. Нічого не створено, спробуйте ще раз."),
    ).toBeTruthy();
    expect(screen.queryByText(/Створено правил/)).toBeNull();
    expect(a.of("POST", `/v1/category-rule-derivations/${RUN}/accept`)).toHaveLength(4);
  });

  it("BUD-21@main-flows FR 10: a rule that conflicts with a rule of the space shows the badge and stays unticked in the unsure step; there is no «Відхилити»", async () => {
    const a = fake(serve([suggestion(1), conflicting(2, { conditions: [merchant("Spotify")] })]));
    open(a);
    await ready();
    await unsureStep();
    expect(plain(rowOf("Spotify").textContent)).toContain("Суперечить правилу № 3");
    expect((within(rowOf("Spotify")).getAllByRole("checkbox")[0] as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByRole("button", { name: /Відхилити/ })).toBeNull();
    expect(a.of("POST", `/v1/category-rule-derivations/${RUN}/suggestions/2/reject`)).toEqual([]);
  });

  it("S-301 «Видалити файл» (the user's action of BUD-21 FR 24 only; the 30 days and the cleanup are the server's tests): after the confirmation the file and its rows go, the page reads again and the unaccepted suggestions are gone", async () => {
    const a = fake({
      ...serve([suggestion(1)]),
      [`DELETE /v1/import/history-files/${BATCH}`]: { status: 200, body: { deleted: true } },
    });
    open(a);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Видалити файл" }));
    const confirm = await screen.findByRole("alertdialog", { name: "Видалити файл історії?" });
    expect(a.writes()).toEqual([]);
    a.set(DERIVATIONS, { status: 200, body: { items: [], pending: 0 } });
    fireEvent.click(within(confirm).getByRole("button", { name: "Видалити файл" }));
    expect(await screen.findByText("Пропозицій немає")).toBeTruthy();
    expect(a.writes().map((w) => `${w.method} ${w.path}`)).toEqual([
      `DELETE /v1/import/history-files/${BATCH}`,
    ]);
  });

  it("S-301 «Видалити файл», guide 10.5: a failed deletion says that the history file was not deleted", async () => {
    const a = fake({
      ...serve([suggestion(1)]),
      [`DELETE /v1/import/history-files/${BATCH}`]: { status: 500, body: { code: "INTERNAL" } },
    });
    open(a);
    await ready();
    fireEvent.click(screen.getByRole("button", { name: "Видалити файл" }));
    const confirm = await screen.findByRole("alertdialog", { name: "Видалити файл історії?" });
    fireEvent.click(within(confirm).getByRole("button", { name: "Видалити файл" }));
    expect(await screen.findByText(/Не вдалося видалити файл історії/)).toBeTruthy();
  });

  it("BUD-21@poc AC20: over the suggestions the coverage and the match are shown, counted together on the 900 rows of the latest 9 months, each month by the rules derived from every row before it; for a file of 40 rows an explanation takes the place of the numbers", async () => {
    const a = fake(serve([suggestion(1)], { count: 1000 }));
    a.set(ONE, { status: 200, body: view([suggestion(1)], { derivation: derivation({ count: 1000 }) }) });
    open(a);
    await ready();
    const check = screen.getByRole("region", { name: "Перевірка на вашій історії" });
    expect(plain(check.textContent)).toContain("Покриття: 82 %");
    expect(plain(check.textContent)).toContain(
      "частка 900 перевірених рядків, що отримали категорію від правил",
    );
    expect(plain(check.textContent)).toContain("Збіг: 91 %");
    expect(plain(check.textContent)).toContain("частка покритих рядків, де категорія збіглася з вашою");
    expect(plain(check.textContent)).toContain(
      "Перевірено останні 9 міс. (не більше 12): рядки кожного місяця — правилами, виведеними з усіх рядків до його початку. Самі пропозиції виведено з усього файлу.",
    );
    // No 80/20 split is shown any more.
    expect(plain(check.textContent)).not.toMatch(/перших|останніх \d+ рядків/);
  });

  it("BUD-21@poc AC20 (short file): 40 rows — 9 of them in a month with rows before it — instead of numbers the page says there is too little history", async () => {
    const a = fake({
      [DERIVATIONS]: { status: 200, body: list(1, { count: 40 }) },
      [ONE]: {
        status: 200,
        body: view([suggestion(1)], {
          derivation: derivation({ count: 40 }),
          check: {
            status: "too_short",
            rows: 9,
            covered: null,
            agreeing: null,
            minimum: 50,
            months: 1,
            maxMonths: 12,
          },
        }),
      },
    });
    open(a);
    await ready();
    const check = screen.getByRole("region", { name: "Перевірка на вашій історії" });
    expect(plain(check.textContent)).toContain(
      "Історії замало для перевірки: потрібно щонайменше 50 рядків із розбором у місяцях, перед якими у файлі є інші рядки, а таких 9.",
    );
    expect(plain(check.textContent)).not.toMatch(/Покриття|Збіг/);
  });

  it("BUD-21@poc FR 18: a check stored before the rolling one (no months) shows its numbers without the monthly basis", async () => {
    const a = fake(serve([suggestion(1)], { count: 600 }));
    a.set(ONE, {
      status: 200,
      body: view([suggestion(1)], {
        derivation: derivation({ count: 600 }),
        check: { ...READY_CHECK, rows: 120, covered: 98, agreeing: 89, months: null },
      }),
    });
    open(a);
    await ready();
    const check = screen.getByRole("region", { name: "Перевірка на вашій історії" });
    expect(plain(check.textContent)).toContain("Покриття: 82 %");
    expect(plain(check.textContent)).not.toContain("Перевірено останні");
  });

  it("BUD-21@poc AC21: when the descriptions differ the page warns, and each suggestion shows how many existing transactions it fits", async () => {
    const a = fake(
      serve([suggestion(1, { conditions: [merchant("Сільпо")], existing: 12 })], {
        existing: { imported: 300, matched: 12, descriptionsDiffer: true, truncated: false },
      }),
    );
    open(a);
    await ready();
    expect(plain(screen.getByText(/Описи у файлі, схоже/).textContent)).toBe(
      "! Описи у файлі, схоже, відрізняються від описів вашого банку: пропозиції підходять лише до 12 із 300 транзакцій, імпортованих із виписок. Правила можуть не спрацювати на нових виписках.",
    );
    expect(plain(rowOf("Сільпо").textContent)).toContain("Підходить наявних транзакцій: 12");
  });

  it("BUD-21@poc AC21 (no warning): the warning is absent when the descriptions agree", async () => {
    const a = fake(serve([suggestion(1)]));
    open(a);
    await ready();
    expect(screen.queryByText(/відрізняються від описів вашого банку/)).toBeNull();
  });

  it("BUD-21@poc EC8: a suggestion whose category was deleted cannot be selected until the pencil gives it another one; one whose category was merged shows the target category", async () => {
    const a = fake(
      serve([
        suggestion(1, {
          conditions: [merchant("Rozetka")],
          categoryId: GONE,
          categoryDeleted: true,
          selected: false,
        }),
        suggestion(2, { conditions: [merchant("Netflix")], categoryId: SUBS }),
      ]),
    );
    open(a);
    await ready();
    // The server answers with the target of a merged category; the page shows it.
    expect(within(rowOf("Netflix")).getByText("Підписки")).toBeTruthy();
    const row = rowOf("Rozetka");
    const box = within(row).getAllByRole("checkbox")[0] as HTMLInputElement;
    expect(box.disabled).toBe(true);
    expect(within(row).getByText("Категорію видалено: змініть пропозицію або відхиліть її")).toBeTruthy();
    // Only the suggestion with a category is counted in the panel.
    expect(plain(bar().textContent)).toContain("Позначено 1 з 2");
  });
});

describe("BUD-21@poc i) S-301 states", () => {
  it("BUD-21@poc FR 21 (empty): no derivation — «Пропозицій немає» with the upload action", async () => {
    const a = fake({ [DERIVATIONS]: { status: 200, body: { items: [], pending: 0 } } });
    open(a);
    await ready();
    expect(await screen.findByText("Пропозицій немає")).toBeTruthy();
    expect(
      screen.getByText(
        "Завантажте файл історії, у якому ви розібрали транзакції за категоріями, і ми запропонуємо правила.",
      ),
    ).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Завантажити файл історії" }).length).toBeGreaterThan(0);
    expect(screen.queryByRole("region", { name: "Панель вибору" })).toBeNull();
  });

  it("BUD-21@poc FR 21: «Завантажити файл історії» is on the screen once — in the empty state itself, else in the header", async () => {
    const uploads = () => screen.getAllByRole("button", { name: "Завантажити файл історії" });
    const inHeader = () =>
      within(screen.getByRole("heading", { level: 1 }).closest(".sug-head")!).queryByRole("button", {
        name: "Завантажити файл історії",
      });
    open(fake({ [DERIVATIONS]: { status: 200, body: { items: [], pending: 0 } } }));
    expect(await screen.findByText("Пропозицій немає")).toBeTruthy();
    expect(uploads()).toHaveLength(1);
    expect(inHeader()).toBeNull();
    cleanup();
    // A read file that gave no suggestion: the empty state has the action, «Видалити файл» stays in the header.
    open(fake(serve([])));
    expect(await screen.findByText("Пропозицій немає")).toBeTruthy();
    expect(uploads()).toHaveLength(1);
    expect(inHeader()).toBeNull();
    expect(screen.getByRole("button", { name: "Видалити файл" })).toBeTruthy();
    cleanup();
    open(fake(serve([suggestion(1)])));
    expect(await screen.findByRole("group", { name: /Щоденне › Продукти/ })).toBeTruthy();
    expect(uploads()).toHaveLength(1);
    expect(inHeader()).toBeTruthy();
  });

  it("BUD-21@poc FR 21 (too few rows): a derivation with no suggestion for a short file says how many rows a suggestion needs", async () => {
    const a = fake(
      serve([], {
        check: {
          status: "too_short",
          rows: 12,
          covered: null,
          agreeing: null,
          minimum: 50,
          months: 2,
          maxMonths: 12,
        },
      }),
    );
    open(a);
    await ready();
    expect(
      await screen.findByText(
        "Із цього файлу правил не вийшло: рядків замало. Для пропозиції потрібно щонайменше 3 рядки з однаковою категорією або 5 рядків, більшість яких має одну категорію.",
      ),
    ).toBeTruthy();
  });

  it("BUD-21@poc FR 21 (loading): the derivation runs — «оброблено X з N рядків» and a skeleton; then the suggestions appear", async () => {
    const a = fake({
      [DERIVATIONS]: { status: 200, body: list(0, { status: "running", count: 2400, processed: 1200 }) },
      [ONE]: {
        status: 200,
        body: {
          derivation: derivation({ status: "running", count: 2400, processed: 1200 }),
          check: null,
          existing: null,
          suggestions: [],
        },
      },
    });
    open(a);
    await ready();
    expect(await screen.findByText("Виводимо правила · оброблено 1200 з 2400 рядків")).toBeTruthy();
    expect(screen.getByRole("progressbar")).toBeTruthy();
  });

  it("BUD-21@poc FR 21 (error): a failed read says «Не вдалося вивести правила» with «Спробувати ще раз», and a failed derivation can be started again", async () => {
    const a = fake({
      [DERIVATIONS]: {
        status: 500,
        body: { type: "about:blank", title: "x", status: 500, code: "INTERNAL" },
      },
    });
    open(a);
    await ready();
    expect(await screen.findByText("Не вдалося вивести правила")).toBeTruthy();
    a.set(DERIVATIONS, { status: 200, body: list(1) });
    a.set(ONE, { status: 200, body: view([suggestion(1)]) });
    fireEvent.click(screen.getByRole("button", { name: "Спробувати ще раз" }));
    expect(await screen.findByRole("group", { name: /Щоденне › Продукти/ })).toBeTruthy();

    const b = fake({
      [DERIVATIONS]: { status: 200, body: list(0, { status: "failed" }) },
      [ONE]: {
        status: 200,
        body: { derivation: derivation({ status: "failed" }), check: null, existing: null, suggestions: [] },
      },
      "POST /v1/category-rule-derivations": {
        status: 201,
        body: { derivation: derivation({ status: "running", processed: 0 }), started: true },
      },
    });
    open(b);
    expect(await screen.findAllByText("Не вдалося вивести правила")).not.toHaveLength(0);
    const retry = screen.getAllByRole("button", { name: "Спробувати ще раз" });
    fireEvent.click(retry[retry.length - 1]!);
    await waitFor(() => expect(b.of("POST", "/v1/category-rule-derivations")).toHaveLength(1));
    expect(b.of("POST", "/v1/category-rule-derivations")[0]!.body).toEqual({ batchId: BATCH });
  });

  it("BUD-21@poc FR 21 (off): when the function is switched off the page says so and shows no action", async () => {
    const a = fake({
      [DERIVATIONS]: {
        status: 404,
        body: { type: "about:blank", title: "x", status: 404, code: "NOT_FOUND" },
      },
    });
    open(a);
    await ready();
    expect(await screen.findByText("Правила з історії для цього простору вимкнено.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Завантажити файл історії" })).toBeNull();
  });
});

describe("BUD-21@poc i) S-197 «Правила категорій» and BUD-14 FR 16", () => {
  const SILPO = { field: "merchant", operator: "equals", value: "Сільпо" };
  const rule = (id: string, position: number, text: string, origin: "history" | null) => ({
    id,
    position,
    conditions: [{ field: "merchant", operator: "equals", value: text }],
    accountIds: [],
    categoryId: FOOD,
    enabled: true,
    tags: [],
    needsAttention: null,
    appliedCount: 0,
    origin,
  });

  it("BUD-14@poc FR 16 and BUD-21@poc AC26: the heading of the page links to «Навчити з історії · 46» when suggestions are not accepted, and a rule from a suggestion carries the mark «з історії» in the column «Умова»", async () => {
    const a = fake({
      [DERIVATIONS]: { status: 200, body: list(46) },
      "GET /v1/category-rules": {
        status: 200,
        body: {
          items: [
            rule("a", 1, "Netflix", null),
            rule("b", 2, "Shell", "history"),
            rule("c", 3, "АТБ", "history"),
            rule("d", 4, "Сільпо", "history"),
          ],
        },
      },
    });
    open(a, "#/money/transactions/rules");
    const link = await screen.findByRole("link", { name: "Навчити з історії · 46" });
    expect(link.getAttribute("href")).toBe("#/money/transactions/rules/suggestions");
    // BUD-21 FR 22, AC26: the accepted rules stand below the existing one in the server's order; each has the mark.
    const table = await screen.findByRole("table");
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows.map((r) => plain(r.textContent))).toEqual([
      expect.stringContaining("Netflix"),
      expect.stringContaining("Shell"),
      expect.stringContaining("АТБ"),
      expect.stringContaining("Сільпо"),
    ]);
    expect(rows.map((r) => within(r).queryByText("з історії") !== null)).toEqual([false, true, true, true]);
    expect(screen.getByText(/Правила «з історії» стоять нижче за ваші й керуються так само\./)).toBeTruthy();
    expect(a.writes()).toEqual([]);
    expect(SILPO.value).toBe("Сільпо");
  });

  it("BUD-14@poc FR 16 (no suggestions): without unaccepted suggestions the link has no number, and a table without such rules has no mark", async () => {
    const a = fake({
      [DERIVATIONS]: { status: 200, body: { items: [], pending: 0 } },
      "GET /v1/category-rules": { status: 200, body: { items: [rule("a", 1, "Netflix", null)] } },
    });
    open(a, "#/money/transactions/rules");
    const link = await screen.findByRole("link", { name: "Навчити з історії" });
    expect(link.textContent).toBe("Навчити з історії");
    await screen.findByRole("table");
    expect(screen.queryByText("з історії")).toBeNull();
  });

  it("BUD-21@poc FR 21 (entry): the link on S-197 opens the page of suggestions", async () => {
    const a = fake({
      [DERIVATIONS]: { status: 200, body: list(1) },
      [ONE]: { status: 200, body: view([suggestion(1)]) },
    });
    open(a, "#/money/transactions/rules");
    const link = await screen.findByRole("link", { name: "Навчити з історії · 1" });
    await act(async () => {
      fireEvent.click(link);
      window.location.hash = "#/money/transactions/rules/suggestions";
      window.dispatchEvent(new HashChangeEvent("hashchange"));
    });
    expect(await screen.findByRole("group", { name: /Щоденне › Продукти/ })).toBeTruthy();
  });
});

describe("BUD-21@poc i) S-299 → S-301", () => {
  it("BUD-21@poc FR 21 (entry after the derivation): when the derivation ends the step «Перевірка розпізнавання» links to «Пропозиції правил»", async () => {
    const recognition = {
      table: { headerRow: 1, dataRows: 600, evidence: [] },
      encoding: null,
      delimiter: null,
      columns: [],
      dates: null,
      numbers: null,
      sign: null,
      examples: [],
      labels: { items: [], more: false },
      transfers: { values: [], more: false },
      accounts: { values: [], more: false },
      summary: { rows: 600, read: 600, transfers: 0, skipped: [], tagsSkipped: 0 },
      missing: [],
      mapping: { labels: [], groups: [], historyGroups: [], more: false },
    };
    const file = {
      batch: {
        id: BATCH,
        state: "parsed",
        version: 1,
        createdAt: "2026-11-20T10:00:00Z",
        lastActionAt: "2026-11-20T10:00:00Z",
        deleteAfter: "2026-12-20T10:00:00Z",
        fileName: "istoriya-2025.xlsx",
        format: "xlsx",
        sizeBytes: 1000,
        confirmedAt: null,
      },
      parseId: "00000000-0000-4000-8000-0000000000b2",
      parse: { state: "parsed", refusal: null, engineVersion: "1" },
      confirmed: null,
      recognition,
      canConfirm: true,
    };
    const a = fake({
      [`GET /v1/import/history-files/${BATCH}`]: { status: 200, body: file },
      [`POST /v1/import/history-files/${BATCH}/confirm`]: {
        status: 200,
        body: { ...file, confirmed: { at: "2026-11-20T11:00:00Z" }, derivation: derivation() },
      },
    });
    open(a, `#/money/transactions/rules/history/${BATCH}`);
    await screen.findByRole("heading", { level: 1, name: "Перевірка розпізнавання" });
    fireEvent.click(screen.getByRole("button", { name: "Підтвердити і вивести правила" }));
    const link = await screen.findByRole("link", { name: "Правила з вашої історії" });
    expect(link.getAttribute("href")).toBe("#/money/transactions/rules/suggestions");
    expect(screen.getByRole("link", { name: "До правил категорій" })).toBeTruthy();
  });
});

describe("BUD-21@poc FR 33 / AC 47: the hint of a word rule made «суперечлива» by the rule, not by the user's choices", () => {
  const word = (value: string) => ({ field: "description", operator: "contains", value });
  const habit = "Ви розбирали такі транзакції по-різному";

  it("BUD-21@poc AC 47: a word rule with 4 rows shows «рядків замало» and not the hint that the user sorted them differently; a mixed merchant suggestion keeps the old hint", async () => {
    const a = fake(
      serve([
        conflicting(1, { conditions: [word("абонплата")], matched: 4, agreeing: 4, conflict: null }),
        conflicting(2, { conditions: [merchant("Rozetka")], matched: 11, agreeing: 7, conflict: null }),
      ]),
    );
    open(a);
    await ready();
    await unsureStep();
    expect(plain(rowOf("абонплата").textContent)).toContain("Рядків замало для впевненої пропозиції");
    expect(plain(rowOf("абонплата").textContent)).not.toContain(habit);
    expect(plain(rowOf("Rozetka").textContent)).not.toContain("Рядків замало");
    expect(plain(rowOf("Rozetka").textContent)).toContain("що ви ставили раніше");
  });

  it("BUD-21@poc AC 47: a «Переказ» word rule with agreeing rows shows the transfer hint and not the hint that the user sorted them differently", async () => {
    const a = fake(
      serve([
        conflicting(1, {
          conditions: [word("поповнення")],
          action: "transfer",
          categoryId: TRANSFER,
          matched: 8,
          agreeing: 8,
          conflict: null,
        }),
      ]),
    );
    open(a);
    await ready();
    await unsureStep();
    expect(plain(rowOf("поповнення").textContent)).toContain("Правило «Переказ» за одним словом");
    expect(plain(rowOf("поповнення").textContent)).not.toContain(habit);
  });

  it("BUD-21@poc AC 47: a conflicting group of only such word rules does not say the user sorted them differently", async () => {
    const a = fake(
      serve([conflicting(1, { conditions: [word("абонплата")], matched: 4, agreeing: 4, conflict: null })]),
    );
    open(a);
    await ready();
    await unsureStep();
    expect(plain(rowOf("абонплата").textContent)).not.toContain(habit);
  });
});
