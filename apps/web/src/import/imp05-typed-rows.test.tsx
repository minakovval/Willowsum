import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, plain, problem, resetAuthState, type Call, type Reply } from "../auth/testing.tsx";
import { importPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import { resetNewPairs } from "./newPairs.ts";
import { QuestionsStep } from "./QuestionsStep.tsx";
import { tellReadAgain } from "./readAgain.ts";
import { fieldsToSend, formOf, refusalOf } from "./typedFields.ts";
import { POLLING } from "./useImportStep.ts";

vi.setConfig({ testTimeout: 30_000 });

/** IMP-05@main-flows FR 7: a person types the fields of a row by hand on «Перевірка». Invented data only. */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const FILE = `/v1/import/batches/${BATCH}/files/${F1}`;

type Fields = Record<string, string>;
const readRow = (n: number) => ({
  row: n,
  date: "2024-04-05",
  valueDate: null,
  currency: "EUR",
  // Row 4 has no amount that reads.
  legs: n === 4 ? [] : [{ amount: "-38.10", currency: "EUR" }],
  fee: null,
  balance: null,
  original: null,
  rate: null,
  description: `Card payment ${n}`,
  counterparty: `Shop ${n}`,
  reference: null,
  currencyMark: null,
  flags: [],
});

interface Options {
  typed?: Record<number, Fields>;
  duplicates?: number[];
  answer?: (call: Call) => Reply | undefined;
  rows?: () => Reply | undefined;
}

function api(o: Options = {}) {
  const typed = new Map(Object.entries(o.typed ?? {}).map(([n, f]) => [Number(n), f]));
  const errors = () => (typed.get(4)?.["amount"] === undefined ? [4] : []);
  const originalOf = (n: number, field: string): string | null => {
    const r = readRow(n);
    if (field === "amount") return r.legs[0]?.amount ?? null;
    if (field === "currency") return r.currency;
    if (field === "date") return r.date;
    if (field === "description") return r.description;
    if (field === "counterparty") return r.counterparty;
    return null;
  };
  const handlers: Record<string, (c: Call, u: URL) => Reply> = {
    [`GET /v1/import/batches/${BATCH}`]: () => ({
      status: 200,
      body: {
        id: BATCH,
        name: null,
        state: "parsed",
        version: 1,
        createdAt: "2026-11-02T10:00:00Z",
        lastActionAt: "2026-11-02T10:00:00Z",
        applying: false,
        files: { accepted: 1, rejected: 0 },
        fileList: [
          {
            id: F1,
            position: 1,
            fileName: "statement.csv",
            status: "accepted",
            format: "csv",
            sizeBytes: 100,
            rejectionCode: null,
            createdAt: "2026-11-02T10:00:00Z",
            rejection: null,
          },
        ],
      },
    }),
    [`GET /v1/import/batches/${BATCH}/parse`]: () => ({
      status: 200,
      body: {
        batch: { id: BATCH, state: "parsed" },
        progress: { pending: 0, parsed: 1, failed: 0 },
        files: [
          {
            fileId: F1,
            position: 1,
            state: "parsed",
            refusal: null,
            recipe: null,
            accountId: "00000000-0000-4000-8000-000000000001",
            engineVersion: "1",
            rowCount: 6,
            checks: { currency: "EUR", flags: [] },
            history: null,
            previousFileId: null,
          },
        ],
      },
    }),
    [`GET /v1/import/batches/${BATCH}/readiness`]: () => ({
      status: 200,
      body: {
        ready: errors().length === 0,
        refusals: [],
        codes: [],
        files: [{ fileId: F1, balance: null, history: null, system: {}, openFlags: [] }],
      },
    }),
    [`GET /v1/import/batches/${BATCH}/decisions`]: () => ({
      status: 200,
      body: { decisions: [], nextCursor: null },
    }),
    [`POST /v1/import/batches/${BATCH}/decisions`]: (c) => {
      const refused = o.answer?.(c);
      if (refused) return refused;
      for (const d of (c.body as { decisions: { row: number; fields: Fields | null }[] }).decisions) {
        if (d.fields) typed.set(d.row, d.fields);
        else typed.delete(d.row);
      }
      return { status: 200, body: { version: 2, decisions: [], nextCursor: null } };
    },
    [`GET ${FILE}/review`]: () => ({
      status: 200,
      body: {
        counts: {
          rows: 6,
          states: { ok: 5, "needs-review": 0, "needs-clarification": 0, error: errors().length, excluded: 0 },
          changed: typed.size,
          signUnconfirmed: 0,
        },
        signGroup: { rows: 0, action: null },
        analysis: {
          table: { headerRow: 1, dataRows: 6, evidence: [] },
          columns: [],
          dates: null,
          numbers: null,
          sign: null,
          currency: { mode: "file", code: "EUR", evidence: [] },
        },
        encoding: null,
        delimiter: null,
      },
    }),
    [`GET ${FILE}/review/rows`]: (_c, u) => ({
      status: 200,
      body: {
        items:
          u.searchParams.get("filter") === "error"
            ? errors().map((row) => ({
                row,
                state: "error",
                decision: null,
                changed: false,
                signUnconfirmed: false,
                sign: null,
                reading: null,
                issue: "unreadable",
                issueDetail: null,
                unread: "no-amount",
                bankStatus: null,
                flags: [],
                account: null,
                fileRow: null,
              }))
            : [],
        nextCursor: null,
      },
    }),
    [`GET ${FILE}/rows`]: () =>
      o.rows?.() ?? {
        status: 200,
        body: { items: [1, 2, 3, 4, 5, 6].map(readRow), nextCursor: null },
      },
    [`GET ${FILE}/duplicates`]: () => ({
      status: 200,
      body: {
        items: (o.duplicates ?? []).map((row) => ({
          row,
          occurrence: 1,
          kind: "duplicate",
          transactionIds: ["00000000-0000-4000-8000-0000000000c1"],
          batchId: null,
          merge: false,
        })),
        nextCursor: null,
        accountId: "00000000-0000-4000-8000-000000000001",
        afterEarlierFile: false,
      },
    }),
    [`GET ${FILE}/review/original`]: () => ({
      status: 200,
      body: {
        page: 1,
        pages: 1,
        lines: 8,
        headerRow: 1,
        columns: 1,
        width: 1,
        rows: Array.from({ length: 8 }, (_, i) => ({ row: i + 1, cells: [`line ${i + 1}`] })),
      },
    }),
    [`GET ${FILE}/comparison`]: () => ({
      status: 200,
      body: {
        reimport: false,
        rows: [],
        missing: [],
        counts: { all: 0, changed: 0, new: 0, missing: 0, unchanged: 0 },
      },
    }),
    [`GET /v1/import/batches/${BATCH}/error-rows`]: () => ({
      status: 200,
      body: {
        rowCount: errors().length,
        files: [
          {
            fileId: F1,
            rows: errors(),
            leftOut: [],
            ...(typed.size > 0
              ? {
                  typed: [...typed].map(([row, f]) => ({
                    row,
                    fields: Object.entries(f).map(([field, value]) => ({
                      field,
                      value,
                      original: originalOf(row, field),
                    })),
                  })),
                }
              : {}),
          },
        ],
        accounts: [],
      },
    }),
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
const sent = (calls: Call[]) =>
  calls
    .filter((c) => c.method === "POST" && c.path.endsWith("/decisions"))
    .map((c) => (c.body as { decisions: unknown[] }).decisions[0]);
const button = (name: string) => screen.findByRole("button", { name });
const dialog = () => screen.findByRole("dialog");
const field = async (label: string) => within(await dialog()).findByLabelText(label, { selector: "input" });
const save = async () => userEvent.click(within(await dialog()).getByRole("button", { name: "Зберегти" }));
const applyButton = () => screen.getByText("Застосувати").closest("a, button") as HTMLElement;
const text = (e: Element) => plain(e.textContent ?? "");

beforeEach(() => {
  installMatchMedia();
  resetAuthState();
  resetNavigationSession();
  resetNewPairs();
  POLLING.ms = 1;
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("IMP-05@main-flows FR 7: typing a row by hand", () => {
  it("types the amount of a row with an error, marks it and moves it to the typed rows", async () => {
    const { client, calls } = api();
    show(client);
    await userEvent.click(await button("Вписати, рядок 4"));

    const d = await dialog();
    expect(text(d)).toContain("Помилка в рядку: немає суми.");
    expect(text(d)).not.toContain("Тут помилка");
    expect(text(d)).toContain("Впишіть усе, що списано чи зараховано, разом із комісією.");
    expect(text(d)).toContain("Віднімається, лише якщо у файлі вона окремо.");
    expect((await field("Отримувач / платник")) as HTMLInputElement).toHaveProperty("value", "Shop 4");
    expect(within(d).getByRole("button", { name: "Зберегти" }).getAttribute("aria-disabled")).toBe("true");

    await userEvent.type(await field("Сума"), "25,5");
    await userEvent.tab();
    expect(text(d)).toContain("Входить у вписану суму.");
    await save();

    await screen.findByRole("heading", { name: "Ви вписали вручну: 1" });
    // Only what the person changed, with the sign of an expense.
    expect(sent(calls)).toEqual([{ kind: "row-fields", fileId: F1, row: 4, fields: { amount: "-25.5" } }]);
    const list = screen.getByRole("list", { name: "Рядки, вписані вручну, файл statement.csv" });
    expect(text(list)).toContain("змінено вами");
    expect(text(list)).toContain("було не прочитано");
    await waitFor(() => expect(text(list)).toMatch(/стало.*25,50 €/));
    await waitFor(() => expect(applyButton().getAttribute("aria-disabled")).not.toBe("true"));
    expect(text(document.body)).toContain(
      "4 рядки прочитано без сумнівів, 1 вписано вами. Можна застосовувати.",
    );
    // The row's button in the typed block takes the focus the closed dialog had.
    await waitFor(() =>
      expect(document.activeElement).toBe(within(list).getByRole("button", { name: "Змінити, рядок 4" })),
    );
  });

  it("ENG-08@engine FR 16: the dialog closed by «Прочитайте файл ще раз» stays closed after the reading", async () => {
    const { client } = api();
    show(client);
    await userEvent.click(await button("Вписати, рядок 4"));
    await dialog();
    await act(async () => tellReadAgain(BATCH));
    const again = await button("Прочитати ще раз");
    await waitFor(() => expect(again.getAttribute("aria-disabled")).not.toBe("true"));
    await userEvent.click(again);
    await button("Вписати, рядок 4");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("CMP-02@ds FR 15: a description over 1000 characters is kept, and nothing is saved with it", async () => {
    const { client, calls } = api({ typed: { 4: { amount: "-25.50" } } });
    show(client);
    await userEvent.click(await button("Змінити, рядок 4"));
    const description = await field("Опис");
    fireEvent.change(description, { target: { value: "x".repeat(1001) } });
    await save();
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(sent(calls)).toEqual([]);
  });

  it("keeps the fields typed before and returns the read values", async () => {
    const { client, calls } = api({ typed: { 4: { amount: "-25.50" } } });
    show(client);
    await userEvent.click(await button("Змінити, рядок 4"));
    const description = await field("Опис");
    await userEvent.clear(description);
    await userEvent.type(description, "Lunch");
    await userEvent.click(within(await dialog()).getByRole("radio", { name: "Дохід" }));
    await save();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent(calls)).toEqual([
      { kind: "row-fields", fileId: F1, row: 4, fields: { amount: "25.5", description: "Lunch" } },
    ]);

    await userEvent.click(await button("Повернути прочитане, рядок 4"));
    await waitFor(() => expect(screen.queryByRole("heading", { name: /Ви вписали вручну/ })).toBeNull());
    expect(sent(calls)[1]).toEqual({ kind: "row-fields", fileId: F1, row: 4, fields: null });
    // The error is back, and the focus with it.
    await waitFor(() => expect(document.activeElement?.getAttribute("aria-label")).toBe("Вписати, рядок 4"));
  });

  it.each([
    ["FIELD_CURRENCY_INVALID", "Цю валюту не приймають на дату рядка."],
    ["FIELD_INVALID", "Це значення не прийнято."],
  ])("keeps what was typed when the server refuses it (%s)", async (issue, said) => {
    const { client } = api({
      answer: () => {
        const p = problem(422, "IMPORT_DECISION_INVALID") as { status: number; body: object };
        return {
          ...p,
          body: { ...p.body, errors: [{ in: "body", path: "decisions[0]", issue }] },
        } as Reply;
      },
    });
    show(client);
    await userEvent.click(await button("Вписати, рядок 4"));
    await userEvent.type(await field("Сума"), "7");
    await userEvent.tab();
    await save();
    await within(await dialog()).findByText((c) => c.includes(said));
    expect(((await field("Сума")) as HTMLInputElement).value).toContain("7");
    const at = issue === "FIELD_CURRENCY_INVALID" ? "Валюта" : "Сума";
    const invalid = within(await dialog())
      .getAllByLabelText(at)
      .some((e) => e.getAttribute("aria-invalid") === "true");
    expect(invalid).toBe(true);
  });

  it("says that a repeated row changes nothing recorded and what a new currency needs", async () => {
    const { client } = api({ duplicates: [4], typed: { 4: { amount: "-3", currency: "USD" } } });
    show(client);
    const list = await screen.findByRole("list", { name: /Рядки, вписані вручну/ });
    expect(text(list)).toContain("Вписані значення не змінюють записану транзакцію.");
    expect(text(list)).toContain("Якщо на рахунку немає гаманця USD");
    await userEvent.click(within(list).getByRole("button", { name: "Змінити, рядок 4" }));
    const d = await dialog();
    await within(d).findByLabelText("Опис");
    expect(text(d)).toContain("Вписані значення не змінюють записану транзакцію.");
    expect(text(d)).toContain("Якщо на рахунку немає гаманця USD");
  });

  it("offers any row of the original file, also one without an error", async () => {
    const { client, calls } = api();
    show(client);
    fireEvent.click(await button("Відкрити файл «statement.csv» на рядку цього питання"));
    const original = await screen.findByRole("complementary", { name: "Оригінал файлу" });
    // The header is not a row of the statement.
    await within(original).findByRole("button", { name: "Вписати, рядок 2" });
    expect(within(original).queryByRole("button", { name: "Вписати, рядок 1" })).toBeNull();
    await userEvent.click(within(original).getByRole("button", { name: "Вписати, рядок 2" }));
    expect(((await field("Отримувач / платник")) as HTMLInputElement).value).toBe("Shop 2");
    await userEvent.type(await field("Комісія"), "1");
    await userEvent.tab();
    await save();
    await screen.findByRole("heading", { name: "Ви вписали вручну: 1" });
    expect(sent(calls)).toEqual([{ kind: "row-fields", fileId: F1, row: 2, fields: { fee: "1" } }]);

    await userEvent.click(within(original).getByRole("button", { name: "Вписати, рядок 8" }));
    await within(await dialog()).findByText("У цьому рядку файлу немає транзакції.");
  });

  it("names typing under the closed «Застосувати» and refuses a too long amount before sending", async () => {
    const { client, calls } = api();
    show(client);
    await userEvent.click(await button("Вписати, рядок 4"));
    expect(text(document.body)).toContain("впишіть, чого бракує, або пропустіть їх у питанні вище.");
    await userEvent.type(await field("Сума"), "1".repeat(21));
    await userEvent.tab();
    await within(await dialog()).findByText((c) => c.includes("не більше 20 перед комою"));
    await save();
    expect(sent(calls)).toEqual([]);
  });

  it("offers another try when the row cannot be read", async () => {
    let fail = false;
    const { client } = api({ rows: () => (fail ? problem(500, "INTERNAL") : undefined) });
    show(client);
    const type = await button("Вписати, рядок 4");
    // The list is read; the dialog's own reading of the row then fails.
    fail = true;
    await userEvent.click(type);
    const d = await dialog();
    await within(d).findByText("Не вдалося прочитати рядок.");
    fail = false;
    await userEvent.click(within(d).getByRole("button", { name: /Спробувати/ }));
    await field("Сума");
  });
});

describe("IMP-05@main-flows FR 7: what the form sends", () => {
  const read = readRow(2);

  it("sends nothing for an unchanged form and a read amount retyped with zeros", () => {
    const start = formOf(read, {});
    expect(fieldsToSend(start, start, {})).toBeUndefined();
    expect(fieldsToSend(start, { ...start, amount: "38.100" }, {})).toBeUndefined();
  });

  it("returns a typed field to the read value when it is emptied", () => {
    const typed = { description: "Lunch" };
    const start = formOf(read, typed);
    expect(fieldsToSend(start, { ...start, description: "" }, typed)).toBeNull();
  });

  it("puts a precision refusal at the amount that was sent", () => {
    const p = problem(422, "READING_TOO_PRECISE") as { body: object };
    const out = { ok: false, kind: "problem", problem: p.body } as never;
    expect(refusalOf(out, { amount: "1.234" }, ["amount"])).toEqual({ at: "amount", issue: "precision" });
    expect(refusalOf(out, { fee: "1.234" }, ["fee"])).toEqual({ at: "fee", issue: "precision" });
  });
});
