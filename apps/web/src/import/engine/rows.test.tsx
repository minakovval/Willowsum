import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthApiProvider } from "../../auth/api.ts";
import { fakeApi, plain, problem, resetAuthState, type Call, type Reply } from "../../auth/testing.tsx";
import { importPath } from "../../routing/routes.ts";
import { resetNavigationSession } from "../../routing/session.ts";
import { QuestionsStep } from "../QuestionsStep.tsx";
import { FileRows } from "./ReadRows.tsx";
import { POLLING } from "../useImportStep.ts";
import { fieldD, readingOf } from "./test/fixtures.ts";
import type { EngineRow, Reading } from "./readingApi.ts";

vi.setConfig({ testTimeout: 30_000 });

/** ENG-08@engine FR 6, FR 11: «Пропущені рядки» on the step «Перевірка». Synthetic data only; all invented. */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const PARSE = "00000000-0000-4000-8000-0000000000a1";
const FILE = `/v1/import/batches/${BATCH}/files/${F1}`;

interface Model {
  /** The reading of the file; `null` — read the old way, the parse says nothing of an engine. */
  reading: Reading | null;
  /** The reading after an answer; default: nothing left open. */
  after?: Reading;
  reopened?: { table: number; field: string }[];
  answer?: () => Reply;
  errors?: number;
  /** The account the file is bound to; default: none. */
  account?: string;
}

function api(m: Model, over: Record<string, (c: Call, u: URL) => Reply> = {}) {
  let reading = m.reading;
  const open = () =>
    (reading?.open ?? []).filter((f) => f.blocks).map(({ field, table }) => ({ field, table }));
  const refusals = () =>
    open().length > 0
      ? [
          {
            code: "engine-fields",
            message: { uk: "Підтвердьте, як читати файл", en: "Confirm how to read the file" },
            files: [{ fileId: F1, fields: open(), flags: [] }],
          },
        ]
      : [];
  const ok = (body: unknown): Reply => ({ status: 200, body });
  const handlers: Record<string, (c: Call, u: URL) => Reply> = {
    [`GET /v1/import/batches/${BATCH}`]: () =>
      ok({
        id: BATCH,
        state: "needs-review",
        version: 1,
        files: { accepted: 1, rejected: 0 },
        fileList: [{ id: F1, position: 1, fileName: "synthetic.csv", status: "accepted", format: "csv" }],
      }),
    [`GET /v1/import/batches/${BATCH}/parse`]: () =>
      ok({
        batch: { id: BATCH, state: "needs-review" },
        progress: { pending: 0, parsed: 1, failed: 0 },
        files: [
          {
            fileId: F1,
            state: "parsed",
            accountId: m.account ?? null,
            rowCount: 3,
            checks: {
              currency: "EUR",
              flags: [],
              ...(m.reading && { engine: { open: open(), review: null, systemAnswered: 0 } }),
            },
          },
        ],
      }),
    [`GET /v1/import/batches/${BATCH}/readiness`]: () =>
      ok({ ready: refusals().length === 0, refusals: refusals(), codes: [], files: [] }),
    [`GET /v1/import/batches/${BATCH}/decisions`]: () => ok({ decisions: [], nextCursor: null }),
    [`GET ${FILE}/review`]: () =>
      ok({
        counts: {
          rows: 3,
          states: {
            ok: open().length ? 0 : 3,
            "needs-review": 0,
            "needs-clarification": 0,
            error: m.errors ?? 0,
            excluded: 0,
          },
          changed: 0,
          signUnconfirmed: 0,
        },
        signGroup: { rows: 0, action: null },
        analysis: { columns: [], dates: null, numbers: null, sign: null },
      }),
    [`GET ${FILE}/review/rows`]: () => ok({ items: [], nextCursor: null }),
    [`GET ${FILE}/duplicates`]: () => ok({ items: [], nextCursor: null }),
    [`GET ${FILE}/rows`]: () => ok({ items: [], nextCursor: null }),
    [`GET ${FILE}/comparison`]: () =>
      ok({
        reimport: false,
        rows: [],
        missing: [],
        counts: { all: 0, changed: 0, new: 0, missing: 0, unchanged: 0 },
      }),
    [`GET /v1/import/batches/${BATCH}/error-rows`]: () => ok({ rowCount: 0, files: [], accounts: [] }),
    [`GET ${FILE}/reading`]: () => ok({ reading }),
    [`POST ${FILE}/reading/answers`]: () => {
      const reply = m.answer?.();
      if (reply) return reply;
      reading = m.after ?? { ...reading!, open: [] };
      return ok({ state: "needs-review", parseId: PARSE, reopened: m.reopened ?? [] });
    },
    [`GET ${FILE}/review/original`]: () =>
      ok({
        page: 1,
        pages: 1,
        lines: 4,
        headerRow: 1,
        columns: 3,
        width: 3,
        rows: [
          { row: 1, cells: ["Date", "Description", "Amount"] },
          { row: 2, cells: ["03.04.2024", "Netflix", "12.50"] },
          { row: 3, cells: ["04.04.2024", "Market", "1.234"] },
        ],
      }),
    ...over,
  };
  return fakeApi(handlers);
}

const show = (client: ReturnType<typeof api>["client"]) => {
  window.location.hash = `#${importPath(BATCH, "review")}`;
  return render(
    <I18nProvider initialLocale="uk">
      <AuthApiProvider value={client}>
        <main>
          <QuestionsStep batchId={BATCH} />
        </main>
      </AuthApiProvider>
    </I18nProvider>,
  );
};
const answers = (calls: Call[]) =>
  calls.filter((c) => c.method === "POST" && c.path.endsWith("/reading/answers")).map((c) => c.body);
const asked = (calls: Call[]) => calls.filter((c) => c.path.endsWith("/reading/rows"));
const section = async () =>
  (await screen.findByRole("heading", { name: /^У файлі/ })).closest("section") as HTMLElement;

const row = (record: number, over: Partial<EngineRow> = {}): EngineRow => ({
  record,
  row: record + 1,
  class: "operation",
  reason: null,
  marks: [],
  text: `Purchase ${record}`,
  date: "2024-04-03",
  amount: "-12.50",
  fee: null,
  balance: null,
  currency: "EUR",
  original: null,
  pending: false,
  rateDate: null,
  ...over,
});
const skipped = (record: number, kind: string, reason: string, over: Partial<EngineRow> = {}) =>
  row(record, { class: kind, reason, date: null, amount: null, currency: null, ...over });
const counted = (over: Partial<Reading> = {}) =>
  readingOf([], {
    status: { status: "not-verified", groups: [], outOfMovement: [] },
    counts: {
      operations: 4,
      skipped: [
        { class: "total", count: 2 },
        { class: "balance", count: 1 },
      ],
      unplaced: 0,
    },
    ...over,
  });
/** The rows route: a page by view, class and cursor. */
/** The addresses the rows were asked at. */
const urls: URL[] = [];
const rowsRoute = (page: (u: URL) => Reply | { items: EngineRow[]; nextCursor?: string | null }) => ({
  [`GET ${FILE}/reading/rows`]: (_c: Call, u: URL): Reply => {
    urls.push(u);
    const p = page(u);
    return typeof p === "string" || "status" in p
      ? p
      : { status: 200, body: { parseId: PARSE, nextCursor: null, ...p } };
  },
});
const open = async (of: HTMLElement, name: RegExp) =>
  userEvent.click(within(of).getByRole("button", { name }));

beforeEach(() => {
  urls.length = 0;
  resetAuthState();
  resetNavigationSession();
  installMatchMedia({ width: 1280 });
  POLLING.ms = 1;
});
afterEach(cleanup);

describe("ENG-08@engine: «Пропущені рядки»", () => {
  it("ENG-08@engine AC13 FR11: totals and balances stand apart with their count, and their rows open on a tap", async () => {
    const { client, calls } = api(
      { reading: counted() },
      rowsRoute((u) => ({
        items:
          u.searchParams.get("class") === "total"
            ? [skipped(5, "total", "known-total", { text: "Total for April" })]
            : [],
      })),
    );
    show(client);
    const s = await section();
    expect(plain(within(s).getByRole("heading", { level: 3 }).textContent)).toBe("У файлі 7 рядків");
    expect(plain(s.textContent)).toContain("Стануть транзакціями: 4");
    expect(plain(s.textContent)).toContain("Пропущено: 3");
    expect(within(s).getByRole("button", { name: /^Залишки: 1$/ })).toBeTruthy();
    expect(asked(calls)).toEqual([]);
    await open(s, /^Підсумки: 2$/);
    expect(await within(s).findByText("Total for April")).toBeTruthy();
    // The group says it is a total already: no sentence under the row repeats it.
    expect(plain(s.textContent)).not.toContain("це підсумок");
    expect(Object.fromEntries(urls[0]!.searchParams)).toMatchObject({ view: "skipped", class: "total" });
    expect(within(s).queryByRole("button", { name: /Це транзакція|Ввести суму/ })).toBeNull();
  });

  it("ENG-08@engine FR11: a row in no reading is counted once and said in words", async () => {
    show(
      api({
        reading: counted({
          counts: { operations: 4, skipped: [{ class: "unplaced", count: 1 }], unplaced: 1 },
        }),
      }).client,
    );
    const s = await section();
    expect(plain(within(s).getByRole("heading", { level: 3 }).textContent)).toBe("У файлі 5 рядків");
    expect(within(s).getByRole("button", { name: /^Не знайшли для них місця: 1$/ })).toBeTruthy();
  });

  it("ENG-08@engine FR11: the next page, an empty group, an error with «Спробувати ще раз»", async () => {
    let failed = false;
    show(
      api(
        { reading: counted() },
        rowsRoute((u) => {
          if (u.searchParams.get("class") === "balance") {
            if (failed) return { items: [] };
            failed = true;
            return problem(500, "INTERNAL_ERROR");
          }
          return u.searchParams.get("cursor")
            ? { items: [skipped(6, "total", "known-total", { text: "Total two" })] }
            : { items: [skipped(5, "total", "known-total", { text: "Total one" })], nextCursor: "c1" };
        }),
      ).client,
    );
    const s = await section();
    await open(s, /^Підсумки: 2$/);
    await within(s).findByText("Total one");
    await open(s, /Показати ще/);
    expect(await within(s).findByText("Total two")).toBeTruthy();
    expect(within(s).getByText("Total one")).toBeTruthy();
    await open(s, /^Залишки: 1$/);
    await open(s, /Спробувати ще раз/);
    expect(await within(s).findByText("Тут немає рядків.")).toBeTruthy();
  });

  it("ENG-08@engine FR11: a reading that changed meanwhile (409) starts the list again, quietly", async () => {
    let changed = false;
    show(
      api(
        { reading: counted() },
        rowsRoute((u) => {
          if (!u.searchParams.get("cursor"))
            return {
              items: [skipped(5, "total", "known-total", { text: changed ? "New one" : "Old one" })],
              nextCursor: "c1",
            };
          changed = true;
          return problem(409, "BATCH_STATE_CONFLICT");
        }),
      ).client,
    );
    const s = await section();
    await open(s, /^Підсумки: 2$/);
    await within(s).findByText("Old one");
    await open(s, /Показати ще/);
    expect(await screen.findByText("New one")).toBeTruthy();
    expect(screen.queryByText("Old one")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("ENG-08@engine FR11: a row without words is shown by the cells of the file", async () => {
    show(
      api(
        { reading: counted() },
        rowsRoute(() => ({ items: [skipped(1, "total", "known-total", { row: 2, text: null })] })),
      ).client,
    );
    const s = await section();
    await open(s, /^Підсумки: 2$/);
    expect(await within(s).findByText("Netflix", { exact: false })).toBeTruthy();
  });

  it("ENG-08@engine FR11: «Ввести суму» only for a row the review takes typed figures for", async () => {
    show(
      api(
        {
          reading: counted({
            counts: { operations: 4, skipped: [{ class: "unrecognised", count: 2 }], unplaced: 0 },
          }),
          errors: 1,
        },
        {
          ...rowsRoute(() => ({
            items: [
              skipped(1, "unrecognised", "amount-unreadable", { row: 2 }),
              skipped(2, "unrecognised", "state-not-passing", { row: 3 }),
            ],
          })),
          [`GET ${FILE}/review/rows`]: (_c: Call, u: URL): Reply => ({
            status: 200,
            body: {
              items:
                u.searchParams.get("filter") === "error"
                  ? [{ row: 2, state: "error", flags: ["amount-unreadable"], account: null, fields: [] }]
                  : [],
              nextCursor: null,
            },
          }),
        },
      ).client,
    );
    const s = await section();
    await open(s, /^Не прочитані рядки: 2$/);
    await within(s).findByText("Purchase 1");
    expect(plain(s.textContent)).toContain("не відбулася");
    expect(within(s).getAllByRole("button", { name: /Ввести суму/ })).toHaveLength(1);
    expect(within(s).getByRole("button", { name: "Ввести суму, рядок 2" })).toBeTruthy();
    expect(within(s).queryByRole("button", { name: /Це транзакція/ })).toBeNull();
  });

  it("ENG-08@engine FR11: an operation with a mark says in words why it is to be looked at", async () => {
    const marks = ["no-code-in-row", "currency-open", "rate-mismatch", "a-mark-to-come"];
    show(
      api(
        { reading: counted() },
        rowsRoute(() => ({ items: [row(1, { marks })] })),
      ).client,
    );
    const s = await section();
    await open(s, /^Транзакції: 4$/);
    const why = await within(s).findByText(/у рядку не видно валюти/);
    expect(why.textContent).toBe("у рядку не видно валюти; суми в різних валютах не сходяться за курсом");
  });

  it.each([
    [["outside-period"], "дата поза періодом виписки"],
    [["before-1970"], "дата раніша за 1970 рік"],
    [["after-upload"], "дата пізніша за день завантаження файлу"],
    [["after-upload", "not-yet-posted"], "дата пізніша за день завантаження файлу"],
    [["month-doubtful"], "назва місяця різними мовами означає різні місяці"],
    [["year-place-doubtful"], "не ясно, де в даті рік, а де день"],
    [["year-doubtful"], "виписка може захоплювати два роки, перевірте рік"],
    [["calendar-inferred"], "рік переведено з буддійського календаря"],
    [["conflicting-orders"], "дати у файлі записані в різному порядку"],
  ])("ENG-08@engine FR11: the date marked %s says what is doubtful about it", async (marks, said) => {
    show(
      api(
        { reading: counted() },
        rowsRoute(() => ({ items: [row(1, { marks })] })),
      ).client,
    );
    const s = await section();
    await open(s, /^Транзакції: 4$/);
    await within(s).findByText("Purchase 1");
    expect(plain(s.querySelector("li .imp-note")!.textContent)).toBe(said);
  });

  it("ENG-08@engine AC14 FR7: the operations show the new dates, and the answer can be changed from the same view", async () => {
    const { client, calls } = api(
      {
        reading: counted({ answers: { tables: { "0": { dateOrder: "mdy" } } } }),
        after: readingOf([{ field: "date-order", variants: [fieldD("dmy"), fieldD("mdy")] }]),
      },
      rowsRoute(() => ({ items: [row(1, { date: "2024-03-04" })] })),
    );
    show(client);
    const s = await section();
    await open(s, /^Транзакції: 4$/);
    await within(s).findByText("Purchase 1");
    expect(plain(s.textContent)).toContain("4 бер");
    expect(urls[0]!.searchParams.get("view")).toBe("operations");
    await open(s, /^Змінити відповідь: /);
    await waitFor(() =>
      expect(answers(calls)).toEqual([{ parseId: PARSE, clear: [{ table: 0, field: "dateOrder" }] }]),
    );
  });

  it("ENG-08@engine FR11: a sum counted at a rate says so, and the typed sum goes with its sign", async () => {
    const { client, calls } = api(
      { reading: counted() },
      rowsRoute(() => ({ items: [row(1, { rateDate: "2024-05-03" })] })),
    );
    show(client);
    const s = await section();
    await open(s, /^Транзакції: 4$/);
    expect(plain((await within(s).findByText(/за курсом на/)).textContent)).toMatch(/≈ за курсом на 3 трав/);
    await open(s, /^Змінити суму/);
    await userEvent.type(within(s).getByLabelText(/Списано з рахунку/), "13,10");
    await open(s, /^Зберегти суму$/);
    await waitFor(() =>
      expect(answers(calls)).toEqual([
        { parseId: PARSE, set: { tables: { "0": { debited: [{ record: 1, value: "-13.10" }] } } } },
      ]),
    );
  });

  it("ENG-08@engine FR7: the note of dropped sums leaves once sums are typed again", async () => {
    let first = true;
    const { client, calls } = api(
      {
        reading: counted(),
        answer: () => {
          const reopened = first ? [{ table: 0, field: "debited" }] : [];
          first = false;
          return { status: 200, body: { state: "needs-review", parseId: PARSE, reopened } };
        },
      },
      rowsRoute(() => ({ items: [row(1, { rateDate: "2024-05-03" })] })),
    );
    show(client);
    for (const [times, sum] of [
      [1, "13,10"],
      [2, "14,20"],
    ] as const) {
      const s = await section();
      if (!within(s).queryByRole("button", { name: /^Змінити суму/ })) await open(s, /^Транзакції: 4$/);
      if (!within(s).queryByLabelText(/Списано з рахунку/)) await open(s, /^Змінити суму/);
      await userEvent.clear(within(s).getByLabelText(/Списано з рахунку/));
      await userEvent.type(within(s).getByLabelText(/Списано з рахунку/), sum);
      await open(s, /^Зберегти суму$/);
      await waitFor(() => expect(answers(calls)).toHaveLength(times));
      if (times === 1) await screen.findByText("Вписані суми більше не діють");
    }
    await waitFor(() => expect(screen.queryByText("Вписані суми більше не діють")).toBeNull());
  });

  it("ENG-08@engine FR11: a sum the server masked is shown as it came, and the list stands", async () => {
    show(
      api(
        { reading: counted() },
        rowsRoute(() => ({ items: [row(1, { amount: "…9010" }), row(2)] })),
      ).client,
    );
    const s = await section();
    await open(s, /^Транзакції: 4$/);
    expect(await within(s).findByText("…9010")).toBeTruthy();
    expect(within(s).getByText("Purchase 2")).toBeTruthy();
  });

  it("ENG-08@engine FR 2, FR 10: of a file with no currency a read row says its sum, a row with none says none", async () => {
    const status: Reading["status"] = {
      status: "mismatch",
      groups: [
        {
          account: "1",
          currency: null,
          status: "mismatch",
          reason: "check-failed",
          difference: { kind: "balance-chain", value: "250.00" },
          review: [],
        },
      ],
      outOfMovement: [],
    };
    show(
      api(
        { reading: counted({ status }) },
        rowsRoute(() => ({
          items: [
            row(1, { amount: "-11", currency: null }),
            row(2, { text: "Broken", amount: null, currency: null }),
          ],
        })),
      ).client,
    );
    const s = await section();
    expect(plain(s.textContent)).toContain("Не сходиться на 250");
    await open(s, /^Транзакції: 4$/);
    const sum = (await within(s).findByText("Purchase 1")).closest("p")!;
    expect(plain(sum.querySelector("b")!.textContent)).toMatch(/^[-−]11$/);
    expect(within(s).getByText("Broken").closest("p")!.querySelector("b")).toBeNull();
    expect(within(s).queryByRole("button", { name: /Змінити суму/ })).toBeNull();
  });

  it("ENG-08@engine edge case 11: words written from right to left are kept apart from the amount", async () => {
    show(
      api(
        { reading: counted() },
        rowsRoute(() => ({ items: [row(1, { text: "קניות בסופר" })] })),
      ).client,
    );
    const s = await section();
    await open(s, /^Транзакції: 4$/);
    expect((await within(s).findByText("קניות בסופר")).tagName).toBe("BDI");
    expect(plain(s.textContent)).toMatch(/[-−]12,50/);
  });

  it("ENG-08@engine FR11: the sheets read and the sheets left out with the reason", async () => {
    show(
      api({
        reading: counted({
          blocks: [
            {
              id: 1,
              last4: null,
              sheets: ["April"],
              currency: null,
              owner: { value: null, basis: "none" },
              records: 4,
              marks: [],
            },
          ],
          skippedSheets: [{ name: "Notes", reason: "no-operations" }],
        }),
      }).client,
    );
    const s = await section();
    expect(plain(s.textContent)).toContain("April — прочитано");
    expect(plain(s.textContent)).toContain("Notes — пропущено: немає транзакцій");
  });

  it.each([
    ["nothing", []],
    [
      "only its heading and an empty line",
      [
        { class: "header", count: 1 },
        { class: "empty", count: 1 },
      ],
    ],
  ])(
    "ENG-08@engine AC11: of a verified file with %s skipped the card of rows waits for a tap",
    async (_, none) => {
      const counts = { operations: 2, skipped: none, unplaced: 0 };
      const { client, calls } = api({ reading: readingOf([], { counts }) });
      show(client);
      const toggle = await screen.findByRole("button", { name: /^Пропущені рядки/ });
      expect(screen.queryByRole("heading", { name: /^У файлі/ })).toBeNull();
      await waitFor(() => expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Питань немає"));
      await userEvent.click(toggle);
      expect(await screen.findByRole("heading", { name: /^У файлі/ })).toBeTruthy();
      expect(asked(calls)).toEqual([]);
    },
  );

  it("ENG-08@engine FR11: a file not verified or with unread rows is not called read without a doubt", async () => {
    show(
      api({
        reading: counted({
          counts: { operations: 4, skipped: [{ class: "unrecognised", count: 2 }], unplaced: 0 },
        }),
      }).client,
    );
    // The skipped rows are in sight with no tap.
    await section();
    const page = () => plain(document.body.textContent);
    await waitFor(() => expect(page()).toContain("Не взяли в транзакції рядків: 2."));
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Перевірте перед застосуванням");
    expect(page()).toContain("Прочитане не перевірено");
    expect(page()).not.toContain("без сумнівів");
    expect(page()).not.toContain("Питань немає");
  });

  it("ENG-08@engine FR11: under a row stands why, not the name of its group", async () => {
    show(
      api(
        { reading: counted() },
        rowsRoute(() => ({
          items: [
            skipped(5, "total", "sum-of-records", { text: "Sum" }),
            skipped(6, "total", "known-total", { text: "Total" }),
          ],
        })),
      ).client,
    );
    const s = await section();
    await open(s, /^Підсумки: 2$/);
    await within(s).findByText("Sum");
    expect(plain(s.textContent)).toContain("дорівнює сумі інших рядків");
    expect(plain(s.textContent)).not.toContain("це підсумок");
    expect(plain(s.textContent)).not.toContain("не стала транзакцією");
  });

  it("ENG-08@engine FR16: with the new engine off, or while the card waits, nothing is added to the step", async () => {
    for (const reading of [
      null,
      readingOf([{ field: "date-order", variants: [fieldD("dmy"), fieldD("mdy")] }]),
    ]) {
      const { client, calls } = api({ reading });
      show(client);
      await waitFor(() => expect(screen.getByRole("heading", { level: 2 })).toBeTruthy());
      expect(screen.queryByRole("heading", { name: /^У файлі/ })).toBeNull();
      expect(screen.queryByRole("button", { name: /^Пропущені рядки/ })).toBeNull();
      expect(asked(calls)).toEqual([]);
      if (!reading) expect(calls.filter((c) => c.path.endsWith("/reading"))).toEqual([]);
      cleanup();
    }
  });

  it("ENG-08@engine FR11: a typed sum or «Змінити відповідь» that was not saved says so, and the sum stays", async () => {
    let reply = problem(500, "INTERNAL_ERROR");
    const { client, calls } = api(
      { reading: counted({ answers: { tables: { "0": { dateOrder: "mdy" } } } }), answer: () => reply },
      rowsRoute(() => ({ items: [row(1, { rateDate: "2024-05-03" })] })),
    );
    show(client);
    const s = await section();
    await open(s, /^Транзакції: 4$/);
    await open(s, /^Змінити суму/);
    await userEvent.type(within(s).getByLabelText(/Списано з рахунку/), "13,10");
    await open(s, /^Зберегти суму$/);
    await within(s).findByText(/Відповідь не збережено|Не вдалося/);
    expect((within(s).getByLabelText(/Списано з рахунку/) as HTMLInputElement).value).toContain("13,10");
    await open(s, /^Змінити відповідь: /);
    await waitFor(() => expect(answers(calls)).toHaveLength(2));
    expect(await within(s).findByText(/Відповідь не збережено|Не вдалося/)).toBeTruthy();
    reply = problem(409, "BATCH_STATE_CONFLICT");
    await open(s, /^Зберегти суму$/);
    expect(await within(s).findByText(/перечитано/)).toBeTruthy();
    expect(within(s).getByLabelText(/Списано з рахунку/)).toBeTruthy();
    await open(s, /^Змінити відповідь: /);
    await waitFor(() => expect(answers(calls)).toHaveLength(4));
    expect(await within(s).findByText(/перечитано/)).toBeTruthy();
  });

  it("ENG-08@engine FR11: a sum typed over a masked one keeps its minus", async () => {
    const { client, calls } = api(
      { reading: counted() },
      rowsRoute(() => ({ items: [row(1, { amount: "-…9010.00", rateDate: "2024-05-03" })] })),
    );
    show(client);
    const s = await section();
    await open(s, /^Транзакції: 4$/);
    await open(s, /^Змінити суму/);
    await userEvent.type(within(s).getByLabelText(/Списано з рахунку/), "13,10");
    await open(s, /^Зберегти суму$/);
    await waitFor(() =>
      expect(answers(calls)).toEqual([
        { parseId: PARSE, set: { tables: { "0": { debited: [{ record: 1, value: "-13.10" }] } } } },
      ]),
    );
  });

  it("ENG-08@engine FR11: rows without words of one page of the file ask for that page once", async () => {
    const { client, calls } = api(
      { reading: counted() },
      rowsRoute(() => ({
        items: [1, 2].map((n) => skipped(n, "total", "known-total", { row: n + 1, text: null })),
      })),
    );
    show(client);
    const s = await section();
    await open(s, /^Підсумки: 2$/);
    await within(s).findByText("Netflix", { exact: false });
    expect(await within(s).findByText("Market", { exact: false })).toBeTruthy();
    expect(calls.filter((c) => c.path.endsWith("/review/original"))).toHaveLength(1);
  });

  it("ENG-08@engine FR11: a row typed by hand stays in its group, and the facts say so", async () => {
    const typed = [{ row: 2, fields: [] }];
    show(
      api(
        { reading: counted() },
        {
          [`GET /v1/import/batches/${BATCH}/error-rows`]: (): Reply => ({
            status: 200,
            body: { rowCount: 0, files: [{ fileId: F1, rows: [], leftOut: [], typed }], accounts: [] },
          }),
        },
      ).client,
    );
    const s = await section();
    await waitFor(() => expect(plain(s.textContent)).toContain("Із пропущених вписано вручну: 1"));
    expect(plain(s.textContent)).toContain("Пропущено: 3");
    expect(plain(within(s).getByRole("heading", { level: 3 }).textContent)).toBe("У файлі 7 рядків");
  });

  const PARSE_2 = "00000000-0000-4000-8000-0000000000a2";
  const tableAt = (firstRecord: number) => ({ firstRecord, columns: [], rows: 1 });
  const byRate = (record: number) => row(record, { rateDate: "2024-05-03" });

  it("ENG-08@engine FR6: a typed sum goes to the table its row is of", async () => {
    const { client, calls } = api(
      { reading: counted({ tables: [tableAt(0), tableAt(10)] }) },
      rowsRoute(() => ({ items: [byRate(12)] })),
    );
    show(client);
    const s = await section();
    await open(s, /^Транзакції: 4$/);
    await open(s, /^Змінити суму/);
    await userEvent.type(within(s).getByLabelText(/Списано з рахунку/), "13,10");
    await open(s, /^Зберегти суму$/);
    await waitFor(() =>
      expect(answers(calls)).toEqual([
        { parseId: PARSE, set: { tables: { "10": { debited: [{ record: 12, value: "-13.10" }] } } } },
      ]),
    );
  });

  it("ENG-08@engine FR11: after an answer the open list is of the new reading; zero is no sum to save", async () => {
    let asks = 0;
    const { client, calls } = api(
      { reading: counted(), after: counted({ parseId: PARSE_2 }) },
      rowsRoute(() => ({ items: [{ ...byRate(1), text: asks++ ? "Second reading" : "First reading" }] })),
    );
    show(client);
    const s = await section();
    await open(s, /^Транзакції: 4$/);
    await open(s, /^Змінити суму/);
    const field = within(s).getByLabelText(/Списано з рахунку/);
    await userEvent.type(field, "0,00");
    await open(s, /^Зберегти суму$/);
    expect(answers(calls)).toEqual([]);
    await userEvent.clear(field);
    await userEvent.type(field, "13,10");
    await open(s, /^Зберегти суму$/);
    expect(await screen.findByText("Second reading")).toBeTruthy();
    expect(screen.queryByText("First reading")).toBeNull();
  });

  it("ENG-08@engine FR11: saving one sum keeps the sum typed for another row", async () => {
    const { client, calls } = api(
      { reading: counted(), after: counted({ parseId: PARSE_2 }) },
      rowsRoute(() => ({ items: [byRate(1), byRate(2)] })),
    );
    show(client);
    const s = await section();
    await open(s, /^Транзакції: 4$/);
    await userEvent.click(within(s).getAllByRole("button", { name: /^Змінити суму/ })[0]!);
    await userEvent.type(within(s).getAllByLabelText(/Списано з рахунку/)[0]!, "13,10");
    await userEvent.click(within(s).getAllByRole("button", { name: /^Змінити суму/ })[0]!);
    await userEvent.type(within(s).getAllByLabelText(/Списано з рахунку/)[1]!, "14,20");
    await userEvent.click(within(s).getAllByRole("button", { name: /^Зберегти суму$/ })[0]!);
    await waitFor(() => expect(answers(calls)).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 500));
    expect([...document.querySelectorAll("input")].map((x) => x.value).join()).toContain("14,20");
  });

  it("ENG-08@engine FR11: «Змінити суму» names its row", async () => {
    show(
      api(
        { reading: counted() },
        rowsRoute(() => ({ items: [byRate(1)] })),
      ).client,
    );
    const s = await section();
    await open(s, /^Транзакції: 4$/);
    await within(s).findByText("Purchase 1");
    expect(within(s).getByRole("button", { name: /^Змінити суму, рядок 2/ })).toBeTruthy();
  });

  it("ENG-08@engine edge case 10: a failed «Змінити відповідь» offers «Спробувати ще раз», which sends it again", async () => {
    const { client, calls } = api(
      {
        reading: counted({ answers: { tables: { "0": { dateOrder: "mdy" } } } }),
        answer: () => problem(500, "INTERNAL_ERROR"),
      },
      rowsRoute(() => ({ items: [row(1)] })),
    );
    show(client);
    const s = await section();
    await open(s, /^Транзакції: 4$/);
    await within(s).findByText("Purchase 1");
    await open(s, /^Змінити відповідь: /);
    await userEvent.click(await within(s).findByRole("button", { name: "Спробувати ще раз" }));
    await waitFor(() => expect(answers(calls)).toHaveLength(2));
    expect(answers(calls)[1]).toEqual(answers(calls)[0]);
  });

  it("ENG-08@engine edge case 10: a sum saved by «Спробувати ще раз» leaves no open field; one typed over is not sent", async () => {
    let fail = true;
    const { client, calls } = api(
      {
        reading: counted(),
        after: counted({ parseId: PARSE_2 }),
        answer: () => (fail ? problem(500, "INTERNAL_ERROR") : (undefined as unknown as Reply)),
      },
      rowsRoute(() => ({ items: [byRate(1)] })),
    );
    show(client);
    const s = await section();
    await open(s, /^Транзакції: 4$/);
    await open(s, /^Змінити суму/);
    const field = () => within(s).getByLabelText(/Списано з рахунку/);
    await userEvent.type(field(), "13,10");
    await open(s, /^Зберегти суму$/);
    await within(s).findByRole("button", { name: "Спробувати ще раз" });
    await userEvent.clear(field());
    await userEvent.type(field(), "14,20");
    expect(within(s).queryByRole("button", { name: "Спробувати ще раз" })).toBeNull();
    await open(s, /^Зберегти суму$/);
    await within(s).findByRole("button", { name: "Спробувати ще раз" });
    fail = false;
    await open(s, /^Спробувати ще раз$/);
    await waitFor(() => expect(within(s).queryByLabelText(/Списано з рахунку/)).toBeNull());
    expect(answers(calls)).toHaveLength(3);
    expect(answers(calls)[2]).toEqual(answers(calls)[1]);
  });

  it.each([
    ["the same row", "Purchase 1", "13,10"],
    ["another row", "Another purchase", null],
  ])(
    "ENG-08@engine FR11: after a 409 with a new reading the typed sum stays only with %s",
    async (_, text, kept) => {
      let parse = PARSE;
      const { client } = api(
        {
          reading: counted(),
          answer: () => {
            parse = PARSE_2;
            return problem(409, "BATCH_STATE_CONFLICT");
          },
        },
        {
          [`GET ${FILE}/reading`]: (): Reply => ({
            status: 200,
            body: { reading: counted({ parseId: parse }) },
          }),
          ...rowsRoute(() => ({ items: [{ ...byRate(1), text: parse === PARSE ? "Purchase 1" : text }] })),
        },
      );
      show(client);
      const s = await section();
      await open(s, /^Транзакції: 4$/);
      await open(s, /^Змінити суму/);
      await userEvent.type(within(s).getByLabelText(/Списано з рахунку/), "13,10");
      await open(s, /^Зберегти суму$/);
      await within(s).findByText(/перечитано/);
      if (parse === PARSE_2 && text !== "Purchase 1") await within(s).findByText(text);
      if (kept)
        await waitFor(() =>
          expect((within(s).getByLabelText(/Списано з рахунку/) as HTMLInputElement).value).toContain(kept),
        );
      else {
        expect(within(s).queryByLabelText(/Списано з рахунку/)).toBeNull();
        expect(within(s).getByRole("button", { name: /^Змінити суму/ })).toBeTruthy();
      }
    },
  );

  it("ENG-08@engine FR11: a file with no named sheets has no list of sheets; a sheet name is kept apart", async () => {
    const block = { id: 1, last4: null, currency: null, owner: { value: null, basis: "none" as const } };
    const sheet = (name: string) =>
      counted({ blocks: [{ ...block, sheets: [name], records: 4, marks: [] }] });
    show(api({ reading: sheet("") }).client);
    expect(within(await section()).queryByRole("heading", { name: "Аркуші файлу" })).toBeNull();
    cleanup();
    show(
      api({
        reading: counted({
          blocks: [{ ...block, sheets: ["אפריל"], records: 4, marks: [] }],
          skippedSheets: [{ name: "הערות", reason: "no-operations" }],
        }),
      }).client,
    );
    const s = await section();
    expect(within(s).getByText("אפריל").tagName).toBe("BDI");
    expect(within(s).getByText("הערות").tagName).toBe("BDI");
  });

  it("ENG-08@engine edge case 11: every cell of a row without words is kept apart", async () => {
    show(
      api(
        { reading: counted() },
        rowsRoute(() => ({ items: [skipped(1, "total", "known-total", { row: 2, text: null })] })),
      ).client,
    );
    const s = await section();
    await open(s, /^Підсумки: 2$/);
    expect((await within(s).findByText("Netflix")).tagName).toBe("BDI");
    expect(within(s).getByText("12.50").tagName).toBe("BDI");
  });

  it("ENG-08@engine edge case 10: «Спробувати ще раз» after the file was read anew still answers the reading it was typed for", async () => {
    let parse = PARSE;
    const { client } = api(
      { reading: counted() },
      {
        [`GET ${FILE}/reading`]: (): Reply => ({
          status: 200,
          body: { reading: counted({ parseId: parse }) },
        }),
        ...rowsRoute(() => ({
          items: [{ ...byRate(1), text: parse === PARSE ? "Purchase 1" : "Another purchase" }],
        })),
      },
    );
    const onAnswer = vi.fn(async () => false);
    const onReading = vi.fn();
    const failure = { code: null, supportId: undefined, network: true };
    const step = (round: number) => (
      <I18nProvider initialLocale="uk">
        <AuthApiProvider value={client}>
          <FileRows
            batchId={BATCH}
            fileId={F1}
            file="synthetic.csv"
            typable={new Set()}
            typed={0}
            posting={false}
            answered={false}
            named={false}
            statusSaid={false}
            round={round}
            failed={{ conflict: false, failure }}
            onType={() => undefined}
            onReading={onReading}
            onAnswer={onAnswer}
          />
        </AuthApiProvider>
      </I18nProvider>
    );
    const { rerender } = render(step(0));
    const s = await section();
    await open(s, /^Транзакції: 4$/);
    await open(s, /^Змінити суму/);
    await userEvent.type(within(s).getByLabelText(/Списано з рахунку/), "13,10");
    await open(s, /^Зберегти суму$/);
    parse = PARSE_2;
    rerender(step(1));
    await within(s).findByText("Another purchase");
    await open(s, /^Спробувати ще раз$/);
    // The server refuses an answer to a reading that is gone (409): it never lands on a row of the new one.
    expect(onAnswer.mock.calls.map((c: unknown[]) => c[0])).toEqual([PARSE, PARSE]);
  });
});
