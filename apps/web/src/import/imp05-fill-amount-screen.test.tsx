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
import { POLLING } from "./useImportStep.ts";

vi.setConfig({ testTimeout: 30_000 });

/** IMP-05@main-flows FR 10–12: empty amounts are filled from another column on «Перевірка». Invented data only. */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const ACCOUNT = "00000000-0000-4000-8000-000000000001";
const FILE = `/v1/import/batches/${BATCH}/files/${F1}`;
const PREVIEW = `POST ${FILE}/review/fill-amount/preview`;

interface Choice {
  column: number | null;
  currency: string | null;
}

interface Options {
  columns?: number;
  /** The wallets of the account the file is bound to. */
  wallets?: string[];
  stored?: Choice;
  preview?: (body: Partial<Choice>) => Reply | Promise<Reply> | undefined;
  decide?: () => Reply | Promise<Reply> | undefined;
  /** Over IMP-19 AC1: the unfiltered review rows are refused. */
  largeFile?: boolean;
  /** The filled rows the plan leaves unwritten without consent. */
  held?: Record<number, { importable: boolean; tx?: string }>;
  /** The rows already consented to («імпортувати все одно»). */
  consented?: number[];
}

const TX = "00000000-0000-4000-8000-0000000000a1";

const HEADERS: Record<number, string> = { 5: "SUM in EUR", 6: "Курсова сума" };

function api(o: Options = {}) {
  let choice: Choice | null = o.stored ?? null;
  const added: string[] = [];
  const own = new Map<number, string>((o.consented ?? []).map((row) => [row, "import-anyway"]));
  const errors = () => (choice ? [] : [3, 4]);
  const columns = Object.entries(HEADERS)
    .slice(0, o.columns ?? 2)
    .map(([column, header]) => ({ column: Number(column), header, rows: column === "5" ? 2 : 1 }));
  const example = (row: number, currency: string) => ({
    row,
    date: "2024-04-05",
    description: `Invented shop ${row}`,
    amount: "-12.50",
    currency,
  });
  const reviewRow = (row: number, over: object) => ({
    row,
    state: "ok",
    decision: null,
    changed: false,
    signUnconfirmed: false,
    sign: null,
    reading: null,
    issue: null,
    issueDetail: null,
    bankStatus: null,
    flags: [],
    account: null,
    accountPending: false,
    fileRow: null,
    ...over,
  });
  const handlers: Record<string, (c: Call, u: URL) => Reply | Promise<Reply>> = {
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
            accountId: ACCOUNT,
            engineVersion: "1",
            rowCount: 4,
            checks: { currency: "UAH", flags: [] },
            history: null,
            previousFileId: null,
          },
        ],
      },
    }),
    [`GET /v1/accounts`]: () => ({
      status: 200,
      body: {
        items: [
          {
            id: ACCOUNT,
            name: "Щоденна картка",
            status: "active",
            currencies: (o.wallets ?? ["UAH"]).map((currency) => ({ currency })),
          },
        ],
        nextCursor: null,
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
      body: {
        decisions: [
          ...(choice ? [{ decision: { kind: "fill-amount", fileId: F1, ...choice } }] : []),
          ...[...own].map(([row, action]) => ({ decision: { kind: "row", fileId: F1, row, action } })),
        ],
        nextCursor: null,
      },
    }),
    [`POST /v1/import/batches/${BATCH}/decisions`]: (c) => {
      const refused = o.decide?.();
      if (refused) return refused;
      for (const d of (c.body as { decisions: (Choice & { kind: string; addCurrencies?: string[] })[] })
        .decisions) {
        const r = d as unknown as { row: number; action: string };
        if (d.kind === "row") own.set(r.row, r.action);
        else if (d.kind === "fill-amount") choice = d.column === null ? null : d;
        else added.push(...(d.addCurrencies ?? []));
      }
      return { status: 200, body: { version: 2, decisions: [], nextCursor: null } };
    },
    [PREVIEW]: async (c) => {
      const body = c.body as Partial<Choice>;
      const own = await o.preview?.(body);
      if (own) return own;
      return {
        status: 200,
        body: {
          columns,
          preview: body.currency
            ? {
                rows: body.column === 5 ? 2 : 1,
                stillEmpty: body.column === 5 ? 0 : 1,
                unsureSign: body.column === 5 ? 1 : 0,
                examples: [example(3, body.currency)],
              }
            : null,
        },
      };
    },
    [`GET ${FILE}/review`]: () => ({
      status: 200,
      body: {
        counts: {
          rows: 4,
          states: {
            ok: 4 - errors().length,
            "needs-review": 0,
            "needs-clarification": 0,
            error: errors().length,
            excluded: 0,
          },
          changed: 0,
          signUnconfirmed: choice ? 1 : 0,
        },
        signGroup: { rows: choice ? 1 : 0, action: null },
        analysis: {
          table: { headerRow: 1, dataRows: 4, evidence: [] },
          columns: [],
          dates: null,
          numbers: null,
          sign: null,
          currency: { mode: "file", code: "UAH", evidence: [] },
        },
        encoding: null,
        delimiter: null,
      },
    }),
    [`GET ${FILE}/review/rows`]: (_c, u) => {
      const filter = u.searchParams.get("filter");
      if (filter === null && o.largeFile)
        return {
          status: 400,
          body: { type: "about:blank", title: "Bad Request", status: 400, code: "VALIDATION_FAILED" },
        };
      const items =
        filter === "error"
          ? errors().map((row) =>
              reviewRow(row, { state: "error", issue: "unreadable", unread: "no-amount" }),
            )
          : filter === null && choice
            ? [3, 4].map((row) =>
                reviewRow(row, {
                  filled: {
                    column: choice!.column,
                    header: HEADERS[choice!.column!],
                    amount: "-12.50",
                    currency: choice!.currency,
                  },
                }),
              )
            : [];
      return { status: 200, body: { items, nextCursor: null } };
    },
    [`GET ${FILE}/rows`]: () => ({
      status: 200,
      body: {
        items: [3, 4].map((row) => ({
          row,
          date: "2024-04-05",
          valueDate: null,
          currency: "UAH",
          // A filled row has no amount of its own in the file's rows.
          legs: [],
          fee: null,
          balance: null,
          original: null,
          rate: null,
          description: `Invented shop ${row}`,
          counterparty: null,
          reference: null,
          currencyMark: null,
          flags: [],
        })),
        nextCursor: null,
      },
    }),
    [`GET ${FILE}/duplicates`]: () => ({
      status: 200,
      body: {
        items: Object.entries(o.held ?? {})
          // A consented row that the plan then writes leaves the preview.
          .filter(([row, h]) => !(h.importable && own.get(Number(row)) === "import-anyway"))
          .map(([row, h]) => ({
            row: Number(row),
            occurrence: 1,
            kind: h.tx ? "duplicate" : "already-imported",
            transactionIds: h.tx ? [h.tx] : [],
            batchId: null,
            merge: false,
            importable: h.importable,
          })),
        nextCursor: null,
        accountId: ACCOUNT,
        afterEarlierFile: false,
      },
    }),
    [`GET /v1/transactions/${TX}`]: () => ({
      status: 200,
      body: {
        id: TX,
        date: "2024-04-05",
        description: "Invented shop 3",
        counterparty: null,
        amount: { amount: "-12.50", currency: "EUR" },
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
        files: errors().length ? [{ fileId: F1, rows: errors(), leftOut: [] }] : [],
        accounts: [],
      },
    }),
  };
  return { ...fakeApi(handlers), added };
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
const decided = (calls: Call[]) =>
  calls
    .filter((c) => c.method === "POST" && c.path.endsWith("/decisions"))
    .map((c) => (c.body as { decisions: unknown[] }).decisions);
const previews = (calls: Call[]) =>
  calls.filter((c) => c.path.endsWith("/fill-amount/preview")).map((c) => c.body);
const text = (e: Element) => plain(e.textContent ?? "");
const dialog = () => screen.findByRole("dialog");
const opener = () => screen.findByRole("button", { name: "Заповнити з іншої колонки" });
const confirm = async () => within(await dialog()).getByRole("button", { name: "Заповнити" });
const closed = (e: Element) => e.getAttribute("aria-disabled") === "true";
const column = async (header: string) =>
  userEvent.click(await within(await dialog()).findByRole("radio", { name: new RegExp(header) }));
const currencyButton = (d: HTMLElement) => within(d).getByRole("button", { name: /^Валюта сум у колонці/ });
async function currency(code: string) {
  fireEvent.click(currencyButton(await dialog()));
  fireEvent.change(document.querySelector('dialog input[role="combobox"]')!, { target: { value: code } });
  fireEvent.click(screen.getByRole("option", { name: new RegExp(`· ${code} ·`) }));
}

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

describe("IMP-05@main-flows FR 10: filling empty amounts from another column", () => {
  it("offers nothing when the server names no column", async () => {
    const { client, calls } = api({ columns: 0 });
    show(client);
    await screen.findByRole("button", { name: "Пропустити ці рядки" });
    await waitFor(() => expect(previews(calls)).toEqual([{}]));
    expect(screen.queryByRole("button", { name: "Заповнити з іншої колонки" })).toBeNull();
  });

  it("ENG-08@engine FR 16: the dialog closed by «Прочитайте файл ще раз» stays closed after the reading", async () => {
    const { client } = api();
    show(client);
    fireEvent.click(await opener());
    await screen.findByRole("dialog");
    await act(async () => tellReadAgain(BATCH));
    const again = await screen.findByRole("button", { name: "Прочитати ще раз" });
    await waitFor(() => expect(again.getAttribute("aria-disabled")).not.toBe("true"));
    fireEvent.click(again);
    await opener();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("ENG-08@engine FR 16: «Перечитати іншим шаблоном» closed by «Прочитайте файл ще раз» stays closed after the reading", async () => {
    const { client } = api();
    show(client);
    await opener();
    fireEvent.click(screen.getByRole("button", { name: "Перечитати іншим шаблоном" }));
    await screen.findByRole("dialog");
    await act(async () => tellReadAgain(BATCH));
    const again = await screen.findByRole("button", { name: "Прочитати ще раз" });
    await waitFor(() => expect(again.getAttribute("aria-disabled")).not.toBe("true"));
    fireEvent.click(again);
    await opener();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("chooses nothing by itself and asks for the preview only after both choices", async () => {
    const { client, calls } = api({ columns: 1 });
    show(client);
    await userEvent.click(await opener());
    const d = await dialog();
    const only = await within(d).findByRole("radio", { name: /SUM in EUR/ });
    // Not even the only column, and not the currency its name prints.
    expect(only.getAttribute("aria-checked")).toBe("false");
    expect(text(only)).toContain("Порожніх рядків із числом у ній: 2");
    expect(text(currencyButton(d))).toContain("Виберіть валюту");
    expect(closed(await confirm())).toBe(true);
    expect(text(d)).toContain("Прочитані суми не змінюються.");
    expect(text(d)).toContain("Якщо валюта комісії невідома, рядок лишиться з помилкою.");

    await column("SUM in EUR");
    expect(previews(calls).filter((b) => (b as Choice).column)).toEqual([]);
    await currency("UAH");
    await within(d).findByText("Заповниться рядків: 2");
    expect(previews(calls).at(-1)).toEqual({ column: 5, currency: "UAH" });
    expect(text(d)).toContain("Напрям не визначено: 1.");
    expect(text(d)).not.toContain("Лишиться без суми");
    expect(text(within(d).getByRole("list", { name: "Приклади заповнених рядків" }))).toMatch(
      /Рядок 3.*Invented shop 3.*12,50 ₴/,
    );
    expect(closed(await confirm())).toBe(false);
    expect(decided(calls)).toEqual([]);
  });

  it("IMP-05@main-flows FR 11: says how many rows stay without an amount", async () => {
    show(api({}).client);
    await userEvent.click(await opener());
    const d = await dialog();
    await column("Курсова сума");
    await currency("UAH");
    await within(d).findByText("Лишиться без суми: 1");
  });

  it("drops the old preview at once and ignores its late answer", async () => {
    let late: (() => void) | undefined;
    const { client } = api({
      preview: (b) =>
        b.column === 6 && b.currency
          ? new Promise<Reply>((resolve) => {
              late = () =>
                resolve({
                  status: 200,
                  body: { columns: [], preview: { rows: 77, stillEmpty: 0, unsureSign: 0, examples: [] } },
                });
            })
          : undefined,
    });
    show(client);
    await userEvent.click(await opener());
    await column("SUM in EUR");
    await currency("UAH");
    const d = await dialog();
    await within(d).findByText("Заповниться рядків: 2");
    await column("Курсова сума");
    expect(text(d)).not.toContain("Заповниться рядків");
    expect(closed(await confirm())).toBe(true);
    await column("SUM in EUR");
    await within(d).findByText("Заповниться рядків: 2");
    late!();
    await new Promise((r) => setTimeout(r, 30));
    expect(text(d)).not.toContain("77");
    expect(text(d)).toContain("Заповниться рядків: 2");
  });

  it("offers another try when the preview cannot be read", async () => {
    let fail = true;
    const { client } = api({ preview: (b) => (b.currency && fail ? problem(500, "INTERNAL") : undefined) });
    show(client);
    await userEvent.click(await opener());
    await column("SUM in EUR");
    await currency("UAH");
    const d = await dialog();
    await within(d).findByText("Не вдалося виконати. Спробуйте ще раз.");
    expect(closed(await confirm())).toBe(true);
    fail = false;
    await userEvent.click(within(d).getByRole("button", { name: /Спробувати/ }));
    await within(d).findByText("Заповниться рядків: 2");
  });

  it("keeps the choices when the server refuses them", async () => {
    const p = problem(422, "IMPORT_DECISION_INVALID") as { status: number; body: object };
    const { client } = api({
      decide: () =>
        ({
          ...p,
          body: { ...p.body, errors: [{ in: "body", path: "decisions[0]", issue: "NOT_IN_CHECKS" }] },
        }) as Reply,
    });
    show(client);
    await userEvent.click(await opener());
    await column("SUM in EUR");
    await currency("UAH");
    const d = await dialog();
    await within(d).findByText("Заповниться рядків: 2");
    await userEvent.click(await confirm());
    await within(d).findByText((c) => c.includes("Виберіть іншу колонку."));
    expect(
      within(d)
        .getByRole("radio", { name: /SUM in EUR/ })
        .getAttribute("aria-checked"),
    ).toBe("true");
    expect(text(currencyButton(d))).toContain("UAH");
  });

  it("asks «+ додати ще валюту» of a one-currency account and sends it with the choice", async () => {
    const { client, calls } = api();
    show(client);
    await userEvent.click(await opener());
    await column("SUM in EUR");
    await currency("EUR");
    const d = await dialog();
    await within(d).findByText("На рахунку «Щоденна картка» немає валюти EUR.");
    await within(d).findByText("Заповниться рядків: 2");
    expect(closed(await confirm())).toBe(true);
    await userEvent.click(within(d).getByRole("checkbox", { name: "+ додати ще валюту EUR" }));
    await userEvent.click(await confirm());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(decided(calls)).toEqual([
      [
        { kind: "fill-amount", fileId: F1, column: 5, currency: "EUR" },
        {
          kind: "file-account",
          fileId: F1,
          account: "own",
          action: "existing",
          accountId: ACCOUNT,
          addCurrencies: ["EUR"],
        },
      ],
    ]);
  });

  it("only says that an account of several currencies gets the new one at the apply", async () => {
    const { client, calls } = api({ wallets: ["UAH", "USD"] });
    show(client);
    await userEvent.click(await opener());
    await column("SUM in EUR");
    await currency("EUR");
    const d = await dialog();
    await within(d).findByText(/Її буде додано під час застосування/);
    expect(within(d).queryByRole("checkbox")).toBeNull();
    await within(d).findByText("Заповниться рядків: 2");
    await userEvent.click(await confirm());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(decided(calls)[0]).toHaveLength(1);
  });

  it("gives the focus back to the action when the dialog is closed", async () => {
    const { client } = api();
    show(client);
    const action = await opener();
    await userEvent.click(action);
    await userEvent.click(within(await dialog()).getByRole("button", { name: "Скасувати" }));
    await waitFor(() => expect(document.activeElement).toBe(action));
  });
});

describe("IMP-05@main-flows FR 12: the filled rows", () => {
  it("shows them in one block with the column, and the sign question of the unconfirmed ones", async () => {
    const { client } = api();
    show(client);
    await userEvent.click(await opener());
    await column("SUM in EUR");
    await currency("UAH");
    await within(await dialog()).findByText("Заповниться рядків: 2");
    await userEvent.click(await confirm());

    const heading = await screen.findByRole("heading", { name: "Заповнено з іншої колонки: 2" });
    await waitFor(() => expect(document.activeElement).toBe(heading));
    const list = screen.getByRole("list", { name: "Заповнені рядки, файл statement.csv" });
    await waitFor(() => expect(text(list)).toContain("Invented shop 3"));
    expect(text(list)).toContain("з колонки «SUM in EUR»");
    expect(text(list)).toMatch(/12,50 ₴/);
    // The rows left the error question, and the server's unconfirmed direction is asked about.
    expect(screen.queryByRole("button", { name: "Пропустити ці рядки" })).toBeNull();
    expect(screen.getByRole("radio", { name: /Перевернути знак/ })).toBeTruthy();
  });

  it("changes the choice from its block and returns the empty amounts", async () => {
    const { client, calls } = api({ stored: { column: 5, currency: "UAH" } });
    show(client);
    await userEvent.click(
      await screen.findByRole("button", { name: "Змінити заповнення, файл statement.csv" }),
    );
    const d = await dialog();
    const chosen = await within(d).findByRole("radio", { name: /SUM in EUR/ });
    expect(chosen.getAttribute("aria-checked")).toBe("true");
    await column("Курсова сума");
    await within(d).findByText("Лишиться без суми: 1");
    await userEvent.click(await confirm());
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(decided(calls)[0]).toEqual([{ kind: "fill-amount", fileId: F1, column: 6, currency: "UAH" }]);
    await screen.findByRole("heading", { name: "Заповнено з іншої колонки: 1" });

    await userEvent.click(screen.getByRole("button", { name: "Повернути порожні суми" }));
    await waitFor(() => expect(screen.queryByRole("heading", { name: /Заповнено/ })).toBeNull());
    expect(decided(calls)[1]).toEqual([{ kind: "fill-amount", fileId: F1, column: null, currency: null }]);
    await opener();
  });
});

describe("IMP-05@main-flows FR 12, AC13: a filled row already recorded may still be imported (#2545)", () => {
  const filledIn = { column: 5, currency: "UAH" };
  const list = () => screen.findByRole("list", { name: "Заповнені рядки, файл statement.csv" });
  const items = async () => within(await list()).getAllByRole("listitem");
  const item = async (row: number) =>
    (await items()).find((li) => text(li).startsWith(`Рядок ${row}`))! as HTMLElement;
  const anyway = (row: number) => screen.findByRole("button", { name: `Імпортувати все одно: рядок ${row}` });
  const skip = (row: number) => screen.findByRole("button", { name: `Пропустити: рядок ${row}` });
  const NOTE = /Рядки із заповненою сумою можна імпортувати окремо/;

  it("shows the recorded one, takes the consent and gives it back; the held row comes first", async () => {
    const { client, calls } = api({ stored: filledIn, held: { 4: { importable: true, tx: TX } } });
    show(client);
    await waitFor(async () => expect(text(await item(4))).toContain("Можливий повтор"));
    expect((await items()).map((li) => text(li).slice(0, 7))).toEqual(["Рядок 4", "Рядок 3"]);
    await waitFor(async () => expect(text(await item(4))).toMatch(/Уже записано: −12,50 € · 5/));
    expect(text(await item(3))).not.toContain("повтор");
    expect(within(await item(3)).queryByRole("button")).toBeNull();
    screen.getByText(NOTE);

    const button = await anyway(4);
    await userEvent.click(button);
    const back = await skip(4);
    expect(text(await item(4))).toContain("Буде записано");
    expect(document.activeElement).toBe(back);
    expect(decided(calls)).toEqual([[{ kind: "row", fileId: F1, row: 4, action: "import-anyway" }]]);
    await waitFor(() => expect(screen.queryByText(NOTE)).toBeNull());

    await userEvent.click(back);
    expect(document.activeElement).toBe(await anyway(4));
    expect(decided(calls)[1]).toEqual([{ kind: "row", fileId: F1, row: 4, action: "include" }]);
    expect(text(await item(4))).toContain("Можливий повтор");
  });

  it.each([
    ["UAH", ["true", "true"]],
    ["EUR", [null, null]],
  ])(
    "«Порівняти пари»: a row filled in %s beside a record in EUR shows the filled amount, marked only when the currency differs",
    async (currency, marked) => {
      show(api({ stored: { column: 5, currency }, held: { 3: { importable: true, tx: TX } } }).client);
      await userEvent.click(await screen.findByRole("button", { name: "Порівняти пари" }));
      const compare = await screen.findByRole("region", { name: "Порівняння пар" });
      await waitFor(() => expect(within(compare).getAllByRole("cell").length).toBeGreaterThan(0));
      const amounts = within(compare)
        .getAllByRole("cell")
        .filter((c) => /12,50/.test(text(c)));
      expect(amounts.map((c) => c.getAttribute("data-diff"))).toEqual(marked);
    },
  );

  it("«Порівняти пари» of a large file, whose rows are not listed: the pairs are shown with «—» for the filled amount", async () => {
    show(api({ stored: filledIn, held: { 3: { importable: true, tx: TX } }, largeFile: true }).client);
    await userEvent.click(await screen.findByRole("button", { name: "Порівняти пари" }));
    const compare = await screen.findByRole("region", { name: "Порівняння пар" });
    await waitFor(() => expect(within(compare).getAllByRole("cell").length).toBeGreaterThan(0));
    const cells = within(compare).getAllByRole("cell").map(text);
    expect(cells.filter((c) => /12,50/.test(c))).toHaveLength(1);
    expect(cells).toContain("—");
    expect(within(compare).queryByRole("button", { name: "Повторити" })).toBeNull();
  });

  it("shows a stored consent after a reload", async () => {
    show(api({ stored: filledIn, held: { 3: { importable: true, tx: TX } }, consented: [3] }).client);
    await skip(3);
    expect(text(await item(3))).toContain("Буде записано");
  });

  it("offers no import of a row the import would not write; a consent to it can still be taken back", async () => {
    show(
      api({ stored: filledIn, held: { 3: { importable: false }, 4: { importable: false } }, consented: [4] })
        .client,
    );
    await skip(4);
    for (const row of [3, 4]) expect(text(await item(row))).toContain("Уже записано");
    expect(screen.queryByRole("button", { name: /Імпортувати все одно/ })).toBeNull();
    expect(screen.queryByText(NOTE)).toBeNull();
  });

  it("says a row of this file was imported when no transaction is named", async () => {
    show(api({ stored: filledIn, held: { 3: { importable: true } } }).client);
    await anyway(3);
    expect(text(await item(3))).toContain("Цей рядок уже імпортовано з цього файлу");
  });

  it("sends one request for a double click and shows a failure in the row", async () => {
    let fail = true;
    const { client, calls } = api({
      stored: filledIn,
      held: { 3: { importable: true, tx: TX } },
      // The answer comes after the second click, as over a network.
      decide: () =>
        fail
          ? new Promise<Reply>((resolve) => setTimeout(() => resolve(problem(500, "INTERNAL") as Reply), 100))
          : undefined,
    });
    show(client);
    await userEvent.dblClick(await anyway(3));
    await waitFor(async () => expect(text(await item(3))).toContain("Не вдалося зберегти рішення."));
    expect(decided(calls)).toHaveLength(1);
    fail = false;
    await userEvent.dblClick(await anyway(3));
    await skip(3);
    expect(decided(calls)).toHaveLength(2);
    expect(text(await item(3))).not.toContain("Не вдалося");
  });
});
