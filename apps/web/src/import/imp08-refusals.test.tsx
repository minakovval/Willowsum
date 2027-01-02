import { cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { problem, renderAt, resetAuthState } from "../auth/testing.tsx";
import { importPath } from "../routing/routes.ts";
import { resetNavigationSession } from "../routing/session.ts";
import { armApply } from "./applyIntent.ts";
import { BATCH, F1, message, wizardApi, type Model } from "./imp08-refusals.testing.ts";
import { resetNewPairs } from "./newPairs.ts";
import type { Refusal } from "./readiness.ts";
import { POLLING } from "./useImportStep.ts";

vi.setConfig({ testTimeout: 30_000 });

/**
 * IMP-08@main-flows FR 12, FR 13: the step «Перевірка» is never a dead end and never says what is not true — for every
 * refusal of the server's readiness. `CASES` is exhaustive by the type of the API: a new refusal code fails the typecheck.
 * Synthetic data only.
 */
const ACCOUNT = "00000000-0000-4000-8000-000000000001";
const ACCOUNTS_HREF = `#${importPath(BATCH, "accounts")}`;
const REVIEW_HREF = `#${importPath(BATCH, "review")}`;
const FILES_HREF = `#${importPath(BATCH, "files")}`;

interface Case {
  readonly name: string;
  readonly model: Model;
  /** What «Перевірка» says about it, and where its one action leads (`null` — the question is on the screen itself). */
  readonly review: { readonly says: RegExp; readonly action: string | null };
  /** «Готово» opened by address: the title and where the action leads. */
  readonly result: { readonly title: string; readonly action: string };
}

const confirm = (missing: boolean) => ({
  code: "confirm-account",
  message: message["confirm-account"],
  files: [
    {
      fileId: F1,
      missing,
      reasons: missing ? [] : [{ kind: "card", file: "··1111", account: "··2222" }],
      suggestedAccountId: null,
    },
  ],
});
const checksum = { severity: "block", code: "checksum-mismatch", difference: "10.00" };
const flags = {
  code: "flags",
  message: message.flags,
  files: [{ fileId: F1, flags: [{ ...checksum, choices: ["update", "keep"] }] }],
};
const UNDECIDED = { title: "Рахунки не визначено", action: ACCOUNTS_HREF };
const rows = (code: "clarifications" | "review-rows"): Case => ({
  name: code,
  model: {
    accountId: ACCOUNT,
    refusals: [
      { code, message: message[code], files: [{ fileId: F1, count: 1, rows: [2], dateOrder: false }] },
    ],
  },
  review: { says: new RegExp(message[code].uk), action: FILES_HREF },
  result: { title: message[code].uk, action: REVIEW_HREF },
});

const CASES: Record<Refusal["code"], readonly Case[]> = {
  "engine-fields": [
    {
      name: "engine-fields",
      model: {
        accountId: ACCOUNT,
        refusals: [
          {
            code: "engine-fields",
            message: message["engine-fields"],
            files: [{ fileId: F1, fields: [{ field: "number", table: 1 }], flags: [] }],
          },
        ],
      },
      review: { says: new RegExp(message["engine-fields"].uk), action: FILES_HREF },
      result: { title: message["engine-fields"].uk, action: REVIEW_HREF },
    },
  ],
  "confirm-account": [
    {
      name: "the account differs",
      model: { accountId: ACCOUNT, refusals: [confirm(false)] },
      review: { says: /перед застосуванням/, action: null },
      result: { title: message["confirm-account"].uk, action: REVIEW_HREF },
    },
    {
      name: "no account yet",
      model: { accountId: null, refusals: [confirm(true)] },
      review: { says: /Рахунки не визначено/, action: ACCOUNTS_HREF },
      result: UNDECIDED,
    },
  ],
  "file-accounts": [
    {
      name: "several accounts, none decided",
      model: {
        accountId: null,
        refusals: [
          {
            code: "file-accounts",
            message: message["file-accounts"],
            files: [{ fileId: F1, accounts: ["a0", "a1"], wide: false, flags: [] }],
          },
        ],
      },
      review: { says: /Рахунки не визначено/, action: ACCOUNTS_HREF },
      result: UNDECIDED,
    },
  ],
  clarifications: [rows("clarifications")],
  "review-rows": [rows("review-rows")],
  flags: [
    {
      name: "the balance differs, one account",
      model: { accountId: ACCOUNT, refusals: [flags], flags: [checksum] },
      review: { says: /перед застосуванням/, action: null },
      result: { title: message.flags.uk, action: REVIEW_HREF },
    },
    {
      name: "the balance differs, several accounts",
      model: { accountId: null, refusals: [flags], flags: [checksum] },
      review: { says: /перед застосуванням/, action: null },
      result: { title: message.flags.uk, action: REVIEW_HREF },
    },
  ],
};

const applyControl = () => screen.queryByText("Застосувати")?.closest("a, button") ?? null;
const canApply = () => {
  const el = applyControl();
  return el !== null && el.getAttribute("aria-disabled") !== "true" && !el.hasAttribute("disabled");
};
const hrefs = () => [...document.querySelectorAll("a")].map((a) => a.getAttribute("href"));
const text = () => document.body.textContent ?? "";
const open = (step: "review" | "categories" | "result", model: Model) =>
  renderAt(`#${importPath(BATCH, step)}`, wizardApi(model).client);

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  resetNewPairs();
  POLLING.ms = 5;
});
afterEach(cleanup);

describe.each(Object.entries(CASES))("IMP-08@main-flows FR 12, FR 13: refusal «%s»", (_code, cases) => {
  it.each(cases)(
    "IMP-08@main-flows FR 13: «Перевірка», $name: a question or a named reason, no apply",
    async (c) => {
      open("review", c.model);
      expect((await screen.findAllByText(c.review.says)).length).toBeGreaterThan(0);
      if (c.review.action) expect(hrefs()).toContain(c.review.action);
      expect(canApply()).toBe(false);
      expect(text()).not.toContain("Можна застосовувати");
      expect(text()).not.toContain("Питань немає");
    },
  );

  it.each(cases)("IMP-08@main-flows FR 13: «Категорії», $name: no «Застосувати»", async (c) => {
    open("categories", { ...c.model, categories: true });
    await screen.findByText("Далі: перевірка");
    await new Promise((r) => setTimeout(r, 100));
    expect(applyControl()).toBeNull();
  });

  it.each(cases)(
    "IMP-08@main-flows FR 13: «Готово» by address, $name: the reason and one action",
    async (c) => {
      open("result", c.model);
      expect(await screen.findByText(c.result.title)).toBeTruthy();
      expect(hrefs()).toContain(c.result.action);
      expect(applyControl()).toBeNull();
      expect(screen.queryByText("Імпорт завершено")).toBeNull();
    },
  );
});

describe("IMP-08@main-flows FR 13: «Готово» after a refused apply, and a batch with nothing read", () => {
  it("IMP-08@main-flows FR 13: IMPORT_NOT_READY names the reason of the batch's readiness", async () => {
    armApply(BATCH);
    open("result", {
      ...CASES["file-accounts"][0]!.model,
      over: { [`POST /v1/import/batches/${BATCH}/apply`]: () => problem(409, "IMPORT_NOT_READY") },
    });
    expect(await screen.findByText("Рахунки не визначено")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Визначити рахунки" }).getAttribute("href")).toBe(ACCOUNTS_HREF);
    expect(screen.queryByText("Імпорт завершено")).toBeNull();
  });

  it("IMP-08@main-flows FR 13: readiness that cannot be read: a neutral text and the way back to «Перевірка»", async () => {
    armApply(BATCH);
    open("result", {
      accountId: ACCOUNT,
      over: {
        [`POST /v1/import/batches/${BATCH}/apply`]: () => problem(409, "IMPORT_NOT_READY"),
        [`GET /v1/import/batches/${BATCH}/readiness`]: () => problem(500, "INTERNAL"),
      },
    });
    expect(await screen.findByText("Імпорт ще не застосовано")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Назад до перевірки" }).getAttribute("href")).toBe(REVIEW_HREF);
  });

  it("IMP-08@main-flows FR 13: no file was read: an empty state with the way to «Файли», no zeroes as success", async () => {
    open("review", { accountId: null, state: "failed" });
    expect(await screen.findByText("Жоден файл ще не прочитано")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Відкрити «Файли»" }).getAttribute("href")).toBe(FILES_HREF);
    expect(text()).not.toMatch(/Можна застосовувати|Питань немає|у файлах: 0/);
    expect(applyControl()).toBeNull();
  });

  it("IMP-08@main-flows FR 3, FR 12: a multi-account file opened on «Перевірка» is counted and listed", async () => {
    open("review", CASES["file-accounts"][0]!.model);
    expect(await screen.findByText("Рахунки не визначено")).toBeTruthy();
    await waitFor(() => expect(text()).toMatch(/Файли: 1 · у файлах: 7/));
    expect(screen.getAllByText(/vygadanyi\.csv/).length).toBeGreaterThan(0);
  });

  it("IMP-08@main-flows FR 12: «Можна застосовувати» only with «Застосувати» really available", async () => {
    open("review", { accountId: ACCOUNT });
    await waitFor(() => expect(text()).toContain("Можна застосовувати"));
    expect(canApply()).toBe(true);
  });
});

describe("IMP-08@main-flows FR 12: rows «Перевірка» cannot check are not offered to be skipped", () => {
  const skipAndConfirm = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Пропустити ці рядки" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Пропустити" }));
  };
  const NO_CURRENCY = { row: 2, state: "error", issue: "currency", flags: ["currency-missing"] };
  const UNREADABLE = { row: 9, state: "error", issue: "unreadable", flags: [] };
  /** `pages` — the pages of the file's error rows; `dates` — what the parse says about the order of day and month. */
  const open = (
    decisions: readonly unknown[],
    {
      pages = [[NO_CURRENCY]],
      dates = null,
      ...model
    }: { pages?: readonly (readonly unknown[])[]; dates?: unknown } & Partial<Model> = {},
  ) => {
    const sent: unknown[] = [];
    const rowsPage = (_: unknown, u: URL) => {
      const page = Number(u.searchParams.get("cursor") ?? 0);
      return {
        status: 200,
        body:
          u.searchParams.get("filter") === "error"
            ? { items: pages[page] ?? [], nextCursor: page + 1 < pages.length ? String(page + 1) : null }
            : { items: [], nextCursor: null },
      };
    };
    const review = {
      counts: {
        rows: 7,
        states: { ok: 0, "needs-review": 0, "needs-clarification": 0, error: 7, excluded: 0 },
        changed: 0,
        signUnconfirmed: 0,
      },
      signGroup: { rows: 0, action: null },
      analysis: {
        table: { headerRow: 1, dataRows: 7, evidence: [] },
        columns: [],
        dates,
        numbers: null,
        sign: null,
        currency: null,
      },
      encoding: null,
      delimiter: null,
    };
    const base = `/v1/import/batches/${BATCH}/files/${F1}`;
    const api = wizardApi({
      accountId: null,
      ...model,
      over: {
        [`POST /v1/import/batches/${BATCH}/decisions`]: (c) => {
          sent.push(...(c.body as { decisions: unknown[] }).decisions);
          return { status: 200, body: {} };
        },
        [`GET /v1/import/batches/${BATCH}/decisions`]: () => ({
          status: 200,
          body: {
            decisions: decisions.map((decision) => ({ decision, decidedAt: "2026-11-02T10:00:00Z" })),
            nextCursor: null,
          },
        }),
        [`GET ${base}/review`]: () => ({ status: 200, body: review }),
        [`GET ${base}/review/rows`]: rowsPage,
        // The server counts every error row, also those that only wait for the currency.
        [`GET /v1/import/batches/${BATCH}/error-rows`]: () => {
          const all = pages.flat() as { row: number }[];
          return {
            status: 200,
            body: {
              rowCount: all.length,
              files: [{ fileId: F1, rows: all.map((r) => r.row), leftOut: [] }],
              accounts: [],
            },
          };
        },
      },
    });
    renderAt(REVIEW_HREF, api.client);
    return sent;
  };

  it("IMP-08@main-flows FR 12: a file with several accounts and no currency column asks nothing about its rows and can be applied", async () => {
    open([]);
    await screen.findByText("Питань немає");
    expect(screen.queryByRole("button", { name: "Пропустити ці рядки" })).toBeNull();
    expect(screen.queryByText(/прочитано без сумнівів/)).toBeNull();
    expect(canApply()).toBe(true);
  });

  it("IMP-08@main-flows FR 12: a file whose own account «Рахунки» decided keeps the question about its error rows", async () => {
    open([{ kind: "file-account", fileId: F1, account: "own", action: "existing", accountId: ACCOUNT }]);
    expect(await screen.findByText("1 питання перед застосуванням")).toBeTruthy();
    expect(canApply()).toBe(false);
  });

  it("IMP-08@main-flows FR 12: such a file stays on the screen: its rows, its name and the ways to correct its reading", async () => {
    open([]);
    await screen.findByText("Питань немає");
    expect(text()).toContain("vygadanyi.csv");
    expect(hrefs().some((h) => h?.includes(`/rules/${F1}`))).toBe(true);
    expect(text()).toMatch(/7\sрядків/);
  });

  it("IMP-08@main-flows FR 12: such a file still asks about the order of day and month", async () => {
    const reading = (order: string, reads: string) => ({
      label: order,
      score: 0.5,
      value: { order },
      examples: [{ cell: "03.04.2024", reads }],
    });
    open([], {
      dates: {
        chosen: reading("dmy", "2024-04-03"),
        alternatives: [reading("mdy", "2024-03-04")],
        evidence: [{ code: "no-day-over-12", count: 7 }],
        flags: ["date-order-assumed"],
      },
    });
    expect(await screen.findByText("1 питання перед застосуванням")).toBeTruthy();
    expect(screen.queryByText("Питань немає")).toBeNull();
  });

  it("IMP-08@main-flows FR 12, FR 13: such a file whose totals differ asks about them here, not on «Файли»", async () => {
    open([], { refusals: [flags], flags: [checksum] });
    expect(await screen.findByText("1 питання перед застосуванням")).toBeTruthy();
    expect(screen.queryByRole("link", { name: "До файлів" })).toBeNull();
    expect(canApply()).toBe(false);
  });

  it("IMP-08@main-flows FR 12: an unreadable row of such a file, also on a later page, is asked about; only it is skipped", async () => {
    const sent = open([], { pages: [[NO_CURRENCY], [{ ...NO_CURRENCY, row: 3 }, UNREADABLE]] });
    expect(await screen.findByText("1 питання перед застосуванням")).toBeTruthy();
    await skipAndConfirm();
    await waitFor(() => expect(sent).toEqual([{ kind: "row", fileId: F1, row: 9, action: "exclude" }]));
  });

  it("IMP-08@main-flows FR 12, FR 13: rows with no currency that the review calls errors under the decision on their account are asked about; those of an undecided account are not", async () => {
    const decided = (account: string, action: string) => ({
      kind: "file-account",
      fileId: F1,
      account,
      action,
    });
    const sent = open(
      [
        { ...decided("a0", "existing"), accountId: ACCOUNT },
        { ...decided("a1", "create"), currency: "EUR" },
        { ...decided("a2", "merge"), into: "a0" },
        { ...decided("a3", "merge"), into: "a1" },
        decided("a5", "skip"),
      ],
      {
        pages: [
          [{ ...NO_CURRENCY, account: "a4" }],
          [
            { ...NO_CURRENCY, row: 3, account: "a0" },
            { ...NO_CURRENCY, row: 4, account: "a1" },
            { ...NO_CURRENCY, row: 5, account: "a2" },
            { ...NO_CURRENCY, row: 6, account: "a3" },
            { ...NO_CURRENCY, row: 7, account: "a5" },
          ],
        ],
      },
    );
    expect(await screen.findByText("1 питання перед застосуванням")).toBeTruthy();
    expect(canApply()).toBe(false);
    await skipAndConfirm();
    const skip = (row: number) => ({ kind: "row", fileId: F1, row, action: "exclude" });
    await waitFor(() => expect(sent).toEqual([skip(3), skip(4), skip(5), skip(6)]));
  });

  it.each(["fee-unreadable", "fee-basis-unknown"])(
    "IMP-08@main-flows FR 12, FR 13: a row with no currency and a fee the apply refuses (%s) is asked about",
    async (flag) => {
      const sent = open([], {
        pages: [[NO_CURRENCY], [{ ...NO_CURRENCY, row: 5, flags: ["currency-missing", flag] }]],
      });
      expect(await screen.findByText("1 питання перед застосуванням")).toBeTruthy();
      expect(canApply()).toBe(false);
      await skipAndConfirm();
      await waitFor(() => expect(sent).toEqual([{ kind: "row", fileId: F1, row: 5, action: "exclude" }]));
    },
  );
});
