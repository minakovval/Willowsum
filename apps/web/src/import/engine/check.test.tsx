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

/** ENG-08@engine: «Не сходиться», «Перегляньте рядки» and the states of a file, on the step «Перевірка». All invented. */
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
  /** IMP-17@engine: what the server does with the balance where nothing is asked. */
  auto?: "update" | "keep" | "keep-newer";
  look?: readonly number[];
  /** The statement's balances as the parse keeps them; default: none. */
  bounds?: { start: string | null; end: string | null; closing: string | null; currency: string };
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
    ...(m.mismatch && !m.auto && !has("balance")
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
            ...(m.bounds && { bounds: m.bounds }),
            flags: m.mismatch ? [{ code: "checksum-mismatch", difference: "250.00" }] : [],
            ...(m.reading && { engine: { open: open(), review: null, systemAnswered: 0 } }),
          },
        })),
      }),
    [`GET /v1/import/batches/${BATCH}/readiness`]: () =>
      ok({
        ready: refusals().length === 0,
        refusals: refusals(),
        codes: [],
        // As the server does: the choices of a balance that differs are told also once answered.
        files: m.mismatch
          ? [
              {
                fileId: F1,
                balance: m.auto ? (m.auto === "update" ? "update" : "keep") : null,
                ...(m.auto && { balanceAuto: m.auto }),
                balanceChoices: ["update", "keep"],
                openFlags: [],
                system: {},
              },
            ]
          : [],
      }),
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

const show = (client: ReturnType<typeof api>["client"], locale: "uk" | "en" = "uk") => {
  window.location.hash = `#${importPath(BATCH, "review")}`;
  return render(
    <I18nProvider initialLocale={locale}>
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
const title = (name: RegExp) =>
  waitFor(() => expect(plain(screen.getByRole("heading", { level: 2 }).textContent)).toMatch(name));
/** The heading of a balance out with no place named; the difference stands in the sentence under it. */
const OUT = /^Залишок у файлі не збігається з операціями$/;
const card = async (name: RegExp) =>
  (await screen.findByRole("heading", { level: 3, name })).closest("section") as HTMLElement;
/** «Я переглянув рядки», once the rows are on screen. */
const ready = async () => {
  const button = await screen.findByRole("button", { name: "Я переглянув рядки" });
  await waitFor(() => expect(button.getAttribute("aria-disabled")).not.toBe("true"));
  return button;
};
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

describe("ENG-08@engine: «Не сходиться» and «Перегляньте рядки»", () => {
  it("IMP-08@engine AC3: the card of a file out of balance names the status, the account and the currency", async () => {
    const { client, calls } = api({ reading: gap(), mismatch: true, look: [3] }, operations);
    show(client);
    const c = await card(OUT);
    await within(c).findByText("Purchase 2");
    // The difference stands in the heading and in the sentence of what does not match; the status does not repeat it.
    expect(plain(c.textContent)).toContain("•• 1234 · EUR · Не сходиться");
    expect(plain(c.textContent).match(/250,00/g)).toHaveLength(1);
    expect(await within(c).findByText("Purchase 2")).toBeTruthy();
    // The rows around the gap: the one before and the one after, not the whole file.
    expect(within(c).queryByText("Purchase 5")).toBeNull();
    expect(within(c).getByRole("table", { name: "Рядки біля розриву" })).toBeTruthy();
    expect(plain(c.textContent)).toContain("200,00 €");
    expect(plain(c.textContent)).toMatch(/запишемо в обох випадках\./);
    expect(within(c).queryByRole("button", { name: /Додати/ })).toBeNull();
    expect(within(c).getByRole("link", { name: "Виправити правила" })).toBeTruthy();
    expect(within(c).getByRole("link", { name: /Пропустити файл/ })).toBeTruthy();
    await open(c, /^Показати всі операції: 4$/);
    expect(await within(c).findByText("Purchase 5")).toBeTruthy();
    expect(
      screen.getAllByRole("heading", { level: 3, name: /сходяться|сходиться|збігаються|збігається/ }),
    ).toHaveLength(1);
    expect(posted(calls)).toEqual([]);
  });

  it("ENG-08@engine FR11: the row where the balance breaks is marked in words, with the balance expected there", async () => {
    // Exact decimals: 0.10 + 0.20 is 0.30, and only the third row is off, by the missing 250.00.
    const items = [
      row(1, { amount: "0.10", balance: "0.10", date: "2024-04-03" }),
      row(2, { amount: "0.20", balance: "0.30", date: "2024-04-04" }),
      row(3, { amount: "-0.10", balance: "250.20", date: "2024-04-05" }),
      row(4, { amount: "-0.20", balance: "250.00", date: "2024-04-06" }),
    ];
    // Newest first, as many files are written.
    show(
      api(
        { reading: gap(), mismatch: true, look: [4] },
        rowsRoute(() => ({ items: [...items].reverse() })),
      ).client,
    );
    const c = await card(OUT);
    const table = await within(c).findByRole("table");
    const broken = within(table).getByText(/Тут залишок не сходиться/);
    expect(plain(broken.textContent)).toBe("Тут залишок не сходиться: мав би бути 0,20 €");
    expect(plain(broken.closest("tr")!.textContent)).toContain("Purchase 3");
    expect(plain(c.textContent)).toMatch(/Розрив між 4 квіт.*і 5 квіт/);
    expect(
      within(table)
        .getAllByRole("columnheader")
        .map((h) => h.textContent),
    ).toEqual(["Операція", "Сума", "Залишок"]);
  });

  it("ENG-08@engine FR 2, FR 10: of a file with no currency the sums, balances and the difference stand without one", async () => {
    const bare = gap();
    const reading = {
      ...bare,
      status: { ...bare.status, groups: [{ ...bare.status.groups[0]!, currency: null }] },
    };
    const items = [
      row(1, { amount: "100", balance: "100", date: "2024-04-03" }),
      row(2, { amount: "-11", balance: "89", date: "2024-04-04" }),
      row(3, { amount: "-7", balance: "332", date: "2024-04-05" }),
      row(4, { amount: "-5", balance: "327", date: "2024-04-06" }),
    ].map((r) => ({ ...r, currency: null }));
    show(
      api(
        { reading, mismatch: true, look: [4] },
        rowsRoute(() => ({ items })),
      ).client,
    );
    const c = await card(OUT);
    expect(plain(c.textContent)).toContain("Різниця 250.");
    const table = await within(c).findByRole("table");
    const cells = within(table)
      .getAllByRole("row")
      .map((r) => plain(r.textContent));
    expect(cells.join("|")).toMatch(/Purchase 2.*[-−]11.*89/);
    expect(cells.join("|")).toMatch(/Purchase 3.*[-−]7.*332/);
    expect(plain(within(table).getByText(/Тут залишок не сходиться/).textContent)).toBe(
      "Тут залишок не сходиться: мав би бути 82",
    );
    expect(plain(c.textContent)).not.toContain("€");
  });

  it("ENG-08@engine FR 10: a difference with no currency is not said in another account's", async () => {
    const bare = gap();
    const [bad] = bare.status.groups;
    const reading = {
      ...bare,
      status: {
        ...bare.status,
        groups: [
          { ...bad!, account: "0", status: "verified", difference: null, review: [] },
          { ...bad!, currency: null },
        ],
      },
    };
    show(api({ reading, mismatch: true, look: [3] }, operations).client);
    expect(plain((await card(/^Не сходиться на/)).querySelector("h3")!.textContent)).toBe(
      "Не сходиться на 250",
    );
  });

  it("ENG-08@engine FR11: a row to look at says its mark beside it", async () => {
    const items = [row(1), row(2), row(3, { marks: ["fee-unchecked"] })];
    show(
      api(
        { reading: gap(), mismatch: true, look: [2] },
        rowsRoute(() => ({ items })),
      ).client,
    );
    const c = await card(OUT);
    const word = await within(c).findByText("комісію не звірено");
    expect(word.closest("tr")!.textContent).toContain("Purchase 3");
  });

  it("ENG-08@engine FR11: sums the server masked are shown as they came and not compared", async () => {
    const masked = gap();
    const [group] = masked.status.groups;
    const items = [
      row(1, { amount: "0.10", balance: "0.10" }),
      row(2, { amount: "0.20", balance: "0.30" }),
      row(3, { amount: "0.10", balance: "0.40" }),
      row(4, { amount: "-0.10", balance: "250.30" }),
      row(5, { amount: "…9010", balance: "250.00" }),
      row(6, { amount: "-0.20", balance: "…9011" }),
      row(7, { amount: "-0.30", balance: "249.50" }),
    ];
    show(
      api(
        {
          reading: {
            ...masked,
            status: {
              ...masked.status,
              groups: [
                { ...group!, difference: { kind: "balance-chain", value: "…9012" }, review: [5, 6, 7] },
              ],
            },
          },
          look: [6],
        },
        rowsRoute(() => ({ items })),
      ).client,
    );
    const c = await card(OUT);
    expect(plain(c.textContent)).toContain("Різниця …9012.");
    const table = await within(c).findByRole("table");
    expect(within(table).getByText("…9010")).toBeTruthy();
    expect(within(table).getByText("…9011")).toBeTruthy();
    // Only the fourth row is compared and off: the masked ones and the row after a masked balance are not.
    const broken = within(table).getAllByText(/Тут залишок не сходиться/);
    expect(broken).toHaveLength(1);
    expect(broken[0]!.closest("tr")!.textContent).toContain("Purchase 4");
  });

  it("ENG-08@engine FR11: «Виправити правила» stands once for the file, and its name once", async () => {
    show(api({ reading: gap(), mismatch: true, look: [3] }, operations).client);
    const c = await card(OUT);
    await within(c).findByRole("table");
    expect(screen.getAllByText("Виправити правила")).toHaveLength(1);
    expect(screen.getAllByText("synthetic.csv")).toHaveLength(1);
  });

  it("ENG-08@engine AC18 FR14: «Я переглянув рядки» waits for the balance choice and says why; both send the reading's parse", async () => {
    const { client, calls } = api({ reading: gap(), mismatch: true, look: [3] }, operations);
    show(client);
    const c = await card(OUT);
    // With one file the main action of the step is the look; the card has no second button.
    const looked = await screen.findByRole("button", { name: "Я переглянув рядки" });
    expect(c.contains(looked)).toBe(false);
    expect(screen.queryByRole("button", { name: "Застосувати" })).toBeNull();
    expect(looked.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(looked.getAttribute("aria-describedby")!)?.textContent).toBe(
      "Спершу виберіть, що робити із залишком.",
    );
    expect(c.querySelector('[aria-checked="true"]')).toBeNull();
    // Both choices stand under their question, each saying what it will do.
    expect(
      within(c).getByRole("heading", { level: 4, name: "Який залишок поставити рахунку?" }),
    ).toBeTruthy();
    expect(c.querySelectorAll(".imp-card-variants [role=radio]")).toHaveLength(2);
    expect(c.textContent).toContain("Залишок рахунку стане таким, як у файлі.");
    expect(c.textContent).toContain("рахунок матиме позначку «Залишок відрізняється від виписки»");
    await userEvent.click(await within(c).findByRole("radio", { name: /Поки не ставити/ }));
    await waitFor(() =>
      expect(posted(calls)).toEqual([{ kind: "balance", fileId: F1, choice: "keep", parseId: PARSE }]),
    );
    await waitFor(() => expect(looked.getAttribute("aria-disabled")).not.toBe("true"));
    // The look is asked by the card and the bar; the step does not name it again above them.
    expect(screen.queryByText("Потрібен перегляд рядків")).toBeNull();
    // The choice can be changed until «Застосувати».
    await userEvent.click(within(c).getByRole("radio", { name: /й оновити/ }));
    await waitFor(() => expect(posted(calls)[1]).toMatchObject({ kind: "balance", choice: "update" }));
    await waitFor(() =>
      expect(
        within(c)
          .getByRole("radio", { name: /й оновити/ })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    await userEvent.click(looked);
    await waitFor(() =>
      expect(posted(calls)[2]).toEqual({ kind: "rows-reviewed", fileId: F1, parseId: PARSE }),
    );
    await waitFor(() => expect(apply().getAttribute("aria-disabled")).not.toBe("true"));
  });

  it("ENG-08@engine: rows to look at, with nothing else open, have their card — the step has no dead end", async () => {
    const { client, calls } = api({ reading: counted(), look: [3] }, operations);
    show(client);
    const c = await card(/^Перегляньте рядки$/);
    await title(/^1 питання перед записом$/);
    expect(await within(c).findByText("Purchase 2")).toBeTruthy();
    await userEvent.click(await screen.findByRole("button", { name: "Я переглянув рядки" }));
    await waitFor(() =>
      expect(posted(calls)).toEqual([{ kind: "rows-reviewed", fileId: F1, parseId: PARSE }]),
    );
    await waitFor(() => expect(apply().getAttribute("aria-disabled")).not.toBe("true"));
  });

  it.each([false, true])(
    "ENG-07@engine FR 14: a look asked with an empty list of rows has its card, all operations and «Я переглянув рядки» (two files: %s)",
    async (second) => {
      const { client, calls } = api({ reading: counted(), look: [], second }, operations);
      show(client);
      const c = (await screen.findAllByRole("heading", { level: 3, name: "Перегляньте рядки" }))[0]!.closest(
        "section",
      )!;
      expect(await within(c).findByRole("button", { name: /^Показати всі операції/ })).toBeTruthy();
      // With one file the look is the bar's action; with two each card has its own.
      const scope = second ? within(c) : screen;
      const looked = await scope.findByRole("button", { name: "Я переглянув рядки" });
      expect(c.contains(looked)).toBe(second);
      await waitFor(() => expect(looked.getAttribute("aria-disabled")).not.toBe("true"));
      await userEvent.click(looked);
      await waitFor(() =>
        expect(posted(calls)).toEqual([{ kind: "rows-reviewed", fileId: F1, parseId: PARSE }]),
      );
    },
  );

  it("ENG-08@engine FR11, FR14: a verified file with only a row to look at has no empty list of skipped rows", async () => {
    const reading = counted({
      status: { status: "verified", groups: [], outOfMovement: [] },
      counts: { operations: 4, skipped: [], unplaced: 0 },
    });
    const { client } = api({ reading, look: [3] }, operations);
    show(client);
    const c = await card(/^Перегляньте рядки$/);
    expect(await within(c).findByText("Purchase 2")).toBeTruthy();
    const looked = await ready();
    expect(screen.queryByRole("button", { name: "Застосувати" })).toBeNull();
    // The list would open to nothing: the card above has already shown the row.
    expect(screen.queryByRole("button", { name: /Пропущені рядки:/ })).toBeNull();
    await userEvent.click(looked);
    await waitFor(() => expect(apply().getAttribute("aria-disabled")).not.toBe("true"));
  });

  it("ENG-09@engine FR 4: a file that proves another reading than the previous ones says what differs, not an open field", async () => {
    const field = (name: string, mark: string) => ({ field: name, answers: {}, mark });
    const remembered = [
      {
        table: 0,
        format: { id: PARSE2, version: 1, number: 1 },
        number: 1,
        similarity: 0.8,
        changedColumns: [1],
        fields: [
          field("date-order", "conflict"),
          field("amount", "format-changed"),
          field("later", "conflict"),
        ],
      },
    ];
    show(api({ reading: counted({ remembered }), look: [3] }, operations).client);
    const c = await card(/^Перегляньте рядки$/);
    await within(c).findByText("Purchase 2");
    const text = plain(c.textContent);
    expect(text).toContain("Цей файл читається інакше, ніж попередні: день і місяць, правила читання");
    expect(text).toContain("Вигляд файлу змінився, тепер він читається інакше: колонка суми");
    cleanup();

    const asked = readingOf([
      { field: "date-order", blocks: false, variants: [fieldD("dmy"), fieldD("mdy")] },
    ]).open;
    show(api({ reading: { ...counted({ remembered }), open: asked }, look: [3] }, operations).client);
    const again = await card(/^Перегляньте рядки$/);
    await within(again).findByText("Purchase 2");
    expect(plain(again.textContent)).toContain("Вигляд файлу змінився, тепер він читається інакше");
    expect(plain(again.textContent)).not.toContain("день і місяць");
  });

  it("ENG-08@engine: a reading that changed (409) marks nothing as looked at and says so", async () => {
    const { client } = api(
      { reading: counted(), look: [3] },
      {
        ...operations,
        [`POST /v1/import/batches/${BATCH}/decisions`]: () => problem(409, "BATCH_STATE_CONFLICT"),
      },
    );
    show(client);
    await card(/^Перегляньте рядки$/);
    await userEvent.click(await ready());
    expect(await screen.findByText(/прочитано заново, тому відповідь не збережено/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Я переглянув рядки" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Застосувати" })).toBeNull();
  });
});

describe("ENG-08@engine: the words of a refused answer", () => {
  it("ENG-08@engine FR11: a balance choice refused (409) says the answer was not saved, not that nothing was marked", async () => {
    const { client } = api(
      { reading: gap(), mismatch: true, look: [3] },
      {
        ...operations,
        [`POST /v1/import/batches/${BATCH}/decisions`]: () => problem(409, "BATCH_STATE_CONFLICT"),
      },
    );
    show(client);
    const c = await card(OUT);
    await within(c).findByRole("table");
    await userEvent.click(within(c).getByRole("radio", { name: /Поки не ставити/ }));
    expect(
      await within(c).findByText(
        "Файл тим часом прочитано заново, тому відповідь не збережено. Перевірте картку ще раз.",
      ),
    ).toBeTruthy();
  });
});

describe("ENG-08@engine: only rows that were seen are confirmed", () => {
  const off = (b: HTMLElement) => b.getAttribute("aria-disabled") === "true";
  const looks = () => screen.findAllByRole("button", { name: "Я переглянув рядки" });
  /** One file: the button of the step bar; two: a button on each card. */
  const bar = [false, true].map((second) => ({ second, where: second ? "a card" : "the bar" }));

  it.each(bar)("ENG-08@engine FR14: rows that could not be read are not confirmed by $where", async (x) => {
    let broken = true;
    const { client, calls } = api(
      { reading: counted(), look: [3], second: x.second },
      rowsRoute(() => (broken ? problem(500, "INTERNAL_ERROR") : { items: [row(2)] })),
    );
    show(client);
    const c = (await screen.findAllByRole("heading", { level: 3, name: /^Перегляньте/ }))[0]!.closest(
      "section",
    )!;
    await within(c).findByRole("alert");
    const [button] = await looks();
    expect(c.contains(button!)).toBe(x.second);
    expect(off(button!)).toBe(true);
    await userEvent.click(button!);
    expect(posted(calls)).toEqual([]);
    broken = false;
    await open(c, /Спробувати ще раз/);
    await waitFor(() => expect(off(button!)).toBe(false));
  });

  it.each(bar)("ENG-08@engine FR14: after a 409 $where waits for the rows of the new reading", async (x) => {
    let release = () => {};
    const held = new Promise<void>((r) => (release = r));
    const m: Model = { reading: counted(), look: [3], second: x.second };
    let changed = false;
    const { client, calls } = api(m, {
      [`GET ${FILE}/reading`]: () => ({
        status: 200,
        body: { reading: counted(changed ? { parseId: PARSE2 } : {}) },
      }),
      [`GET ${FILE}/reading/rows`]: (): Reply => {
        const parseId = changed ? PARSE2 : PARSE;
        const reply: Reply = { status: 200, body: { parseId, nextCursor: null, items: [row(2)] } };
        // The fake server awaits its handler: a promise holds the answer back.
        return changed ? (held.then(() => reply) as unknown as Reply) : reply;
      },
      [`GET /v1/import/batches/${BATCH}/files/${F2}/reading/rows`]: () => ({
        status: 200,
        body: { parseId: PARSE, nextCursor: null, items: [row(2)] },
      }),
      [`POST /v1/import/batches/${BATCH}/decisions`]: () => {
        changed = true;
        return problem(409, "BATCH_STATE_CONFLICT");
      },
    });
    show(client);
    const [button] = await looks();
    await waitFor(() => expect(off(button!)).toBe(false));
    await userEvent.click(button!);
    await screen.findByText(/прочитано заново/);
    await waitFor(() =>
      expect(off(screen.getAllByRole("button", { name: "Я переглянув рядки" })[0]!)).toBe(true),
    );
    await userEvent.click(screen.getAllByRole("button", { name: "Я переглянув рядки" })[0]!);
    expect(posted(calls)).toHaveLength(1);
    release();
    await waitFor(() =>
      expect(off(screen.getAllByRole("button", { name: "Я переглянув рядки" })[0]!)).toBe(false),
    );
    await userEvent.click(screen.getAllByRole("button", { name: "Я переглянув рядки" })[0]!);
    await waitFor(() => expect(posted(calls)[1]).toMatchObject({ parseId: PARSE2 }));
  });

  it("ENG-08@engine FR14: rows of another parse than the reading are not taken; the reading is read again", async () => {
    let asked = 0;
    const { client, calls } = api(
      { reading: counted(), look: [3] },
      rowsRoute(() =>
        asked++ ? { items: [row(2)] } : { status: 200, body: { parseId: PARSE2, items: [] } },
      ),
    );
    show(client);
    const [button] = await looks();
    await waitFor(() =>
      expect(calls.filter((c) => c.method === "GET" && c.path.endsWith("/reading")).length).toBeGreaterThan(
        2,
      ),
    );
    expect(off(button!)).toBe(true);
  });

  it("ENG-08@engine FR14: with no reading of the file no rows were shown, so nothing is confirmed", async () => {
    const { client, calls } = api(
      { reading: counted(), look: [3] },
      { ...operations, [`GET ${FILE}/reading`]: () => ({ status: 200, body: { reading: null } }) },
    );
    show(client);
    // The card says the rows could not be read and offers to try again.
    await screen.findByRole("alert");
    const button = screen.getByRole("button", { name: "Я переглянув рядки" });
    expect(off(button)).toBe(true);
    await userEvent.click(button);
    expect(posted(calls)).toEqual([]);
  });

  it("ENG-08@engine FR11: with two accounts in the file no expected balance is named", async () => {
    const one = gap();
    const [group] = one.status.groups;
    const reading: Reading = {
      ...one,
      status: { ...one.status, groups: [group!, { ...group!, account: "2", review: [] }] },
    };
    const { client } = api(
      { reading, mismatch: true, look: [3] },
      rowsRoute(() => ({
        items: [
          row(1, { amount: "-10", balance: "100" }),
          row(2, { amount: "-20", balance: "80" }),
          row(3, { amount: "-30", balance: "50" }),
          row(4, { amount: "-40", balance: "5" }),
          row(5, { amount: "-50", balance: "-45" }),
        ],
      })),
    );
    show(client);
    const table = await screen.findByRole("table");
    expect(plain(table.textContent)).toContain("Purchase 3");
    expect(plain(table.textContent)).not.toContain("мав би бути");
  });

  it("ENG-08@engine FR14: a file with no rows to show can still be confirmed", async () => {
    const { client } = api(
      { reading: counted(), look: [3] },
      rowsRoute(() => ({ items: [] })),
    );
    show(client);
    const button = await ready();
    expect(off(button)).toBe(false);
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("ENG-08@engine FR11: the focus goes on when the card of the rows is gone", async () => {
    const { client } = api({ reading: counted(), look: [3] }, operations);
    show(client);
    await userEvent.click(await ready());
    await waitFor(() => expect(screen.queryByRole("heading", { name: /^Перегляньте/ })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2 })));
  });

  it("ENG-08@engine FR11: a row to look at that is no operation is found among the skipped ones", async () => {
    show(
      api(
        { reading: counted(), look: [9] },
        rowsRoute((u) => ({
          items:
            u.searchParams.get("view") === "skipped"
              ? [row(8, { class: "unrecognised", reason: "amount-unreadable", text: "Odd row" })]
              : [row(2)],
        })),
      ).client,
    );
    const c = await card(/^Перегляньте рядки$/);
    expect(await within(c).findByText("Odd row")).toBeTruthy();
  });

  it("ENG-08@engine FR11: one row named both by its record and its number ends the paging", async () => {
    const reading = counted({
      status: {
        status: "unverified",
        groups: [
          { account: null, currency: "EUR", status: "unverified", reason: "", difference: null, review: [3] },
        ],
        outOfMovement: [],
      },
    });
    show(
      api(
        { reading, look: [4] },
        rowsRoute(() => ({ items: [row(3)], nextCursor: "c" })),
      ).client,
    );
    await ready();
    expect(urls).toHaveLength(1);
  });

  it("ENG-08@engine FR11: no further page is asked once the card is left", async () => {
    let asked = 0;
    show(
      api(
        { reading: counted(), look: [99] },
        rowsRoute(() => {
          asked++;
          queueMicrotask(cleanup);
          return { items: [row(1)], nextCursor: "c" };
        }),
      ).client,
    );
    await waitFor(() => expect(asked).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 50));
    expect(asked).toBe(1);
  });

  it("ENG-08@engine FR11: of more rows to look at than are shown the card says how many are shown", async () => {
    const items = Array.from({ length: 15 }, (_, i) => row(i + 1));
    show(
      api(
        { reading: counted(), look: items.map((r) => r.row!) },
        rowsRoute(() => ({ items })),
      ).client,
    );
    const c = await card(/^Перегляньте рядки$/);
    await within(c).findByRole("table");
    expect(plain(c.textContent)).toContain("Показано рядків, які варто переглянути: 12 з 15.");
  });
});

describe("ENG-08@engine: the card claims no more than it knows", () => {
  it("ENG-08@engine FR11: with no balance at the rows none of them is said to break it", async () => {
    const reading = gap();
    const difference = { kind: "closing-balance", value: "250.00" };
    const groups = [{ ...reading.status.groups[0]!, difference, review: [1, 2, 3] }];
    show(
      api(
        { reading: { ...reading, status: { ...reading.status, groups } }, mismatch: true, look: [2, 3, 4] },
        rowsRoute(() => ({ items: [1, 2, 3].map((n) => row(n)) })),
      ).client,
    );
    const c = await card(OUT);
    await within(c).findByRole("table", { name: "Рядки, на які варто глянути" });
    expect(plain(c.textContent)).not.toContain("Тут залишок не сходиться");
  });

  it("ENG-08@engine FR11: the count of rows to look at is the server's, past the numbers it lists", async () => {
    const items = Array.from({ length: 15 }, (_, i) => row(i + 1));
    const { client } = api(
      { reading: counted(), look: items.map((r) => r.row!) },
      {
        ...rowsRoute(() => ({ items })),
        [`GET /v1/import/batches/${BATCH}/readiness`]: () => ({
          status: 200,
          body: {
            ready: false,
            codes: [],
            files: [],
            refusals: [
              {
                code: "review-rows",
                message: { uk: "Потрібен перегляд рядків", en: "Rows need review" },
                files: [{ fileId: F1, rows: items.map((r) => r.row), count: 150, reason: "marks" }],
              },
            ],
          },
        }),
      },
    );
    show(client);
    const c = await card(/^Перегляньте рядки$/);
    await within(c).findByRole("table");
    expect(plain(c.textContent)).toContain("12 з 150.");
  });
});

describe("ENG-08@engine: «Не сходиться», nothing goes unsaid or unsent", () => {
  /** The `n`-th post of a choice never comes back. */
  const holdPost = (client: ReturnType<typeof api>["client"], n: number) => {
    let posts = 0;
    const post = client.POST.bind(client) as (path: string, init: unknown) => unknown;
    Object.assign(client, {
      POST: (path: string, init: unknown) =>
        path.endsWith("/decisions") && ++posts === n ? new Promise(() => {}) : post(path, init),
    });
    return () => posts;
  };

  it("ENG-08@engine AC18: «Застосувати» waits while a changed balance choice is on its way", async () => {
    const { client } = api({ reading: gap(), mismatch: true }, operations);
    holdPost(client, 2);
    show(client);
    const c = await card(OUT);
    await within(c).findByRole("button", { name: /^Показати всі операції/ });
    await userEvent.click(within(c).getAllByRole("radio")[0]!);
    await waitFor(() => expect(apply().getAttribute("aria-disabled")).not.toBe("true"));
    await userEvent.click(within(c).getAllByRole("radio")[1]!);
    expect(apply().getAttribute("aria-disabled")).toBe("true");
  });

  it("ENG-08@engine FR11: a second balance choice is not sent while the first is on its way", async () => {
    const { client } = api({ reading: gap(), mismatch: true }, operations);
    const sent = holdPost(client, 1);
    show(client);
    const c = await card(OUT);
    await within(c).findByRole("button", { name: /^Показати всі операції/ });
    await userEvent.click(within(c).getByRole("radio", { name: /Поки не ставити/ }));
    await userEvent.click(within(c).getAllByRole("radio")[0]!);
    expect(sent()).toBe(1);
  });

  it("ENG-08@engine FR11: a skipped sheet is named even when no row of the file was skipped", async () => {
    const reading = {
      ...gap(),
      counts: { operations: 4, skipped: [], unplaced: 0 },
      skippedSheets: [{ name: "March", reason: "rows-unread" }],
    };
    show(api({ reading, mismatch: true }, operations).client);
    await card(OUT);
    expect(await screen.findByText("March")).toBeTruthy();
  });

  it("ENG-08@engine FR11: a reading loaded later than the step shows its own difference, and the choice goes to it", async () => {
    let asked = 0;
    const later = { ...printed("balance-chain", "9000.00"), parseId: PARSE2 };
    const { client, calls } = api(
      { reading: gap(), mismatch: true },
      {
        ...operations,
        [`GET ${FILE}/reading`]: (): Reply =>
          asked++ === 0 ? problem(500, "INTERNAL_ERROR") : { status: 200, body: { reading: later } },
      },
    );
    show(client);
    const c = await card(/^Не сходиться/);
    await userEvent.click(await within(c).findByRole("button", { name: /Спробувати|Повторити/ }));
    await within(c).findByRole("button", { name: /^Показати всі операції/ });
    await userEvent.click(within(c).getByRole("radio", { name: /Поки не ставити/ }));
    await waitFor(() =>
      expect(posted(calls)).toEqual([{ kind: "balance", fileId: F1, choice: "keep", parseId: PARSE2 }]),
    );
    expect(plain(within(c).getByRole("heading", { level: 3 }).textContent)).toMatch(OUT);
    expect(plain(c.textContent)).toContain("Різниця 9 000,00 €.");
  });

  it("ENG-08@engine FR7: the note about choices to make again goes once the file is answered again", async () => {
    const reading = { ...gap(), answers: { tables: { "0": { dateOrder: "mdy" as const } } } };
    const { client } = api(
      {
        reading,
        mismatch: true,
        after: reading,
        lost: [
          { kind: "balance", count: 1, accounts: [] },
          { kind: "row", count: 2, accounts: [] },
        ],
      },
      operations,
    );
    show(client);
    const rows = await card(/^У файлі/);
    await open(rows, /^Операції: 4$/);
    await open(rows, /^Змінити відповідь: /);
    await screen.findByText("Доведеться вибрати заново: 3");
    const c = await card(OUT);
    await within(c).findByRole("button", { name: /^Показати всі операції/ });
    await userEvent.click(within(c).getByRole("radio", { name: /Поки не ставити/ }));
    // The balance is chosen again, the two rows are not.
    expect(await screen.findByText("Доведеться вибрати заново: 2")).toBeTruthy();
  });

  it("ENG-08@engine FR11: an answered card no longer stands as blocking", async () => {
    show(api({ reading: gap(), mismatch: true }, operations).client);
    const c = await card(OUT);
    await within(c).findByRole("button", { name: /^Показати всі операції/ });
    expect(c.hasAttribute("data-blocking")).toBe(true);
    await userEvent.click(within(c).getByRole("radio", { name: /Поки не ставити/ }));
    await waitFor(() => expect(c.hasAttribute("data-blocking")).toBe(false));
  });

  it("ENG-08@engine edge case 10: a failed balance choice says why, with the support code", async () => {
    const { client } = api(
      { reading: gap(), mismatch: true },
      {
        ...operations,
        [`POST /v1/import/batches/${BATCH}/decisions`]: () => problem(500, "INTERNAL_ERROR"),
      },
    );
    show(client);
    const c = await card(OUT);
    await within(c).findByRole("button", { name: /^Показати всі операції/ });
    await userEvent.click(within(c).getByRole("radio", { name: /Поки не ставити/ }));
    const alert = await within(c).findByRole("alert");
    expect(alert.textContent).toMatch(/Код: \S/);
  });

  /** A field still open, and the server already asks about the sum: the older frame stands for it. */
  const openAndOut = (over: Partial<Model> = {}) => {
    const reading = { ...gap(), open: readingOf([{ field: "date-order", variants: [fieldD("dmy")] }]).open };
    const made = api({ reading, after: reading, mismatch: true, ...over }, operations);
    const get = made.client.GET.bind(made.client) as (p: string, i: unknown) => Promise<{ data?: unknown }>;
    Object.assign(made.client, {
      GET: async (path: string, init: unknown) => {
        const r = await get(path, init);
        const flags = [{ code: "checksum-mismatch", difference: "250.00", choices: ["update", "keep"] }];
        const refusals = (r.data as { refusals?: { code: string }[] } | undefined)?.refusals;
        if (path.endsWith("/readiness") && !refusals!.some((x) => x.code === "flags"))
          refusals!.push({
            code: "flags",
            message: { uk: "Виберіть, що із залишком", en: "Choose" },
            files: [{ fileId: F1, flags }],
          } as { code: string });
        return r;
      },
    });
    return made;
  };
  const sumCard = () => card(/^Підсумки не збігаються/);

  it("ENG-08@engine AC18: with a field still open the balance choice names the reading too", async () => {
    const { client, calls } = openAndOut();
    show(client);
    await userEvent.click(within(await sumCard()).getAllByRole("radio")[0]!);
    await waitFor(() => expect(posted(calls)).toEqual([expect.objectContaining({ parseId: PARSE })]));
  });

  it("ENG-08@engine FR7: a choice made in another card of the file drops the note too", async () => {
    show(openAndOut({ lost: [{ kind: "balance", count: 1, accounts: [] }] }).client);
    const fields = (await screen.findByText("synthetic.csv", { selector: "p bdi" })).closest("section")!;
    await userEvent.click(within(fields as HTMLElement).getAllByRole("button", { name: /Netflix/ })[0]!);
    await screen.findByText("Доведеться вибрати заново: 1");
    await userEvent.click(within(await sumCard()).getAllByRole("radio")[0]!);
    await waitFor(() => expect(screen.queryByText("Доведеться вибрати заново: 1")).toBeNull());
  });

  it("ENG-08@engine FR7: a balance choice refused for a newer reading reads the step again", async () => {
    let readings = 0;
    const { client } = openAndOut();
    const refused = api(
      { reading: gap() },
      { [`POST /v1/import/batches/${BATCH}/decisions`]: () => problem(409, "BATCH_STATE_CONFLICT") },
    ).client;
    const get = client.GET.bind(client) as (p: string, i: unknown) => unknown;
    Object.assign(client, {
      GET: (p: string, i: unknown) => (p.endsWith("/reading") && readings++, get(p, i)),
      POST: refused.POST.bind(refused),
    });
    show(client);
    const c = await sumCard();
    const before = readings;
    await userEvent.click(within(c).getAllByRole("radio")[0]!);
    await waitFor(() => expect(readings).toBeGreaterThan(before));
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
    const c = await card(OUT);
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
      const check = await card(OUT);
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
  it.each([
    ["count-all", "-2", "2 операції"],
    ["count-in", "1", "1 операція"],
    ["count-out", "5", "5 операцій"],
  ])(
    "ENG-07@engine FR4: %s is named as a number of transactions, never as money",
    async (kind, value, words) => {
      show(api({ reading: printed(kind, value), mismatch: false, look: [3] }, operations).client);
      const c = await card(/^Не сходиться: у файлі надруковано іншу кількість операцій/);
      await within(c).findByRole("table", { name: "Рядки, на які варто глянути" });
      const said = plain(c.textContent);
      expect(said).toContain(`різниця — ${words}`);
      const heading = within(c).getByRole("heading", { level: 3 }).textContent;
      expect(heading).not.toMatch(/€|[.,]00/);
      expect(said).not.toMatch(/[-−]\d+ операц/);
      expect(said).not.toContain("Тут залишок");
      expect(within(c).queryByText("Рядки біля розриву")).toBeNull();
    },
  );

  it("ENG-07@engine FR14: a count that is off says above the choice why the balance is asked about", async () => {
    const words =
      "Не збігається кількість операцій, а не залишок, проте якоїсь операції може бракувати або бути зайвою, тож вирішіть, чи брати залишок із файлу.";
    show(api({ reading: printed("count-all", "-2"), mismatch: true }, operations).client);
    const c = await card(/^Не сходиться: у файлі надруковано іншу кількість операцій/);
    const note = await within(c).findByText(words);
    const choice = within(c).getByRole("radiogroup", { name: "Який залишок поставити рахунку?" });
    expect(note.compareDocumentPosition(choice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    cleanup();
    show(api({ reading: gap(), mismatch: true }, operations).client);
    const other = await card(OUT);
    await within(other).findByRole("table");
    expect(within(other).queryByText(words)).toBeNull();
  });

  it.each(["turnover-in", "turnover-out", "printed-total", "count-all"])(
    "ENG-07@engine FR4: with %s no row is said to break the balance",
    async (kind) => {
      // The balances of these rows do break: nothing may be claimed of it.
      const items = [
        row(1, { amount: "0.10", balance: "0.10" }),
        row(2, { amount: "0.20", balance: "0.30" }),
        row(3, { amount: "-0.10", balance: "250.20" }),
        row(4, { amount: "-0.20", balance: "250.00" }),
      ];
      show(
        api(
          { reading: printed(kind, "2"), mismatch: true },
          rowsRoute(() => ({ items })),
        ).client,
      );
      const c = await card(/^Не сходиться/);
      await within(c).findByRole("table", { name: "Рядки, на які варто глянути" });
      expect(plain(c.textContent)).not.toContain("Тут залишок");
      expect(plain(c.textContent)).not.toContain("мав би бути");
    },
  );

  it.each([
    ["uk", "3", "різниця — 3 операції"],
    ["en", "1", "out by 1 transaction"],
    ["en", "-4", "out by 4 transactions"],
  ] as const)("ENG-07@engine FR4: the status of the file says a count in %s (%s)", (locale, value, words) => {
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
  });
});

const pair = (n: number) => ({
  before: { record: 2 * n, date: "2026-11-12", text: `Cafe ${n}`, amount: "-203.57", balance: "-170.98" },
  after: {
    record: 2 * n + 1,
    date: "2026-11-13",
    text: `Pharmacy ${n}`,
    amount: "-220.94",
    balance: "-384.92",
  },
  expected: "-391.92",
  difference: "7",
});
/** `gap()` whose server told where the balances break, `count` places of it. */
const paired = (count: number) => {
  const reading = gap();
  const pairs = Array.from({ length: count }, (_, i) => pair(i + 1));
  const [group] = reading.status.groups;
  const groups = [{ ...group!, review: [2, 3], breaks: { count, pairs } }];
  return { ...reading, status: { ...reading.status, groups } };
};
const BOUNDS = { start: "2026-11-01", end: "2026-11-26", closing: "103267.02", currency: "EUR" };

describe("IMP-17@engine: the places where the balances do not follow the operations", () => {
  it("IMP-17@engine FR 4, IMP-17@engine AC3: one break shows the two neighbouring rows, what should stand between them and the choice", async () => {
    show(api({ reading: paired(1), mismatch: true, bounds: BOUNDS }, operations).client);
    const c = await card(/^Залишки у файлі не збігаються з операціями в 1\s+місці$/);
    const table = await within(c).findByRole("table");
    const rows = within(table)
      .getAllByRole("row")
      .map((r) => plain(r.textContent));
    expect(rows).toHaveLength(4);
    expect(rows[0]).toBe("ДатаОпераціяСумаЗалишок у файлі");
    expect(rows[1]).toContain("Cafe 1");
    expect(rows[2]).toBe(
      "Після наступної операції мало бути −391,92 €, а у файлі −384,92 €. Різниця 7,00 €.",
    );
    expect(rows[3]).toContain("Pharmacy 1");
    expect(rows[3]).toContain("(не збігається)");
    expect(c.textContent).toContain("Можливо, у файлі бракує операції.");
    // No second list of rows and no status line beside the pairs.
    expect(plain(c.textContent)).not.toContain("Рядки біля розриву");
    expect(plain(c.textContent)).not.toContain("EUR · Не сходиться");
    const [file, keep] = within(c).getAllByRole("radio");
    expect(plain(file!.textContent)).toContain("103 267,02 €, як у файліна 26 лист. 2026 р.");
    expect(plain(keep!.textContent)).toContain(
      "Поки не ставитирахунок матиме позначку «Залишок відрізняється від виписки»",
    );
    expect(c.querySelector('[aria-checked="true"]')).toBeNull();
    expect(plain(c.textContent)).toContain("Усі 4 операції запишемо в обох випадках.");
    expect(plain(document.body.textContent)).toContain("4 операції · виберіть залишок");
  });

  it("IMP-17@engine AC4: of several breaks the count is the true one, one is shown and the rest on demand", async () => {
    show(api({ reading: paired(5), mismatch: true }, operations).client);
    const c = await card(/^Залишки у файлі не збігаються з операціями в 5\s+місцях$/);
    await waitFor(() => expect(within(c).getAllByRole("table")).toHaveLength(1));
    await userEvent.click(within(c).getByRole("button", { name: "Показати ще 4" }));
    expect(within(c).getAllByRole("table")).toHaveLength(5);
    expect(within(c).queryByRole("button", { name: /^Показати ще/ })).toBeNull();
  });

  const unmatched = (answers: Reading["answers"] = {}) => {
    const reading = gap();
    const [group] = reading.status.groups;
    const groups = [
      {
        ...group!,
        difference: { kind: "closing-balance" as const, value: "-7.00" },
        breaks: { count: 0, pairs: [] },
      },
    ];
    return { ...reading, answers, status: { ...reading.status, groups } };
  };

  it("IMP-17@engine AC6: with no pair the card says in words what does not match, and names no rows", async () => {
    const told = unmatched();
    show(api({ reading: told, mismatch: true, bounds: BOUNDS }, operations).client);
    const c = await card(OUT);
    // The difference and the only balance of the file the reading has are each said once, the date with it.
    expect(plain(c.textContent).split("7,00 €")).toHaveLength(2);
    expect(plain(c.textContent)).not.toContain("Кінцевий залишок у файлі:");
    expect(plain(c.textContent)).not.toContain("Початковий залишок у файлі");
    expect(plain(c.textContent)).toContain(
      "Початковий залишок плюс операції дають 103 274,02 €, а кінцевий залишок у файлі на 26 лист. 2026 р. — 103 267,02 €. Різниця 7,00 €.",
    );
    expect(plain(c.textContent)).not.toContain("Після наступної операції");
    // The rows the check names are listed to look at, none of them as the place of a break.
    await within(c).findByRole("table", { name: "Рядки, на які варто глянути" });
    expect(plain(c.textContent)).not.toContain("Рядки біля розриву");
  });

  it.each([
    ["opening-balance", "Кінцевий залишок у файлі не дорівнює початковому залишку плюс операції."],
    ["previous-closing-balance", "Залишки у файлі не продовжують попередню виписку рахунку."],
  ] as const)("IMP-17@engine AC6: a mismatch of %s does not blame the rows", async (kind, words) => {
    const reading = unmatched();
    const [group] = reading.status.groups;
    const groups = [{ ...group!, difference: { kind, value: "-7.00" } }];
    const told = { ...reading, status: { ...reading.status, groups } };
    show(api({ reading: told, mismatch: true, bounds: BOUNDS }, operations).client);
    const c = await card(OUT);
    expect(plain(c.textContent)).toContain(words);
    expect(plain(c.textContent)).not.toContain("Залишки в рядках файлу не відповідають");
  });

  it("IMP-17@engine AC6: with both balances read, each is shown with its date", async () => {
    const bounds = { ...BOUNDS, opening: "1000.00" };
    show(api({ reading: unmatched(), mismatch: true, bounds }, operations).client);
    const c = await card(OUT);
    expect(plain(c.textContent)).toContain("Початковий залишок у файлі: 1 000,00 € на 1 лист. 2026 р.");
    expect(plain(c.textContent)).toContain("Кінцевий залишок у файлі: 103 267,02 € на 26 лист. 2026 р.");
  });

  it("IMP-17@engine AC6: a typed balance is not called the file's", async () => {
    const told = unmatched({ balance: { closing: "103267.02" } });
    show(api({ reading: told, mismatch: true, bounds: BOUNDS }, operations).client);
    const c = await card(/^Введений залишок не збігається з операціями$/);
    expect(plain(c.textContent)).not.toContain("залишок у файлі:");
  });

  it("IMP-17@engine FR 4: rows that could not be loaded are named where they would stand", async () => {
    show(
      api(
        { reading: paired(1), mismatch: true, look: [2] },
        rowsRoute(() => problem(500, "INTERNAL_ERROR")),
      ).client,
    );
    const c = await card(/^Залишки у файлі не збігаються з операціями в 1\s+місці$/);
    const alert = await within(c).findByRole("alert");
    expect(alert.textContent).toContain("Не вдалося завантажити рядки, які варто переглянути.");
    expect(within(c).getByRole("table")).toBeTruthy();
  });

  it("IMP-17@engine FR 4: the English card calls every operation a transaction", async () => {
    show(api({ reading: paired(1), mismatch: true, bounds: BOUNDS }, operations).client, "en");
    const c = await screen.findByRole("region", { name: /do not match the transactions/ });
    await within(c).findByRole("table");
    expect(c.textContent).toMatch(/transaction/i);
    expect(c.textContent).not.toMatch(/operation/i);
  });
});

describe("IMP-17@engine: missing operations are told, not asked", () => {
  const told = (count: number) => {
    const reading = paired(count);
    const groups = [{ ...reading.status.groups[0]!, looks: "missing" as const }];
    return { ...reading, status: { ...reading.status, groups } };
  };
  const shown = async (name: RegExp, more: Partial<Model> & { reading: Reading }) => {
    const served = api({ mismatch: true, bounds: BOUNDS, ...more }, operations);
    show(served.client);
    const c = await card(name);
    return { ...served, c };
  };
  const ONE = /^В одному місці залишок у файлі змінився не на суму операції$/;

  it("IMP-17@engine AC8: one place — the pair of rows and the balance the account gets, no choice, «Застосувати» works", async () => {
    const { c, calls } = await shown(ONE, { reading: told(1), auto: "update" });
    await within(c).findByRole("table");
    const text = plain(c.textContent);
    expect(text).toContain("Можливо, у файлі бракує операції. Запису це не заважає.");
    expect(text).toMatch(/Рахунку поставимо залишок 103 267,02 € на 26 лист\. 2026/);
    expect(text).not.toContain("Відсутню операцію ми самі не додаємо.");
    expect(within(c).queryByRole("radio")).toBeNull();
    expect(c.getAttribute("data-blocking")).toBeNull();
    await title(/^Питань немає$/);
    expect(screen.queryByText(/Суми у файлі не сходяться/)).toBeNull();
    await waitFor(() => expect(apply().getAttribute("aria-disabled")).not.toBe("true"));
    expect(posted(calls)).toEqual([]);
  });

  it("IMP-17@engine AC8: several places are counted and «операцій» is said", async () => {
    const { c } = await shown(/^У 5\s+місцях залишок у файлі змінився не на суму операції$/, {
      reading: told(5),
      auto: "update",
    });
    await within(c).findAllByRole("table");
    expect(plain(c.textContent)).toContain("Можливо, у файлі бракує операцій.");
  });

  it.each([
    ["keep", "Залишок рахунку не змінимо."],
    ["keep-newer", "У рахунку вже є новіші дані, ніж у файлі, тому залишок не змінимо."],
  ] as const)("IMP-17@engine AC9: «%s» is said in words", async (auto, sentence) => {
    const { c } = await shown(ONE, { reading: told(1), auto });
    await within(c).findByRole("table");
    expect(plain(c.textContent)).toContain(sentence);
    expect(plain(c.textContent)).not.toContain("Рахунку поставимо");
  });

  it.each([
    ["half", "Схоже, ми неправильно прочитали суми: не сходиться половина рядків або більше."],
    ["sign", "Схоже, в одній сумі переплутано знак."],
    ["comma", "Схоже, в одній сумі зсунуто кому."],
  ] as const)(
    "IMP-17@engine AC10: a misread amount («%s») is asked, with the reason",
    async (looks, said) => {
      const reading = paired(1);
      const groups = [{ ...reading.status.groups[0]!, looks }];
      const { c } = await shown(/^Залишки у файлі не збігаються з операціями в 1\s+місці$/, {
        reading: { ...reading, status: { ...reading.status, groups } },
      });
      await within(c).findByRole("table");
      expect(plain(c.textContent)).toContain(said);
      expect(within(c).getAllByRole("radio")).toHaveLength(2);
      expect(c.getAttribute("data-blocking")).not.toBeNull();
      expect(apply().getAttribute("aria-disabled")).toBe("true");
    },
  );
});
