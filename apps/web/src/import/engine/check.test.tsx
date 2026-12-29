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
import { POLLING } from "../useImportStep.ts";
import { FileStatus } from "./ReadRows.tsx";
import { fieldD, readingOf, readOf } from "./test/fixtures.ts";
import type { EngineRow, Reading } from "./readingApi.ts";

vi.setConfig({ testTimeout: 30_000 });

/** ENG-08@engine: «Не сходиться» and the states of a file, on the step «Перевірка». All invented. */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const PARSE = "00000000-0000-4000-8000-0000000000a1";
const PARSE2 = "00000000-0000-4000-8000-0000000000a2";
const F2 = "00000000-0000-4000-8000-0000000000f2";
const FILE = `/v1/import/batches/${BATCH}/files/${F1}`;

interface Model {
  /** The reading of the file; `null` — read the old way, the parse says nothing of an engine. */
  reading: Reading | null;
  /** The reading after an answer; default: nothing left open. */
  after?: Reading;
  reopened?: { table: number; field: string }[];
  lost?: { kind: string; count: number; accounts: [] }[];
  answer?: () => Reply;
  errors?: number;
  /** The sum that does not add up, and the rows the server asks to look at. */
  mismatch?: boolean;
  look?: readonly number[];
  /** The account the file is bound to; default: none. */
  account?: string;
  /** A second file like the first: then each card has its own «Я переглянув рядки». */
  second?: boolean;
}

function api(m: Model, over: Record<string, (c: Call, u: URL) => Reply> = {}) {
  let reading = m.reading;
  const open = () =>
    (reading?.open ?? []).filter((f) => f.blocks).map(({ field, table }) => ({ field, table }));
  const decided: { kind: string; fileId: string; choice?: string }[] = [];
  const ids = m.second ? [F1, F2] : [F1];
  const has = (kind: string) => decided.some((d) => d.kind === kind);
  const sumFlag = () => ({ code: "checksum-mismatch", difference: "250.00", choices: ["update", "keep"] });
  const settled = () => [
    ...(m.mismatch && !has("balance")
      ? [
          {
            code: "flags",
            message: { uk: "Виберіть, що із залишком", en: "Choose" },
            files: [{ fileId: F1, flags: [sumFlag()] }],
          },
        ]
      : []),
    ...(m.look && !has("rows-reviewed")
      ? [
          {
            code: "review-rows",
            message: { uk: "Потрібен перегляд рядків", en: "Rows need review" },
            files: ids.map((fileId) => ({
              fileId,
              rows: m.look!,
              count: m.look!.length,
              reason: "check-failed",
            })),
          },
        ]
      : []),
  ];
  const refusals = () =>
    open().length > 0
      ? [
          {
            code: "engine-fields",
            message: { uk: "Підтвердьте, як читати файл", en: "Confirm how to read the file" },
            files: [{ fileId: F1, fields: open(), flags: [] }],
          },
        ]
      : settled();
  const ok = (body: unknown): Reply => ({ status: 200, body });
  const handlers: Record<string, (c: Call, u: URL) => Reply> = {
    [`GET /v1/import/batches/${BATCH}`]: () =>
      ok({
        id: BATCH,
        state: "needs-review",
        version: 1,
        files: { accepted: ids.length, rejected: 0 },
        fileList: ids.map((id, i) => ({
          id,
          position: i + 1,
          fileName: i ? "second.csv" : "synthetic.csv",
          status: "accepted",
          format: "csv",
        })),
      }),
    [`GET /v1/import/batches/${BATCH}/parse`]: () =>
      ok({
        batch: { id: BATCH, state: "needs-review" },
        progress: { pending: 0, parsed: 1, failed: 0 },
        files: ids.map((fileId) => ({
          fileId,
          state: "parsed",
          accountId: m.account ?? null,
          rowCount: 3,
          checks: {
            currency: "EUR",
            flags: m.mismatch ? [{ code: "checksum-mismatch", difference: "250.00" }] : [],
            ...(m.reading && { engine: { open: open(), review: null, systemAnswered: 0 } }),
          },
        })),
      }),
    [`GET /v1/import/batches/${BATCH}/readiness`]: () =>
      ok({ ready: refusals().length === 0, refusals: refusals(), codes: [], files: [] }),
    [`GET /v1/import/batches/${BATCH}/decisions`]: () =>
      ok({ decisions: decided.map((decision) => ({ decision })), nextCursor: null }),
    [`POST /v1/import/batches/${BATCH}/decisions`]: (c) => {
      // As the server does: a later answer to the same question takes the place of the earlier one.
      for (const d of (c.body as { decisions: typeof decided }).decisions) {
        const at = decided.findIndex((x) => x.kind === d.kind && x.fileId === d.fileId);
        decided.splice(at < 0 ? decided.length : at, 1, d);
      }
      return ok({ decisions: [], nextCursor: null });
    },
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
      return ok({
        state: "needs-review",
        parseId: PARSE,
        reopened: m.reopened ?? [],
        decisionsLost: m.lost ?? [],
      });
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
  if (m.second)
    for (const [key, handler] of Object.entries(handlers))
      if (key.includes(F1)) handlers[key.replace(F1, F2)] ??= handler;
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
const counted = (over: Partial<Reading> = {}) =>
  readingOf([], {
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
/** The addresses the rows were asked at. */
const urls: URL[] = [];
const rowsRoute = (
  page: (u: URL) => Reply | { items: EngineRow[]; nextCursor?: string | null; parseId?: string },
) => ({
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

const apply = () => screen.getByText("Застосувати").closest("a, button") as HTMLElement;
const card = async (name: RegExp) =>
  (await screen.findByRole("heading", { level: 3, name })).closest("section") as HTMLElement;
const posted = (calls: Call[]) =>
  calls
    .filter((c) => c.method === "POST" && c.path.endsWith("/decisions"))
    .flatMap((c) => (c.body as { decisions: unknown[] }).decisions);

/** A file whose sums are out by 250: the rows 2 and 3 stand around the gap. */
const gap = () =>
  counted({
    status: {
      status: "mismatch",
      groups: [
        {
          account: "1",
          currency: "EUR",
          status: "mismatch",
          reason: "check-failed",
          difference: { kind: "balance-chain", value: "250.00" },
          review: [2],
        },
      ],
      outOfMovement: [],
    },
    blocks: [
      {
        id: 1,
        last4: "1234",
        sheets: [],
        currency: "EUR",
        owner: { value: null, basis: "none" },
        records: 4,
        marks: [],
      },
    ],
  });
const operations = rowsRoute(() => ({
  items: [1, 2, 3, 4, 5].map((n) => row(n, { balance: `${n}00.00` })),
}));

describe("ENG-08@engine: «Не сходиться»", () => {
  it("IMP-08@engine AC3: the card of a file out of balance names the status, the account and the currency", async () => {
    const { client, calls } = api({ reading: gap(), mismatch: true }, operations);
    show(client);
    const c = await card(/^Не сходиться на/);
    await within(c).findByRole("button", { name: /^Показати всі операції/ });
    // The difference is the heading's; the status does not say it a second time.
    expect(plain(c.textContent)).toContain("•• 1234 · EUR · Не сходиться");
    expect(plain(c.textContent).match(/250,00/g)).toHaveLength(1);
    expect(plain(c.textContent)).toContain("Відсутню операцію ми самі не додаємо.");
    expect(within(c).queryByRole("button", { name: /Додати/ })).toBeNull();
    expect(within(c).getByRole("link", { name: "Виправити правила" })).toBeTruthy();
    expect(within(c).getByRole("link", { name: /Пропустити файл/ })).toBeTruthy();
    await open(c, /^Показати всі операції: 4$/);
    expect(await within(c).findByText("Purchase 5")).toBeTruthy();
    expect(screen.getAllByRole("heading", { level: 3, name: /сходяться|сходиться|збігаються/ })).toHaveLength(
      1,
    );
    expect(posted(calls)).toEqual([]);
  });

  it("ENG-08@engine FR11: «Виправити правила» stands once for the file, and its name once", async () => {
    show(api({ reading: gap(), mismatch: true }, operations).client);
    const c = await card(/^Не сходиться на/);
    await within(c).findByRole("button", { name: /^Показати всі операції/ });
    expect(screen.getAllByText("Виправити правила")).toHaveLength(1);
    expect(screen.getAllByText("synthetic.csv")).toHaveLength(1);
  });

  it("ENG-08@engine AC18: the balance choice sends the reading's parse; the rows asked to be looked at stay unconfirmed", async () => {
    const { client, calls } = api({ reading: gap(), mismatch: true, look: [3] }, operations);
    show(client);
    const c = await card(/^Не сходиться на/);
    expect(c.querySelector('[aria-checked="true"]')).toBeNull();
    // Both choices stand under their question, each saying what it will do.
    expect(within(c).getByRole("heading", { level: 4, name: "Що робити із залишком?" })).toBeTruthy();
    expect(c.querySelectorAll(".imp-card-variants [role=radio]")).toHaveLength(2);
    expect(c.textContent).toContain("Залишок рахунку стане таким, як у файлі.");
    expect(c.textContent).toContain("Залишок рахунку зміниться лише на суму операцій.");
    await within(c).findByRole("button", { name: /^Показати всі операції/ });
    // Without an answer «Застосувати» says why it is not available.
    expect(apply().getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(apply().getAttribute("aria-describedby")!)?.textContent).toBe(
      "Виберіть, що із залишком",
    );
    await userEvent.click(await within(c).findByRole("radio", { name: /без оновлення/ }));
    await waitFor(() =>
      expect(posted(calls)).toEqual([{ kind: "balance", fileId: F1, choice: "keep", parseId: PARSE }]),
    );
    // The look is still only named by the step, as before: no button makes it.
    expect((await screen.findAllByText("Потрібен перегляд рядків")).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Я переглянув рядки" })).toBeNull();
    expect(apply().getAttribute("aria-disabled")).toBe("true");
  });
});

describe("ENG-08@engine: what a file says about itself", () => {
  const unverified = (reason: string, over: Partial<Reading> = {}) =>
    counted({
      status: {
        status: "unverified",
        groups: [
          { account: null, currency: "EUR", status: "unverified", reason, difference: null, review: [] },
        ],
        outOfMovement: [],
      },
      ...over,
    });
  const opened = async () => {
    return (await screen.findByRole("heading", { name: /^У файлі/ })).closest("section") as HTMLElement;
  };

  it("IMP-05@engine AC3: a table with no balances shows «Не перевірено» with the reason", async () => {
    show(api({ reading: unverified("no-printed-figure") }).client);
    expect(plain((await opened()).textContent)).toContain("EUR · Не перевірено: у файлі немає залишків");
  });

  it("IMP-05@engine AC2: a doubt that changes only the descriptions is marked as chosen by the system; «Застосувати» is available", async () => {
    show(
      api({
        reading: unverified("no-printed-figure", {
          open: [
            {
              field: "encoding",
              table: null,
              block: null,
              blocks: false,
              variants: [],
              example: null,
              unshown: 0,
            },
          ],
        }),
      }).client,
    );
    expect(within(await opened()).getByText("Як читати літери в описах, вибрала система")).toBeTruthy();
    expect(apply().getAttribute("aria-disabled")).not.toBe("true");
  });

  it("ENG-08@engine FR7: an answer that drops earlier choices says which in words", async () => {
    show(
      api({
        reading: readingOf([{ field: "date-order", variants: [fieldD("dmy"), fieldD("mdy")] }]),
        lost: [{ kind: "row", count: 2, accounts: [] }],
      }).client,
    );
    const c = (await screen.findByText("synthetic.csv", { selector: "p bdi" })).closest("section")!;
    await userEvent.click(within(c as HTMLElement).getAllByRole("button", { name: /Netflix/ })[0]!);
    expect(await screen.findByText("Доведеться вибрати заново: 2")).toBeTruthy();
    expect(plain(document.body.textContent)).toContain("Що робити з окремими рядками: 2");
  });

  it("ENG-08@engine: edge case 1 — five unproven fields stand on one screen", async () => {
    const two = (field: string, a: object, b: object) => ({
      field,
      variants: [
        { answers: { tables: { "0": a } }, reads: [readOf(1, "2024-04-03", "12.50")] },
        { answers: { tables: { "0": b } }, reads: [readOf(1, "2024-03-04", "12.51")] },
      ],
    });
    show(
      api({
        reading: readingOf([
          two("date-order", { dateOrder: "dmy" }, { dateOrder: "mdy" }),
          two("year", { year: 2023 }, { year: 2024 }),
          two("number", { number: "." }, { number: "," }),
          two("primary-date", { primaryDate: 0 }, { primaryDate: 1 }),
          two("fee", { feeIncluded: true }, { feeIncluded: false }),
        ]),
      }).client,
    );
    const c = (await screen.findByText("synthetic.csv", { selector: "p bdi" })).closest("section")!;
    expect(within(c as HTMLElement).getAllByRole("group")).toHaveLength(5);
    expect(screen.queryByRole("button", { name: "Далі" })).toBeNull();
  });

  it("ENG-08@engine AC9: an open direction, date order and primary date stand as separate fields on one screen", async () => {
    const two = (field: string, a: object, b: object) => ({
      field,
      variants: [
        { answers: { tables: { "0": a } }, reads: [readOf(1, "2024-04-03", "12.50", "-12.50")] },
        { answers: { tables: { "0": b } }, reads: [readOf(1, "2024-03-04", "12.51", "12.51")] },
      ],
    });
    const sign = (value: string) => ({ direction: [{ field: "table", value }] });
    show(
      api({
        reading: readingOf([
          two("direction", sign("as-marked"), sign("reversed")),
          two("date-order", { dateOrder: "dmy" }, { dateOrder: "mdy" }),
          two("primary-date", { primaryDate: 0 }, { primaryDate: 1 }),
        ]),
      }).client,
    );
    const c = (await screen.findByText("synthetic.csv", { selector: "p bdi" })).closest("section")!;
    expect(within(c as HTMLElement).getAllByRole("group")).toHaveLength(3);
  });

  it("ENG-08@engine: edge case 2 — a doubt about the letters that moves the columns shows the row read each way", async () => {
    const variant = (encoding: string, date: string, magnitude: string) => ({
      answers: { encoding },
      reads: [readOf(1, date, magnitude)],
    });
    show(
      api({
        reading: readingOf([
          {
            field: "encoding",
            table: null,
            variants: [
              variant("windows-1251", "2024-04-03", "12.50"),
              variant("koi8-u", "2024-04-03", "1250"),
            ],
          },
        ]),
      }).client,
    );
    const c = (await screen.findByText("synthetic.csv", { selector: "p bdi" })).closest("section")!;
    const rows = within(c as HTMLElement).getAllByRole("button", { name: /Netflix/ });
    expect(rows.map((r) => plain(r.textContent))).toEqual([
      expect.stringContaining("12,50"),
      expect.stringContaining("1 250"),
    ]);
    expect(plain(c.textContent)).not.toMatch(/1251|koi8/i);
    expect(apply().getAttribute("aria-disabled")).toBe("true");
  });
});

describe("ENG-08@engine: the list of all transactions on «Не сходиться»", () => {
  const byRate = (text = "Purchase 1") => row(1, { rateDate: "2024-04-03", text });
  const field = (c: HTMLElement) =>
    within(c).queryByLabelText(/Списано з рахунку/) as HTMLInputElement | null;
  const retries = () => screen.queryAllByRole("button", { name: "Спробувати ще раз" });
  const answers = (calls: Call[]) => calls.filter((c) => c.path.endsWith("/reading/answers"));
  /** The card of a file out of balance with a sum typed in its list and sent. */
  const typed = async () => {
    const c = await card(/^Не сходиться на/);
    await open(c, /^Показати всі операції: 4$/);
    await within(c).findByRole("button", { name: /^Змінити суму/ });
    await open(c, /^Змінити суму/);
    await userEvent.type(field(c)!, "13,10");
    await open(c, /^Зберегти суму$/);
    return c;
  };

  it("ENG-08@engine FR11: a sum typed on «Не сходиться» and not saved stays through a new reading", async () => {
    let parse = PARSE;
    const { client } = api(
      {
        reading: gap(),
        mismatch: true,
        answer: () => {
          parse = PARSE2;
          return problem(409, "BATCH_STATE_CONFLICT");
        },
      },
      {
        [`GET ${FILE}/reading`]: (): Reply => ({
          status: 200,
          body: { reading: { ...gap(), parseId: parse } },
        }),
        ...rowsRoute(() => ({ parseId: parse, items: [byRate()] })),
      },
    );
    show(client);
    const c = await typed();
    await waitFor(() => expect(plain(c.textContent)).toContain("прочитано заново"));
    await waitFor(() => expect(field(c)?.value).toContain("13,10"));
  });

  it("ENG-08@engine edge case 10: a failed answer of the list offers «Спробувати ще раз» for the reading it was typed for", async () => {
    const { client, calls } = api(
      { reading: gap(), mismatch: true, answer: () => problem(500, "INTERNAL_ERROR") },
      rowsRoute(() => ({ items: [byRate()] })),
    );
    show(client);
    const c = await typed();
    await within(c).findByRole("button", { name: "Спробувати ще раз" });
    await open(c, /^Спробувати ще раз$/);
    await waitFor(() => expect(answers(calls)).toHaveLength(2));
    expect(answers(calls)[1]!.body).toEqual(answers(calls)[0]!.body);
  });

  it("ENG-08@engine edge case 10: a failed balance choice offers no repeat of an earlier answer of the list", async () => {
    let posts = 0;
    const { client } = api(
      { reading: gap(), mismatch: true },
      {
        ...rowsRoute(() => ({ items: [byRate()] })),
        [`POST /v1/import/batches/${BATCH}/decisions`]: () => {
          posts++;
          return problem(500, "INTERNAL_ERROR");
        },
      },
    );
    show(client);
    const c = await typed();
    await waitFor(() => expect(field(c)).toBeNull());
    await userEvent.click(within(c).getAllByRole("radio")[0]!);
    await waitFor(() => expect(posts).toBe(1));
    await waitFor(() => expect(within(c).getByRole("alert")).toBeTruthy());
    expect(retries()).toHaveLength(0);
  });

  it.each([
    ["the card of the rows", /^Показати всі операції/],
    ["«Пропущені рядки»", /^Операції: 4$/],
  ])(
    "ENG-08@engine edge case 10: a failed answer sent from %s is said there and only there",
    async (from, group) => {
      const reading = { ...gap(), answers: { tables: { "0": { dateOrder: "mdy" as const } } } };
      const { client, calls } = api(
        { reading, mismatch: true, answer: () => problem(500, "INTERNAL_ERROR") },
        rowsRoute(() => ({ items: [byRate()] })),
      );
      show(client);
      const check = await card(/^Не сходиться на/);
      const rows = await card(/^У файлі/);
      const c = from === "the card of the rows" ? check : rows;
      if (c === check) await typed();
      else {
        await open(rows, group);
        await open(rows, /^Змінити відповідь: /);
      }
      await within(c).findByRole("button", { name: "Спробувати ще раз" });
      expect(retries()).toHaveLength(1);
      expect(screen.getAllByRole("alert")).toHaveLength(1);
      await userEvent.click(retries()[0]!);
      await waitFor(() => expect(answers(calls)).toHaveLength(2));
      expect(answers(calls)[1]!.body).toEqual(answers(calls)[0]!.body);
    },
  );
});

/** The file's printed figures do not agree with its rows: a check of `kind`, out by `value`. */
const printed = (kind: string, value: string): Reading => {
  const reading = gap();
  return {
    ...reading,
    status: {
      ...reading.status,
      groups: [{ ...reading.status.groups[0]!, difference: { kind, value } }],
    },
  };
};

describe("ENG-07@engine: a printed figure that is no balance", () => {
  it("ENG-07@engine FR14: the card names a count as a number of transactions, never as money", async () => {
    show(api({ reading: printed("count-all", "-2"), mismatch: true }, operations).client);
    const c = await card(/^Не сходиться: у файлі надруковано іншу кількість операцій/);
    const heading = within(c).getByRole("heading", { level: 3 }).textContent;
    expect(plain(heading)).toContain("різниця — 2 операції");
    expect(heading).not.toMatch(/€|[.,]00/);
  });

  it.each([
    ["uk", "3", "різниця — 3 операції"],
    ["en", "1", "out by 1 transaction"],
    ["en", "-4", "out by 4 transactions"],
  ] as const)(
    "ENG-07@engine FR14: the status of the file says a count in %s (%s)",
    (locale, value, words) => {
      render(
        <I18nProvider initialLocale={locale}>
          <FileStatus reading={printed("count-all", value)} />
        </I18nProvider>,
      );
      const said = plain(document.body.textContent);
      expect(said).toContain(words);
      expect(said).not.toContain("€ ");
      expect(said).not.toMatch(/[-−]\d/);
      expect(said).not.toMatch(/\d[.,]00/);
    },
  );
});
