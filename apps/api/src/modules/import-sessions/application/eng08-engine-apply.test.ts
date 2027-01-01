// ENG-08@engine FR 8, ENG-07@engine FR 9, FR 14, IMP-05@engine, IMP-17@engine: when «Застосувати» is available for a
// file the new engine read. Every file here is invented.
import { describe, expect, it, vi } from "vitest";

import {
  isolatedStatementParser,
  type EngineAnswers,
  type StatementBounds,
} from "../../file-parsers/index.ts";
import { suggestedBalanceOf } from "./account-currency.ts";
import { statementBalances } from "./apply.ts";
import type { BatchFile } from "./batches.ts";
import { maskedEngine } from "./engine-checks.ts";
import { ParseRefused, runParse, type FileParse, type ParseBatchesTx, type ParsePorts } from "./parse.ts";
import { carryDecisions } from "./reparse.ts";
import {
  type AccountBalanceState,
  checkDecision,
  readiness,
  READINESS_MESSAGES,
  slotOf,
  type Decided,
  type DecisionInput,
  type FileReview,
} from "./review.ts";

const HOUSEHOLD = "00000000-0000-4000-8000-000000000001";
const BATCH = "00000000-0000-4000-8000-000000000002";
const FILE = "00000000-0000-4000-8000-000000000003";
const PARSE = "00000000-0000-4000-8000-000000000004";
const ACCOUNT = "00000000-0000-4000-8000-000000000005";
const AT = new Date("2026-07-01T10:00:00Z");

const parser = isolatedStatementParser();
// Each reading starts a fresh worker that loads the code again (~0.5 s, twice that under CI's coverage), and a reading
// is a pure function of what it is given: the same one is made once in this file and copied to each test.
const readings = new Map<string, Promise<unknown>>();
const once = async <T>(given: readonly unknown[], make: () => Promise<T>): Promise<T> => {
  const key = JSON.stringify(given);
  if (!readings.has(key)) readings.set(key, make());
  return structuredClone(await readings.get(key)) as T;
};

/** Eight rows from 1000.00 to 1062.00, the balance beside each. */
const AMOUNTS = [-1000, -500, 10000, -2000, -700, 1500, -300, -800];
const rows = AMOUNTS.map((amount, at) => {
  const balance = 100000 + AMOUNTS.slice(0, at + 1).reduce((sum, one) => sum + one, 0);
  return [`${13 + at}.05.2026`, `Shop ${at}`, (amount / 100).toFixed(2), (balance / 100).toFixed(2)];
});
const table = (lines: readonly (readonly string[])[]) => lines.map((line) => line.join(";")).join("\n");
/** No printed figure of the balance at all: nothing proves the reading. */
const UNPROVEN = table([["Date", "Description", "Amount", "Balance"], ...rows]);
/** With the currency of each row, the statement before proves it. */
const PROVABLE = table([
  ["Date", "Description", "Amount", "Currency", "Balance"],
  ...rows.map(([date, text, amount, balance]) => [date!, text!, amount!, "EUR", balance!]),
]);
const BEFORE = {
  start: "2026-04-01",
  end: "2026-05-12",
  closing: "1000",
  currency: "EUR",
} as StatementBounds;
/** IMP-17@engine AC1: 1 000,00 − 350,00 printed as 649,99. */
const SHORT = [
  "Opening balance;;;1000.00",
  "Date;Description;Amount;Balance",
  "13.05.2026;Shop;-300.00;700.00",
  "14.05.2026;Cafe;-50.00;650.00",
  "Closing balance;;;649.99",
].join("\n");
const SHORT_ANSWERS: EngineAnswers = {
  tables: { "2": { roles: { amount: 2, balance: 3 }, direction: [{ field: "table", value: "as-marked" }] } },
};
/** IMP-05@engine AC1: «1.234» with nothing that says which mark it is. */
const DOTTED = "Date;Description;Amount\n13.05.2026;Shop A;1.234\n14.05.2026;Shop B;2.500\n";

interface Given {
  readonly text: string;
  readonly answers?: EngineAnswers;
  readonly flag?: boolean;
  readonly previous?: StatementBounds;
  /** The kind of the account the file is bound to; a current one unless told. */
  readonly kind?: "current" | "credit-card";
  /** Decisions already stored for the batch when the file is read. */
  readonly stored?: readonly Decided[];
  /** The second reading of the file ends in this error. */
  readonly secondFails?: Error;
}

/** The parse step over one file, and what it left: the review and the decisions still stored. */
async function read(given: Given) {
  const bytes = new TextEncoder().encode(given.text);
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
  let decisions = [...(given.stored ?? [])];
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
    decisions: () => decisions,
    dropDecisions: () => void (decisions = []),
    upsertDecision: (_batch: never, next: Decided) => void decisions.push(next),
    statementEnds: () => [],
    previousStatement: () => (given.previous ? { fileId: "before", bounds: given.previous } : null),
    updateBatch: (_id: never, next: never) => ({ id: BATCH, state: (state = next) }),
    engineAnswers: () => (given.answers ? new TextEncoder().encode(JSON.stringify(given.answers)) : null),
  };
  const tx = new Proxy(methods, {
    get:
      (own, name: string) =>
      async (...args: never[]) =>
        own[name]?.(...args),
  }) as unknown as ParseBatchesTx;
  let made = 0;
  const readEngine = vi.fn<NonNullable<ParsePorts["readEngine"]>>(async (from, input, answers) => {
    if (++made === 2 && given.secondFails) throw given.secondFails;
    return once(["engine", [...from], input, answers], () =>
      parser.readEngine(() => Promise.resolve(from), input, answers),
    );
  });
  const ports: ParsePorts = {
    original: async () => bytes,
    recipe: async () => null,
    recipeForFormat: async () => null,
    account: async () => ({ currencies: ["EUR"], kind: given.kind ?? "current" }),
    parse: (_household, from, options, statement) =>
      once(["parse", [...from], options, statement], () => parser.parse(from, options, statement)),
    seal: async (_household, _purpose, plain) => plain,
    open: async (_household, _purpose, sealed) => sealed,
    recordUse: async () => {},
    newEngine: async () => given.flag !== false,
    readEngine,
  };
  let id = 0;
  await runParse({ newId: () => `id-${id++}`, now: () => AT }, tx, ports, HOUSEHOLD, {
    batchId: BATCH,
    batchFileId: FILE,
    parseId: PARSE,
  });
  const review = reviews.at(-1)!;
  return { review, state, decisions, engine: review.checks.engine, reads: readEngine.mock.calls.length };
}

const decided = (decision: DecisionInput): Decided => ({
  slot: slotOf(decision),
  fileId: decision.fileId,
  decision: decision as Decided["decision"],
  decidedBy: "member",
  decidedAt: AT,
});
const looked = decided({ kind: "rows-reviewed", fileId: FILE });
const chose = (choice: "update" | "keep") => decided({ kind: "balance", fileId: FILE, choice });
const codes = (review: FileReview, decisions: readonly Decided[] = []) =>
  readiness([review], decisions).refusals.map(({ code }) => code);
const offered = (review: FileReview, decision: DecisionInput) => () =>
  checkDecision(decision, new Map([[FILE, review]]), 0);

describe("IMP-05@engine FR 2: a field nothing proves", () => {
  it("IMP-05@engine AC1: «1.234» unproven — unavailable with «Підтвердьте, як читати файл», nothing chosen", async () => {
    const got = await read({ text: DOTTED });
    expect(got.engine!.open).toContainEqual({ field: "number", table: 1 });
    expect(got.state).toBe("needs-review");
    const ready = readiness([got.review], []);
    expect(ready.ready).toBe(false);
    expect(ready.refusals).toContainEqual(
      expect.objectContaining({
        code: "engine-fields",
        files: [{ fileId: FILE, fields: got.engine!.open, flags: expect.any(Array) }],
      }),
    );
    expect(READINESS_MESSAGES["engine-fields"]).toEqual({
      uk: "Підтвердьте, як читати файл",
      en: "Confirm how to read the file",
    });
    // A look at the rows does not answer a field, and is not taken while one is open.
    expect(codes(got.review, [looked])).toContain("engine-fields");
    expect(offered(got.review, { kind: "rows-reviewed", fileId: FILE })).toThrow();
  });
});

describe("IMP-17@engine FR 1, FR 2: the balance differs", () => {
  it("IMP-17@engine AC1: −0,01 — operations seem missing: nothing asked, the closing balance is taken", async () => {
    const got = await read({ text: SHORT, answers: SHORT_ANSWERS });
    expect(got.engine!.open).toEqual([]);
    expect(got.review.checks.flags).toContainEqual(
      expect.objectContaining({ code: "checksum-mismatch", difference: "-0.01" }),
    );
    expect(got.review.checks.flags.map(({ code }) => code)).not.toContain("balance-not-checked");
    expect(got.review.checks.bounds.closing).toBe("649.99");
    const ready = readiness([got.review], [looked]);
    expect(ready.refusals).toEqual([]);
    expect(ready.files[0]).toMatchObject({
      balance: "update",
      balanceAuto: "update",
      balanceChoices: ["update", "keep"],
    });
  });

  it.each(["update", "keep"] as const)(
    "IMP-17@engine AC1: «%s» chosen reaches the balance",
    async (choice) => {
      const got = await read({ text: SHORT, answers: SHORT_ANSWERS });
      expect(offered(got.review, { kind: "balance", fileId: FILE, choice })).not.toThrow();
      const ready = readiness([got.review], [looked, chose(choice)]);
      expect(ready.refusals).toEqual([]);
      const review = { ...got.review, accountId: ACCOUNT, accountCurrency: "EUR" };
      expect(statementBalances([{ review, plan: ready.files[0]! } as never])).toEqual([
        expect.objectContaining({ accountId: ACCOUNT, closing: "649.99", end: "2026-05-14", choice }),
      ]);
    },
  );

  it("IMP-17@engine FR 2: with no closing balance to set, «update» is neither offered nor taken", async () => {
    const got = await read({ text: SHORT, answers: SHORT_ANSWERS });
    const bounds = { ...got.review.checks.bounds, closing: null };
    const review = { ...got.review, checks: { ...got.review.checks, bounds } };
    expect(offered(review, { kind: "balance", fileId: FILE, choice: "update" })).toThrow();
    expect(offered(review, { kind: "balance", fileId: FILE, choice: "keep" })).not.toThrow();
    expect(readiness([review], [looked]).files[0]).toMatchObject({
      balance: "keep",
      balanceAuto: "keep",
      balanceChoices: ["keep"],
    });
  });

  it("IMP-17@engine FR 2: a file whose printed balance is of no single account offers «keep» only", async () => {
    const got = await read({ text: SHORT, answers: SHORT_ANSWERS });
    const review = { ...got.review, checks: { ...got.review.checks, accountBalances: [] } };
    expect(offered(review, { kind: "balance", fileId: FILE, choice: "update" })).toThrow();
    expect(readiness([review], [looked]).files[0]).toMatchObject({
      balance: "keep",
      balanceAuto: "keep",
      balanceChoices: ["keep"],
    });
  });
});

describe("IMP-17@engine: a balance nobody chooses", () => {
  const own = (review: FileReview) => ({ ...review, accountId: ACCOUNT, accountCurrency: "EUR" });
  const state = (over: Partial<AccountBalanceState>) =>
    new Map([[`${ACCOUNT}:EUR`, { latest: null, locked: false, openedOn: "2026-01-01", ...over }]]);
  const told = async (over: Partial<AccountBalanceState>, decisions: readonly Decided[] = [looked]) => {
    const got = await read({ text: SHORT, answers: SHORT_ANSWERS });
    return readiness([own(got.review)], decisions, new Set(), state(over)).files[0]!;
  };

  it("IMP-17@engine AC9: a file not older than the account updates it", async () => {
    expect(await told({ latest: "2026-05-14" })).toMatchObject({ balance: "update", balanceAuto: "update" });
  });

  it("IMP-17@engine AC9: the account has newer data — the balance stays, whoever chose", async () => {
    expect(await told({ latest: "2026-05-15" })).toMatchObject({
      balance: "keep",
      balanceAuto: "keep-newer",
    });
    expect(await told({ latest: "2026-05-15" }, [looked, chose("update")])).toMatchObject({
      balance: "keep",
      balanceAuto: "keep-newer",
    });
  });

  it.each([
    ["locked adjustment", { locked: true }],
    ["account opened after the file ends", { openedOn: "2026-05-15" }],
  ])("IMP-17@engine AC9: a balance the server cannot set stays — %s", async (_, over) => {
    expect(await told(over)).toMatchObject({ balance: "keep", balanceAuto: "keep" });
  });

  it("IMP-17@engine AC9: an older file beside a newer one of the same account in the batch sets nothing", async () => {
    const got = await read({ text: SHORT, answers: SHORT_ANSWERS });
    const older = own(got.review);
    const newer = {
      ...structuredClone(older),
      batchFileId: "00000000-0000-4000-8000-000000000009",
      checks: { ...older.checks, bounds: { ...older.checks.bounds, end: "2026-06-14" } },
    };
    const files = readiness([older, newer], [], new Set(), state({})).files;
    expect(files.map(({ balanceAuto }) => balanceAuto)).toEqual(["keep-newer", "update"]);
  });

  it("IMP-17@engine AC10: one misread mismatch among several, an unclear balance or a typed one is still asked", async () => {
    const got = await read({ text: SHORT, answers: SHORT_ANSWERS });
    const { checks } = got.review;
    const mismatches = checks.engine!.mismatches!;
    for (const over of [
      {
        engine: {
          ...checks.engine!,
          mismatches: [...mismatches, { ...mismatches[0]!, looks: "sign" as const }],
        },
      },
      { bounds: { ...checks.bounds, balanceUnclear: true as const } },
      { bounds: { ...checks.bounds, closingEntered: true as const } },
    ]) {
      const file = readiness([own({ ...got.review, checks: { ...checks, ...over } })], [looked]).files[0]!;
      expect(file.balance).toBeNull();
      expect(file.balanceAuto).toBeUndefined();
    }
  });

  it("IMP-17@engine AC10: a mismatch that looks like a misread amount is asked as before", async () => {
    const got = await read({ text: SHORT, answers: SHORT_ANSWERS });
    const engine = got.review.checks.engine!;
    const review = {
      ...got.review,
      checks: {
        ...got.review.checks,
        engine: { ...engine, mismatches: engine.mismatches!.map((m) => ({ ...m, looks: "sign" as const })) },
      },
    };
    const ready = readiness([review], [looked]);
    expect(ready.files[0]).toMatchObject({ balance: null });
    expect(ready.files[0]!.balanceAuto).toBeUndefined();
    expect(ready.refusals.map(({ code }) => code)).toContain("flags");
  });
});

describe("ENG-07@engine FR 9, FR 14: the obligatory look at the rows", () => {
  it("ENG-07@engine AC17: a mismatch is looked at — unavailable with the reason until «Я переглянув рядки»", async () => {
    const got = await read({ text: SHORT, answers: SHORT_ANSWERS });
    const ready = readiness([got.review], [chose("keep")]);
    expect(ready.ready).toBe(false);
    expect(ready.refusals).toMatchObject([
      { code: "review-rows", files: [{ fileId: FILE, reason: "check-failed" }] },
    ]);
    expect(codes(got.review, [chose("keep"), looked])).toEqual([]);
  });

  it("ENG-07@engine FR 9: unproven with no question ever asked is looked at", async () => {
    const got = await read({ text: UNPROVEN });
    expect(got.engine).toMatchObject({ open: [], review: { reason: "not-covered" } });
    expect(got.state).toBe("needs-review");
    expect(codes(got.review)).toEqual(["review-rows"]);
    expect(offered(got.review, { kind: "rows-reviewed", fileId: FILE })).not.toThrow();
    expect(codes(got.review, [looked])).toEqual([]);
  });

  it("ENG-07@engine FR 9: an answer about the encoding alone proves no figure — the look is still asked", async () => {
    const got = await read({ text: UNPROVEN, answers: { encoding: "utf-8" } });
    expect(got.review.checks.engine?.review).not.toBeNull();
  });

  it("ENG-07@engine FR 9: a verified file applies with nothing asked", async () => {
    const got = await read({ text: PROVABLE, previous: BEFORE });
    expect(got.engine).toEqual({ open: [], systemAnswered: 0, review: null });
    expect(readiness([got.review], []).ready).toBe(true);
    expect(offered(got.review, { kind: "rows-reviewed", fileId: FILE })).toThrow();
  });

  it("ENG-07@engine FR 14: any new reading asks for the look again", async () => {
    const got = await read({ text: SHORT, answers: SHORT_ANSWERS });
    const again = await read({ text: SHORT, answers: SHORT_ANSWERS, stored: [looked] });
    expect(again.decisions).toEqual([]);
    expect(codes(again.review, again.decisions)).toContain("review-rows");
    // The re-read's own carry (and its preview) drops it too, and does not tell it as a lost decision.
    const carried = carryDecisions([looked], got.review, new Map(), new Map([[FILE, again.review]]));
    expect(carried).toEqual({ carried: [], lost: [] });
  });

  it("ENG-07@engine FR 9: a skipped file asks nothing", async () => {
    const got = await read({ text: DOTTED });
    const skip = decided({ kind: "file-account", fileId: FILE, account: "own", action: "skip" } as never);
    expect(readiness([got.review], [skip]).refusals.map(({ code }) => code)).not.toContain("engine-fields");
  });

  it("ENG-07@engine FR 9: what the system answered is counted for the history", async () => {
    const got = await read({ text: PROVABLE, previous: BEFORE });
    const engine = { open: [], systemAnswered: 2, review: null };
    const review = { ...got.review, checks: { ...got.review.checks, engine } };
    expect(readiness([review], []).files[0]!.system).toMatchObject({ reading: 2 });
  });
});

describe("ENG-08@engine FR 8: the port off, and a block that cannot be taken as given", () => {
  it("ENG-08@engine FR 16: off — no engine block and none of its refusals", async () => {
    for (const text of [DOTTED, SHORT, UNPROVEN]) {
      const got = await read({ text, flag: false });
      expect(got.review.checks).not.toHaveProperty("engine");
      expect(codes(got.review)).not.toContain("engine-fields");
      expect(codes(got.review)).not.toContain("review-rows");
    }
  });

  it.each([
    ["not an object", "x"],
    ["no open list", { systemAnswered: 0, review: null }],
    ["a cell for a field", { open: [{ field: "Shop 1.00", table: 1 }], systemAnswered: 0, review: null }],
    [
      "a table that is no number",
      { open: [{ field: "number", table: "1" }], systemAnswered: 0, review: null },
    ],
    ["a text for a row", { open: [], systemAnswered: 0, review: { reason: "marks", rows: ["7"] } }],
    ["no review key", { open: [], systemAnswered: 0 }],
  ])("ENG-08@engine FR 8: %s is held, never read as nothing open", (_name, given) => {
    const made = maskedEngine(given);
    expect(made.open).toEqual([{ field: "unreadable", table: null }]);
    expect(made.review).not.toBeNull();
  });

  it("ENG-08@engine FR 8: unknown keys are dropped, long lists are cut", () => {
    const made = maskedEngine({
      open: Array.from({ length: 300 }, () => ({ field: "number", table: 1, variants: ["1.234"] })),
      systemAnswered: 1,
      review: { reason: "marks", rows: [3], cells: ["Shop"] },
      iban: "UA000000000000000000000000000",
    });
    expect(made.open).toHaveLength(200);
    expect(made.open[0]).toEqual({ field: "number", table: 1 });
    expect(made.review).toEqual({ reason: "marks", rows: [3] });
    expect(made).not.toHaveProperty("iban");
  });
});

describe("ENG-07@engine FR 9: an answer to nothing asked", () => {
  it.each([
    { delimiter: ";" },
    { accounts: { split: "one" } },
    { tables: { "1": { dateOrder: "dmy" } } },
    { tables: { "1": { direction: [{ field: "table", value: "as-marked" }] } } },
  ] as EngineAnswers[])(
    "ENG-07@engine FR 9: %j on a file nothing was asked about — still looked at",
    async (answers) => {
      const got = await read({ text: UNPROVEN, answers });
      expect(got.engine?.review).not.toBeNull();
      expect(codes(got.review)).toEqual(["review-rows"]);
    },
  );

  const ASKED = {
    roles: { amount: 2, balance: null },
    direction: [{ field: "table" as const, value: "as-marked" as const }],
  };

  it("ENG-07@engine AC16: without a printed balance the answer to what was asked does not waive the look", async () => {
    const text = "Date;Description;Amount\n13.05.2026;Shop;-150.00\n14.05.2026;Cafe;-50.00";
    const got = await read({ text, answers: { tables: { "1": ASKED } } });
    expect(got.engine).toMatchObject({ open: [], review: { reason: "no-printed-figure" } });
    expect(codes(got.review)).toEqual(["review-rows"]);
    expect(got.reads).toBe(2);
  });

  it("ENG-07@engine FR 9: with a printed balance the answer to what was asked still waives the look", async () => {
    const text = "Date;Description;Amount;Balance\n13.05.2026;Shop;-150.00;850.00\n14.05.2026;Cafe;-50.00;";
    const got = await read({
      text,
      answers: { tables: { "1": { ...ASKED, roles: { amount: 2, balance: 3 } } } },
    });
    expect(got.engine).toMatchObject({ open: [], review: null });
    expect(got.reads).toBe(2);
  });

  it("ARC-06@poc FR 4: no time left to tell what was asked — the answer waives nothing, the look stays", async () => {
    const text = "Date;Description;Amount;Balance\n13.05.2026;Shop;-150.00;850.00\n14.05.2026;Cafe;-50.00;";
    const answers = { tables: { "1": { ...ASKED, roles: { amount: 2, balance: 3 } } } };
    const got = await read({ text, answers, secondFails: new ParseRefused("BACKGROUND_PARSE_TIMEOUT") });
    expect(got.engine?.review).not.toBeNull();
    expect(codes(got.review)).toEqual(["review-rows"]);
    await expect(read({ text, answers, secondFails: new Error("no file") })).rejects.toThrow("no file");
  });

  it.each([
    ["a proven file", { text: PROVABLE, previous: BEFORE, answers: { delimiter: ";" } }],
    ["a file with a field still open", { text: DOTTED, answers: { delimiter: ";" } }],
    ["no answer about the rows", { text: UNPROVEN, answers: { encoding: "utf-8" } }],
  ])("ENG-07@engine FR 9: %s is read once", async (_name, given) => {
    expect((await read(given)).reads).toBe(1);
  });
});

describe("IMP-17@engine FR 2: a closing balance that does not agree", () => {
  it("IMP-17@engine FR 2: it is not suggested as the balance of a new account", async () => {
    const got = await read({ text: SHORT, answers: SHORT_ANSWERS });
    const checks = { ...got.review.checks, currency: "EUR" };
    expect(suggestedBalanceOf({ ...got.review, checks }, [])).toBeNull();
    const agreeing = { ...checks, flags: [] };
    expect(suggestedBalanceOf({ ...got.review, checks: agreeing }, [])).toMatchObject({ amount: "649.99" });
  });
});

describe("IMP-08@main-flows FR 8: the balance of a new account from the balances beside the rows", () => {
  const HEAD = ["Date", "Description", "Amount", "Currency", "Balance"];
  const lines = rows.map(([date, text, amount, balance]) => [date!, text!, amount!, "EUR", balance!]);
  const OLDEST = table([HEAD, ...lines]);
  const NEWEST = table([HEAD, ...[...lines].reverse()]);
  const offerOf = async (given: Given) => {
    const got = await read(given);
    return { got, offer: suggestedBalanceOf(got.review, []) };
  };

  it.each([
    ["oldest first", OLDEST],
    ["newest first", NEWEST],
  ])(
    "IMP-08@main-flows FR 8: %s — the last balance is offered, at the statement's end",
    async (_name, text) => {
      const { got, offer } = await offerOf({ text });
      expect(offer).toEqual({ amount: "1062", currency: "EUR", source: "statement", date: "2026-05-20" });
      // ENG-07@engine FR 13: nothing else changes — the file stays unverified, looked at, and proves no closing balance.
      expect(got.engine?.review).toMatchObject({ reason: "not-covered" });
      expect(got.review.checks.bounds.closing).toBeNull();
      expect(got.review.checks.flags.map(({ code }) => code)).toContain("balance-not-checked");
      expect(offered(got.review, { kind: "balance", fileId: FILE, choice: "update" })).toThrow();
      const review = { ...got.review, accountId: ACCOUNT, accountCurrency: "EUR" };
      const ready = readiness([review], [looked]);
      expect(statementBalances([{ review, plan: ready.files[0]! } as never])).toEqual([]);
    },
  );

  it("IMP-08@main-flows FR 8: a row the person leaves out does not change the offered figure", async () => {
    const got = await read({ text: OLDEST });
    const skipped = decided({ kind: "row", fileId: FILE, row: 3, action: "exclude" });
    expect(suggestedBalanceOf(got.review, [skipped])).toMatchObject({ amount: "1062" });
  });

  const answered = (roles: object) =>
    ({ tables: { "1": { roles, direction: [{ field: "table", value: "as-marked" }] } } }) as EngineAnswers;
  const PLAIN = answered({ amount: 2, balance: 4 });
  const SPLIT = answered({ amount: 3, balance: 5 });

  const MAIN = lines.map(([date, ...rest]) => [date!, "Main", ...rest]);
  const SPARE = lines.map(([date, ...rest]) => [date!, "Spare", ...rest]);

  it.each([
    ["a debt", { text: OLDEST, kind: "credit-card", answers: PLAIN }],
    [
      "an order nothing tells",
      {
        text: table([
          HEAD,
          ["13.05.2026", "A", "10.00", "EUR", "500.00"],
          ["13.05.2026", "B", "-10.00", "EUR", "490.00"],
        ]),
        answers: PLAIN,
      },
    ],
    [
      "a row nobody read in the middle",
      {
        text: table([HEAD, ...lines.slice(0, 4), ["17.05.2026", "?", "abc", "EUR", ""], ...lines.slice(4)]),
        answers: PLAIN,
      },
    ],
    [
      "several accounts",
      {
        text: table([["Date", "Account", "Description", "Amount", "Currency", "Balance"], ...MAIN, ...SPARE]),
        answers: SPLIT,
      },
    ],
    [
      "the last row without a balance",
      { text: table([HEAD, ...lines.slice(0, 7), [...lines[7]!.slice(0, 4), ""]]), answers: PLAIN },
    ],
    ["a chain that breaks", { text: table([HEAD, ...lines.slice(0, 3), ...lines.slice(4)]), answers: PLAIN }],
  ] as [string, Given][])("IMP-08@main-flows FR 8: %s — nothing is offered", async (_name, given) => {
    const { got, offer } = await offerOf(given);
    // The columns are settled: the refusal is of the balance, not of an unread file.
    expect(got.engine!.open.map(({ field }) => field)).not.toContain("amount");
    expect(offer).toBeNull();
  });

  // Security review of #2821. FR 8 offers a balance only if the file shows that it means money (IMP-17@poc FR 3).
  const beside = (amounts: readonly number[], opening: number, head = HEAD, mark = "") => {
    let balance = opening;
    return table([
      head,
      ...amounts.map((amount, i) => {
        balance += amount;
        return [`${13 + i}.05.2026`, `Shop ${i}`, `${amount}.00${mark}`, "EUR", `${balance}.00`];
      }),
    ]);
  };
  const MOSTLY_IN = [1000, 50, -20, 7, 15, -3, 8, 11];
  const ALL_POSITIVE = [10, 5, 101, 20, 7, 15, 3, 8];
  const firstRowIs = (value: string) =>
    ({ tables: { "1": { recordClasses: [{ record: 1, value }] } } }) as EngineAnswers;
  const everyRow = (value: "in" | "out") =>
    ({
      tables: {
        "1": {
          roles: { amount: 2, balance: 4 },
          direction: [
            { field: "row", row: 1, value },
            { field: "row", row: 2, value },
          ],
        },
      },
    }) as EngineAnswers;

  const BILLED = table([
    ["Date", "Description", "Amount", "Billed amount", "Currency", "Balance"],
    ...ALL_POSITIVE.map((amount, i) => {
      const balance = ALL_POSITIVE.slice(0, i + 1).reduce((sum, one) => sum + one, 1000);
      const other = `${i % 2 ? "-" : ""}${amount + 1}.00`;
      return [`${13 + i}.05.2026`, `Shop ${i}`, other, `${amount}.00`, "EUR", `${balance}.00`];
    }),
  ]);
  const directionOf = (value: "in" | "out") =>
    ({
      tables: {
        "1": {
          direction: [
            { field: "row", row: 1, value },
            { field: "row", row: 2, value },
          ],
        },
      },
    }) as EngineAnswers;

  it.each([
    ["a running total from zero, the question answered", beside(MOSTLY_IN, 0), firstRowIs("operation")],
    [
      "purchases printed positive beside a balance that grows with them",
      beside(ALL_POSITIVE, 1000),
      everyRow("out"),
    ],
    ["positive amounts only", beside(ALL_POSITIVE, 1000), everyRow("in")],
    // The old reading, which alone tells the meaning, did not read the balances or the amounts: no doubt is no proof.
    [
      "a running total under a heading the old reading does not know",
      beside(MOSTLY_IN, 0, ["Kuupäev", "Selgitus", "Summa", "Valuuta", "Jääk"]),
      firstRowIs("operation"),
    ],
    ["purchases the old reading cannot read", beside(ALL_POSITIVE, 1000, HEAD, "+"), everyRow("out")],
    // The old reading took the other column of sums: its signs say nothing of the sums that move the balance.
    ["purchases beside a column of other sums, the direction answered", BILLED, directionOf("out")],
    ["money in beside a column of other sums, the direction answered", BILLED, directionOf("in")],
  ] as const)(
    "IMP-08@main-flows FR 8: %s — the balance may not be money, nothing is offered",
    async (_name, text, answers) => {
      const { got, offer } = await offerOf({ text, answers });
      expect.soft(got.engine!.open).toEqual([]);
      expect(offer).toBeNull();
    },
  );

  // Security review of #2821: no balance stands before the oldest row, so its sum is checked by the other reading alone.
  /** «Billed amount» moves the balance; «Amount» says otherwise in the oldest row only. */
  const oldestDiffers = table([
    ["Date", "Description", "Amount", "Billed amount", "Currency", "Balance"],
    ...ALL_POSITIVE.map((amount, i) => {
      const balance = ALL_POSITIVE.slice(0, i + 1).reduce((sum, one) => sum + one, 1000);
      return [
        `${13 + i}.05.2026`,
        `Shop ${i}`,
        `${i ? amount : -11}.00`,
        `${amount}.00`,
        "EUR",
        `${balance}.00`,
      ];
    }),
  ]);
  const billedAs = (value: "in" | "out") =>
    ({
      tables: {
        "1": {
          roles: { amount: 3, balance: 5 },
          direction: [
            { field: "row", row: 1, value },
            { field: "row", row: 2, value },
          ],
        },
      },
    }) as EngineAnswers;

  it.each(["in", "out"] as const)(
    "IMP-08@main-flows FR 8: the oldest row's sum is not the one the old reading read (answered «%s») — no offer",
    async (value) => {
      const { got, offer } = await offerOf({ text: oldestDiffers, answers: billedAs(value) });
      expect.soft(got.engine!.open).toEqual([]);
      expect(offer).toBeNull();
    },
  );

  /** Fees in the oldest row and in another one; `apart` — the balance moves by the fee beside the amount. */
  const withFees = (apart: boolean) => {
    let balance = 1000;
    return table([
      ["Date", "Description", "Amount", "Fee", "Currency", "Balance"],
      ...[-10, -5, 100, -20, -7, 15, -3, -8].map((amount, i) => {
        const fee = i === 0 || i === 3 ? 1 : 0;
        balance += amount - (apart ? fee : 0);
        return [`${13 + i}.05.2026`, `Shop ${i}`, `${amount}.00`, fee ? "1.00" : "", "EUR", `${balance}.00`];
      }),
    ]);
  };

  it.each([
    ["within the amount", false, "1062"],
    ["beside the amount", true, "1060"],
  ])(
    "IMP-08@main-flows FR 8: an ordinary statement with a fee %s keeps its offer",
    async (_n, apart, amount) => {
      const { offer } = await offerOf({ text: withFees(apart) });
      expect(offer).toMatchObject({ amount });
    },
  );

  it("IMP-08@main-flows FR 8: a question of the file is open — nothing is offered yet", async () => {
    const text = table([["Card 1111"], ["Card 2222"], HEAD, ...lines]);
    const { got, offer } = await offerOf({ text });
    expect.soft(got.engine!.open.map(({ field }) => field)).toContain("accounts-split");
    expect(offer).toBeNull();
  });
});

describe("IMP-08@main-flows FR 8: a file with a «pending» row", () => {
  const states = {
    tables: {
      "1": {
        states: [
          { value: "Completed", meaning: "passed" },
          { value: "Pending", meaning: "pending" },
        ],
      },
    },
  } as EngineAnswers;

  it("IMP-08@main-flows FR 8: the balance beside the pending row is in no chain — nothing is offered", async () => {
    const text = table([
      ["Date", "Description", "Amount", "Currency", "Balance", "Status"],
      ...rows.map(([date, shop, amount, balance]) => [date!, shop!, amount!, "EUR", balance!, "Completed"]),
      ["21.05.2026", "Late shop", "-50.00", "EUR", "1012.00", "Pending"],
    ]);
    const got = await read({ text, answers: states });
    expect.soft(got.engine!.open).toEqual([]);
    expect(suggestedBalanceOf(got.review, [])).toBeNull();
  });
});
