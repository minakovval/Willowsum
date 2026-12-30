import { act, cleanup, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { installMatchMedia } from "@willowsum/ui/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeApi, problem, renderAt, resetAuthState, type Call, type Reply } from "../../auth/testing.tsx";
import { reoffered } from "../accountsModel.ts";
import { useAnswerNotes } from "./AnswerNotes.tsx";
import { importPath } from "../../routing/routes.ts";
import { resetNavigationSession } from "../../routing/session.ts";
import { readingOf, readOf } from "./test/fixtures.ts";
import type { Reading } from "./readingApi.ts";
import { POLLING } from "../useImportStep.ts";

vi.setConfig({ testTimeout: 30_000 });

/** ENG-08@engine: «Рахунки» for files read by the new engine. Synthetic data only; the readings are invented. */
const BATCH = "00000000-0000-4000-8000-0000000000b1";
const F1 = "00000000-0000-4000-8000-0000000000f1";
const F2 = "00000000-0000-4000-8000-0000000000f2";
const ACC1 = "00000000-0000-4000-8000-000000000a01";
const PARSE = "00000000-0000-4000-8000-0000000000a1";
const PARSE2 = "00000000-0000-4000-8000-0000000000a2";
const at = `#${importPath(BATCH, "accounts")}`;
const ok = (body: unknown): Reply => ({ status: 200, body });

const row = (fileId: string, key: string | null, name: string, over: Record<string, unknown> = {}) => ({
  parts: [{ fileId, key }],
  name,
  source: key === null ? "statement" : "block",
  currency: "EUR",
  period: { from: "2024-05-01", to: "2024-05-31" },
  rowCount: key === "a1" ? 12 : 48,
  decision: null,
  accountId: null,
  into: null,
  awaitsConfirmation: false,
  ...over,
});
const TWO = [row(F1, "a0", "…4417"), row(F1, "a1", "Savings")];
const account = {
  id: ACC1,
  kind: "current",
  group: "cash",
  name: "Daily",
  number: { last4: "4417", masked: "··4417" },
  status: "active",
  currencies: [{ currency: "EUR" }],
};

const moneyField = {
  field: "money-or-debt",
  variants: (["money", "debt"] as const).map((v) => ({
    answers: { tables: { "0": { moneyOrDebt: v } } },
    reads: [readOf(1, "2024-05-03", "12.50")],
  })),
};

interface Model {
  rows?: ReturnType<typeof row>[];
  reading?: Reading;
  /** The reading after an answer. */
  after?: Reading;
  /** `false` — the old engine: the parse says nothing of the new one. */
  engine?: boolean;
  answer?: () => Reply | Promise<Reply>;
  /** The rows the server lists after an answer. */
  rowsAfter?: ReturnType<typeof row>[];
  /** A reply in place of the usual one; undefined — the usual one. */
  decide?: () => Reply | Promise<Reply | undefined> | undefined;
  accounts?: () => Promise<unknown> | undefined;
  parse?: () => Reply | undefined;
  /** The operations of the file, in place of one in row 2. */
  reviewed?: { row: number }[];
  /** The rows the server lists now, in place of `rows`. */
  listed?: () => ReturnType<typeof row>[] | undefined;
  /** What the preview of another account currency says on top of the counts. */
  preview?: Record<string, unknown>;
  /** The preview by the choice asked, in place of `preview`. */
  previewOf?: (multiCurrency: boolean) => Promise<Record<string, unknown>>;
}

function api(m: Model = {}) {
  let rows = m.rows ?? TWO;
  let reading = m.reading ?? readingOf([]);
  let currency: string | null = null;
  const files = [...new Set(rows.map((r) => r.parts[0]!.fileId))];
  const asked = () => reading.open.filter((f) => f.blocks).map(({ field, table }) => ({ field, table }));
  const decided = new Map<string, Record<string, unknown>>();
  const handlers: Record<string, (c: Call, u: URL) => Reply | Promise<Reply>> = {
    [`GET /v1/import/batches/${BATCH}`]: () =>
      ok({
        id: BATCH,
        state: "needs-review",
        version: 1,
        files: { accepted: files.length, rejected: 0 },
        fileList: files.map((id, i) => ({
          id,
          position: i + 1,
          fileName: `synthetic-${i + 1}.xlsx`,
          status: "accepted",
          format: "xlsx",
        })),
      }),
    [`GET /v1/import/batches/${BATCH}/accounts`]: async () => {
      // As the server: the rows carry the decisions saved before this read began.
      const now = (m.listed?.() ?? rows).map((r) => {
        const d = decided.get(`${r.parts[0]!.fileId}|${r.parts[0]!.key ?? "own"}`);
        if (!d?.action) return r;
        const kept = { accountId: d.accountId ?? r.accountId, into: d.into ?? null };
        return { ...r, ...kept, decision: d.action, balances: d.balances ?? [] };
      });
      await m.accounts?.();
      return ok({ accounts: now });
    },
    [`POST /v1/import/batches/${BATCH}/account-currency/preview`]: async (c) => {
      const read = {
        currency: "EUR",
        multiCurrency: false,
        currencyBasis: "chosen",
        currencyBasisColumn: null,
      };
      const counts = { rowsChanged: 1, rowsToAsk: 0, balanceCheck: "matches", examples: [] };
      return ok({
        previous: read,
        next: { ...read, currency },
        ...counts,
        ...m.preview,
        ...(await m.previewOf?.(!!currencyAsked(c).multiCurrency)),
      });
    },
    "GET /v1/accounts": () => ok({ items: [account], nextCursor: null }),
    [`GET /v1/import/batches/${BATCH}/parse`]: () =>
      m.parse?.() ??
      ok({
        batch: { id: BATCH, state: "needs-review" },
        progress: { pending: 0, parsed: files.length, failed: 0 },
        files: files.map((fileId) => ({
          fileId,
          state: "parsed",
          accountId: null,
          rowCount: 60,
          checks: {
            currency: "EUR",
            flags: [],
            ...(fileId === F1 && (m.engine ?? true) && { engine: { open: asked(), review: null } }),
            ...(rows.some((r) => r.parts[0]!.fileId === fileId && r.parts[0]!.key !== null) && {
              accounts: {
                accounts: [
                  { key: "a0", firstRow: 2 },
                  { key: "a1", firstRow: 3 },
                ],
              },
            }),
          },
        })),
      }),
    [`GET /v1/import/batches/${BATCH}/files/${F1}/reading`]: () => ok({ reading }),
    [`GET /v1/import/batches/${BATCH}/files/${F1}/review/original`]: () =>
      ok({
        page: 1,
        pages: 1,
        rows: [
          { row: 2, cells: ["03.05", "Corner shop", "12,50"] },
          { row: 3, cells: ["04.05", "Deposit", "100,00"] },
        ],
      }),
    [`GET /v1/import/batches/${BATCH}/files/${F1}/review/rows`]: () =>
      ok({ items: m.reviewed ?? [{ row: 2 }], nextCursor: null }),
    [`POST /v1/import/batches/${BATCH}/files/${F1}/reading/answers`]: async () => {
      const reply = await (m.answer?.() ?? ok({ state: "parsed", parseId: PARSE, reopened: [] }));
      if (reply !== "network" && reply.status === 200) {
        reading = m.after ?? readingOf([]);
        rows = m.rowsAfter ?? rows;
      }
      return reply;
    },
    [`POST /v1/import/batches/${BATCH}/decisions`]: async (c) => {
      const instead = await m.decide?.();
      if (instead) return instead;
      for (const d of (c.body as { decisions: Record<string, unknown>[] }).decisions)
        decided.set(`${String(d.fileId)}|${String(d.account)}`, d);
      // A currency the person gives makes the server read the file again: a new parse.
      for (const d of (c.body as { decisions: Record<string, unknown>[] }).decisions)
        if (d.kind === "account-currency") {
          currency = String(d.currency);
          reading = { ...reading, parseId: PARSE2 };
        }
      return ok({ version: 2 });
    },
    [`GET /v1/import/batches/${BATCH}/readiness`]: () => ok({ ready: false, refusals: [], codes: [] }),
  };
  const fake = fakeApi(handlers);
  const sent = (end: string) =>
    fake.calls.filter((c) => c.method === "POST" && c.path.endsWith(end)).map((c) => c.body);
  return { ...fake, sent, decided };
}

const card = async (name: string) => within(await screen.findByRole("region", { name }));
const next = () => screen.getByRole("button", { name: "Далі: перевірка" });
const closed = () => next().getAttribute("aria-disabled") === "true";

beforeEach(() => {
  installMatchMedia({ width: 1280 });
  resetAuthState();
  resetNavigationSession();
  POLLING.ms = 1;
});
afterEach(cleanup);

describe("ENG-08@engine: the step «Рахунки» of a file read by the new engine", () => {
  it("ENG-08@engine AC12 FR4, IMP-15@engine FR1 AC3: two accounts — each with its name, operations, period, example row and nothing chosen", async () => {
    const { client, sent } = api();
    renderAt(at, client);
    const first = await card("…4417");
    expect(first.getByText(/48 (рядків|транзакцій)/)).toBeTruthy();
    expect(await first.findByText("Corner shop")).toBeTruthy();
    expect(first.getByText("Corner shop").tagName).toBe("BDI");
    const second = await card("Savings");
    expect(await second.findByText("Deposit")).toBeTruthy();
    expect(screen.queryByText(/Типові рішення вже обрано/)).toBeNull();
    expect(screen.queryByText("Залишок на сьогодні")).toBeNull();
    expect(first.queryByText("Ваша відповідь:")).toBeNull();
    expect(first.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    expect(closed()).toBe(true);
    expect(screen.getByText(/Лишилось вибрати: \u2068…4417\u2069; \u2068Savings\u2069/)).toBeTruthy();
    // IMP-15@engine AC3: no account is chosen or made before the person answers.
    expect(sent("/decisions")).toHaveLength(0);
  });

  it("ENG-08@engine AC12: one tap chooses the account with its currency; «Далі» opens once every account has one", async () => {
    const { client, decided } = api();
    renderAt(at, client);
    const first = await card("…4417");
    await userEvent.click(first.getByRole("button", { name: /Це мій наявний: Daily.*Ті самі останні/ }));
    expect(await first.findByText("Ваша відповідь:")).toBeTruthy();
    expect(closed()).toBe(true);
    const second = await card("Savings");
    await userEvent.click(second.getByRole("button", { name: /^Створити рахунок/ }));
    await waitFor(() => expect(closed()).toBe(false));
    expect(second.getByText("Створити рахунок у EUR")).toBeTruthy();
    await waitFor(() => expect(decided.size).toBe(2));
    expect(decided.get(`${F1}|a0`)).toMatchObject({ action: "existing", accountId: ACC1 });
    expect(decided.get(`${F1}|a1`)).toMatchObject({ action: "create", currency: "EUR" });
    expect(document.activeElement?.textContent).toBe("Змінити");
  });

  it("ENG-08@engine FR4: «Інший рахунок або валюта» offers every choice of the step, none preselected", async () => {
    const { client } = api();
    renderAt(at, client);
    const second = await card("Savings");
    await userEvent.click(second.getByRole("button", { name: "Інший рахунок або валюта: Savings" }));
    const select = second.getByRole("combobox", { name: /Що зробити/ }) as HTMLSelectElement;
    expect(select.value).toBe("");
    await userEvent.selectOptions(select, "skip");
    expect(await second.findByText("Ваша відповідь:")).toBeTruthy();
  });

  it("ENG-08@engine FR4: two accounts of one file told apart by nothing else say their first row", async () => {
    const twins = [row(F1, "a0", "…4417"), row(F1, "a1", "…4417", { rowCount: 48 })];
    renderAt(at, api({ rows: twins }).client);
    expect(await screen.findByRole("region", { name: "…4417, перший рядок 2" })).toBeTruthy();
    expect(screen.getByRole("region", { name: "…4417, перший рядок 3" })).toBeTruthy();
  });

  it("ENG-08@engine FR4: an account with another number is never offered for the currency alone", async () => {
    const { client } = api({ rows: [row(F1, "a0", "…4417"), row(F1, "a1", "…0932")] });
    renderAt(at, client);
    const second = await card("…0932");
    expect(second.queryByRole("button", { name: /Це мій наявний/ })).toBeNull();
    expect(second.getByRole("button", { name: /^Створити рахунок/ })).toBeTruthy();
  });

  it("IMP-08@engine FR2: a sure match of the server is «Це мій наявний» beforehand, and can be changed", async () => {
    const proposed = { accountId: ACC1, sure: true, reasons: [{ kind: "number" }] };
    const { client, decided } = api({
      rows: [row(F1, "a0", "…4417", { proposed }), row(F1, "a1", "Savings")],
    });
    renderAt(at, client);
    const first = await card("…4417");
    // Not chosen by the person: it is a suggestion, not their answer.
    expect(first.getByText("Пропозиція:")).toBeTruthy();
    expect(first.queryByText("Ваша відповідь:")).toBeNull();
    expect(first.getByRole("button", { name: "Змінити: …4417" })).toBeTruthy();
    expect((await card("Savings")).queryByText("Ваша відповідь:")).toBeNull();
    await waitFor(() => expect(decided.get(`${F1}|a0`)).toMatchObject({ accountId: ACC1 }));
    expect(decided.size).toBe(1);
    await userEvent.click(first.getByRole("button", { name: "Змінити: …4417" }));
    await userEvent.click(first.getByRole("button", { name: /Це мій наявний: Daily/ }));
    expect(await first.findByText("Ваша відповідь:")).toBeTruthy();
    expect(first.queryByText("Пропозиція:")).toBeNull();
  });

  it("IMP-08@engine AC4 FR2: «гроші чи борг» of the only account is asked in its card, with no default", async () => {
    const after = readingOf([], { answers: { tables: { "0": { moneyOrDebt: "debt" } } } });
    const { client, sent } = api({
      rows: [row(F1, null, "Card ··4417", { decision: "create" })],
      reading: readingOf([moneyField]),
      after,
    });
    renderAt(at, client);
    const one = await card("Card ··4417");
    expect(one.getAllByRole("group", { name: "Залишок — це ваші гроші чи ваш борг?" })).not.toHaveLength(0);
    expect(closed()).toBe(true);
    expect(screen.getByText(/Лишилось вибрати: Залишок — це ваші гроші чи ваш борг\?/)).toBeTruthy();
    await userEvent.click(one.getByRole("button", { name: "Це мій борг" }));
    await waitFor(() => expect(closed()).toBe(false));
    expect(sent("/answers")).toEqual([{ parseId: PARSE, set: { tables: { "0": { moneyOrDebt: "debt" } } } }]);
    // FR 10: the answer stays visible and can be changed from there.
    await userEvent.click(screen.getByRole("button", { name: /^Змінити: Залишок/ }));
    expect(screen.getByRole("button", { name: "Це мої гроші" })).toBeTruthy();
  });

  it("ENG-08@engine AC12: before the sum column is known the card shows the file's rows and one of them", async () => {
    const block = {
      id: 0,
      last4: null,
      sheets: [],
      currency: null,
      marks: [],
      records: 0,
      rows: 7,
      example: 4,
    };
    const { client } = api({
      rows: [row(F1, null, "Card ··4417", { rowCount: 0 })],
      reading: readingOf([], {
        blocks: [{ ...block, owner: { value: null, basis: "open" } }],
        lines: [{ record: 4, row: 3, text: null }],
      }),
      reviewed: [],
    });
    renderAt(at, client);
    const one = await card("Card ··4417");
    expect(one.getByText(/7 (рядків|транзакцій)/)).toBeTruthy();
    expect(await one.findByText("Deposit")).toBeTruthy();
  });

  for (const [split, choices, change] of [
    ["one", ["one"], null],
    ["several", ["one"], ["Усе це один рахунок"]],
    ["one", ["one", "several"], ["Усе це один рахунок", "Це кілька окремих рахунків"]],
  ] as const)
    it(`ENG-08@engine FR10: the answer «${split}» can be changed only to what the server takes: ${choices.join(", ")}`, async () => {
      const { client } = api({
        rows: [row(F1, null, "Card ··4417")],
        reading: readingOf([], {
          answers: { accounts: { split } },
          accounts: { splitChoices: [...choices] },
        }),
      });
      renderAt(at, client);
      const asked = within(await screen.findByRole("group", { name: "Це один рахунок чи кілька?" }));
      const button = asked.queryByRole("button", { name: /^Змінити/ });
      expect(!!button).toBe(change !== null);
      if (!button || !change) return;
      await userEvent.click(button);
      const names = asked.getAllByRole("button").map((b) => b.textContent);
      expect(names).toEqual([...change]);
    });

  it("ENG-08@engine FR6: of several accounts nothing says whose the row is — the question stands apart, one request at a time", async () => {
    let release = () => {};
    const { client, sent } = api({
      reading: readingOf([moneyField]),
      answer: () => new Promise((r) => (release = () => r(problem(500, "INTERNAL")))),
    });
    renderAt(at, client);
    const debt = await screen.findByRole("button", { name: "Це мій борг" });
    expect((await card("…4417")).queryByRole("button", { name: "Це мій борг" })).toBeNull();
    await userEvent.click(debt);
    await userEvent.click(debt);
    expect(sent("/answers")).toHaveLength(1);
    // EC 10: the failed answer keeps what was chosen and can be sent again.
    const first = await card("…4417");
    await userEvent.click(first.getByRole("button", { name: /^Створити рахунок/ }));
    release();
    await userEvent.click(await screen.findByRole("button", { name: "Спробувати ще раз" }));
    expect(sent("/answers")).toHaveLength(2);
    expect(first.getByText("Ваша відповідь:")).toBeTruthy();
  });

  it.each([
    ["apart from the cards, under the step's title", TWO, 3],
    ["in the card of its account", [row(F1, null, "Card ··4417", { decision: "create" })], 4],
  ] as const)("ENG-08@engine FR 14: a question %s skips no heading level", async (_where, rows, level) => {
    const { client } = api({ rows: [...rows], reading: readingOf([moneyField]) });
    renderAt(at, client);
    const name = "Залишок — це ваші гроші чи ваш борг?";
    expect(await screen.findByRole("heading", { level, name })).toBeTruthy();
  });

  it("ENG-08@engine FR5: a 409 — the file was read again — reads the step anew", async () => {
    const { client, calls } = api({
      reading: readingOf([moneyField]),
      answer: () => problem(409, "BATCH_STATE_CONFLICT"),
    });
    renderAt(at, client);
    await userEvent.click(await screen.findByRole("button", { name: "Це мої гроші" }));
    await waitFor(() => expect(calls.filter((c) => c.path.endsWith("/reading")).length).toBe(2));
    expect(screen.getByText(/Файл тим часом перечитано/)).toBeTruthy();
  });

  it("ENG-08@engine FR4: with mixed files the old file keeps its table and default; the engine off — no new request", async () => {
    const mixed = api({ rows: [row(F1, "a0", "…4417"), row(F2, null, "Old file")] });
    renderAt(at, mixed.client);
    await card("…4417");
    const table = within(await screen.findByRole("table"));
    expect((table.getByRole("combobox") as HTMLSelectElement).value).toBe("create");
    await waitFor(() => expect([...mixed.decided.keys()]).toEqual([`${F2}|own`]));
    cleanup();
    const off = api({ engine: false });
    renderAt(at, off.client);
    await screen.findByRole("table");
    expect(screen.queryByRole("region", { name: "…4417" })).toBeNull();
    expect(off.calls.filter((c) => /\/(reading|review)/.test(c.path))).toEqual([]);
  });
});

/** The currency choice a preview request carries. */
function currencyAsked(c: Call): { multiCurrency?: boolean } {
  return c.body as { multiCurrency?: boolean };
}

/** A reply the test lets through when it wants. */
function held() {
  let release = () => {};
  const wait = new Promise<void>((r) => (release = r));
  return { wait, release: () => release() };
}
const sure = { accountId: ACC1, sure: true, reasons: [{ kind: "number" }] };
const oldFile = () => within(screen.getByRole("table")).getByRole("combobox") as HTMLSelectElement;
const rowReads = (calls: Call[]) => calls.filter((c) => c.path.endsWith(`${BATCH}/accounts`)).length;
const press = (name: string | RegExp) => userEvent.click(screen.getByRole("button", { name }));

describe("ENG-08@engine: a read of the step in place keeps what the person did", () => {
  const mixed = [row(F1, "a0", "…4417", { proposed: sure }), row(F2, null, "Old file")];

  it("ENG-08@engine FR4: a choice whose save failed survives the re-read and is sent again", async () => {
    let failing = true;
    const { client, decided } = api({
      rows: mixed,
      reading: readingOf([moneyField]),
      decide: () => (failing ? problem(500, "INTERNAL") : undefined),
    });
    renderAt(at, client);
    const first = await card("…4417");
    await userEvent.click(first.getByRole("button", { name: "Змінити: …4417" }));
    await userEvent.click(first.getByRole("button", { name: /^Створити рахунок/ }));
    await userEvent.selectOptions(oldFile(), "skip");
    expect(await screen.findByText(/не вдалося зберегти рішення/)).toBeTruthy();
    failing = false;
    await press("Це мої гроші");
    await waitFor(() => expect(decided.get(`${F2}|own`)).toMatchObject({ action: "skip" }));
    expect(decided.get(`${F1}|a0`)).toMatchObject({ action: "create" });
    expect(oldFile().value).toBe("skip");
  });

  it("ENG-08@engine FR4: the re-read waits for a choice still being saved", async () => {
    const save = held();
    let slow = false;
    const { client, calls } = api({
      rows: mixed,
      reading: readingOf([moneyField]),
      decide: () => (slow ? save.wait.then(() => undefined) : undefined),
    });
    renderAt(at, client);
    await card("…4417");
    slow = true;
    await userEvent.selectOptions(oldFile(), "skip");
    const before = rowReads(calls);
    await press("Це мої гроші");
    await new Promise((r) => setTimeout(r, 50));
    expect(rowReads(calls)).toBe(before);
    save.release();
    await waitFor(() => expect(rowReads(calls)).toBeGreaterThan(before));
    expect(oldFile().value).toBe("skip");
  });

  it("ENG-08@engine FR4: a choice made while the rows are read again stays", async () => {
    const read = held();
    let slow = false;
    const { client, calls } = api({
      rows: mixed,
      reading: readingOf([moneyField]),
      accounts: () => (slow ? read.wait : undefined),
    });
    renderAt(at, client);
    await card("…4417");
    slow = true;
    const before = rowReads(calls);
    await press("Це мої гроші");
    await waitFor(() => expect(rowReads(calls)).toBeGreaterThan(before));
    await userEvent.selectOptions(oldFile(), "skip");
    read.release();
    await new Promise((r) => setTimeout(r, 50));
    expect(oldFile().value).toBe("skip");
  });

  it("ENG-08@engine FR4: after «це мій борг» the balance offered as money is not kept in the choice", async () => {
    const offered = { suggestedBalance: { currency: "EUR", amount: "1200.00", date: "2024-05-31" } };
    const answered = (moneyOrDebt: "money" | "debt") =>
      readingOf([], { answers: { tables: { "0": { moneyOrDebt } } } });
    const balances = [{ currency: "EUR", amount: "1200.00" }];
    const { client, decided } = api({
      rows: [row(F1, null, "Card", offered)],
      rowsAfter: [row(F1, null, "Card")],
      reading: answered("money"),
      after: answered("debt"),
    });
    renderAt(at, client);
    const one = await card("Card");
    await userEvent.click(one.getByRole("button", { name: /^Створити рахунок/ }));
    await waitFor(() => expect(decided.get(`${F1}|own`)).toMatchObject({ balances }));
    await press(/^Змінити: Залишок/);
    await press("Це мій борг");
    await waitFor(() => expect(decided.get(`${F1}|own`)).not.toHaveProperty("balances"));
    expect(decided.get(`${F1}|own`)).toMatchObject({ action: "create" });
  });

  it("ENG-08@engine FR4: when the parse fails on a re-read, no default is saved over the new engine's files", async () => {
    let failing = false;
    const { client, sent } = api({
      reading: readingOf([moneyField]),
      parse: () => (failing ? problem(503, "MODULE_UNAVAILABLE") : undefined),
    });
    renderAt(at, client);
    await card("…4417");
    failing = true;
    await press("Це мої гроші");
    expect(await screen.findByRole("button", { name: /Спробувати|Повторити/ })).toBeTruthy();
    expect(sent("/decisions")).toHaveLength(0);
  });

  it("ENG-08@engine FR5: a currency applied reads the file anew; «Повторити» keeps the parse it was asked for", async () => {
    let failing = true;
    const reading = { currency: "EUR", currencyBasis: "header", multiCurrency: false };
    const { client, sent } = api({
      rows: [row(F1, null, "Card", reading)],
      reading: readingOf([moneyField]),
      after: readingOf([moneyField]),
      answer: () => (failing ? problem(500, "INTERNAL") : ok({ state: "parsed", reopened: [] })),
    });
    renderAt(at, client);
    await userEvent.click(await screen.findByRole("button", { name: "Це мій борг" }));
    await screen.findByRole("button", { name: "Спробувати ще раз" });
    await press("Змінити валюту рахунку Card");
    const dialog = within(screen.getByRole("dialog"));
    await userEvent.click(dialog.getByRole("radio", { name: /У кількох валютах/ }));
    const apply = dialog.getByRole("button", { name: "Перечитати файл з цим вибором" });
    await waitFor(() => expect(apply.getAttribute("aria-disabled")).not.toBe("true"));
    await userEvent.click(apply);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await press("Спробувати ще раз");
    await waitFor(() => expect(sent("/answers")).toHaveLength(2));
    failing = false;
    await press("Це мої гроші");
    await waitFor(() => expect(sent("/answers")).toHaveLength(3));
    expect(sent("/answers").map((b) => (b as { parseId: string }).parseId)).toEqual([PARSE, PARSE, PARSE2]);
  });

  it("ENG-08@engine FR4: after an answer to the file's question the focus goes to «Змінити»", async () => {
    const after = readingOf([], { answers: { tables: { "0": { moneyOrDebt: "debt" } } } });
    const { client } = api({ reading: readingOf([moneyField]), after });
    renderAt(at, client);
    await userEvent.click(await screen.findByRole("button", { name: "Це мій борг" }));
    await waitFor(() =>
      expect(document.activeElement?.getAttribute("aria-label")).toMatch(/^Змінити: Залишок/),
    );
  });

  it("ENG-08@engine FR4: with no card, «Далі» says the file's question waits", async () => {
    const offer = { offer: { fileIds: [F1], reasons: [] } };
    const { client } = api({ rows: [row(F1, null, "Card", offer)], reading: readingOf([moneyField]) });
    renderAt(at, client);
    expect(await screen.findByText(/Лишилось вибрати: Залишок — це ваші гроші чи ваш борг\?/)).toBeTruthy();
  });

  it("IMP-15@main-flows AC9: an untouched card of a column offers «Прибрати колонку» and no field of a choice", async () => {
    const column = { source: "column", awaitsConfirmation: true };
    const { client } = api({ rows: [row(F1, "a0", "…4417", column), row(F1, "a1", "Savings", column)] });
    renderAt(at, client);
    const first = await card("…4417");
    expect(first.getByRole("button", { name: /Прибрати колонку.*…4417/ })).toBeTruthy();
    expect(first.queryByText("Залишок на сьогодні")).toBeNull();
    expect(first.queryByRole("combobox")).toBeNull();
  });
});

describe("ENG-08@engine AC12: the card of «Перевірка» and the questions of «Рахунки»", () => {
  const review = `#${importPath(BATCH, "review")}`;
  const amounts = {
    field: "date-order",
    variants: (["dmy", "mdy"] as const).map((dateOrder) => ({
      answers: { tables: { "0": { dateOrder } } },
      reads: [readOf(1, dateOrder === "dmy" ? "2024-05-03" : "2024-03-05", "12.50")],
    })),
  };
  const open = (refusals: unknown[], reading: Reading) =>
    fakeApi({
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
              accountId: null,
              rowCount: 3,
              checks: {
                currency: "EUR",
                flags: [],
                engine: { open: reading.open.map(({ field, table }) => ({ field, table })), review: null },
              },
            },
          ],
        }),
      [`GET /v1/import/batches/${BATCH}/readiness`]: () =>
        ok({ ready: false, refusals, codes: [], files: [] }),
      [`GET /v1/import/batches/${BATCH}/decisions`]: () => ok({ decisions: [], nextCursor: null }),
      [`GET /v1/import/batches/${BATCH}/files/${F1}/reading`]: () => ok({ reading }),
      [`GET /v1/import/batches/${BATCH}/files/${F1}/review`]: () =>
        ok({
          counts: {
            rows: 0,
            states: { ok: 0, "needs-review": 0, "needs-clarification": 0, error: 0, excluded: 0 },
            changed: 0,
            signUnconfirmed: 0,
          },
          signGroup: { rows: 0, action: null },
          analysis: { columns: [], dates: null, numbers: null, sign: null },
        }),
      [`GET /v1/import/batches/${BATCH}/files/${F1}/review/rows`]: () => ok({ items: [], nextCursor: null }),
      [`GET /v1/import/batches/${BATCH}/files/${F1}/duplicates`]: () => ok({ items: [], nextCursor: null }),
    });
  const toAccounts = async () =>
    (await screen.findAllByRole("link", { name: "Визначити рахунки" })).map((a) => a.getAttribute("href"));
  /** The card of the file: it names the file. */
  const fileCard = () => screen.queryByText("synthetic.csv", { selector: "p bdi" });
  const message = { uk: "Визначте рахунки файлу", en: "Decide the file's accounts" };

  it("ENG-08@engine AC12: the card does not open before the account and its currency are chosen", async () => {
    const waiting = [{ code: "file-accounts", message, files: [{ fileId: F1 }] }];
    renderAt(review, open(waiting, readingOf([amounts])).client);
    expect(await toAccounts()).toContain(at);
    expect(fileCard()).toBeNull();
  });

  it("ENG-08@engine AC12: the card opens once they are chosen", async () => {
    renderAt(review, open([], readingOf([amounts])).client);
    expect(await screen.findByText("synthetic.csv", { selector: "p bdi" })).toBeTruthy();
  });

  it("ENG-08@engine FR4 FR6: «гроші чи борг» is not asked again on the card and the way to it stays", async () => {
    renderAt(review, open([], readingOf([moneyField, amounts])).client);
    expect(await screen.findByText(/Спершу дайте відповідь про рахунки/)).toBeTruthy();
    expect(await toAccounts()).toContain(at);
    expect(fileCard()).toBeNull();
    expect(screen.queryByText(/ваші гроші чи ваш борг/)).toBeNull();
  });
});

describe("IMP-08@engine FR2: a choice belongs to the account it was made for, not to its key", () => {
  const settled = () => new Promise((r) => setTimeout(r, 300));
  /** `a0` names another account after the file is read again; the server has dropped what was said of the old one. */
  function moving(proposed: Record<string, unknown>, reply: Reply) {
    let moved = false;
    const model = api({
      rows: [row(F1, "a0", "…4417", proposed), row(F1, "a1", "Savings")],
      reading: readingOf([moneyField]),
      answer: () => {
        moved = true;
        model.decided.clear();
        return reply;
      },
      listed: () => (moved ? [row(F1, "a0", "Savings"), row(F1, "a1", "…4417")] : undefined),
    });
    return model;
  }
  const answered = ok({ state: "parsed", parseId: PARSE, reopened: [] });

  it("ENG-08@engine FR4: a choice is not moved onto another account that took its key after an answer", async () => {
    const { client, decided } = moving({}, answered);
    renderAt(at, client);
    await userEvent.click((await card("…4417")).getByRole("button", { name: /Це мій наявний: Daily/ }));
    await waitFor(() => expect(decided.size).toBe(1));
    await press("Це мої гроші");
    await settled();
    expect(decided.size).toBe(0);
  });

  it("ENG-08@engine FR4: nor after a 409, when the file was read again elsewhere", async () => {
    const { client, decided } = moving({}, problem(409, "BATCH_STATE_CONFLICT"));
    renderAt(at, client);
    await userEvent.click((await card("…4417")).getByRole("button", { name: /Це мій наявний: Daily/ }));
    await waitFor(() => expect(decided.size).toBe(1));
    await press("Це мої гроші");
    await settled();
    expect(decided.size).toBe(0);
  });

  it("IMP-08@engine FR2: a sure offer of one account is not kept for another under the same key", async () => {
    const { client, decided } = moving({ proposed: sure }, answered);
    renderAt(at, client);
    await card("…4417");
    await waitFor(() => expect(decided.size).toBe(1));
    await press("Це мої гроші");
    await settled();
    expect(decided.size).toBe(0);
  });

  it("ENG-08@engine FR4: the same name with another period under the same key does not keep the choice", async () => {
    let moved = false;
    const june = { period: { from: "2024-06-01", to: "2024-06-30" } };
    const { client, decided } = api({
      rows: [row(F1, "a0", "…4417"), row(F1, "a1", "Savings")],
      reading: readingOf([moneyField]),
      answer: () => {
        moved = true;
        decided.clear();
        return answered;
      },
      listed: () => (moved ? [row(F1, "a0", "…4417", june), row(F1, "a1", "Savings")] : undefined),
    });
    renderAt(at, client);
    await userEvent.click((await card("…4417")).getByRole("button", { name: /Це мій наявний: Daily/ }));
    await waitFor(() => expect(decided.size).toBe(1));
    await press("Це мої гроші");
    await settled();
    expect(decided.size).toBe(0);
  });

  it("IMP-08@engine FR2: an offer that is not sure is not chosen beforehand", async () => {
    const { client, sent } = api({
      rows: [row(F1, null, "Card", { proposed: { ...sure, sure: false } })],
    });
    renderAt(at, client);
    await card("Card");
    await settled();
    expect(sent("/decisions")).toEqual([]);
    expect(closed()).toBe(true);
  });

  it("ENG-08@engine FR4: an account of another currency is not a variant", async () => {
    const { client } = api({ rows: [row(F1, null, "Card", { currency: "USD" })] });
    renderAt(at, client);
    const one = await card("Card");
    expect(one.queryByRole("button", { name: /Це мій наявний: Daily/ })).toBeNull();
  });
});

describe("IMP-08@engine FR2: the step says why an account is offered and never offers one for its currency", () => {
  for (const sureFlag of [true, false])
    it(`IMP-08@engine FR2: the card says why the account is offered, sure=${sureFlag}`, async () => {
      const proposed = { accountId: ACC1, sure: sureFlag, reasons: [{ kind: "number" }] };
      const { client } = api({ rows: [row(F1, "a0", "…9999", { proposed }), row(F1, "a1", "Savings")] });
      renderAt(at, client);
      const c = await card("…9999");
      const line = c.getByText(/збігається номер картки чи рахунку/).parentElement!;
      expect(/перевірте/i.test(line.textContent!)).toBe(!sureFlag);
      expect(line.textContent!.startsWith("!")).toBe(!sureFlag);
      // The offered account is one variant of the card, not a second button beside it.
      expect(within(line).queryByRole("button")).toBeNull();
      expect((await card("Savings")).queryByRole("button", { name: /Це мій наявний/ })).toBeNull();
    });
});

describe("IMP-08@engine FR2: a re-read moves no choice through its target or through a currency applied", () => {
  const settled = () => new Promise((r) => setTimeout(r, 300));
  const header = { currencyBasis: "header", multiCurrency: false };

  for (const swapped of [true, false])
    it(`ENG-08@engine FR4: «Додати до іншого…» is kept only while its target is the same account, swapped=${swapped}`, async () => {
      let read = false;
      const base = [row(F1, "a0", "Card"), row(F1, "a1", "Savings"), row(F1, "a2", "Trips")];
      const { client, decided } = api({
        rows: base,
        reading: readingOf([moneyField]),
        answer: () => {
          read = true;
          decided.clear();
          return ok({ state: "parsed", parseId: PARSE, reopened: [] });
        },
        listed: () =>
          read && swapped ? [base[0]!, row(F1, "a1", "Trips"), row(F1, "a2", "Savings")] : undefined,
      });
      renderAt(at, client);
      for (const name of ["Savings", "Trips"])
        await userEvent.click((await card(name)).getByRole("button", { name: /Створити рахунок/ }));
      await press("Інший рахунок або валюта: Card");
      const pick = async (index: number, option: string) =>
        userEvent.selectOptions((await card("Card")).getAllByRole("combobox")[index]!, option);
      await pick(0, "Додати до іншого…");
      await pick(1, "Savings");
      await waitFor(() => expect(decided.get(`${F1}|a0`)).toMatchObject({ action: "merge", into: "a1" }));
      await press("Це мої гроші");
      await settled();
      expect(decided.has(`${F1}|a0`)).toBe(!swapped);
    });

  /** Applies a currency to `of`; the file is then read as `after`, and the server has dropped the choices. */
  async function applied(of: string, choice: RegExp, after: ReturnType<typeof row>[]) {
    let read = false;
    const m = api({
      rows: [row(F1, "a0", "Card", header), row(F1, "a1", "…4417", header), row(F1, "a2", "Trips", header)],
      listed: () => {
        if (!read && [...m.decided.values()].some((d) => d.kind === "account-currency")) {
          read = true;
          m.decided.clear();
        }
        return read ? after : undefined;
      },
    });
    renderAt(at, m.client);
    await userEvent.click((await card("…4417")).getByRole("button", { name: choice }));
    await waitFor(() => expect(m.decided.size).toBe(1));
    await press(`Змінити валюту рахунку ${of}`);
    const dialog = within(screen.getByRole("dialog"));
    await userEvent.click(dialog.getByRole("radio", { name: /У кількох валютах/ }));
    const apply = dialog.getByRole("button", { name: "Перечитати файл з цим вибором" });
    await waitFor(() => expect(apply.getAttribute("aria-disabled")).not.toBe("true"));
    await userEvent.click(apply);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await settled();
    return m.decided;
  }
  const swappedRows = [
    row(F1, "a0", "Card", header),
    row(F1, "a1", "Trips", header),
    row(F1, "a2", "…4417", header),
  ];

  it("ENG-08@engine FR4: a currency applied to one account moves no choice of another", async () => {
    expect((await applied("Card", /Це мій наявний: Daily/, swappedRows)).size).toBe(0);
  });

  it("ENG-08@engine FR4: nor the choice of the account whose currency was applied", async () => {
    expect((await applied("…4417", /Створити рахунок/, swappedRows)).size).toBe(0);
  });

  it("ENG-08@engine FR5: the account whose currency was applied keeps its choice while it is the same one", async () => {
    const several = { ...header, multiCurrency: true, currency: "USD" };
    const after = [
      row(F1, "a0", "Card", header),
      row(F1, "a1", "…4417", several),
      row(F1, "a2", "Trips", header),
    ];
    const decided = await applied("…4417", /Створити рахунок/, after);
    expect(decided.get(`${F1}|a1`)).toMatchObject({ action: "create", name: "…4417" });
  });

  it("ENG-08@engine FR7: an answer on «Рахунки» names the dropped typed sums and the decisions made before", async () => {
    const reopened = [{ table: 0, field: "debited" }];
    const decisionsLost = [{ kind: "file-account", count: 1, accounts: [] }];
    const { client, calls } = api({
      reading: readingOf([moneyField]),
      answer: () => ok({ state: "parsed", parseId: PARSE, reopened, decisionsLost }),
    });
    renderAt(at, client);
    await userEvent.click(await screen.findByRole("button", { name: "Це мій борг" }));
    await waitFor(() => expect(calls.filter((c) => c.path.endsWith("/reading")).length).toBe(2));
    expect(await screen.findByText("Вписані суми більше не діють")).toBeTruthy();
    expect(screen.getByText(/Файл прочитано інакше, тому рядки/)).toBeTruthy();
    expect(screen.getByText(/Доведеться вибрати заново: 1/)).toBeTruthy();
  });

  it("ENG-08@engine FR7: another account currency that drops typed sums says so once it is applied", async () => {
    const read = {
      currency: "EUR",
      multiCurrency: false,
      currencyBasis: "statement",
      currencyBasisColumn: null,
    };
    const rows = [row(F1, null, "Card", read)];
    const preview = { reopened: [{ table: 0, field: "debited" }], decisionsLost: [] };
    const { client } = api({ rows, reading: readingOf([]), preview });
    renderAt(at, client);
    await userEvent.click(await screen.findByRole("button", { name: "Змінити валюту рахунку Card" }));
    const dialog = within(screen.getByRole("dialog"));
    await userEvent.click(dialog.getByRole("radio", { name: /У кількох валютах/ }));
    const apply = dialog.getByRole("button", { name: "Перечитати файл з цим вибором" });
    await waitFor(() => expect(apply.getAttribute("aria-disabled")).not.toBe("true"));
    expect(screen.queryByText("Вписані суми більше не діють")).toBeNull();
    await userEvent.click(apply);
    expect(await screen.findByText("Вписані суми більше не діють")).toBeTruthy();
  });
});

describe("ENG-08@engine: what the step «Рахунки» saves by itself", () => {
  const nav = () => window.location.hash;

  it("IMP-08@main-flows FR2: while the parse was never read nothing is chosen or saved; «Далі» reads it again", async () => {
    let broken = true;
    const { client, sent, calls } = api({
      rows: [row(F1, null, "Card")],
      engine: false,
      parse: () => (broken ? problem(503, "MODULE_UNAVAILABLE") : undefined),
    });
    renderAt(at, client);
    expect(await screen.findByText("Не вдалося прочитати, як розібрано файли")).toBeTruthy();
    expect(screen.getByRole("table")).toBeTruthy();
    const reads = () => calls.filter((c) => c.path.endsWith("/parse")).length;
    expect(sent("/decisions")).toHaveLength(0);
    expect(closed()).toBe(false);
    const before = reads();
    await userEvent.click(next());
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    expect(nav()).toBe(at);
    expect(sent("/decisions")).toHaveLength(0);
    broken = false;
    await press("Спробувати ще раз");
    // Read, the step goes on as normal: the old file's default is chosen and saved.
    await waitFor(() => expect(sent("/decisions")).toHaveLength(1));
    expect(screen.queryByText("Не вдалося прочитати, як розібрано файли")).toBeNull();
  });

  it("ENG-08@engine FR7: the open questions of a file with nothing to import do not show and do not hold «Далі»", async () => {
    const { client } = api({ rows: [row(F1, null, "Card")], reading: readingOf([moneyField]) });
    renderAt(at, client);
    await screen.findByRole("button", { name: "Це мій борг" });
    expect(closed()).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Інший рахунок або валюта: Card" }));
    await userEvent.selectOptions(screen.getByRole("combobox", { name: /Що зробити/ }), "skip");
    await waitFor(() => expect(screen.queryByRole("button", { name: "Це мій борг" })).toBeNull());
    expect(closed()).toBe(false);
  });

  it("ENG-08@engine FR4: the screen's own new account of a joined row is sent as its default, a chosen one is not", async () => {
    const joined = {
      parts: [
        { fileId: F1, key: null },
        { fileId: F2, key: null },
      ],
      joined: { status: "proven", reasons: [], gaps: [] },
    };
    const { client, sent } = api({ rows: [row(F1, null, "Card", joined)] });
    renderAt(at, client);
    await waitFor(() => expect(sent("/decisions")).toHaveLength(1));
    const made = (i: number) => (sent("/decisions")[i] as { decisions: Record<string, unknown>[] }).decisions;
    expect(made(0)[0]).toMatchObject({ fileId: F1, action: "create", byDefault: true });
    expect(made(0)[1]).toMatchObject({ fileId: F2, action: "merge", intoFile: F1 });
    const select = () => screen.getByRole("combobox", { name: /Що зробити/ });
    await userEvent.selectOptions(select(), "skip");
    await userEvent.selectOptions(select(), "create");
    await waitFor(() => expect(sent("/decisions")).toHaveLength(3));
    expect(made(2)[0]).toMatchObject({ action: "create" });
    expect(made(2)[0]).not.toHaveProperty("byDefault");
  });

  it("ENG-08@engine FR6: a chosen account reads the step again, so «гроші чи борг» follows it; focus stays", async () => {
    const model = api({ rows: [row(F1, null, "Card")], reading: readingOf([moneyField]) });
    const reading = `GET /v1/import/batches/${BATCH}/files/${F1}/reading`;
    renderAt(at, model.client);
    await screen.findByRole("button", { name: "Це мій борг" });
    const reads = () => model.calls.filter((c) => `${c.method} ${c.path}` === reading).length;
    const before = reads();
    await userEvent.click((await card("Card")).getByRole("button", { name: /^Створити рахунок/ }));
    await waitFor(() => expect(reads()).toBeGreaterThan(before));
    await new Promise((r) => setTimeout(r, 100));
    expect((await card("Card")).getByText("Ваша відповідь:")).toBeTruthy();
    expect(document.activeElement?.textContent).toBe("Змінити");
    expect(model.sent("/decisions")).toHaveLength(1);
  });

  it("IMP-08@main-flows FR2: a choice refused while the file is read again is sent once more by itself", async () => {
    let busy = 1;
    let pending = 1;
    const { client, sent, calls } = api({
      decide: () => (busy-- > 0 ? problem(409, "BATCH_STATE_CONFLICT") : undefined),
      parse: () =>
        busy <= 0 && pending-- > 0
          ? ok({ batch: { id: BATCH, state: "processing" }, progress: { pending: 1 }, files: [] })
          : undefined,
    });
    renderAt(at, client);
    await userEvent.click((await card("Savings")).getByRole("button", { name: /Створити рахунок/ }));
    await waitFor(() => expect(sent("/decisions")).toHaveLength(2));
    expect(sent("/decisions")[1]).toEqual(sent("/decisions")[0]);
    expect(calls.filter((c) => c.path.endsWith("/parse")).length).toBeGreaterThan(2);
    expect(screen.queryByText(/Файл ще читається/)).toBeNull();
  });

  it("IMP-08@main-flows FR2: a file that stays in reading is told as busy after a bounded wait", async () => {
    POLLING.ms = 1;
    let refused = false;
    const { client, sent } = api({
      decide: () => {
        refused = true;
        return problem(409, "BATCH_STATE_CONFLICT");
      },
      parse: () =>
        refused
          ? ok({ batch: { id: BATCH, state: "processing" }, progress: { pending: 1 }, files: [] })
          : undefined,
    });
    renderAt(at, client);
    await userEvent.click((await card("Savings")).getByRole("button", { name: /Створити рахунок/ }));
    expect(await screen.findByText(/Файл ще читається/)).toBeTruthy();
    expect(sent("/decisions")).toHaveLength(1);
  });
});

describe("ENG-08@engine: what was chosen before a file is read again never lands on another account", () => {
  const base = [row(F1, "a0", "Card"), row(F1, "a1", "Savings"), row(F1, "a2", "Trips")];
  const swappedRows = [base[0]!, row(F1, "a1", "Trips"), row(F1, "a2", "Savings")];
  const rest = (ms = 300) => new Promise((r) => setTimeout(r, ms));
  const refusal = () => problem(409, "BATCH_STATE_CONFLICT");
  const reading = (files: string[]) =>
    ok({
      batch: { id: BATCH, state: "processing" },
      progress: { pending: 1, parsed: 0, failed: 0 },
      // As the server: the checks of the reading before stay while the file is read again.
      files: files.map((fileId) => ({
        fileId,
        state: "pending",
        accountId: null,
        rowCount: null,
        checks: { currency: "EUR", flags: [], engine: { open: [], review: null } },
      })),
    });
  const make = async (name: string) =>
    userEvent.click((await card(name)).getByRole("button", { name: /Створити рахунок/ }));

  for (const swapped of [true, false])
    it(`ENG-08@engine FR4: a refused «Додати до іншого…» is sent again only while its target is the same account, swapped=${swapped}`, async () => {
      let refuse = false;
      let read = false;
      const { client, decided } = api({
        rows: base,
        decide: () => {
          if (!refuse) return undefined;
          refuse = false;
          read = true;
          return refusal();
        },
        listed: () => (read && swapped ? swappedRows : undefined),
      });
      renderAt(at, client);
      for (const name of ["Savings", "Trips"]) await make(name);
      await waitFor(() => expect(decided.size).toBe(2));
      await rest();
      await press("Інший рахунок або валюта: Card");
      const pick = async (index: number, option: string) =>
        userEvent.selectOptions((await card("Card")).getAllByRole("combobox")[index]!, option);
      await pick(0, "Додати до іншого…");
      refuse = true;
      await pick(1, "Savings");
      await rest();
      expect(decided.has(`${F1}|a0`)).toBe(!swapped);
      expect(!!screen.queryByText(/Доведеться вибрати заново: 1/)).toBe(swapped);
    });

  it("ENG-08@engine FR4: a choice queued behind the wait is not sent to the account that took its place", async () => {
    let saves = 0;
    let pending = true;
    const { client, decided } = api({
      rows: base,
      decide: () => (saves++ === 0 ? refusal() : undefined),
      parse: () => (saves > 0 && pending ? reading([F1]) : undefined),
      listed: () => (saves > 0 ? swappedRows : undefined),
    });
    POLLING.ms = 20;
    renderAt(at, client);
    await make("Card");
    await make("Savings");
    pending = false;
    await rest(600);
    expect(decided.get(`${F1}|a0`)).toMatchObject({ action: "create", name: "Card" });
    expect(decided.has(`${F1}|a1`)).toBe(false);
  });

  it("IMP-08@engine FR2: a suggestion refused as busy is not saved once the server no longer offers it", async () => {
    let read = false;
    const { client, decided } = api({
      rows: [row(F1, null, "Card", { proposed: sure })],
      decide: () => {
        if (read) return undefined;
        read = true;
        return refusal();
      },
      listed: () => (read ? [row(F1, null, "Card", { proposed: null })] : undefined),
    });
    renderAt(at, client);
    await card("Card");
    await rest();
    expect(decided.size).toBe(0);
    expect((await card("Card")).queryByText("Пропозиція:")).toBeNull();
  });

  it("ENG-08@engine FR4: a file still in reading after the bounded wait gets no default for its other accounts", async () => {
    let chosen = false;
    const { client, decided } = api({
      decide: () => {
        chosen = true;
        return undefined;
      },
      parse: () => (chosen ? reading([F1]) : undefined),
    });
    renderAt(at, client);
    await make("Savings");
    await rest(1000);
    expect([...decided.keys()]).toEqual([`${F1}|a1`]);
  });

  it("IMP-08@main-flows FR8: a balance being typed is saved when the field is left, not by a read of the step", async () => {
    const read = held();
    let slow = false;
    const { client, sent } = api({ accounts: () => (slow ? read.wait : undefined) });
    renderAt(at, client);
    const one = await card("Savings");
    slow = true;
    await make("Savings");
    await userEvent.type(await one.findByRole("textbox"), "12");
    read.release();
    await rest();
    expect(sent("/decisions")).toHaveLength(1);
    await userEvent.type(one.getByRole("textbox"), "50");
    await userEvent.tab();
    await waitFor(() => expect(sent("/decisions")).toHaveLength(2));
    expect(JSON.stringify(sent("/decisions")[1])).toContain('"amount":"1250.00"');
  });

  it("IMP-08@main-flows FR2: the newest choice made during the wait wins", async () => {
    let saves = 0;
    let pending = true;
    const { client, sent } = api({
      decide: () => (saves++ === 0 ? refusal() : undefined),
      parse: () => (saves > 0 && pending ? reading([F1]) : undefined),
    });
    POLLING.ms = 20;
    renderAt(at, client);
    const one = await card("Savings");
    await make("Savings");
    await press("Змінити: Savings");
    await press("Інший рахунок або валюта: Savings");
    await userEvent.selectOptions(one.getByRole("combobox", { name: /Що зробити/ }), "skip");
    pending = false;
    await rest();
    const after = (sent("/decisions").slice(1) as { decisions: { action: string }[] }[]).flatMap(
      (b) => b.decisions,
    );
    expect(after.length).toBeGreaterThan(0);
    expect(after.every((d) => d.action === "skip")).toBe(true);
  });

  it("IMP-08@main-flows FR2: leaving the step ends the wait and sends nothing more", async () => {
    let refused = false;
    const { client, calls, sent } = api({
      decide: () => {
        refused = true;
        return refusal();
      },
      parse: () => (refused ? reading([F1]) : undefined),
    });
    POLLING.ms = 20;
    const { unmount } = renderAt(at, client);
    await make("Savings");
    await waitFor(() => expect(refused).toBe(true));
    unmount();
    const before = calls.length;
    await rest();
    expect(calls.length - before).toBeLessThanOrEqual(1);
    expect(sent("/decisions")).toHaveLength(1);
  });

  it("ENG-08@engine FR7: the note of dropped sums follows the currency applied, not the preview that came last", async () => {
    const slow = held();
    const reading = { currency: "EUR", multiCurrency: false, currencyBasis: "statement" };
    const { client } = api({
      rows: [row(F1, null, "Card", reading)],
      previewOf: async (several) => {
        if (!several) await slow.wait;
        return { reopened: several ? [{ table: 0, field: "debited" }] : [], decisionsLost: [] };
      },
    });
    renderAt(at, client);
    await userEvent.click(await screen.findByRole("button", { name: "Змінити валюту рахунку Card" }));
    const dialog = within(screen.getByRole("dialog"));
    await userEvent.click(dialog.getByRole("radio", { name: /В одній валюті/ }));
    await userEvent.click(dialog.getByRole("button", { name: /^Валюта рахунку/ }));
    await userEvent.click(screen.getByRole("option", { name: /\bEUR\b/ }));
    await userEvent.click(dialog.getByRole("radio", { name: /У кількох валютах/ }));
    const apply = dialog.getByRole("button", { name: "Перечитати файл з цим вибором" });
    await waitFor(() => expect(apply.getAttribute("aria-disabled")).not.toBe("true"));
    slow.release();
    await rest();
    await userEvent.click(apply);
    expect(await screen.findByText("Вписані суми більше не діють")).toBeTruthy();
  });
});

describe("ENG-08@engine: what outlives the next read or answer", () => {
  it("IMP-08@main-flows FR8: the screen's own new account stays marked `byDefault` when the offered balance changes", () => {
    const before = row(F1, "a0", "Card", { suggestedBalance: { currency: "EUR", amount: "10.00" } });
    const now = row(F1, "a0", "Card", { suggestedBalance: { currency: "EUR", amount: "20.00" } });
    const kept = { action: "create", byDefault: true, balances: { EUR: "10.00" } } as const;
    expect(reoffered(kept, before as never, now as never)).toEqual({
      action: "create",
      byDefault: true,
      balances: { EUR: "20.00" },
    });
  });

  it("ENG-08@engine FR7: a later answer keeps the note of the decisions an earlier one dropped", () => {
    const { result } = renderHook(() => useAnswerNotes());
    const lost = (count: number) => [{ kind: "file-account" as const, count, accounts: [] }];
    act(() => result.current.answered(F1, { decisionsLost: lost(1) }));
    act(() => result.current.answered(F1, { decisionsLost: [] }));
    expect(result.current.lost.get(F1)).toEqual(lost(1));
    act(() => result.current.answered(F1, { decisionsLost: lost(2) }));
    expect(result.current.lost.get(F1)).toEqual(lost(3));
  });
});

describe("ENG-08@engine: a typed balance whose field went away before it was left", () => {
  const typedBalance = async (one: Awaited<ReturnType<typeof card>>) =>
    userEvent.type(await one.findByRole("textbox"), "1250");
  const lastSave = (sent: (path: string) => unknown[]) => JSON.stringify(sent("/decisions").at(-1));

  it("IMP-08@main-flows FR8: a failed read of the step takes the field away; «Далі» still saves the balance shown", async () => {
    let fail = false;
    const { client, sent } = api({
      rows: [row(F1, null, "Savings")],
      parse: () => (fail ? problem(500, "INTERNAL") : undefined),
    });
    POLLING.ms = 5;
    renderAt(at, client);
    const one = await card("Savings");
    fail = true;
    await userEvent.click(one.getByRole("button", { name: /Створити рахунок/ }));
    await typedBalance(one);
    const retry = await screen.findByRole("button", { name: "Спробувати ще раз" }, { timeout: 5000 });
    expect(screen.queryByRole("textbox")).toBeNull();
    fail = false;
    await userEvent.click(retry);
    await card("Savings");
    await userEvent.click(screen.getByRole("button", { name: /^Далі/ }));
    await waitFor(() => expect(lastSave(sent)).toContain('"amount":"1250.00"'));
  });
});
