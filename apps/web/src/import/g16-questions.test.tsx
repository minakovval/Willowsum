import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { I18nProvider } from "@willowsum/i18n";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { AuthApiProvider } from "../auth/api.ts";
import { fakeApi, plain, problem, resetAuthState, type Call, type Reply } from "../auth/testing.tsx";
import userEvent from "@testing-library/user-event";
import { importPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import { takeApplyIntent } from "./applyIntent.ts";
import { armNewPairs, peekNewPairs, resetNewPairs } from "./newPairs.ts";
import { QuestionsStep } from "./QuestionsStep.tsx";
import { POLLING } from "./useImportStep.ts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The page holds a wizard bar, a stepper and several cards: role queries on it take a while in jsdom.
vi.setConfig({ testTimeout: 30_000 });

/**
 * IMP-08@main-flows FR 12, FR 13, AC2–AC5, AC7, AC9, FR 17, FR 19 (G16): the step «Перевірка» as a list of questions on the
 * import API (`…/review`, `…/review/rows`, `…/rows`, `…/duplicates`, `…/decisions`, `…/readiness`, `GET /v1/transactions/{id}`).
 * Synthetic data only; every request of the page is answered.
 */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const ACCOUNT = "00000000-0000-4000-8000-000000000001";
const TX = "00000000-0000-4000-8000-0000000000c1";
const FILE = `/v1/import/batches/${BATCH}/files/${F1}`;

interface Model {
  rows: number;
  states?: Partial<Record<"ok" | "needs-review" | "needs-clarification" | "error" | "excluded", number>>;
  signRows?: number;
  /** The file row of the sign question's row, where the wide format makes it differ from the event number. */
  signFileRow?: number;
  /** The file has no currency column: its rows are read without a currency. */
  noCurrency?: boolean;
  signAction?: string | null;
  dateOrder?: boolean;
  /** The row the date question's example stands in (its ISO date). */
  duplicates?: { row: number; kind: string; merge?: boolean }[];
  clarifying?: number[];
  errorRows?: number[];
  errorDetail?: string;
  /** Laid over each row with an error. */
  errorRow?: Record<string, unknown>;
  refusals?: unknown[];
  flags?: { code: string; severity?: string; difference?: string }[];
  decisions?: Record<string, unknown>[];
  /** The history gap of the file against its previous statement (readiness `files[].history`). */
  history?: Record<string, unknown>;
  /** What the server takes for a balance that differs (readiness `files[].balanceChoices`). */
  balanceChoices?: string[] | undefined;
}

const dateEvidence = (m: Model) =>
  m.dateOrder
    ? {
        chosen: {
          label: "день.місяць",
          score: 1,
          value: { order: "dmy" },
          examples: [{ cell: "03.04.2024", reads: "2024-04-03" }],
        },
        alternatives: [
          {
            label: "місяць.день",
            score: 0.5,
            value: { order: "mdy" },
            examples: [{ cell: "03.04.2024", reads: "2024-03-04" }],
          },
        ],
        evidence: [{ code: "no-day-over-12", count: 40 }],
        flags: ["date-order-assumed"],
      }
    : null;

function api(m: Model, over: Record<string, (c: Call, u: URL) => Reply | Promise<Reply>> = {}) {
  const decisions: Record<string, unknown>[] = [...(m.decisions ?? [])];
  const errors = [...(m.errorRows ?? [])];
  const skipped: number[] = [];
  const states = {
    ok: m.rows,
    "needs-review": 0,
    "needs-clarification": m.clarifying?.length ?? 0,
    error: 0,
    excluded: 0,
    ...m.states,
  };
  const rowOf = (n: number) => ({
    row: n,
    date: n === 118 ? "2024-04-03" : "2024-04-05",
    valueDate: null,
    currency: m.noCurrency ? null : "EUR",
    legs: [{ amount: "-38.10", currency: m.noCurrency ? null : "EUR" }],
    fee: null,
    balance: null,
    original: null,
    rate: null,
    description: `SILPO ${n}`,
    counterparty: `SILPO ${n}`,
    reference: null,
    currencyMark: null,
    flags: [],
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
            fileName: "privat-oct-2026-with-a-very-long-name-of-the-statement.xlsx",
            status: "accepted",
            format: "xlsx",
            sizeBytes: 1000,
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
            rowCount: m.rows,
            checks: { currency: "EUR", flags: (m.flags ?? []).map((f) => ({ severity: "review", ...f })) },
            history: null,
            previousFileId: null,
          },
        ],
      },
    }),
    [`GET /v1/import/batches/${BATCH}/readiness`]: () => ({
      status: 200,
      body: {
        ready: (m.refusals ?? []).length === 0,
        refusals: m.refusals ?? [],
        codes: [],
        files: [
          {
            fileId: F1,
            balance: null,
            history: m.history ?? null,
            system: {},
            openFlags: [],
            ...(m.balanceChoices && { balanceChoices: m.balanceChoices }),
          },
        ],
      },
    }),
    [`GET /v1/import/batches/${BATCH}/decisions`]: () => ({
      status: 200,
      body: {
        decisions: decisions.map((d) => ({ decision: d, decidedAt: "2026-11-02T10:00:00Z" })),
        nextCursor: null,
      },
    }),
    [`POST /v1/import/batches/${BATCH}/decisions`]: (c) => {
      for (const d of (c.body as { decisions: Record<string, unknown>[] }).decisions) {
        decisions.push(d);
        if (d["kind"] === "row" && d["action"] === "exclude") {
          const at = errors.indexOf(d["row"] as number);
          if (at >= 0) {
            errors.splice(at, 1);
            skipped.push(d["row"] as number);
            states.error -= 0;
          }
        }
      }
      return { status: 200, body: { version: 2, decisions: [], nextCursor: null } };
    },
    [`GET ${FILE}/review`]: () => ({
      status: 200,
      body: {
        counts: {
          rows: m.rows,
          states: { ...states, error: errors.length, excluded: states.excluded },
          changed: 0,
          signUnconfirmed: m.signRows ?? 0,
        },
        signGroup: { rows: m.signRows ?? 0, action: m.signAction ?? null },
        analysis: {
          table: { headerRow: 1, dataRows: m.rows, evidence: [] },
          columns: [],
          dates: dateEvidence(m),
          numbers: null,
          sign: null,
          currency: { mode: "file", code: "EUR", evidence: [] },
        },
        encoding: null,
        delimiter: null,
      },
    }),
    [`GET ${FILE}/review/rows`]: (_c, u) => {
      const f = u.searchParams.get("filter");
      const mk = (row: number, extra: Record<string, unknown> = {}) => ({
        row,
        state: "ok",
        decision: null,
        changed: false,
        signUnconfirmed: false,
        sign: null,
        reading: null,
        issue: null,
        issueDetail: null,
        unread: null,
        bankStatus: null,
        ...extra,
      });
      const items =
        f === "needs-clarification"
          ? (m.clarifying ?? []).map((n) =>
              mk(n, {
                state: "needs-clarification",
                reading: {
                  cell: "1.234",
                  readings: [
                    { decimal: ".", value: "1.234" },
                    { decimal: ",", value: "1234" },
                  ],
                  chosen: null,
                  evidence: [],
                },
              }),
            )
          : f === "error"
            ? errors.map((n) =>
                mk(n, { state: "error", issue: "unreadable", unread: m.errorDetail ?? null, ...m.errorRow }),
              )
            : f === "excluded"
              ? skipped.map((n) => mk(n, { state: "excluded" }))
              : f === "sign-unconfirmed" && m.signRows
                ? [mk(14, { state: "needs-review", signUnconfirmed: true, fileRow: m.signFileRow ?? null })]
                : [];
      return { status: 200, body: { items, nextCursor: null } };
    },
    [`GET ${FILE}/rows`]: () => ({
      status: 200,
      body: {
        items: Array.from({ length: Math.min(m.rows, 200) }, (_, i) => rowOf(i + 1)),
        nextCursor: null,
      },
    }),
    [`GET ${FILE}/duplicates`]: () => ({
      status: 200,
      body: {
        items: (m.duplicates ?? []).map((d) => ({
          row: d.row,
          occurrence: 1,
          kind: d.kind,
          transactionIds: d.kind === "repeat" ? [] : [TX],
          batchId: null,
          merge: d.merge ?? false,
        })),
        nextCursor: null,
        accountId: ACCOUNT,
        afterEarlierFile: false,
      },
    }),
    [`GET ${FILE}/review/original`]: (_c, u) => {
      const page = Number(u.searchParams.get("page") ?? "1");
      return {
        status: 200,
        body: {
          page,
          pages: 3,
          lines: 150,
          headerRow: null,
          columns: 1,
          width: 1,
          rows: Array.from({ length: 50 }, (_, i) => ({
            row: (page - 1) * 50 + i + 1,
            cells: [`рядок файлу ${(page - 1) * 50 + i + 1}`],
          })),
        },
      };
    },
    // IMP-04@main-flows FR 3: the file is not a table imported before.
    [`GET ${FILE}/comparison`]: () => ({
      status: 200,
      body: {
        reimport: false,
        rows: [],
        missing: [],
        counts: { all: 0, changed: 0, new: 0, missing: 0, unchanged: 0 },
      },
    }),
    [`GET /v1/transactions/${TX}`]: () => ({
      status: 200,
      body: {
        id: TX,
        accountId: ACCOUNT,
        amount: { amount: "-38.10", currency: "EUR" },
        date: "2024-04-05",
        description: "SILPO book",
        counterparty: "SILPO book",
      },
    }),
    [`GET /v1/import/batches/${BATCH}/error-rows`]: () => ({
      status: 200,
      body: {
        rowCount: errors.length,
        files: m.errorRows ? [{ fileId: F1, rows: [...errors], leftOut: [...skipped] }] : [],
        accounts: [],
      },
    }),
    ...over,
  };
  return { ...fakeApi(handlers), decisions };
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
const posted = (calls: Call[]) =>
  calls.filter((c) => c.method === "POST" && c.path.endsWith("/decisions")).map((c) => c.body);
const applyButton = () => screen.getByText("Застосувати").closest("a, button") as HTMLElement;
// A sentence with isolated values (`<bdi>`, FR 16) is several nodes: it is found by the text of its paragraph.
const paragraph = (re: RegExp) =>
  screen.getByText((_, el) => el?.tagName === "P" && re.test(el.textContent ?? ""));
const isDisabled = (el: HTMLElement) => el.getAttribute("aria-disabled") === "true";

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  POLLING.ms = 5;
  resetNewPairs();
});
afterEach(cleanup);

describe("IMP-08@main-flows FR 12 — the heading and the summary", () => {
  it("IMP-08@main-flows FR 12: the heading counts the questions and the summary says how many rows were read without doubt", async () => {
    const { client } = api({
      rows: 2828,
      dateOrder: true,
      signRows: 14,
      duplicates: [{ row: 5, kind: "duplicate" }],
    });
    show(client);
    expect(
      await screen.findByRole("heading", { level: 2, name: /^3\s+питання перед застосуванням$/ }),
    ).toBeTruthy();
    expect(plain(screen.getByText(/прочитано без сумнівів/).textContent)).toMatch(/2\s?828\s+рядків/);
  });
});

describe("IMP-08@main-flows AC2 — the question about the order of day and month", () => {
  it("IMP-08@main-flows AC2: the question names the cell and both dates, the system's variant is chosen with its ground and «Застосувати» is available", async () => {
    const { client, calls } = api({ rows: 200, dateOrder: true });
    show(client);
    await screen.findByRole("heading", { name: /Дати: «03.04.2024»/ });
    const group = screen.getByRole("radiogroup", { name: /Дати: «03.04.2024»/ });
    const radios = within(group).getAllByRole("radio");
    expect(radios).toHaveLength(2);
    expect(radios[0]!.getAttribute("aria-checked")).toBe("true");
    expect(plain(radios[0]!.textContent)).toContain("Вибір системи");
    expect(plain(radios[0]!.textContent)).toContain("День-місяць");
    expect(radios[1]!.getAttribute("aria-checked")).toBe("false");
    expect(screen.getByText(/немає дати з числом більше 12/)).toBeTruthy();
    expect(isDisabled(applyButton())).toBe(false);
    expect(posted(calls)).toHaveLength(0);
    // Another variant is one decision of the API and is chosen after the answers are read again.
    fireEvent.click(radios[1]!);
    await waitFor(() =>
      expect(posted(calls)).toEqual([{ decisions: [{ kind: "date-order", fileId: F1, order: "mdy" }] }]),
    );
    await waitFor(() =>
      expect(
        within(screen.getByRole("radiogroup", { name: /Дати/ }))
          .getAllByRole("radio")[1]!
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
  });

  it("IMP-08@main-flows FR 17: the variants are a group of radio buttons: the arrow key moves the choice", async () => {
    const { client, calls } = api({ rows: 200, dateOrder: true });
    show(client);
    const group = await screen.findByRole("radiogroup", { name: /Дати/ });
    const first = within(group).getAllByRole("radio")[0]!;
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowRight" });
    await waitFor(() => expect(posted(calls)).toHaveLength(1));
    expect(JSON.stringify(posted(calls))).toContain('"order":"mdy"');
  });
});

describe("IMP-08@main-flows AC3 — duplicates", () => {
  const items = [
    ...Array.from({ length: 166 }, (_, i) => ({ row: i + 1, kind: "duplicate" })),
    ...Array.from({ length: 5 }, (_, i) => ({ row: 170 + i, kind: "possible-duplicate" })),
  ];

  it("IMP-08@main-flows AC3: 171 rows already in Willowsum, 5 doubtful: «Залишити по одній · 166» is chosen and «Порівняти пари» opens «Усі 171» and «Сумнівні 5»", async () => {
    const { client, calls } = api({ rows: 400, duplicates: items });
    show(client);
    const group = await screen.findByRole("radiogroup", { name: /Дублів:\s+171/ });
    const [one, both] = within(group).getAllByRole("radio");
    expect(plain(one!.textContent)).toContain("Залишити по одній · 166");
    expect(one!.getAttribute("aria-checked")).toBe("true");
    expect(both!.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Порівняти пари" }));
    const region = await screen.findByRole("region", { name: "Порівняння пар" });
    expect(within(region).getByRole("radio", { name: "Усі 171" })).toBeTruthy();
    fireEvent.click(within(region).getByRole("radio", { name: "Сумнівні 5" }));
    expect(await within(region).findAllByText("Можливий дубль")).toHaveLength(5);
    expect(calls.some((c) => c.path === `/v1/transactions/${TX}`)).toBe(true);
    // The comparison changes nothing.
    expect(posted(calls)).toHaveLength(0);
  });
});

describe("IMP-08@main-flows AC4 — the account question", () => {
  const refusal = {
    code: "confirm-account",
    message: { uk: "Підтвердіть рахунок", en: "Confirm the account" },
    files: [
      {
        fileId: F1,
        missing: false,
        reasons: [{ kind: "iban", file: "UA21…1180", account: "UA55…0044" }],
        suggestedAccountId: null,
      },
    ],
  };

  it("IMP-08@main-flows AC4: an IBAN that differs from the account of the step «Рахунки» is a question with no variant chosen and «Застосувати» waits for the answer", async () => {
    const { client, calls } = api({ rows: 50, refusals: [refusal] });
    show(client);
    const group = await screen.findByRole("radiogroup", { name: /Рахунок у файлі/ });
    expect(
      within(group)
        .getAllByRole("radio")
        .every((r) => r.getAttribute("aria-checked") === "false"),
    ).toBe(true);
    expect(paragraph(/IBAN у файлі — UA21…1180, в рахунку — UA55…0044/)).toBeTruthy();
    expect(isDisabled(applyButton())).toBe(true);
    expect(screen.getByText("Підтвердіть рахунок")).toBeTruthy();
    fireEvent.click(within(group).getByRole("radio"));
    await waitFor(() => expect(posted(calls)).toEqual([{ decisions: [{ kind: "account", fileId: F1 }] }]));
  });
});

describe("IMP-08@main-flows AC5 — a step without questions", () => {
  it("IMP-08@main-flows AC5: a file with no doubtful row shows «Питань немає» and «Застосувати» is available and opens the result", async () => {
    const { client } = api({ rows: 120 });
    show(client);
    expect(await screen.findByRole("heading", { level: 2, name: "Питань немає" })).toBeTruthy();
    expect(screen.queryByRole("radiogroup")).toBeNull();
    const apply = applyButton();
    expect(isDisabled(apply)).toBe(false);
    fireEvent.click(apply);
    expect(window.location.hash).toBe(`#${importPath(BATCH, "result")}`);
    // Only this click arms the write.
    expect(takeApplyIntent(BATCH)).toBe(true);
  });
});

describe("IMP-08@main-flows AC7 — «Відкрити файл»", () => {
  it("IMP-08@main-flows AC7: «Відкрити файл» of the date question opens the original at the row of the example and marks it", async () => {
    const { client } = api({ rows: 150, dateOrder: true });
    show(client);
    await screen.findByRole("radiogroup", { name: /Дати/ });
    fireEvent.click(screen.getByRole("button", { name: /Відкрити файл/ }));
    const pane = await screen.findByRole("complementary", { name: "Оригінал файлу" });
    const marked = await waitFor(() => {
      const el = pane.querySelector('[aria-current="true"]');
      if (!el) throw new Error("no marked row");
      return el;
    });
    expect(marked.textContent).toContain("118");
    fireEvent.click(within(pane).getByRole("button", { name: "Закрити файл" }));
    expect(screen.queryByRole("complementary")).toBeNull();
  });
});

describe("IMP-08@main-flows AC9 — the sign of a group", () => {
  it("IMP-08@main-flows AC9: a group of 14 rows with an unconfirmed sign: «Перевернути знак» is one group decision", async () => {
    const { client, calls } = api({ rows: 300, signRows: 14 });
    show(client);
    const group = await screen.findByRole("radiogroup", { name: /Знак сум/ });
    const [keep, flip] = within(group).getAllByRole("radio");
    expect(keep!.getAttribute("aria-checked")).toBe("true");
    expect(screen.getByText(/Знак не підтверджено: 14 рядків/)).toBeTruthy();
    fireEvent.click(flip!);
    await waitFor(() =>
      expect(posted(calls)).toEqual([
        { decisions: [{ kind: "group", fileId: F1, group: "review", action: "flip-sign" }] },
      ]),
    );
  });
});

describe("IMP-08@main-flows FR 12 — numbers and rows with an error", () => {
  it("IMP-08@main-flows FR 12: an amount that reads two ways is one question for the file: the answer is a reading decision with applyToFile", async () => {
    const { client, calls } = api({ rows: 100, clarifying: [7] });
    show(client);
    const group = await screen.findByRole("radiogroup", { name: /Як читати суми/ });
    fireEvent.click(within(group).getByRole("radio", { name: /Кома — десяткова/ }));
    await waitFor(() =>
      expect(posted(calls)).toEqual([
        { decisions: [{ kind: "reading", fileId: F1, row: 7, value: "1234", applyToFile: true }] },
      ]),
    );
  });

  it("IMP-08@main-flows FR 12: rows with an error are «пропустимо»: the answer excludes each of them, the error file is offered after the apply", async () => {
    const { client, calls } = api({ rows: 100, errorRows: [10, 20, 30], states: {} });
    show(client);
    const group = await screen.findByRole("region", { name: /3\s+рядки: не вдалося прочитати/ });
    const skipButton = () => within(group).getByRole("button", { name: "Пропустити ці рядки" });
    expect(isDisabled(applyButton())).toBe(true);
    // No error file before the apply: no button that cannot work.
    expect(within(group).queryByRole("button", { name: /Завантажити/ })).toBeNull();
    expect(await within(group).findByText("SILPO 10")).toBeTruthy();
    // The choice asks first: cancelled, nothing is written and nothing is chosen.
    fireEvent.click(skipButton());
    const asked = await screen.findByRole("dialog");
    expect(plain(asked.textContent ?? "")).toContain("Буде пропущено: 3 рядки");
    fireEvent.click(within(asked).getByRole("button", { name: "Скасувати" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(posted(calls)).toEqual([]);
    fireEvent.click(skipButton());
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Пропустити" }));
    await waitFor(() =>
      expect(posted(calls)).toEqual([
        {
          decisions: [10, 20, 30].map((row) => ({ kind: "row", fileId: F1, row, action: "exclude" })),
        },
      ]),
    );
    // Said once, in the card, with the way back there; nothing is left to ask.
    const card = group;
    const undo = await within(card).findByRole("button", {
      name: /Повернути пропущені рядки \(3\s+рядки\)/,
    });
    expect(screen.queryByText(/Пропущено:/)).toBeNull();
    expect(within(card).queryByRole("button", { name: "Пропустити ці рядки" })).toBeNull();
    expect(await screen.findByRole("heading", { level: 2, name: "Питань немає" })).toBeTruthy();
    // With no open question the rest of the rows has nothing to be the rest of.
    expect(document.body.textContent).not.toContain("прочитано без сумнівів");
    await waitFor(() => expect(document.activeElement).toBe(within(card).getByRole("heading")));
    fireEvent.click(undo);
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Повернути" }));
    await waitFor(() => expect(posted(calls)).toHaveLength(2));
  });

  it("IMP-01@poc FR 11: with one file the question is the only place to skip; nothing claims the apply is ready", async () => {
    const { client, calls } = api({ rows: 100, errorRows: [10, 20, 30], states: {} });
    show(client);
    const group = await screen.findByRole("region", { name: /(не вдалося прочитати|немає дати)/ });
    expect(screen.getByRole("heading", { level: 3 }).textContent).toMatch(
      /^3\s+рядки: не вдалося прочитати дату або суму$/,
    );
    await waitFor(() => expect(calls.some((c) => c.path.endsWith("/error-rows"))).toBe(true));
    expect(screen.queryByRole("button", { name: /Пропустити всі рядки/ })).toBeNull();
    // IMP-08@main-flows FR 12: an option not applied is not «Вибір системи», and «Застосувати» is held.
    expect(within(group).queryByText("Вибір системи")).toBeNull();
    expect(document.body.textContent).not.toContain("можна застосувати й так");
    expect(screen.getByText(/Є рядки з помилкою: впишіть, чого бракує, або пропустіть їх/)).toBeTruthy();
    expect(isDisabled(applyButton())).toBe(true);
    expect(posted(calls)).toEqual([]);
  });

  it("IMP-01@poc FR 11: one reason for all the rows stands in the question's title, not in every row", async () => {
    const { client } = api({ rows: 100, errorRows: [10], errorDetail: "no-date", states: {} });
    show(client);
    await screen.findByRole("region", { name: /немає дати/ });
    const list = await screen.findByRole("table", { name: /Рядки з помилкою/ });
    expect(await within(list).findByText("SILPO 10")).toBeTruthy();
    expect(within(list).queryByText("немає дати")).toBeNull();
  });

  it.each([
    ["uk", "Назва колонки суми — USD, а валюта рядка — UAH. Змініть призначення колонок."],
    ["en", "The amount column’s name says USD, and the row’s currency is UAH. Change the column assignment."],
  ] as const)(
    "IMP-02@PoC FR 10: two currencies that disagree are both named, with what to do (%s)",
    async (locale, said) => {
      const errorRow = {
        issue: "currency",
        unread: null,
        flags: ["currency-ambiguous", "currency-missing"],
        currencyMark: { text: "UAH", candidates: ["USD", "UAH"] },
      };
      const { client } = api({ rows: 100, errorRows: [10], errorRow, states: {} });
      show(client, locale);
      expect(await screen.findByText(said)).toBeTruthy();
      expect(document.body.textContent).not.toContain("немає валюти");
    },
  );

  it("IMP-08@main-flows FR 12, IMP-05@main-flows FR 1, IMP-17@main-flows FR 2: a control-sum mismatch is a blocking question with the two ways to apply", async () => {
    const { client, calls } = api({
      rows: 100,
      flags: [{ code: "checksum-mismatch", severity: "block", difference: "12.50" }],
      refusals: [
        {
          code: "flags",
          message: { uk: "Розбіжність підсумків", en: "Totals differ" },
          files: [
            {
              fileId: F1,
              flags: [{ code: "checksum-mismatch", severity: "block", choices: ["update", "keep"] }],
            },
          ],
        },
      ],
    });
    show(client);
    const group = await screen.findByRole("radiogroup", { name: "Підсумки не збігаються." });
    expect(isDisabled(applyButton())).toBe(true);
    fireEvent.click(within(group).getByRole("radio", { name: /без оновлення залишку/ }));
    await waitFor(() =>
      expect(posted(calls)).toEqual([{ decisions: [{ kind: "balance", fileId: F1, choice: "keep" }] }]),
    );
  });
});

describe("IMP-17@main-flows FR 2: an answered mismatch offers only what the server takes", () => {
  it.each([
    ["the server takes «keep» only", ["keep"], 1],
    ["an answer with no list: «keep» is the one always taken", undefined, 1],
    ["the server takes both", ["update", "keep"], 2],
  ])("%s", async (_case, balanceChoices, count) => {
    const { client } = api({
      rows: 100,
      flags: [{ code: "checksum-mismatch", severity: "block", difference: "12.50" }],
      decisions: [{ kind: "balance", fileId: F1, choice: "keep" }],
      balanceChoices,
    });
    show(client);
    const group = await screen.findByRole("radiogroup", { name: "Підсумки не збігаються." });
    await waitFor(() => expect(within(group).getAllByRole("radio")).toHaveLength(count));
    expect(within(group).getByRole("radio", { name: /без оновлення залишку/ })).toBeTruthy();
    expect(within(group).queryAllByRole("radio", { name: /й оновити залишок/ })).toHaveLength(count - 1);
  });
});

describe("IMP-08@main-flows AC9 — the sign question shows what it asks about", () => {
  it("IMP-08@main-flows AC9: the rows of the sign question are shown with their date, name and amount", async () => {
    const { client } = api({ rows: 300, signRows: 2 });
    show(client);
    const list = await screen.findByRole("list", { name: "Рядки з непідтвердженим знаком" });
    await waitFor(() => expect(plain(list.textContent)).toContain("SILPO 14"));
    expect(plain(list.textContent)).toContain("Рядок 14");
    expect(plain(list.textContent)).toContain("5 квіт. 2024 р.");
    expect(plain(list.textContent)).toMatch(/−38,10\s€/);
    expect(screen.getByText(/Знак не підтверджено: 2 рядки\./)).toBeTruthy();
    expect(screen.getByText(/Ще рядків: 1\./)).toBeTruthy();
  });

  it("IMP-08@main-flows AC9: an amount without a currency keeps the digits it was read with", async () => {
    const { client } = api({ rows: 300, signRows: 2, noCurrency: true });
    show(client);
    const list = await screen.findByRole("list", { name: "Рядки з непідтвердженим знаком" });
    await waitFor(() => expect(plain(list.textContent)).toContain("SILPO 14"));
    expect(plain(list.textContent)).toContain("−38,10");
  });

  it("IMP-08@main-flows AC9: in the wide format a row is named by its row in the file, not by its event number", async () => {
    const { client } = api({ rows: 300, signRows: 2, signFileRow: 8 });
    show(client);
    const list = await screen.findByRole("list", { name: "Рядки з непідтвердженим знаком" });
    await waitFor(() => expect(plain(list.textContent)).toContain("SILPO 14"));
    expect(plain(list.textContent)).toContain("Рядок 8 ·");
    expect(plain(list.textContent)).not.toContain("Рядок 14");
  });

  it("IMP-08@main-flows AC9: while the rows of the sign question are read, a loading state stands in their place", async () => {
    const { client } = api(
      { rows: 300, signRows: 2 },
      { [`GET ${FILE}/rows`]: () => new Promise<Reply>(() => {}) },
    );
    show(client);
    await screen.findByRole("radiogroup", { name: /Знак сум/ });
    expect(document.querySelector(".ws-skeleton-region")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Рядки з непідтвердженим знаком" })).toBeNull();
  });

  it("IMP-08@main-flows AC9: rows of the sign question that cannot be read are an error with a retry that shows them", async () => {
    let lost = true;
    const row = {
      row: 14,
      date: "2024-04-05",
      currency: "EUR",
      legs: [{ amount: "-38.10", currency: "EUR" }],
      counterparty: "SILPO 14",
      description: null,
    };
    const { client } = api(
      { rows: 300, signRows: 2 },
      {
        [`GET ${FILE}/rows`]: () =>
          lost ? problem(500, "INTERNAL") : { status: 200, body: { items: [row], nextCursor: null } },
      },
    );
    show(client);
    const failure = await screen.findByText("Не вдалося показати ці рядки.");
    expect(screen.queryByRole("list", { name: "Рядки з непідтвердженим знаком" })).toBeNull();
    lost = false;
    const box = failure.closest(".ws-state") as HTMLElement | null;
    fireEvent.click(within(box ?? document.body).getByRole("button", { name: /Спробувати/ }));
    const list = await screen.findByRole("list", { name: "Рядки з непідтвердженим знаком" });
    await waitFor(() => expect(plain(list.textContent)).toContain("SILPO 14"));
  });
});

describe("IMP-05@main-flows FR 2, FR 4 — the history question and the marks that are not questions", () => {
  it("IMP-05@main-flows FR 2: a gap in the history is a question with «Записати так» chosen by the system and «Додати пропущений файл» that returns to «Файли»", async () => {
    const assign = vi.fn();
    const original = window.location;
    Object.defineProperty(window, "location", { configurable: true, value: { ...original, assign } });
    try {
      const { client, calls } = api({
        rows: 100,
        history: { status: "gap", range: { from: "2026-09-01", to: "2026-09-30" } },
      });
      show(client);
      const group = await screen.findByRole("radiogroup", { name: "Розрив в історії." });
      const keep = within(group).getByRole("radio", { name: /Записати так/ });
      expect(keep.getAttribute("aria-checked")).toBe("true");
      expect(within(group).getByText("Вибір системи")).toBeTruthy();
      expect(isDisabled(applyButton())).toBe(false);
      fireEvent.click(within(group).getByRole("radio", { name: /Додати пропущений файл/ }));
      await waitFor(() => expect(assign).toHaveBeenCalledWith(`#${importPath(BATCH)}`));
      expect(posted(calls)).toEqual([]);
    } finally {
      Object.defineProperty(window, "location", { configurable: true, value: original });
    }
  });

  it("IMP-05@main-flows FR 2: an overlap in the history stays a question without «Додати пропущений файл»", async () => {
    const { client } = api({
      rows: 100,
      history: { status: "overlap", range: { from: "2026-09-01", to: "2026-09-30" } },
    });
    show(client);
    expect(await screen.findByText("Періоди виписок перекриваються.")).toBeTruthy();
    expect(screen.queryByRole("radio", { name: /Додати пропущений файл/ })).toBeNull();
    expect(screen.queryByText("Розрив в історії.")).toBeNull();
    expect(plain(screen.getByText(/Спільний період/).textContent)).toContain(
      "Спільний період: 1 вер. 2026 р. — 30 вер. 2026 р.",
    );
    expect(screen.queryByText(/Період без даних/)).toBeNull();
  });

  it("IMP-05@main-flows FR 2: rows the account already has are named beside «прочитано без сумнівів»; a repeat inside the file and a merge are written and not counted", async () => {
    const { client } = api({
      rows: 100,
      duplicates: [
        { row: 2, kind: "duplicate" },
        { row: 3, kind: "already-imported" },
        { row: 4, kind: "repeat" },
        { row: 5, kind: "duplicate", merge: true },
      ],
    });
    show(client);
    const note = await screen.findByText(/Уже є в рахунку/);
    expect(plain(note.textContent)).toBe("Уже є в рахунку, тож не додамо: 2 рядки.");
  });

  it("IMP-05@main-flows FR 4: «клітинки з формулами», «приховані аркуші» and «залишок не перевірявся» are not questions of «Перевірка»", async () => {
    const { client } = api({
      rows: 100,
      flags: [{ code: "formula-cells" }, { code: "hidden-sheets" }, { code: "balance-not-checked" }],
    });
    show(client);
    expect(await screen.findByText("Питань немає")).toBeTruthy();
    expect(screen.queryByText("Клітинки з формулами.")).toBeNull();
    expect(screen.queryByText("Приховані аркуші.")).toBeNull();
    expect(screen.queryByText("Залишок не перевірявся.")).toBeNull();
  });
});

describe("IMP-08@main-flows FR 19 — states and languages", () => {
  it("IMP-08@main-flows FR 19: a lost connection is an error with «Спробувати ще»; an unknown batch is «не знайдено»", async () => {
    const { client } = api(
      { rows: 10 },
      { [`GET /v1/import/batches/${BATCH}`]: () => problem(500, "INTERNAL") },
    );
    show(client);
    expect(await screen.findByText("Не вдалося завантажити питання перевірки.")).toBeTruthy();
    cleanup();
    const missing = api(
      { rows: 10 },
      { [`GET /v1/import/batches/${BATCH}`]: () => problem(404, "NOT_FOUND") },
    );
    show(missing.client);
    expect(await screen.findByText("Імпорт не знайдено")).toBeTruthy();
  });

  it("IMP-08@main-flows FR 19: the step reads in English", async () => {
    const { client } = api({ rows: 200, dateOrder: true });
    show(client, "en");
    expect(
      await screen.findByRole("heading", { level: 2, name: /^1\s+question before applying$/ }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /Open file/ })).toBeTruthy();
    expect(screen.getByText("Apply")).toBeTruthy();
  });
});

describe("IMP-08@main-flows FR 16, AC 17 — isolation of the file's text and amounts, keyboard", () => {
  it("IMP-08@main-flows FR 16: on the step «Перевірка» the text of the file (the row with an error, the file name) and the amounts are each isolated in a bdi, so Arabic text does not reorder the sentence", async () => {
    const arabic = "مقهى الصنوبر";
    const { client } = api(
      {
        rows: 100,
        errorRows: [10],
        flags: [{ code: "checksum-mismatch", severity: "block", difference: "12.50" }],
      },
      {
        [`GET ${FILE}/rows`]: () => ({
          status: 200,
          body: {
            items: [
              {
                ...{
                  row: 10,
                  date: null,
                  valueDate: null,
                  currency: "EUR",
                  legs: [],
                  fee: null,
                  balance: null,
                  original: null,
                  rate: null,
                  description: arabic,
                  counterparty: arabic,
                  reference: null,
                  currencyMark: null,
                  flags: [],
                },
              },
            ],
            nextCursor: null,
          },
        }),
      },
    );
    show(client);
    await screen.findByRole("region", { name: /(не вдалося прочитати|немає дати)/ });
    const list = await screen.findByRole("table", { name: /Рядки з помилкою/ });
    await within(list).findByText(arabic);
    expect(within(list).getByText(arabic).tagName).toBe("BDI");
    const sum = paragraph(/відрізнятиметься від виписки/);
    expect(sum.querySelector("bdi")?.textContent).toMatch(/12[,.]50/);
    const files = screen.getByRole("list", { name: "Файли імпорту" });
    expect(files.querySelector("b > bdi")?.textContent).toContain("privat-oct-2026");
  });

  it("IMP-08@main-flows FR 16: the cell and the amount of a number reading are two separate bdi in the variant's note", async () => {
    const { client } = api({ rows: 100, clarifying: [7] });
    show(client);
    const group = await screen.findByRole("radiogroup", { name: /Як читати суми/ });
    const bdis = Array.from(within(group).getAllByRole("radio")[0]!.querySelectorAll("bdi"));
    expect(bdis.map((b) => b.textContent)).toContain("1.234");
    expect(bdis.length).toBeGreaterThanOrEqual(2);
  });

  it("IMP-08@main-flows AC 17: the step «Перевірка» works from the keyboard: Tab reaches «Відкрити файл», Enter opens the original, an answer is chosen with the arrow key, nothing is out of the Tab order", async () => {
    const user = userEvent.setup();
    const { client, calls } = api({ rows: 150, dateOrder: true });
    show(client);
    const group = await screen.findByRole("radiogroup", { name: /Дати/ });
    const main = document.querySelector("main")!;
    for (const el of main.querySelectorAll<HTMLElement>("button, a[href], [role=radio]")) {
      expect(el.getAttribute("tabindex") ?? "0").not.toMatch(/^[1-9]/);
    }
    const open = screen.getByRole("button", { name: /Відкрити файл/ });
    open.focus();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("complementary", { name: "Оригінал файлу" })).toBeTruthy();
    const checked = within(group).getAllByRole("radio")[0]!;
    checked.focus();
    expect(document.activeElement).toBe(checked);
    await user.keyboard("{ArrowRight}");
    await waitFor(() => expect(posted(calls)).toHaveLength(1));
    const close = screen.getByRole("button", { name: "Закрити файл" });
    close.focus();
    await user.keyboard(" ");
    expect(screen.queryByRole("complementary")).toBeNull();
  });
});

describe("IMP-08@main-flows AC26 (#1793) — «Застосувати» waits for a step the row gained", () => {
  const categories = (applicable: boolean) => ({
    [`GET /v1/import/batches/${BATCH}/files/${F1}/categories`]: () => ({
      status: 200,
      body: { applicable, categories: [], mode: "carry" },
    }),
  });

  it("IMP-08@main-flows AC26: the row gained «Категорії» — it has «!» and «Застосувати» is unavailable with the reason (opening the step clears it: imp08-ac26-marker.test.tsx)", async () => {
    show(api({ rows: 120 }, categories(false)).client);
    await screen.findByRole("heading", { level: 2, name: "Питань немає" });
    await waitFor(() => expect(window.localStorage.getItem(`ws.import.row.${BATCH}`)).not.toBeNull());
    cleanup();
    show(api({ rows: 120 }, categories(true)).client);
    await screen.findByRole("heading", { level: 2, name: "Питань немає" });
    const mark = await screen.findByRole("button", { name: /Категорії — є нове/ });
    expect(mark.getAttribute("data-state")).toBe("error");
    expect(isDisabled(applyButton())).toBe(true);
    expect(screen.getByText(/Відкрийте крок «Категорії»/)).toBeTruthy();
  });
});

describe("IMP-18@main-flows FR 3 — the new pairs after a 409 (web, #1872)", () => {
  const items = [
    ...Array.from({ length: 166 }, (_, i) => ({ row: i + 1, kind: "duplicate" })),
    ...Array.from({ length: 5 }, (_, i) => ({ row: 170 + i, kind: "possible-duplicate" })),
  ];
  const NEW = [
    { fileId: F1, row: 3 },
    { fileId: F1, row: 170 },
  ];

  it("IMP-18@main-flows FR 3: the pairs the apply returned open in «Порівняння пар» at once, marked «Нова пара» and filtered by «Нові 2»; «Усі 171» shows the rest", async () => {
    armNewPairs(BATCH, NEW);
    const { client } = api({ rows: 400, duplicates: items });
    show(client);
    const region = await screen.findByRole("region", { name: "Порівняння пар" });
    expect(screen.getByText("Нові пари: 2")).toBeTruthy();
    expect(within(region).getByRole("radio", { name: "Нові 2" })).toHaveProperty("checked", true);
    expect(await within(region).findAllByText("Нова пара")).toHaveLength(2);
    expect(within(region).queryAllByText("Можливий дубль")).toHaveLength(0);
    fireEvent.click(within(region).getByRole("radio", { name: "Усі 171" }));
    // «Усі» draws the first 100 pairs: row 3 is among them and still marked, row 170 is past them.
    expect(await within(region).findAllByText("Нова пара")).toHaveLength(1);
    expect(within(region).getAllByText("Дубль").length).toBeGreaterThan(0);
  });

  it("IMP-18@main-flows FR 3: deciding is the usual answer and «Застосувати» applies again: the intent is armed and the returned pairs are spent", async () => {
    armNewPairs(BATCH, NEW);
    const { client } = api({ rows: 400, duplicates: items });
    show(client);
    await screen.findByRole("region", { name: "Порівняння пар" });
    expect(peekNewPairs(BATCH)).toEqual(NEW);
    fireEvent.click(applyButton());
    expect(takeApplyIntent(BATCH)).toBe(true);
    expect(peekNewPairs(BATCH)).toEqual([]);
  });

  it("IMP-18@main-flows FR 3: without a return from the apply there is no banner and the comparison stays closed", async () => {
    const { client } = api({ rows: 400, duplicates: items });
    show(client);
    await screen.findByRole("radiogroup", { name: /Дублів:\s+171/ });
    expect(screen.queryByText(/Нові пари/)).toBeNull();
    expect(screen.queryByRole("region", { name: "Порівняння пар" })).toBeNull();
  });

  it("IMP-18@main-flows FR 3: the banner and the comparison read in English; a comparison that cannot load says so and offers «Retry»", async () => {
    armNewPairs(BATCH, NEW);
    const { client } = api(
      { rows: 400, duplicates: items },
      { [`GET /v1/transactions/${TX}`]: () => problem(500, "INTERNAL") },
    );
    show(client, "en");
    expect(await screen.findByText("New pairs: 2")).toBeTruthy();
    expect(await screen.findByText("Could not load the pairs.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});

describe("IMP-04@main-flows FR 3 — a table imported before is compared on «Перевірка» (scenario 5, #1761)", () => {
  const sheet = (date: string, amount: string, description: string) => ({
    date,
    amount: { amount, currency: "EUR" },
    description,
    category: null,
  });
  const FP = "s1:0123456789:20240405:0123456789:0123456789:0123456789:0";
  const COMPARED = {
    status: 200,
    body: {
      reimport: true,
      rows: [
        {
          row: 2,
          accountId: ACCOUNT,
          kind: "unchanged",
          of: TX,
          fingerprint: FP,
          sheet: sheet("2024-04-05", "-38.10", "SILPO book"),
        },
        {
          row: 3,
          accountId: ACCOUNT,
          kind: "new",
          fingerprint: FP,
          sheet: sheet("2024-04-06", "-12", "Хліб"),
        },
      ],
      missing: [],
      counts: { all: 2, changed: 0, new: 1, missing: 0, unchanged: 1 },
    },
  };

  it("IMP-04@main-flows FR 3: the step shows the file's «Усі», «Змінені», «Нові», «Зниклі з таблиці», «Без змін» with the server's counts, and its own «Застосувати» stays the only one", async () => {
    const { client } = api(
      { rows: 2 },
      {
        [`GET ${FILE}/comparison`]: () => COMPARED,
        "POST /v1/import/bank-merge-plan": () => ({
          status: 200,
          body: { auto: [], doubtful: [], unpaired: ["row:3"] },
        }),
      },
    );
    show(client);
    const tabs = await screen.findByRole("tablist", { name: "Які рядки показати" });
    expect(
      within(tabs)
        .getAllByRole("tab")
        .map((x) => x.getAttribute("aria-label")),
    ).toEqual(["Усі, 2", "Змінені, 0", "Нові, 1", "Зниклі з таблиці, 0", "Без змін, 1"]);
    expect(screen.getAllByText("Застосувати")).toHaveLength(1);
  });

  it("IMP-18@main-flows FR 1: a file that is not a table imported before adds nothing to the step", async () => {
    const { client } = api({ rows: 2 });
    show(client);
    await screen.findByRole("heading", { level: 2 });
    await waitFor(() => expect(screen.queryByRole("tablist", { name: "Які рядки показати" })).toBeNull());
  });
});
