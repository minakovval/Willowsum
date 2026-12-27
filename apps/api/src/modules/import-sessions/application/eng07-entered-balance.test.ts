// ENG-07@engine FR 12, AC8, AC20 (the typed balance), IMP-17@engine FR 2: the bank's closing balance the person
// types for a file the new engine read as «Не перевірено». Every file and figure here is invented.
import { describe, expect, it, vi } from "vitest";

import {
  balanceTarget,
  historyGap,
  isolatedStatementParser,
  shapedAnswers,
  withBalance,
  type EngineAnswers,
  type EngineRejected,
  type StatementBounds,
} from "../../file-parsers/index.ts";
import type { BatchFile } from "./batches.ts";
import { auditedAnswers, withAnswer } from "./engine-answers.ts";
import { runParse, type FileParse, type ParseBatchesTx, type ParsePorts, type SealedParse } from "./parse.ts";
import { readiness, type FileReview } from "./review.ts";

const HOUSEHOLD = "00000000-0000-4000-8000-000000000001";
const BATCH = "00000000-0000-4000-8000-000000000002";
const FILE = "00000000-0000-4000-8000-000000000003";
const PARSE = "00000000-0000-4000-8000-000000000004";
const ACCOUNT = "00000000-0000-4000-8000-000000000005";
const AT = new Date("2026-07-01T10:00:00Z");

const parser = isolatedStatementParser();

const csv = (...lines: string[]) => lines.join("\n");
/** No balance, no total: nothing proves the reading. The sum is −200.00, the first operation 13.05.2026. */
const PLAIN = csv("Date;Description;Amount", "13.05.2026;Shop;-150.00", "14.05.2026;Cafe;-50.00");
/** A file whose amounts all go one way asks which way: the person answers that first. */
const columns = (table = "1", balance: number | null = null): EngineAnswers => ({
  tables: { [table]: { roles: { amount: 2, balance }, direction: [{ field: "table", value: "as-marked" }] } },
});
const answers = (closing: string, opening?: string, asked = columns()): EngineAnswers => ({
  ...asked,
  balance: { closing, ...(opening !== undefined && { opening }) },
});

interface Given {
  readonly text?: string;
  readonly answers?: EngineAnswers;
  readonly flag?: boolean;
  /** The app's balance before the first operation; null — it has none. */
  readonly start?: string | null;
  readonly previous?: Partial<StatementBounds>;
  readonly kind?: string;
  readonly currencies?: readonly string[];
}

/** The parse step over one file, and what it left. */
async function read(given: Given) {
  const bytes = new TextEncoder().encode(given.text ?? PLAIN);
  let parse = {
    batchFileId: FILE,
    batchId: BATCH,
    parseId: PARSE,
    recipeId: null,
    usedRecipeId: null,
    recipeFormat: null,
    accountId: ACCOUNT,
    state: "pending",
    refusalCode: null,
    engineVersion: "27",
    rowsSealed: null,
    rowCount: null,
    requestedBy: "member",
    requestedAt: AT,
    parsedAt: null,
  } as FileParse;
  let state = "processing";
  const reviews: FileReview[] = [];
  const file = { id: FILE, batchId: BATCH, position: 1, fileId: "stored", format: "csv", createdAt: AT };
  const batch = () => ({ id: BATCH, state });
  const methods: Record<string, (...args: never[]) => unknown> = {
    lockParse: () => parse,
    findBatch: batch,
    lockBatch: batch,
    files: () => [file as BatchFile],
    parses: () => [parse],
    upsertParse: (next: FileParse) => void (parse = next),
    reviews: () => reviews,
    upsertReview: (review: FileReview) => void reviews.push(review),
    decisions: () => [],
    dropDecisions: () => {},
    upsertDecision: () => {},
    statementEnds: () => [],
    previousStatement: () => (given.previous ? { fileId: "before", bounds: given.previous } : null),
    updateBatch: (_id: never, next: never) => ({ id: BATCH, state: (state = next) }),
    engineAnswers: () => new TextEncoder().encode(JSON.stringify(given.answers ?? columns())),
  };
  const tx = new Proxy(methods, {
    get:
      (own, name: string) =>
      async (...args: never[]) =>
        own[name]?.(...args),
  }) as unknown as ParseBatchesTx;
  const startBalance = vi.fn(async () => (given.start === undefined ? "1000.00" : given.start));
  const ports: ParsePorts = {
    original: async () => bytes,
    recipe: async () => null,
    recipeForFormat: async () => null,
    account: async () => ({ currencies: given.currencies ?? ["EUR"], kind: given.kind ?? "current" }),
    parse: (_household, from, options, statement) => parser.parse(from, options, statement),
    seal: async (_household, _purpose, plain) => plain,
    open: async (_household, _purpose, sealed) => sealed,
    recordUse: async () => {},
    newEngine: async () => given.flag !== false,
    readEngine: (from, input, own) => parser.readEngine(() => Promise.resolve(from), input, own),
    startBalance,
  };
  let id = 0;
  await runParse({ newId: () => `id-${id++}`, now: () => AT }, tx, ports, HOUSEHOLD, {
    batchId: BATCH,
    batchFileId: FILE,
    parseId: PARSE,
  });
  const review = reviews.at(-1)!;
  const sealed = JSON.parse(new TextDecoder().decode(parse.rowsSealed!)) as SealedParse;
  const engine = sealed.engine!;
  return { review, sealed, engine, group: engine?.status.groups[0], checks: review.checks, startBalance };
}

const refusal = (got: Awaited<ReturnType<typeof read>>) =>
  got.engine.rejected.filter((r) => r.field === "balance");

describe("ENG-07@engine FR 12: the typed closing balance", { timeout: 30_000 }, () => {
  it("ENG-07@engine AC8: 1000.00 in the app, −200.00, typed 800.00 — verified by the person; not shown before", async () => {
    const before = await read({});
    expect(before.group!.status).toBe("unverified");
    expect(before.engine.balanceEntry).toBe("closing");
    expect(JSON.stringify([before.sealed, before.review])).not.toMatch(/"800(\.0+)?"/);

    const got = await read({ answers: answers("800.00") });
    expect(got.startBalance).toHaveBeenCalledWith(HOUSEHOLD, ACCOUNT, "EUR", "2026-05-13");
    expect(got.engine.status.status).toBe("verified-by-person");
    expect(got.group).toMatchObject({ status: "verified-by-person", difference: null });
    expect(got.checks.flags.map(({ code }) => code)).not.toContain("balance-not-checked");
    expect(got.checks.bounds).toMatchObject({ closing: "800.00", closingEntered: true });
  });

  it("IMP-17@engine FR 2: a typed 799.99 — a mismatch of −0.01 with both choices, none taken", async () => {
    const got = await read({ answers: answers("799.99") });
    expect(got.group).toMatchObject({
      status: "mismatch",
      difference: { kind: "closing-balance", value: "-0.01" },
    });
    expect(got.checks.flags).toContainEqual(
      expect.objectContaining({ code: "checksum-mismatch", difference: "-0.01" }),
    );
    expect(got.checks.bounds).toMatchObject({ closing: "799.99", closingEntered: true });
    expect(got.checks.engine!.review!.reason).toBe("check-failed");
    const ready = readiness([got.review], []);
    expect(ready.ready).toBe(false);
    expect(JSON.stringify(ready.refusals)).toContain('"choices":["update","keep"]');
  });

  it("ENG-07@engine FR 12: an exact equality only — 0.1 + 0.2, negative and long decimals", async () => {
    const cents = csv("Date;Description;Amount", "13.05.2026;A;0.10", "14.05.2026;B;0.20");
    const sum = await read({ text: cents, start: "0", answers: answers("0.3") });
    expect(sum.group!.status).toBe("verified-by-person");
    const under = await read({ start: "-100.00", answers: answers("-300.00") });
    expect(under.group!.status).toBe("verified-by-person");
    const long = await read({ start: "123456789012345.67", answers: answers("123456789012145.66") });
    expect(long.group!.difference!.value).toBe("-0.01");
  });

  it("ENG-07@engine FR 12: the printed opening balance goes before the app's", async () => {
    // The row balance proves the printed figure to be money, and leaves the last operation uncovered.
    const printed = csv(
      "Opening balance;;;500.00",
      "Date;Description;Amount;Balance",
      "13.05.2026;Shop;-150.00;350.00",
      "14.05.2026;Cafe;-50.00;",
    );
    const asked = columns("2", 3);
    const got = await read({ text: printed, answers: answers("300.00", undefined, asked) });
    expect(got.group!.status).toBe("verified-by-person");
    expect(got.startBalance).not.toHaveBeenCalled();
    // The opening line itself is a line nothing placed, which is what the look at the rows is for here.
    expect(got.checks.engine!.review!.reason).toBe("unrecognised");
    const typed = await read({ text: printed, answers: answers("300.00", "500.00", asked) });
    expect(refusal(typed)).toEqual([{ code: "OPENING_KNOWN", table: null, field: "balance" }]);
    expect(typed.group!.status).toBe("unverified");
  });

  it("ENG-07@engine FR 12: no start known — both balances are asked; a known one takes no opening", async () => {
    const before = await read({ start: null });
    expect(before.engine.balanceEntry).toBe("closing-and-opening");
    const alone = await read({ start: null, answers: answers("800.00") });
    expect(refusal(alone)).toEqual([{ code: "OPENING_REQUIRED", table: null, field: "balance" }]);
    expect(alone.group!.status).toBe("unverified");
    const both = await read({ start: null, answers: answers("800.00", "1000.00") });
    expect(both.group!.status).toBe("verified-by-person");
    const known = await read({ answers: answers("800.00", "1000.00") });
    expect(refusal(known)).toEqual([{ code: "OPENING_KNOWN", table: null, field: "balance" }]);
  });

  it("ENG-07@engine FR 12: the rows are looked at unless the statement before confirms the start", async () => {
    const open = await read({ answers: answers("800.00") });
    expect(open.checks.engine!.review).toEqual({ reason: "start-not-confirmed", rows: [] });
    expect(readiness([open.review], []).ready).toBe(false);
    const previous = { start: "2026-04-01", end: "2026-05-12", closing: "1000", currency: "EUR" } as const;
    const confirmed = await read({ answers: answers("800.00"), previous });
    expect(confirmed.group!.status).toBe("verified-by-person");
    expect(confirmed.checks.engine!.review).toBeNull();
    // Another figure, the same day, or a figure a person typed confirms nothing.
    for (const other of [
      { ...previous, closing: "999" },
      { ...previous, end: "2026-05-13" },
      { ...previous, closingEntered: true as const },
    ]) {
      const got = await read({ answers: answers("800.00"), previous: other });
      expect(got.checks.engine!.review?.reason).toBe("start-not-confirmed");
    }
  });

  it("ENG-07@engine FR 12: an operation still pending is not counted", async () => {
    const pending = csv(
      "Date;Description;Amount;Status",
      "13.05.2026;Shop;-150.00;Completed",
      "14.05.2026;Cafe;-50.00;Completed",
      "15.05.2026;Fuel;-30.00;Pending",
    );
    const asked = columns();
    const states = [
      { value: "Completed", meaning: "passed" },
      { value: "Pending", meaning: "pending" },
    ] as const;
    const own = { tables: { "1": { ...asked.tables!["1"], states: [...states] } } };
    const got = await read({ text: pending, answers: answers("800.00", undefined, own) });
    expect(got.engine.status.outOfMovement).toHaveLength(1);
    expect(got.group!.status).toBe("verified-by-person");
  });

  it("ENG-07@engine FR 12: a typed figure that differs from the printed closing balance is a mismatch", async () => {
    // The parser shows no printed closing balance on a file nothing proves, so the figure is set by hand here.
    const { engine } = await read({});
    const [group] = engine.status.groups;
    const printed = { ...engine, status: { ...engine.status, groups: [{ ...group!, closing: "800" }] } };
    const account = { id: ACCOUNT, holds: "money", currencies: ["EUR"] } as const;
    const known = { app: "999.00", previous: null };
    const got = withBalance(printed, balanceTarget(printed, account), { closing: "799.00" }, known);
    expect(got.status.groups[0]).toMatchObject({
      status: "mismatch",
      difference: { kind: "closing-balance", value: "-1" },
    });
  });

  it("ENG-07@engine FR 12: a printed opening balance is a start no look at the rows is needed for", async () => {
    const { engine } = await read({});
    const [group] = engine.status.groups;
    const printed = { ...engine, status: { ...engine.status, groups: [{ ...group!, opening: "1000" }] } };
    const account = { id: ACCOUNT, holds: "money", currencies: ["EUR"] } as const;
    const known = { app: null, previous: null };
    const got = withBalance(printed, balanceTarget(printed, account), { closing: "800.00" }, known);
    expect(got.entered).toEqual({ closing: "800.00", startConfirmed: true });
  });

  it.each([
    ["a card: the sign of a debt is not proven", { kind: "credit-card" }],
    ["a file in another currency than the account's", { currencies: ["USD", "GBP"] }],
    [
      "two currencies",
      { text: csv("Date;Description;Amount;Currency", "13.05.2026;A;-1.00;EUR", "14.05.2026;B;-2.00;USD") },
    ],
    [
      "a blocking open field",
      { text: csv("Date;Description;Amount", "13.05.2026;A;1.234", "14.05.2026;B;2.500") },
    ],
    [
      "a file already verified",
      {
        text: csv(
          "Opening balance;;;1000.00",
          "Date;Description;Amount;Balance",
          "13.05.2026;Shop;-150.00;850.00",
          "14.05.2026;Cafe;-50.00;800.00",
          "Closing balance;;;800.00",
        ),
      },
    ],
  ] as const)("ENG-07@engine FR 12: not offered and refused for %s", async (_name, given) => {
    const before = await read(given);
    expect(before.engine.balanceEntry).toBeNull();
    const got = await read({ ...given, answers: answers("800.00") });
    expect(refusal(got)).toEqual([{ code: "BALANCE_NOT_OFFERED", table: null, field: "balance" }]);
    expect(got.engine.status).toEqual(before.engine.status);
    expect(got.checks.bounds.closingEntered).toBeUndefined();
  });

  it("ENG-07@engine FR 12: a typed closing balance is no evidence for the history of the next statement", () => {
    const previous = { end: "2026-05-12", closing: "800", currency: "EUR", closingEntered: true } as const;
    const next = { start: "2026-05-13", opening: "700", currency: "EUR" };
    expect(historyGap(previous, next)).toMatchObject({ status: "continuous", previousClosing: null });
  });

  it("ENG-08@engine FR 16: with the port off nothing is read, offered or looked up", async () => {
    const off = await read({ flag: false, answers: answers("800.00") });
    expect(off.engine).toBeUndefined();
    expect(off.checks.engine).toBeUndefined();
    expect(off.checks.bounds.closingEntered).toBeUndefined();
    expect(off.startBalance).not.toHaveBeenCalled();
  });
});

describe("ENG-08@engine FR 13: the typed balance as an answer", () => {
  it("takes only a plain decimal text within the limits", () => {
    for (const balance of [
      { closing: 800 },
      { closing: "8e2" },
      { closing: "0800" },
      { closing: "800." },
      { closing: "1".repeat(21) },
      { closing: "0." + "1".repeat(19) },
      { closing: "1", other: "2" },
      { opening: "1" },
      { closing: "1", opening: null },
      "800",
    ]) {
      const rejected: EngineRejected[] = [];
      expect(shapedAnswers({ balance }, rejected).balance).toBeUndefined();
      expect(rejected).toEqual([{ code: "ANSWER_SHAPE", table: null, field: "balance" }]);
    }
    expect(shapedAnswers({ balance: { closing: "-800.00", opening: "0" } }, []).balance).toEqual({
      closing: "-800.00",
      opening: "0",
    });
  });

  it("ENG-07@engine AC20, ENG-08@engine FR 13: the audit tells that it was typed, never a figure; other answers leave it", () => {
    const kept = answers("800.00", "1000.00");
    const changed = withAnswer(kept, { set: answers("799.99") });
    const entry = auditedAnswers(kept, changed.answers, changed.reopened);
    expect(entry).toEqual([{ field: "files.answers.file.balance", before: "typed", after: "typed" }]);
    expect(JSON.stringify(entry)).not.toMatch(/800|1000|799/);
    const other = withAnswer(kept, { set: { encoding: "windows-1251" } });
    expect(other.answers.balance).toEqual(kept.balance);
    const cleared = withAnswer(kept, { clear: [{ table: null, field: "balance" }] });
    expect(cleared.answers.balance).toBeUndefined();
  });
});

describe("ENG-07@engine FR 12: the decimals of a typed balance", { timeout: 30_000 }, () => {
  it.each([
    ["the closing", answers("800.005")],
    ["the opening", answers("800.00", "1000.005")],
  ])("ENG-07@engine FR 12: %s with more than its currency has is refused", async (_name, given) => {
    const got = await read({ answers: given, start: given.balance!.opening ? null : "1000.00" });
    expect(refusal(got)).toEqual([{ code: "BALANCE_DECIMALS", table: null, field: "balance" }]);
    expect(got.group!.status).toBe("unverified");
  });
});
