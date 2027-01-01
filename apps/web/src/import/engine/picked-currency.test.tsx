import { cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeApi, problem, renderAt, resetAuthState, type Call, type Reply } from "../../auth/testing.tsx";
import { importPath } from "../../routing/routes.ts";
import { resetNavigationSession } from "../../routing/session.ts";
import { POLLING } from "../useImportStep.ts";
import { readingOf, readOf } from "./test/fixtures.ts";

vi.setConfig({ testTimeout: 30_000 });

/** IMP-08@main-flows FR 22: a picked currency belongs to the account it was picked for, not to its key. Synthetic data only. */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const PARSE = "00000000-0000-4000-8000-0000000000a1";
const at = `#${importPath(BATCH, "accounts")}`;
const ok = (body: unknown): Reply => ({ status: 200, body });

type Row = Record<string, unknown> & { parts: { fileId: string; key: string | null }[]; name: string };
const row = (fileId: string, name: string, over: Record<string, unknown> = {}): Row => ({
  parts: [{ fileId, key: null }],
  name,
  source: "statement",
  currency: null,
  currencyBasis: "unknown",
  currencyBasisColumn: null,
  multiCurrency: false,
  period: { from: "2026-11-01", to: "2026-11-26" },
  rowCount: 26,
  decision: null,
  accountId: null,
  into: null,
  awaitsConfirmation: false,
  ...over,
});
const bought = [
  { currency: "UAH", count: 3 },
  { currency: "EUR", count: 4 },
];
const keyed = (key: string, name: string, over: Record<string, unknown> = {}): Row => ({
  ...row(F1, name, { source: "block", purchaseCurrencies: bought, ...over }),
  parts: [{ fileId: F1, key }],
});
const ONE = keyed("a0", "Card one");
const TWO = keyed("a1", "Card two");
const moneyField = {
  field: "money-or-debt",
  variants: (["money", "debt"] as const).map((v) => ({
    answers: { tables: { "0": { moneyOrDebt: v } } },
    reads: [readOf(1, "2026-11-03", "12.50")],
  })),
};

interface Model {
  rows: Row[];
  /** What the server lists once it has read the file again: after an answer or a saved currency. */
  rowsAfter: Row[];
  /** The file has a question whose answer reads it again. */
  question?: boolean;
  /** The rows are not read after the first saved currency. */
  unreadable?: boolean;
}

function api(m: Model) {
  let rows = m.rows;
  let open = m.question === true;
  const files = [...new Set(rows.map((r) => r.parts[0]!.fileId))];
  const decided = new Map<string, Record<string, unknown>>();
  const currencies = new Map<string, string>();
  let parse = 0;
  const listed = () =>
    rows.map((r) => {
      const key = `${r.parts[0]!.fileId}|${r.parts[0]!.key ?? "own"}`;
      const d = decided.get(key);
      const currency = currencies.get(key);
      return {
        ...r,
        ...(currency && {
          currency,
          currencyBasis: "chosen",
        }),
        ...(d && { decision: d.action, accountId: d.accountId ?? null, balances: d.balances ?? [] }),
      };
    });
  const reading = () => ({
    ...readingOf(open ? [moneyField] : []),
    parseId: `${PARSE.slice(0, -1)}${parse}`,
  });
  const handlers: Record<string, (c: Call) => Reply> = {
    [`GET /v1/import/batches/${BATCH}`]: () =>
      ok({
        id: BATCH,
        state: "needs-review",
        version: 1,
        files: { accepted: files.length, rejected: 0 },
        fileList: files.map((id, i) => ({
          id,
          position: i + 1,
          fileName: `synthetic-${i + 1}.csv`,
          status: "accepted",
          format: "csv",
        })),
      }),
    [`GET /v1/import/batches/${BATCH}/accounts`]: () =>
      m.unreadable && currencies.size > 0 ? problem(500, "INTERNAL_ERROR") : ok({ accounts: listed() }),
    "GET /v1/accounts": () => ok({ items: [], nextCursor: null }),
    [`GET /v1/import/batches/${BATCH}/parse`]: () =>
      ok({
        batch: { id: BATCH, state: "needs-review" },
        progress: { pending: 0, parsed: files.length, failed: 0 },
        files: files.map((fileId) => ({
          fileId,
          state: "parsed",
          accountId: null,
          rowCount: 26,
          checks: {
            currency: null,
            flags: [],
            engine: {
              open: reading()
                .open.filter((f) => f.blocks)
                .map(({ field, table }) => ({ field, table })),
              review: null,
            },
            accounts: { accounts: rows.map((r, i) => ({ key: r.parts[0]!.key, firstRow: i + 2 })) },
          },
        })),
      }),
    ...Object.fromEntries(
      [F1].flatMap((f) => [
        [`GET /v1/import/batches/${BATCH}/files/${f}/reading`, () => ok({ reading: reading() })],
        [
          `GET /v1/import/batches/${BATCH}/files/${f}/review/original`,
          () => ok({ page: 1, pages: 1, rows: [{ row: 2, cells: ["03.11", "Corner shop", "12,50"] }] }),
        ],
        [`GET /v1/import/batches/${BATCH}/files/${f}/review/rows`, () => ok({ items: [{ row: 2 }] })],
      ]),
    ),
    [`POST /v1/import/batches/${BATCH}/files/${F1}/reading/answers`]: () => {
      open = false;
      rows = m.rowsAfter;
      decided.clear();
      parse += 1;
      return ok({ state: "parsed", parseId: reading().parseId, reopened: [] });
    },
    [`POST /v1/import/batches/${BATCH}/account-currency/preview`]: () => {
      const read = {
        currency: null,
        multiCurrency: false,
        currencyBasis: "unknown",
        currencyBasisColumn: null,
      };
      const counts = { rowsChanged: 26, rowsToAsk: 0, balanceCheck: "unknown", examples: [] };
      return ok({ previous: read, next: { ...read, currency: "UAH" }, ...counts });
    },
    [`POST /v1/import/batches/${BATCH}/decisions`]: (c) => {
      const sent = (c.body as { decisions: Record<string, unknown>[] }).decisions;
      for (const d of sent) {
        const key = `${String(d.fileId)}|${String(d.account)}`;
        if (d.kind === "account-currency") {
          currencies.set(key, String(d.currency));
          rows = m.rowsAfter;
          parse += 1;
        } else decided.set(key, d);
      }
      return ok({ version: 2 });
    },
    [`GET /v1/import/batches/${BATCH}/readiness`]: () => ok({ ready: false, refusals: [], codes: [] }),
  };
  const fake = fakeApi(handlers);
  const decisions = () =>
    fake.calls
      .filter((c) => c.method === "POST" && c.path.endsWith("/decisions"))
      .flatMap((c) => (c.body as { decisions: Record<string, unknown>[] }).decisions);
  return { ...fake, decisions };
}

const card = async (name: string) => within(await screen.findByRole("region", { name }));
const next = () => screen.getByRole("button", { name: "Далі: перевірка" });
const closed = () => next().getAttribute("aria-disabled") === "true";
const left = () => window.location.hash !== at;
const rest = (ms = 300) => new Promise((r) => setTimeout(r, ms));
const pick = async (name: string, currency: RegExp) =>
  userEvent.click((await card(name)).getByRole("radio", { name: currency }));

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  vi.spyOn(POLLING, "ms", "get").mockReturnValue(1);
});
afterEach(() => {
  cleanup();
  resetAuthState();
  resetNavigationSession();
  vi.restoreAllMocks();
  window.location.hash = "";
});

describe("IMP-08@main-flows FR 22: a picked currency is saved only for the account it was picked for", () => {
  const given = (fake: ReturnType<typeof api>) =>
    fake
      .decisions()
      .filter((d) => d.kind === "account-currency")
      .map((d) => [d.account, d.currency]);

  it("IMP-08@main-flows FR 22: after an answer the pick does not pass to another account under the same key", async () => {
    const fake = api({ rows: [ONE], rowsAfter: [keyed("a0", "Card two")], question: true });
    renderAt(at, fake.client);
    await pick("Card one", /^Євро/);
    await userEvent.click(await screen.findByRole("button", { name: "Це мої гроші" }));
    await card("Card two");
    await rest();
    expect(screen.queryAllByRole("radio", { checked: true })).toEqual([]);
    expect(closed()).toBe(true);
    await userEvent.click(next());
    await rest();
    expect(given(fake)).toEqual([]);
  });

  it("IMP-08@main-flows FR 22: after an answer the pick stays with the same account", async () => {
    const fake = api({ rows: [ONE], rowsAfter: [ONE], question: true });
    renderAt(at, fake.client);
    await pick("Card one", /^Євро/);
    await userEvent.click(await screen.findByRole("button", { name: "Це мої гроші" }));
    await waitFor(() => expect(closed()).toBe(false));
    await userEvent.click(next());
    await waitFor(() => expect(left()).toBe(true));
    expect(given(fake)).toEqual([["a0", "EUR"]]);
  });

  it("IMP-08@main-flows FR 22: «Далі» does not save a pick for an account that took the key after the first currency", async () => {
    const fake = api({ rows: [ONE, TWO], rowsAfter: [ONE, keyed("a1", "Card three")] });
    renderAt(at, fake.client);
    await pick("Card one", /^Гривня/);
    await pick("Card two", /^Євро/);
    await userEvent.click(next());
    await rest(600);
    expect(given(fake)).toEqual([["a0", "UAH"]]);
    expect(left()).toBe(false);
    expect((await card("Card three")).queryAllByRole("radio", { checked: true })).toEqual([]);
    expect(next().getAttribute("aria-busy")).not.toBe("true");
  });

  it("IMP-08@main-flows FR 22: an account gone after the first currency keeps the step and frees «Далі»", async () => {
    const fake = api({ rows: [ONE, TWO], rowsAfter: [ONE] });
    renderAt(at, fake.client);
    await pick("Card one", /^Гривня/);
    await pick("Card two", /^Євро/);
    await userEvent.click(next());
    await rest(600);
    expect(given(fake)).toEqual([["a0", "UAH"]]);
    expect(next().getAttribute("aria-busy")).not.toBe("true");
  });

  it("IMP-08@main-flows FR 22: with the rows unread after the first currency the next one is not sent", async () => {
    const fake = api({ rows: [ONE, TWO], rowsAfter: [ONE, TWO], unreadable: true });
    renderAt(at, fake.client);
    await pick("Card one", /^Гривня/);
    await pick("Card two", /^Євро/);
    await userEvent.click(next());
    await rest(600);
    expect(given(fake)).toEqual([["a0", "UAH"]]);
  });

  it("IMP-08@main-flows FR 22: two accounts of one file each get their own currency", async () => {
    const fake = api({ rows: [ONE, TWO], rowsAfter: [ONE, TWO] });
    renderAt(at, fake.client);
    await pick("Card one", /^Гривня/);
    await pick("Card two", /^Євро/);
    await userEvent.click(next());
    await waitFor(() => expect(left()).toBe(true));
    expect(given(fake)).toEqual([
      ["a0", "UAH"],
      ["a1", "EUR"],
    ]);
  });
});
