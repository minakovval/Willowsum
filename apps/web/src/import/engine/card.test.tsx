import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthApiProvider } from "../../auth/api.ts";
import { fakeApi, plain, problem, resetAuthState, type Call, type Reply } from "../../auth/testing.tsx";
import { importPath, rulesPath } from "../../routing/routes.ts";
import { resetNavigationSession } from "../../routing/session.ts";
import { QuestionsStep } from "../QuestionsStep.tsx";
import { POLLING } from "../useImportStep.ts";
import { fieldA, fieldD, memoryOf, readingOf, readOf, variantsOf } from "./test/fixtures.ts";
import { mergedAnswers } from "./cardModel.ts";
import type { Answers, Reading } from "./readingApi.ts";

vi.setConfig({ testTimeout: 30_000 });

/** ENG-08@engine: the confirmation card on the step «Перевірка». Synthetic data only; the readings are invented. */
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
  answer?: (() => Reply) | undefined;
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
          { row: 1, cells: m.reading?.tables[0]?.columns.map((c) => c.header ?? "") ?? [] },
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
const card = async () =>
  (await screen.findByText("synthetic.csv", { selector: "p bdi" })).closest("section") as HTMLElement;
const choices = (of: HTMLElement) =>
  within(of)
    .getAllByRole("group")
    .map((g) =>
      within(g)
        .getAllByRole("button")
        .map((b) => plain(b.textContent)),
    );
const fileRows = (of: HTMLElement) =>
  [...of.querySelectorAll(".imp-filerow tbody tr")].map((tr) =>
    [...tr.children].map((td) => plain(td.textContent)).join(" · "),
  );
const apply = () => screen.getByText("Застосувати").closest("a, button") as HTMLElement;
/** The sentence a screen reader reads with «Застосувати». */
const reasonOfApply = () =>
  document.getElementById(apply().getAttribute("aria-describedby") ?? "")?.textContent;
const chosen = (of: HTMLElement) =>
  of.querySelectorAll('[aria-checked="true"], [aria-pressed="true"], :checked');
const answers = (calls: Call[]) =>
  calls.filter((c) => c.method === "POST" && c.path.endsWith("/reading/answers")).map((c) => c.body);
const title = (name: RegExp) =>
  waitFor(() => {
    const h = screen.getByRole("heading", { level: 2 });
    expect(plain(h.textContent)).toMatch(name);
    return h;
  });

/** A file with neither the direction nor the order of day and month proven: four whole readings of one row. */
const JOINT = variantsOf(["dmy", "mdy"], ["as-marked", "reversed"]);
const joint = () =>
  readingOf([
    { field: "date-order", variants: JOINT },
    { field: "direction", variants: JOINT },
  ]);

beforeEach(() => {
  resetAuthState();
  resetNavigationSession();
  installMatchMedia({ width: 1280 });
  POLLING.ms = 1;
});
afterEach(cleanup);

describe("ENG-08@engine: the card", () => {
  it("ENG-08@engine: the card asks only the open fields that change what is written — a harmless one is not there", async () => {
    show(
      api({
        reading: readingOf([
          { field: "date-order", variants: [fieldD("dmy"), fieldD("mdy")] },
          { field: "balance", blocks: false, variants: [fieldA("x", "1"), fieldA("y", "2")] },
        ]),
      }).client,
    );
    const c = await card();
    expect(choices(c)).toHaveLength(1);
    await title(/^1 питання перед застосуванням$/);
  });

  it("ENG-08@engine FR2: one row in words — date, description, expense or income, money and account — with its ready variants and the file's own cells", async () => {
    show(api({ reading: joint() }).client);
    const c = await card();
    expect(within(c).getByRole("heading", { level: 3 }).textContent).toBe(
      "Як правильно прочитати цей рядок?",
    );
    const [group] = choices(c);
    expect(group).toHaveLength(4);
    expect(group![0]).toMatch(/3 квіт\..*, Netflix, витрата 12,50 €, рахунок у євро/);
    expect(group![3]).toMatch(/4 бер\..*, Netflix, надходження 12,50 €, рахунок у євро/);
    expect(c.textContent).not.toMatch(/dmy|mdy|as-marked|direction|date-order|UTF|CSV/);
    await waitFor(() => expect(fileRows(c)).toContain("03.04.2024 · Netflix · 12.50"));
    expect(plain(c.textContent)).toContain("Відповідь вплине на 3 рядки.");
    // The approved look: each row in two lines, «date, description» over the money.
    expect(c.querySelectorAll(".imp-card-option br").length).toBeGreaterThan(0);
  });

  it("ENG-08@engine FR2: the sign question is one sum, two answers and a way to another column", async () => {
    const user = userEvent.setup();
    const variants = variantsOf(["dmy"], ["as-marked", "reversed"]);
    const { client, calls } = api({ reading: readingOf([{ field: "direction", variants }]) });
    show(client);
    const c = await card();
    expect(plain(within(c).getByRole("heading", { level: 3 }).textContent)).toBe(
      "−12,50 €: це витрата чи надходження?",
    );
    expect(plain(c.textContent)).toContain("Відповідь подіє на всі 3 рядки.");
    expect(c.textContent).not.toMatch(/Виберіть те|Відповідь вплине|Виправити правила/);
    expect(choices(c)).toEqual([["Витрата 12,50 €", "Надходження 12,50 €"]]);
    expect(within(c).getByRole("link", { name: "Правильна сума в іншій колонці" }).getAttribute("href")).toBe(
      `#${rulesPath(BATCH, F1, null, "review")}`,
    );
    within(c).getByRole("button", { name: /Відкрити файл/ });
    await user.click(within(c).getByRole("button", { name: /Надходження/ }));
    await waitFor(() => expect(answers(calls)).toEqual([{ parseId: PARSE, set: variants[1]!.answers }]));
  });

  it.each([
    [1, "Відповідь подіє на 1 рядок."],
    [21, "Відповідь подіє на всі 21 рядок."],
    [26, "Відповідь подіє на всі 26 рядків."],
  ])("ENG-08@engine FR2: the sign question counts %i rows in the right form", async (rows, sentence) => {
    const variants = variantsOf(["dmy"], ["as-marked", "reversed"]);
    const base = readingOf([{ field: "direction", variants }]);
    const tables = base.tables.map((t) => ({ ...t, rows }));
    show(api({ reading: { ...base, tables } }).client);
    expect(plain((await card()).textContent)).toContain(sentence);
  });

  it("ENG-08@engine: the card says which row it shows and opens the original at it", async () => {
    const user = userEvent.setup();
    const { client, calls } = api({ reading: joint() });
    show(client);
    const c = await card();
    await user.click(within(c).getByRole("button", { name: /Відкрити файл «synthetic.csv»/ }));
    await screen.findByRole("complementary", { name: "Оригінал файлу" });
    expect(calls.some((x) => x.path.endsWith("/review/original"))).toBe(true);
  });

  it("ENG-08@engine FR8: nothing is chosen beforehand and one tap posts exactly that variant's answers with the parse", async () => {
    const user = userEvent.setup();
    const { client, calls } = api({ reading: joint() });
    show(client);
    const c = await card();
    expect(within(c).queryByRole("radio")).toBeNull();
    expect(c.querySelector('[aria-checked="true"], [aria-pressed="true"]')).toBeNull();
    await user.click(within(c).getAllByRole("button", { name: /Netflix/ })[2]!);
    await waitFor(() => expect(answers(calls)).toEqual([{ parseId: PARSE, set: JOINT[2]!.answers }]));
    const done = await title(/^Питань немає$/);
    await waitFor(() => expect(document.activeElement).toBe(done));
  });

  const remembered = (mark: string) =>
    readingOf(
      [{ field: "date-order", variants: [fieldD("dmy"), fieldD("mdy")] }],
      memoryOf({ field: "date-order", mark, answers: fieldD("mdy").answers }),
    );

  it("ENG-08@engine FR8: a field remembered as-previous is shown filled, is posted only by «Підтвердити» and «Застосувати» waits; «Змінити» opens the variants", async () => {
    const user = userEvent.setup();
    const reading = remembered("as-previous");
    const { client, calls } = api({ reading });
    show(client);
    const c = await card();
    within(c).getByText("як у попередньому файлі");
    expect(plain(c.textContent)).toMatch(/4 бер\. 2024/);
    expect(within(c).queryByRole("group")).toBeNull();
    expect(apply().getAttribute("aria-disabled")).toBe("true");
    expect(answers(calls)).toEqual([]);
    await user.click(within(c).getByRole("button", { name: "Змінити" }));
    expect(choices(c)[0]).toHaveLength(2);
    cleanup();
    const again = api({ reading });
    show(again.client);
    await user.click(within(await card()).getByRole("button", { name: "Підтвердити" }));
    await waitFor(() =>
      expect(answers(again.calls)).toEqual([{ parseId: PARSE, set: fieldD("mdy").answers }]),
    );
  });

  it("ENG-09@engine FR4: a field of a changed column stays empty under its label — nothing to confirm", async () => {
    // As the server sends it: the mark with no answers.
    const reading = readingOf(
      [{ field: "date-order", variants: [fieldD("dmy"), fieldD("mdy")] }],
      memoryOf({ field: "date-order", mark: "format-changed", answers: {} }),
    );
    show(api({ reading }).client);
    const c = await card();
    within(c).getByText("вигляд файлу змінився");
    expect(choices(c)[0]).toHaveLength(2);
    expect(chosen(c)).toHaveLength(0);
    expect(within(c).queryByRole("button", { name: "Підтвердити" })).toBeNull();
    expect(within(c).queryByRole("button", { name: "Змінити" })).toBeNull();
    expect(apply().getAttribute("aria-disabled")).toBe("true");
  });

  it("ENG-08@engine FR8: a mark the app does not know fills nothing and shows no label", async () => {
    show(api({ reading: remembered("from-a-newer-server") }).client);
    const c = await card();
    expect(choices(c)[0]).toHaveLength(2);
    expect(c.querySelector(".imp-card-filled")).toBeNull();
    expect(c.textContent).not.toMatch(/попереднь|змінився|інакше|from-a-newer-server|importCard/);
    expect(within(c).queryByRole("button", { name: "Підтвердити" })).toBeNull();
  });

  it("ENG-09@engine FR4: «Підтвердити» posts the field of an unchanged column only", async () => {
    const user = userEvent.setup();
    const reading = readingOf(
      [
        { field: "date-order", variants: [fieldD("dmy"), fieldD("mdy")] },
        { field: "amount", variants: [fieldA("2", "20"), fieldA("3", "18.4")] },
      ],
      memoryOf(
        { field: "date-order", mark: "as-previous", answers: fieldD("mdy").answers },
        { field: "amount", mark: "format-changed", answers: {} },
      ),
    );
    const { client, calls } = api({ reading });
    show(client);
    const c = await card();
    within(c).getByText("вигляд файлу змінився");
    expect(choices(c)).toHaveLength(1);
    await user.click(within(c).getByRole("button", { name: "Підтвердити" }));
    await waitFor(() => expect(answers(calls)).toEqual([{ parseId: PARSE, set: fieldD("mdy").answers }]));
  });

  it("ENG-08@engine FR8: where the file says otherwise nothing is filled in — the variants are shown with the badge", async () => {
    show(api({ reading: remembered("conflict") }).client);
    const c = await card();
    within(c).getByText("у файлі інакше, ніж раніше");
    expect(choices(c)[0]).toHaveLength(2);
    expect(within(c).queryByRole("button", { name: "Підтвердити" })).toBeNull();
    expect(within(c).queryByRole("button", { name: "Змінити" })).toBeNull();
  });

  /** As the server sends it: the mark with no answers. */
  const differs = (field: string) => ({ field, mark: "differs-this-time", answers: {} });
  const nothingFilled = (c: HTMLElement) => {
    within(c).getByText("цього разу інакше");
    expect(chosen(c)).toHaveLength(0);
    expect(c.querySelector(".imp-card-filled")).toBeNull();
    expect(c.textContent).not.toMatch(/як у попередньому файлі|answer\.|importCard/);
    expect(within(c).queryByRole("button", { name: "Підтвердити" })).toBeNull();
    expect(within(c).queryByRole("button", { name: "Змінити" })).toBeNull();
    expect(apply().getAttribute("aria-disabled")).toBe("true");
  };

  it("ENG-09@engine AC10: the direction that differs this time is not filled in — the card says so over both variants", async () => {
    const shared = variantsOf(["dmy"], ["as-marked", "reversed"]);
    const reading = readingOf([{ field: "direction", variants: shared }], memoryOf(differs("direction")));
    show(api({ reading }).client);
    const c = await card();
    expect(choices(c)[0]).toHaveLength(2);
    nothingFilled(c);
  });

  it("ENG-09@engine AC10: the direction settled inside another field's variants is marked on that field's row", async () => {
    const amount = (column: string, value: "as-marked" | "reversed") => ({
      answers: {
        tables: { "0": { roles: { amount: Number(column) }, direction: [{ field: "table", value }] } },
      },
      reads: [readOf(1, "2024-04-03", column === "2" ? "20" : "18.4", value === "as-marked" ? "-20" : "20")],
    });
    const reading = readingOf(
      [
        { field: "date-order", variants: [fieldD("dmy"), fieldD("mdy")] },
        { field: "amount", variants: [amount("2", "as-marked"), amount("3", "reversed")] },
      ],
      memoryOf(differs("direction")),
    );
    show(api({ reading }).client);
    const c = await card();
    const marked = within(c).getByText("цього разу інакше").closest(".imp-card-field")!;
    within(marked as HTMLElement).getByRole("heading", { level: 4, name: /сум/i });
    expect(choices(c)).toHaveLength(2);
    nothingFilled(c);
  });

  it("ENG-09@engine: edge case 5 — a date order that differs this time shows both variants, none chosen", async () => {
    const reading = readingOf(
      [{ field: "date-order", variants: [fieldD("dmy"), fieldD("mdy")] }],
      memoryOf(differs("date-order")),
    );
    show(api({ reading }).client);
    const c = await card();
    expect(choices(c)[0]).toHaveLength(2);
    expect(plain(c.textContent)).toMatch(/3 квіт\. 2024[^]*4 бер\. 2024/);
    nothingFilled(c);
  });

  it("ENG-09@engine AC14: a card filled from memory that was not compared says so in words, once", async () => {
    const offer = (field: string, answers: (typeof JOINT)[number]["answers"]) => ({
      field,
      mark: "as-previous",
      answers,
    });
    const reading = (checked: boolean | undefined, mark = "as-previous") => {
      const memory = memoryOf(
        { ...offer("date-order", fieldD("mdy").answers), mark },
        { ...offer("amount", fieldA("3", "18.4").answers), mark },
      );
      return readingOf(
        [
          { field: "date-order", variants: [fieldD("dmy"), fieldD("mdy")] },
          { field: "amount", variants: [fieldA("2", "20"), fieldA("3", "18.4")] },
        ],
        { remembered: memory.remembered!.map((r) => ({ ...r, ...(checked !== undefined && { checked }) })) },
      );
    };
    const caption = "не звірено з попередніми транзакціями";
    show(api({ reading: reading(false) }).client);
    let c = await card();
    expect(c.querySelectorAll(".imp-card-filled")).toHaveLength(2);
    expect(within(c).getAllByText(caption)).toHaveLength(1);
    // Checked, not told either way, and nothing filled: no caption.
    for (const other of [reading(true), reading(undefined), reading(false, "format-changed")]) {
      cleanup();
      show(api({ reading: other }).client);
      c = await card();
      expect(within(c).queryByText(caption)).toBeNull();
    }
  });

  it("ENG-08@engine AC5: the date order unanswered — no variant is chosen and «Застосувати» is unavailable with its reason", async () => {
    show(
      api({ reading: readingOf([{ field: "date-order", variants: [fieldD("dmy"), fieldD("mdy")] }]) }).client,
    );
    const c = await card();
    expect(choices(c)[0]).toHaveLength(2);
    expect(chosen(c)).toHaveLength(0);
    expect(apply().getAttribute("aria-disabled")).toBe("true");
    expect(reasonOfApply()).toBe("Підтвердьте, як читати файл");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("ENG-08@engine AC6: two columns fit the amount — two sums, neither chosen, and «Застосувати» is unavailable", async () => {
    show(
      api({ reading: readingOf([{ field: "amount", variants: [fieldA("2", "20"), fieldA("3", "18.4")] }]) })
        .client,
    );
    const c = await card();
    expect(choices(c)[0]!.map((x) => /витрата [^,]+,\d\d €/.exec(x)![0])).toEqual([
      "витрата 20,00 €",
      "витрата 18,40 €",
    ]);
    expect(chosen(c)).toHaveLength(0);
    expect(apply().getAttribute("aria-disabled")).toBe("true");
    expect(reasonOfApply()).toBe("Підтвердьте, як читати файл");
  });

  it("ENG-08@engine AC11: a file that proves every field has no card and no further request; «Застосувати» is available", async () => {
    const { client, calls } = api({ reading: readingOf([]) });
    show(client);
    await title(/^Питань немає$/);
    expect(document.querySelector("section.imp-q")).toBeNull();
    expect(apply().getAttribute("aria-disabled")).not.toBe("true");
    // Its reading is read once, for the card of its rows; nothing else of it is asked.
    expect(calls.filter((x) => x.path.endsWith("/reading"))).toHaveLength(1);
    expect(calls.filter((x) => x.path.endsWith("/reading/rows"))).toEqual([]);
  });

  it("ENG-08@engine: edge case 5 — the date order and the year stand apart on one screen", async () => {
    show(
      api({
        reading: readingOf([
          { field: "date-order", variants: [fieldD("dmy"), fieldD("mdy")] },
          {
            field: "year",
            variants: [
              { answers: { tables: { "0": { year: 2023 } } }, reads: [readOf(1, "2023-04-03", "12.50")] },
              { answers: { tables: { "0": { year: 2024 } } }, reads: [readOf(1, "2024-04-03", "12.50")] },
            ],
          },
        ]),
      }).client,
    );
    const c = await card();
    expect(
      within(c)
        .getAllByRole("heading", { level: 4 })
        .map((h) => h.textContent),
    ).toEqual(["Коли була транзакція?", "Який це рік?"]);
    await title(/^2 питання перед застосуванням$/);
  });

  it("ENG-08@engine: edge case 6 — no one row serves both fields — the variants show two rows, each for its own", async () => {
    const reading = readingOf([
      {
        field: "date-order",
        variants: [
          { ...fieldD("dmy"), reads: [readOf(1, "2024-04-03", "0"), readOf(2, "2024-04-04", "5")] },
          { ...fieldD("mdy"), reads: [readOf(1, "2024-03-04", "0"), readOf(2, "2024-04-04", "5")] },
        ],
      },
    ]);
    show(api({ reading }).client);
    const c = await card();
    await waitFor(() => expect(fileRows(c)).toContain("04.04.2024 · Market · 1.234"));
    expect(fileRows(c)).toContain("03.04.2024 · Netflix · 12.50");
  });
});

describe("ENG-08@engine: rows, sums and fields of the same name", () => {
  it("ENG-08@engine: edge case 6 — two fields with rows of their own say each its row", async () => {
    const reading = readingOf([
      { field: "date-order", variants: [fieldD("dmy"), fieldD("mdy")] },
      {
        field: "number",
        variants: (["comma", "dot"] as const).map((number) => ({
          answers: { tables: { "0": { number } } },
          reads: [readOf(2, "2024-04-04", number === "comma" ? "1.234" : "1234")],
        })),
      },
    ]);
    show(api({ reading }).client);
    const c = await card();
    const [dates, numbers] = choices(c);
    expect(dates!.every((x) => x.startsWith("3 квіт") || x.startsWith("4 бер"))).toBe(true);
    expect(numbers).toEqual(["1,234 €", "1 234,00 €"]);
    await waitFor(() => expect(fileRows(c)).toContain("04.04.2024 · Market · 1.234"));
    expect(fileRows(c)).toContain("03.04.2024 · Netflix · 12.50");
  });

  it("ENG-08@engine FR2: a sum that is not a decimal is shown as the text it came as", async () => {
    const variants = (["dmy", "mdy"] as const).map((order) => {
      const read = fieldD(order).reads![0]!;
      return {
        ...fieldD(order),
        reads: [
          {
            ...read,
            magnitude: "…9012.50",
            amount: "-…9012.50",
            fee: "…2222",
            balance: "…1111",
            original: { amount: "…3333", currency: "USD" },
          },
        ],
      };
    });
    show(api({ reading: readingOf([{ field: "date-order", variants }]) }).client);
    const [group] = choices(await card());
    expect(group).toHaveLength(2);
    for (const sum of ["…9012.50", "…2222", "…3333"]) expect(group![0]).toContain(sum);
  });

  it("ENG-08@engine FR8: two state words remembered are confirmed together, each shown with its row", async () => {
    const user = userEvent.setup();
    const of = (value: string) => ({ tables: { "0": { states: [{ value, meaning: "void" as const }] } } });
    const reading = readingOf(
      ["X", "Y"].map((value, at) => ({
        field: "state",
        example: at + 1,
        variants: (["passed", "void"] as const).map((meaning) => ({
          answers: { tables: { "0": { states: [{ value, meaning }] } } },
        })),
      })),
      memoryOf({
        field: "state",
        mark: "as-previous",
        answers: {
          tables: { "0": { states: [...of("X").tables["0"].states, ...of("Y").tables["0"].states] } },
        },
      }),
    );
    // One entry per word, as two tables of the memory would not say it: each field takes its own.
    const two = {
      ...reading,
      remembered: [
        {
          ...reading.remembered![0]!,
          fields: ["X", "Y"].map((v) => ({ field: "state", mark: "as-previous" as const, answers: of(v) })),
        },
      ],
    };
    const { client, calls } = api({ reading: two });
    show(client);
    const c = await card();
    // Two fields of one heading are told apart by their number.
    for (const n of [1, 2]) within(c).getByRole("button", { name: `Змінити: Чи пройшла транзакція? (${n})` });
    await waitFor(() => expect(fileRows(c)).toContain("04.04.2024 · Market · 1.234"));
    await user.click(within(c).getByRole("button", { name: "Підтвердити" }));
    await waitFor(() =>
      expect(answers(calls)).toEqual([
        {
          parseId: PARSE,
          set: {
            tables: { "0": { states: [...of("X").tables["0"].states, ...of("Y").tables["0"].states] } },
          },
        },
      ]),
    );
  });

  it("IMP-08@engine: a file read by the new engine is asked no date, number or sign question beside its card", async () => {
    const variants = variantsOf(["dmy"], ["as-marked", "reversed"]);
    const { client } = api(
      { reading: readingOf([{ field: "direction", variants }]) },
      {
        [`GET ${FILE}/review`]: () => ({
          status: 200,
          body: {
            counts: {
              rows: 3,
              states: { ok: 0, "needs-review": 0, "needs-clarification": 0, error: 0, excluded: 0 },
              changed: 0,
              signUnconfirmed: 3,
            },
            signGroup: { rows: 3, action: null },
            analysis: { columns: [], dates: null, numbers: null, sign: null },
          },
        }),
      },
    );
    show(client);
    await card();
    await title(/^1 питання перед застосуванням$/);
    expect(document.querySelectorAll("section.imp-q")).toHaveLength(1);
  });

  it("IMP-08@engine: «Пропустити всі рядки» does not take the rows of a file whose card waits", async () => {
    const rows = (fileId: string) => ({ fileId, rows: [2, 3], leftOut: [] });
    const account = (fileId: string) => ({
      fileId,
      accountId: null,
      name: null,
      rows: 2,
      sums: [],
      unknownAmountRows: 2,
      unknownCurrencyRows: 0,
    });
    const others = ["00000000-0000-4000-8000-0000000000f2", "00000000-0000-4000-8000-0000000000f3"];
    const files = [F1, ...others];
    const { client } = api(
      { reading: joint(), account: "00000000-0000-4000-8000-0000000000c1" },
      {
        [`GET /v1/import/batches/${BATCH}/error-rows`]: () => ({
          status: 200,
          body: { rowCount: 6, files: files.map(rows), accounts: files.map(account) },
        }),
      },
    );
    show(client);
    await card();
    // Six rows with an error in three files; the two of the waiting file are not offered to be skipped.
    const skip = await screen.findByRole("button", { name: /Пропустити/ });
    expect(plain(skip.textContent)).toBe("Пропустити всі рядки з помилкою (4 рядки)");
  });
});

describe("IMP-05@engine, IMP-08@engine: the questions of the card", () => {
  it("IMP-05@engine AC6: a number that reads two ways is one question with the row in both readings, posted for the column", async () => {
    const user = userEvent.setup();
    const variants = [
      { answers: { tables: { "0": { number: "comma" } } }, reads: [readOf(2, "2024-04-04", "1.234")] },
      { answers: { tables: { "0": { number: "dot" } } }, reads: [readOf(2, "2024-04-04", "1234")] },
    ];
    const { client, calls } = api({ reading: readingOf([{ field: "number", variants }]) });
    show(client);
    const c = await card();
    expect(choices(c)[0]!.map((x) => /витрата (.+?) €/.exec(x)![1])).toEqual(["1,234", "1 234,00"]);
    await title(/^1 питання перед застосуванням$/);
    await user.click(within(c).getByRole("button", { name: /234,00/ }));
    await waitFor(() => expect(answers(calls)).toEqual([{ parseId: PARSE, set: variants[1]!.answers }]));
  });

  it("IMP-08@engine AC1: «03.04.2024» with no proof of the order shows both days, none chosen, and «Застосувати» waits", async () => {
    show(
      api({ reading: readingOf([{ field: "date-order", variants: [fieldD("dmy"), fieldD("mdy")] }]) }).client,
    );
    const c = await card();
    const [group] = choices(c);
    expect(group![0]).toMatch(/^3 квіт\. 2024/);
    expect(group![1]).toMatch(/^4 бер\. 2024/);
    expect(chosen(c)).toHaveLength(0);
    expect(apply().getAttribute("aria-disabled")).toBe("true");
    expect(reasonOfApply()).toBe("Підтвердьте, як читати файл");
  });

  it("IMP-08@engine: the direction is «витрата» or «надходження» of the sum; the rows that wait for it are not «rows that cannot be imported»", async () => {
    const variants = variantsOf(["dmy"], ["as-marked", "reversed"]);
    show(api({ reading: readingOf([{ field: "direction", variants }]), errors: 3 }).client);
    const c = await card();
    expect(choices(c)[0]).toEqual(["Витрата 12,50 €", "Надходження 12,50 €"]);
    await title(/^1 питання перед застосуванням$/);
    expect(screen.queryByRole("button", { name: "Пропустити ці рядки" })).toBeNull();
  });

  it("ENG-08@engine: an answer that opens a field again marks it «потрібно підтвердити знову»", async () => {
    const user = userEvent.setup();
    const direction = readingOf([
      { field: "direction", variants: variantsOf(["dmy"], ["as-marked", "reversed"]) },
    ]);
    show(
      api({
        reading: readingOf([{ field: "amount", variants: [fieldA("2", "20"), fieldA("3", "18.4")] }]),
        after: direction,
        reopened: [{ table: 0, field: "direction" }],
      }).client,
    );
    await user.click(within(await card()).getByRole("button", { name: /18,40/ }));
    await screen.findByText("потрібно підтвердити знову");
    const c = await card();
    await waitFor(() => expect(document.activeElement).toBe(within(c).getByRole("heading", { level: 3 })));
  });

  // The server names the answer it dropped; the reading asks again under the name of the field.
  const dates = () => ({ field: "date-order", variants: [fieldD("dmy"), fieldD("mdy")] });
  const amounts = () => ({ field: "amount", variants: [fieldA("2", "20"), fieldA("3", "18.4")] });
  const balanceSign = () => ({
    field: "balance-sign",
    variants: (["debt", "money"] as const).map((moneyOrDebt) => ({
      answers: { tables: { "0": { moneyOrDebt } } },
    })),
  });
  it.each([
    ["dateOrder", amounts, dates],
    ["roles", dates, amounts],
    ["moneyOrDebt", dates, balanceSign],
  ])(
    "ENG-08@engine FR 7: the answer «%s» reopened by a later one marks its field «потрібно підтвердити знову»",
    async (answer, first, again) => {
      const user = userEvent.setup();
      show(
        api({
          reading: readingOf([first()]),
          after: readingOf([again()]),
          reopened: [{ table: 0, field: answer }],
        }).client,
      );
      await user.click(within(await card()).getAllByRole("button", { name: /2024|18,40/ })[0]!);
      await screen.findByText("потрібно підтвердити знову", undefined, { timeout: 3000 });
    },
  );
});

describe("ENG-08@engine: the states and the ways out", () => {
  it("ENG-08@engine: a file read again meanwhile (409) is loaded anew and says so", async () => {
    const user = userEvent.setup();
    const { client, calls } = api({ reading: joint(), answer: () => problem(409, "BATCH_STATE_CONFLICT") });
    show(client);
    await user.click(within(await card()).getAllByRole("button", { name: /Netflix/ })[0]!);
    await screen.findByText(/Файл тим часом перечитано/);
    await waitFor(() => expect(calls.filter((x) => x.path.endsWith("/reading"))).toHaveLength(2));
  });

  it("ENG-08@engine: another failure keeps the card with the reason and «Спробувати ще раз»", async () => {
    const user = userEvent.setup();
    const { client, calls } = api({ reading: joint(), answer: () => problem(500, "INTERNAL") });
    show(client);
    await user.click(within(await card()).getAllByRole("button", { name: /Netflix/ })[1]!);
    await screen.findByText("Відповідь не збережено. Спробуйте ще раз.");
    expect(choices(await card())[0]).toHaveLength(4);
    await user.click(screen.getByRole("button", { name: "Спробувати ще раз" }));
    await waitFor(() => expect(answers(calls)).toHaveLength(2));
    expect(answers(calls)[1]).toEqual({ parseId: PARSE, set: JOINT[1]!.answers });
  });

  it("ENG-08@engine: the whole card is answered with the keyboard alone, and moving over the variants answers nothing", async () => {
    const user = userEvent.setup();
    const { client, calls } = api({ reading: joint() });
    show(client);
    const buttons = within(await card()).getAllByRole("button", { name: /Netflix/ });
    buttons[0]!.focus();
    await user.keyboard("{ArrowRight}");
    await user.tab();
    expect(document.activeElement).toBe(buttons[1]);
    expect(answers(calls)).toEqual([]);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(answers(calls)).toHaveLength(1));
  });

  it("ENG-08@engine FR9: an account of another currency than the file's names both and leads to «Рахунки»", async () => {
    show(
      api({
        reading: readingOf([
          { field: "account-currency", variants: [], contradiction: { chosen: "EUR", file: ["USD"] } },
        ]),
      }).client,
    );
    const c = await card();
    expect(c.textContent).toContain("Ви обрали рахунок у EUR, а у файлі є USD.");
    expect(within(c).getByRole("link", { name: "Рахунки" }).getAttribute("href")).toContain("accounts");
    expect(within(c).queryByRole("group")).toBeNull();
  });

  it("ENG-08@engine FR2: a field without variants has one «Виправити правила» — under its note, not again in the footer", async () => {
    show(api({ reading: readingOf([{ field: "fee", variants: [] }]) }).client);
    const c = await card();
    expect(c.textContent).toContain("Натисніть «Виправити правила»");
    expect(within(c).getAllByRole("link", { name: "Виправити правила" })).toHaveLength(1);
  });

  it("ENG-08@engine FR16: a file read the old way asks for no reading and shows no card", async () => {
    const { client, calls } = api({ reading: null });
    show(client);
    await title(/^Питань немає$/);
    expect(calls.filter((x) => x.path.includes("/reading"))).toEqual([]);
  });

  /** A file whose rows the review lists as errors, next to its waiting card. */
  const errorRow = (row: number) => ({
    row,
    state: "error",
    decision: null,
    changed: false,
    signUnconfirmed: false,
    sign: null,
    reading: null,
    issue: "unreadable",
    issueDetail: null,
    unread: null,
    bankStatus: null,
    flags: [],
    account: null,
  });

  it("ENG-08@engine: while the card waits its error rows are not asked about and nothing skips them", async () => {
    show(
      api(
        { reading: joint(), account: "00000000-0000-4000-8000-0000000000c1" },
        {
          [`GET ${FILE}/review/rows`]: (_c, u) => ({
            status: 200,
            body: {
              items: u.searchParams.get("filter") === "error" ? [errorRow(2), errorRow(3)] : [],
              nextCursor: null,
            },
          }),
        },
      ).client,
    );
    await card();
    await title(/^1 питання перед застосуванням$/);
    expect(screen.queryByRole("button", { name: /Пропустити/ })).toBeNull();
  });

  it.each([
    ["no typed row", [], []],
    [
      "a typed row",
      [{ decision: { kind: "row-fields", fileId: F1, row: 2, fields: { amount: "-1" } } }],
      ["error"],
    ],
  ])(
    "ENG-08@engine: a file whose card waits pages through no error rows but for %s, and reads them once answered",
    async (_name, decisions, waiting) => {
      const user = userEvent.setup();
      const asked: string[] = [];
      show(
        api(
          { reading: joint() },
          {
            [`GET /v1/import/batches/${BATCH}/decisions`]: () => ({
              status: 200,
              body: { decisions, nextCursor: null },
            }),
            [`GET ${FILE}/review/rows`]: (_c, u) => {
              asked.push(u.searchParams.get("filter")!);
              return { status: 200, body: { items: [], nextCursor: null } };
            },
          },
        ).client,
      );
      const c = await card();
      expect(asked.filter((f) => f === "error" || f === "excluded")).toEqual(waiting);
      await user.click(within(c).getAllByRole("button", { name: /Netflix/ })[0]!);
      await waitFor(() => expect(asked).toContain("excluded"));
      expect(asked).toContain("error");
    },
  );

  it("ENG-08@engine: after «Змінити» the focus is on the first variant of its field", async () => {
    const user = userEvent.setup();
    const reading = readingOf(
      [{ field: "date-order", variants: [fieldD("dmy"), fieldD("mdy")] }],
      memoryOf({ field: "date-order", mark: "as-previous", answers: fieldD("mdy").answers }),
    );
    show(api({ reading }).client);
    const c = await card();
    await user.click(within(c).getByRole("button", { name: "Змінити" }));
    const group = within(c).getByRole("group");
    expect(document.activeElement).toBe(within(group).getAllByRole("button")[0]);
  });

  it("ENG-08@engine FR8: a held Enter on «Змінити» opens the variants and answers nothing", async () => {
    const user = userEvent.setup();
    const reading = readingOf(
      [{ field: "date-order", variants: [fieldD("dmy"), fieldD("mdy")] }],
      memoryOf({ field: "date-order", mark: "as-previous", answers: fieldD("mdy").answers }),
    );
    const { client, calls } = api({ reading });
    show(client);
    const c = await card();
    within(c).getByRole("button", { name: "Змінити" }).focus();
    await user.keyboard("{Enter>3/}");
    expect(choices(c)[0]).toHaveLength(2);
    expect(answers(calls)).toEqual([]);
  });

  it("ENG-08@engine FR7: an answer that dropped the typed sums says so, and the note stays over the re-read", async () => {
    const user = userEvent.setup();
    const { client, calls } = api({
      reading: joint(),
      after: joint(),
      reopened: [{ table: 0, field: "debited" }],
    });
    show(client);
    await user.click(within(await card()).getAllByRole("button", { name: /Netflix/ })[0]!);
    await waitFor(() => expect(calls.filter((c) => c.path.endsWith("/reading")).length).toBe(2));
    const note = (await screen.findByText("Вписані суми більше не діють")).closest('[role="status"]')!;
    expect(note.textContent).toContain("знову серед пропущених. Впишіть суми ще раз.");
    expect(note.textContent).not.toMatch(/\d/);
  });

  it("ENG-08@engine FR7: a refusal because nothing would be left to import says so and offers no retry", async () => {
    const user = userEvent.setup();
    const refused = problem(422, "IMPORT_REPARSE_REFUSED") as { status: number; body: object };
    const answer = () => ({ ...refused, body: { ...refused.body, rejection: { code: "NO_TRANSACTIONS" } } });
    show(api({ reading: joint(), answer }).client);
    await user.click(within(await card()).getAllByRole("button", { name: /Netflix/ })[0]!);
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("не лишиться що імпортувати");
    expect(alert.textContent).toContain("приберіть файл на кроці «Файли»");
    expect(screen.queryByRole("button", { name: "Спробувати ще раз" })).toBeNull();
  });

  it("ENG-08@engine: after an answer that failed the focus is on «Спробувати ще раз»", async () => {
    const user = userEvent.setup();
    show(api({ reading: joint(), answer: () => problem(500, "INTERNAL") }).client);
    await user.click(within(await card()).getAllByRole("button", { name: /Netflix/ })[1]!);
    const retry = await screen.findByRole("button", { name: "Спробувати ще раз" });
    await waitFor(() => expect(document.activeElement).toBe(retry));
  });

  it.each([
    ["the badge of a reopened field", undefined, "потрібно підтвердити знову"],
    [
      "the word of a file read again",
      () => problem(409, "BATCH_STATE_CONFLICT"),
      /Файл тим часом перечитано/,
    ],
  ])("ENG-08@engine: loading the step anew drops %s", async (_name, answer, old) => {
    const user = userEvent.setup();
    let reads = 0;
    show(
      api(
        { reading: joint(), after: joint(), reopened: [{ table: 0, field: "direction" }], answer },
        {
          [`GET /v1/import/batches/${BATCH}/decisions`]: () =>
            ++reads === 2
              ? problem(500, "INTERNAL")
              : { status: 200, body: { decisions: [], nextCursor: null } },
        },
      ).client,
    );
    await user.click(within(await card()).getAllByRole("button", { name: /Netflix/ })[0]!);
    await user.click(await screen.findByRole("button", { name: "Спробувати ще раз" }));
    await card();
    expect(screen.queryByText(old)).toBeNull();
  });

  it("ENG-08@engine: while the card waits the original offers no row to be typed in", async () => {
    const user = userEvent.setup();
    show(api({ reading: joint() }).client);
    await user.click(within(await card()).getByRole("button", { name: /Відкрити файл «synthetic.csv»/ }));
    const pane = await screen.findByRole("complementary", { name: "Оригінал файлу" });
    await within(pane).findByText("Market");
    expect(within(pane).queryAllByRole("button", { name: /[Вв]писати/ })).toHaveLength(0);
  });

  /** Two files, each with its own card and parse. */
  const twoFiles = (over: Record<string, (c: Call, u: URL) => Reply | Promise<Reply>> = {}) => {
    const G = "00000000-0000-4000-8000-0000000000f2";
    const gFile = `/v1/import/batches/${BATCH}/files/${G}`;
    const gParse = "00000000-0000-4000-8000-0000000000a2";
    const ok = (body: unknown): Reply => ({ status: 200, body });
    const parsed = (fileId: string) => ({
      fileId,
      state: "parsed",
      accountId: null,
      rowCount: 3,
      checks: {
        currency: "EUR",
        flags: [],
        engine: {
          open: joint().open.map(({ field, table }) => ({ field, table })),
          review: null,
          systemAnswered: 0,
        },
      },
    });
    const listed = (id: string, position: number, fileName: string) => ({
      id,
      position,
      fileName,
      status: "accepted",
      format: "csv",
    });
    const { client, calls } = api(
      { reading: joint() },
      {
        [`GET /v1/import/batches/${BATCH}`]: () =>
          ok({
            id: BATCH,
            state: "needs-review",
            version: 1,
            files: { accepted: 2, rejected: 0 },
            fileList: [listed(F1, 1, "synthetic.csv"), listed(G, 2, "second.csv")],
          }),
        [`GET /v1/import/batches/${BATCH}/parse`]: () =>
          ok({
            batch: { id: BATCH, state: "needs-review" },
            progress: { pending: 0, parsed: 2, failed: 0 },
            files: [parsed(F1), parsed(G)],
          }),
        [`GET ${gFile}/review`]: () =>
          ok({
            counts: {
              rows: 3,
              states: { ok: 0, "needs-review": 0, "needs-clarification": 0, error: 0, excluded: 0 },
              changed: 0,
              signUnconfirmed: 0,
            },
            signGroup: { rows: 0, action: null },
            analysis: { columns: [], dates: null, numbers: null, sign: null },
          }),
        [`GET ${gFile}/review/rows`]: () => ok({ items: [], nextCursor: null }),
        [`GET ${gFile}/duplicates`]: () => ok({ items: [], nextCursor: null }),
        [`GET ${gFile}/rows`]: () => ok({ items: [], nextCursor: null }),
        [`GET ${gFile}/comparison`]: () =>
          ok({
            reimport: false,
            rows: [],
            missing: [],
            counts: { all: 0, changed: 0, new: 0, missing: 0, unchanged: 0 },
          }),
        [`GET ${gFile}/review/original`]: () =>
          ok({ page: 1, pages: 1, lines: 0, headerRow: 1, columns: 0, width: 0, rows: [] }),
        [`GET ${gFile}/reading`]: () => ok({ reading: { ...joint(), parseId: gParse } }),
        [`POST ${gFile}/reading/answers`]: () => ok({ state: "needs-review", parseId: gParse, reopened: [] }),
        ...over,
      },
    );
    return { client, calls, gFile, gParse };
  };

  const secondCard = async () =>
    (await screen.findByText("second.csv", { selector: "p bdi" })).closest("section") as HTMLElement;

  it("ENG-08@engine: with two cards the answer goes to the file it was given for, with that file's parse", async () => {
    const user = userEvent.setup();
    const { client, calls, gFile, gParse } = twoFiles();
    show(client);
    const second = (await screen.findByText("second.csv", { selector: "p bdi" })).closest(
      "section",
    ) as HTMLElement;
    await user.click(within(second).getAllByRole("button", { name: /Netflix/ })[1]!);
    await waitFor(() => expect(answers(calls)).toEqual([{ parseId: gParse, set: JOINT[1]!.answers }]));
    expect(calls.filter((c) => c.method === "POST").map((c) => c.path)).toEqual([`${gFile}/reading/answers`]);
  });

  it("ENG-08@engine: after the file was read again the old answer is not offered to be sent to the new reading", async () => {
    const user = userEvent.setup();
    let current: Reading = joint();
    let cells = ["old cell"];
    const others = ["00000000-0000-4000-8000-0000000000f2", "00000000-0000-4000-8000-0000000000f3"];
    const { client, calls } = api(
      { reading: joint(), answer: () => problem(500, "INTERNAL") },
      {
        [`GET ${FILE}/reading`]: () => ({ status: 200, body: { reading: current } }),
        [`GET ${FILE}/review/original`]: () => ({
          status: 200,
          body: {
            page: 1,
            pages: 1,
            lines: 2,
            headerRow: 1,
            columns: 1,
            width: 1,
            rows: [{ row: 2, cells }],
          },
        }),
        [`GET /v1/import/batches/${BATCH}/error-rows`]: () => ({
          status: 200,
          body: {
            rowCount: 4,
            files: others.map((fileId) => ({ fileId, rows: [2, 3], leftOut: [] })),
            accounts: [],
          },
        }),
        [`POST /v1/import/batches/${BATCH}/decisions`]: () => ({ status: 200, body: { decisions: [] } }),
        "GET /v1/accounts": () => ({ status: 200, body: { items: [], nextCursor: null } }),
      },
    );
    show(client);
    await user.click(within(await card()).getAllByRole("button", { name: /Netflix/ })[1]!);
    await screen.findByRole("button", { name: "Спробувати ще раз" });
    // Another tab reads the file again; this page re-reads the step in place after other files' rows are skipped.
    current = { ...joint(), parseId: "00000000-0000-4000-8000-0000000000a2" };
    cells = ["new cell"];
    await user.click(await screen.findByRole("button", { name: /Пропустити всі/ }));
    const dialog = await screen.findByRole("dialog");
    await user.click(
      within(dialog)
        .getAllByRole("button", { name: /Пропустити/ })
        .at(-1)!,
    );
    await waitFor(() => expect(calls.filter((x) => x.path.endsWith("/reading")).length).toBeGreaterThan(1));
    await waitFor(async () => expect((await card()).textContent).toContain("new cell"));
    expect(screen.queryByRole("button", { name: "Спробувати ще раз" })).toBeNull();
  });

  /** A reply the test sends when it chooses to. */
  const held = () => {
    let send!: (reply: Reply) => void;
    const reply = new Promise<Reply>((resolve) => (send = resolve));
    return { reply, send };
  };

  it("ENG-08@engine: after an answer the card takes no other one until the new reading has come", async () => {
    const user = userEvent.setup();
    const again = held();
    let reads = 0;
    const { client, calls } = api(
      { reading: joint(), after: joint() },
      {
        [`GET ${FILE}/reading`]: () =>
          ++reads === 1 ? { status: 200, body: { reading: joint() } } : (again.reply as unknown as Reply),
      },
    );
    show(client);
    const variant = async () => within(await card()).getAllByRole("button", { name: /Netflix/ })[0]!;
    await user.click(await variant());
    await waitFor(() => expect(reads).toBe(2));
    await user.click(await variant());
    expect(answers(calls)).toHaveLength(1);
    expect((await card()).textContent).toContain("Зберігаємо");
    again.send({ status: 200, body: { reading: joint() } });
    await waitFor(async () => expect((await card()).textContent).not.toContain("Зберігаємо"));
  });

  it("ENG-08@engine: after a 409 the focus is on the card of the new reading", async () => {
    const user = userEvent.setup();
    let reads = 0;
    const { client } = api(
      { reading: joint(), answer: () => problem(409, "BATCH_STATE_CONFLICT") },
      {
        [`GET ${FILE}/reading`]: () => ({
          status: 200,
          body: {
            reading: {
              ...joint(),
              parseId: ++reads === 1 ? PARSE : "00000000-0000-4000-8000-0000000000a2",
            },
          },
        }),
      },
    );
    show(client);
    await user.click(within(await card()).getAllByRole("button", { name: /Netflix/ })[0]!);
    await waitFor(() => expect(reads).toBe(2));
    await waitFor(async () =>
      expect(document.activeElement).toBe(within(await card()).getByRole("heading", { level: 3 })),
    );
  });

  it("ENG-08@engine: an answer of one card that has come does not free another still on its way", async () => {
    const user = userEvent.setup();
    const [one, two] = [held(), held()];
    const { client, calls, gFile, gParse } = twoFiles({
      [`POST ${FILE}/reading/answers`]: () => one.reply,
      [`POST /v1/import/batches/${BATCH}/files/00000000-0000-4000-8000-0000000000f2/reading/answers`]: () =>
        two.reply,
    });
    show(client);
    const first = async () =>
      (await screen.findByText("synthetic.csv", { selector: "p bdi" })).closest("section") as HTMLElement;
    await secondCard();
    await user.click(within(await first()).getAllByRole("button", { name: /Netflix/ })[0]!);
    await user.click(within(await secondCard()).getAllByRole("button", { name: /Netflix/ })[0]!);
    one.send({ status: 200, body: { state: "needs-review", parseId: PARSE, reopened: [] } });
    await waitFor(async () => expect((await first()).textContent).not.toContain("Зберігаємо"));
    expect((await secondCard()).textContent).toContain("Зберігаємо");
    expect(calls.filter((c) => c.method === "POST").map((c) => c.path)).toContain(`${gFile}/reading/answers`);
    two.send({ status: 200, body: { state: "needs-review", parseId: gParse, reopened: [] } });
    await waitFor(async () => expect((await secondCard()).textContent).not.toContain("Зберігаємо"));
  });
});

/** A table's answers: what one remembered field of it carries. */
const tableOf = (answer: object): Answers => ({ tables: { "0": answer } });

describe("ENG-09@engine: the banner of a contradiction stands on the card of open questions too", () => {
  const field = (name: string, mark: string) => ({ field: name, answers: {}, mark });
  const reading = () =>
    readingOf(
      [{ field: "amount", variants: [fieldA("2", "20"), fieldA("3", "18.4")] }],
      memoryOf(field("date-order", "conflict"), field("amount", "format-changed")),
    );

  it("ENG-09@engine FR 3, FR 4: what the file proves otherwise is said on the card; the open field says its mark at its question", async () => {
    show(api({ reading: reading() }).client);
    const c = await card();
    const text = plain(c.textContent);
    expect(text).toContain("Цей файл читається інакше, ніж попередні: день і місяць");
    // The rows are not all read while the card asks: the words do not claim they are.
    expect(text).toContain(
      "Ми взяли те, що показує сам файл. Перевірте рядки після відповідей на запитання.",
    );
    expect(text).not.toContain("Ми прочитали файл");
    expect(text).not.toContain("тепер він читається інакше");
    within(c).getByText("вигляд файлу змінився");
  });
});

describe("ENG-09@engine: an answer that stands on the hints of the table (afterHints)", () => {
  const DATE = fieldD("mdy").answers;
  const AMOUNT = fieldA("2", "20").answers;
  const SIGN = tableOf({ direction: [{ field: "table", value: "as-marked" }] });
  const SAID = "мінус — витрата";
  const held = (field: string, answers: Answers, afterHints?: boolean) => ({
    field,
    mark: "as-previous",
    answers,
    ...(afterHints && { afterHints }),
  });
  const reading = (hinted = held("direction", SIGN, true), amount = held("amount", AMOUNT)) =>
    readingOf(
      [
        { field: "date-order", variants: [fieldD("dmy"), fieldD("mdy")] },
        { field: "amount", variants: [fieldA("2", "20"), fieldA("3", "18.4")] },
      ],
      memoryOf(held("date-order", DATE), amount, hinted),
    );
  const confirm = async (calls: Call[]) => {
    await userEvent.click(within(await card()).getByRole("button", { name: "Підтвердити" }));
    await waitFor(() => expect(answers(calls)).toHaveLength(1));
    return (answers(calls)[0] as { set: Answers }).set;
  };
  const both = mergedAnswers([DATE, AMOUNT]);

  it("ENG-09@engine AC1, FR 3: it is said in words as remembered, and the one «Підтвердити» sends it with the rest", async () => {
    const { client, calls } = api({ reading: reading() });
    show(client);
    const c = await card();
    expect(plain(c.textContent)).toContain(SAID);
    expect(within(c).getByRole("heading", { level: 4, name: "Це витрата чи надходження?" })).toBeTruthy();
    expect(within(c).getAllByText("як у попередньому файлі")).toHaveLength(3);
    expect(await confirm(calls)).toEqual(mergedAnswers([DATE, AMOUNT, SIGN]));
  });

  it("ENG-09@engine FR 3: after «Змінити» of another field of the table it is neither shown nor sent, by «Підтвердити» or by a tap", async () => {
    const first = api({ reading: reading() });
    show(first.client);
    const c = await card();
    await userEvent.click(within(c).getByRole("button", { name: "Змінити: Коли була транзакція?" }));
    expect(plain(c.textContent)).not.toContain(SAID);
    expect(await confirm(first.calls)).toEqual(AMOUNT);
    cleanup();

    const tapped = api({ reading: reading() });
    show(tapped.client);
    const again = await card();
    await userEvent.click(within(again).getByRole("button", { name: "Змінити: Коли була транзакція?" }));
    await userEvent.click(within(within(again).getByRole("group")).getAllByRole("button")[0]!);
    await waitFor(() =>
      expect(answers(tapped.calls)).toEqual([{ parseId: PARSE, set: fieldD("dmy").answers }]),
    );
  });

  it("ENG-09@engine FR 3: after «Змінити» a failed «Підтвердити» is not offered to be sent again with it", async () => {
    show(api({ reading: reading(), answer: () => problem(500, "INTERNAL") }).client);
    const c = await card();
    await userEvent.click(within(c).getByRole("button", { name: "Підтвердити" }));
    await within(c).findByRole("button", { name: "Спробувати ще раз" });
    await userEvent.click(within(c).getByRole("button", { name: "Змінити: Коли була транзакція?" }));
    expect(within(c).queryByRole("button", { name: "Спробувати ще раз" })).toBeNull();
  });

  it.each([
    [
      "another field of the table is not filled from memory",
      reading(undefined, { field: "amount", mark: "format-changed", answers: {} }),
      DATE,
    ],
    ["its answer has no words", reading(held("direction", tableOf({ roles: { note: 2 } }), true)), both],
    [
      "a part of its answer has no words",
      reading(held("direction", tableOf({ ...SIGN.tables!["0"], delimiter: ";" }), true)),
      both,
    ],
    [
      "it names a row the words do not",
      reading(held("direction", tableOf({ direction: [{ field: "row", row: 2, value: "out" }] }), true)),
      both,
    ],
    [
      "it answers another table too",
      reading(held("direction", { tables: { ...SIGN.tables, "7": { dateOrder: "dmy" } } }, true)),
      both,
    ],
    ["the server does not say it stands on hints", reading(held("direction", SIGN)), both],
  ])("ENG-09@engine FR 3: nothing is shown or sent when %s", async (_why, given, sent) => {
    const { client, calls } = api({ reading: given });
    show(client);
    expect(plain((await card()).textContent)).not.toContain(SAID);
    expect(await confirm(calls)).toEqual(sent);
  });
});

describe("ENG-09@engine FR 3: a hinted answer goes with the questions of its own table", () => {
  const sign = tableOf({ direction: [{ field: "table", value: "as-marked" }] });
  const held = (field: string, answers: Answers, afterHints = false) => ({
    field,
    mark: "as-previous",
    answers,
    ...(afterHints && { afterHints }),
  });
  const press = async (reading: Reading) => {
    const { client, calls } = api({ reading });
    show(client);
    await userEvent.click(within(await card()).getByRole("button", { name: "Підтвердити" }));
    await waitFor(() => expect(answers(calls)).toHaveLength(1));
    return (answers(calls)[0] as { set: Answers }).set;
  };

  it("ENG-09@engine FR 3: an unfilled question of another table does not hold it back", async () => {
    const other = { field: "amount", table: 7, variants: [fieldA("2", "20"), fieldA("3", "18.4")] };
    const reading = readingOf(
      [{ field: "date-order", variants: [fieldD("dmy"), fieldD("mdy")] }, other],
      memoryOf(held("date-order", fieldD("mdy").answers), held("direction", sign, true)),
    );
    expect(await press(reading)).toEqual(mergedAnswers([fieldD("mdy").answers, sign]));
  });

  it("ENG-09@engine FR 3: an unfilled question of the whole file holds it back", async () => {
    const whole = {
      field: "encoding",
      table: null,
      variants: ["utf-8", "windows-1251"].map((encoding, i) => ({
        ...fieldD(i ? "mdy" : "dmy"),
        answers: { encoding } as Answers,
      })),
    };
    const reading = readingOf(
      [{ field: "date-order", variants: [fieldD("dmy"), fieldD("mdy")] }, whole],
      memoryOf(held("date-order", fieldD("mdy").answers), held("direction", sign, true)),
    );
    expect(await press(reading)).toEqual(fieldD("mdy").answers);
  });
});
