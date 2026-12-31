// ENG-08@engine FR 16: the parse step behind the flag of the new engine. Every file here is invented.
import { describe, expect, it } from "vitest";

import {
  isolatedStatementParser,
  type EngineInput,
  type EngineReading,
  type StatementBounds,
} from "../../file-parsers/index.ts";
import { ERROR_FILE_HEADER } from "../domain/error-file.ts";
import type { BatchFile } from "./batches.ts";
import type { FileReview } from "./review.ts";
import { createReparseGate, previewReparse, type ReparseContext } from "./reparse.ts";
import {
  ParseRefused,
  runParse,
  type FileParse,
  type ParseBatchesTx,
  type ParsePorts,
  type SealedParse,
} from "./parse.ts";

const HOUSEHOLD = "00000000-0000-4000-8000-000000000001";
const BATCH = "00000000-0000-4000-8000-000000000002";
const FILE = "00000000-0000-4000-8000-000000000003";
const PARSE = "00000000-0000-4000-8000-000000000004";
const ACCOUNT = "00000000-0000-4000-8000-000000000005";
const AT = new Date("2026-07-01T10:00:00Z");
const AMOUNTS = [-1000, -500, 10000, -2000, -700, 1500, -300, -800];
const encode = (text: string) => new TextEncoder().encode(text);
const CSV = encode(
  [
    "Opening balance;;;1000.00",
    "Date;Description;Amount;Balance",
    ...AMOUNTS.map((amount, at) => {
      const balance = 100000 + AMOUNTS.slice(0, at + 1).reduce((sum, one) => sum + one, 0);
      return `${13 + at}.05.2026;Shop ${at};${(amount / 100).toFixed(2)};${(balance / 100).toFixed(2)}`;
    }),
  ].join("\n"),
);

const parser = isolatedStatementParser();

interface Given {
  readonly bytes?: Uint8Array;
  readonly kind?: string;
  readonly flag?: boolean | "absent";
  readonly read?: (bytes: Uint8Array, input: EngineInput) => Promise<EngineReading>;
  readonly previous?: StatementBounds;
}

/** The parse step run over one file of one batch, with everything it wrote. */
async function run(given: Given = {}) {
  const bytes = given.bytes ?? CSV;
  const pending = {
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
  let parse = pending;
  let state = "processing";
  const reviews: FileReview[] = [];
  const calls: { input: EngineInput }[] = [];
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
    statementEnds: () => [],
    previousStatement: () => (given.previous ? { fileId: "before", bounds: given.previous } : null),
    updateBatch: (_id: never, next: never) => ({ id: BATCH, state: (state = next) }),
  };
  const tx = new Proxy(methods, {
    get:
      (own, name: string) =>
      async (...args: never[]) =>
        own[name]?.(...args),
  }) as unknown as ParseBatchesTx;
  const read = given.read ?? ((from, input) => parser.readEngine(() => Promise.resolve(from), input, {}));
  const ports: ParsePorts = {
    original: async () => bytes,
    recipe: async () => null,
    recipeForFormat: async () => null,
    account: async () => ({ currencies: ["EUR"], kind: given.kind ?? "current" }),
    parse: (_household, from, options, statement) => parser.parse(from, options, statement),
    seal: async (_household, _purpose, plain) => plain,
    recordUse: async () => {},
    ...(given.flag !== "absent" && {
      newEngine: async (household) => given.flag === true && household === HOUSEHOLD,
      readEngine: (from: Uint8Array, input: EngineInput) => {
        calls.push({ input });
        return read(from, input);
      },
    }),
  };
  let id = 0;
  await runParse({ newId: () => `id-${id++}`, now: () => AT }, tx, ports, HOUSEHOLD, {
    batchId: BATCH,
    batchFileId: FILE,
    parseId: PARSE,
  });
  const text = parse.rowsSealed ? new TextDecoder().decode(parse.rowsSealed) : null;
  return {
    parse,
    state,
    calls,
    review: reviews.at(-1),
    text,
    sealed: text === null ? null : (JSON.parse(text) as SealedParse),
    tx,
    ports,
  };
}

const bounds = (more: Partial<StatementBounds> = {}): StatementBounds =>
  ({
    start: "2026-04-01",
    end: "2026-05-12",
    opening: null,
    closing: "1000",
    currency: "EUR",
    ...more,
  }) as StatementBounds;

describe("ENG-08@engine FR 16: the flag of the new engine", () => {
  it("ENG-08@engine FR 16: off — the new engine is not called and the result is byte for byte the old one", async () => {
    const [without, off] = [await run({ flag: "absent" }), await run({ flag: false })];
    expect(off.calls).toEqual([]);
    expect(off.text).toBe(without.text);
    expect(off.parse).toEqual(without.parse);
    expect(off.review).toEqual(without.review);
    expect(off.sealed!.engine).toBeUndefined();
  });

  it("ENG-08@engine FR 16: on — the rows carry the new reading, sealed with it, under its version", async () => {
    const on = await run({ flag: true });
    expect(on.calls[0]!.input).toMatchObject({
      uploadedOn: "2026-07-01",
      account: { id: ACCOUNT, currency: "EUR", holds: "money" },
      previous: null,
    });
    expect(on.parse).toMatchObject({ state: "parsed", engineVersion: "n1", rowCount: 8 });
    expect(on.sealed!.engine!.engineVersion).toBe("n1");
    expect(on.sealed!.events.events[0]).toMatchObject({
      date: "2026-05-13",
      balance: "990",
      description: "Shop 0",
      legs: [{ amount: "-10", currency: null }],
    });
    expect(on.text).not.toContain('"cells"');
    expect(on.review!.checks.bounds.closing).toBe("1062");
    expect(on.review!.checks.controls).toEqual([]);
  });

  it("ENG-08@engine FR 16: a card or a loan is told as a debt, without the statement before", async () => {
    const on = await run({ flag: true, kind: "credit-card", previous: bounds() });
    expect(on.calls[0]!.input).toMatchObject({ account: { holds: "debt" }, previous: null });
  });

  it("ENG-08@engine FR 16: the end of the last applied statement is given to the new engine", async () => {
    const on = await run({ flag: true, previous: bounds() });
    expect(on.calls[0]!.input.previous).toEqual({
      account: ACCOUNT,
      currency: "EUR",
      closing: "1000",
      lastDate: "2026-05-12",
      rows: [],
    });
    const unclear = await run({ flag: true, previous: bounds({ closing: null }) });
    expect(unclear.calls[0]!.input.previous).toBeNull();
  });

  it("ENG-08@engine FR 16: a reading that is not proven sends the batch to review", async () => {
    const bare = new TextDecoder()
      .decode(CSV)
      .split("\n")
      .map((line) => line.replace(/;[^;]*$/, ""));
    const on = await run({ flag: true, bytes: encode(bare.join("\n")) });
    expect(on.review!.checks.engine!.review).not.toBeNull();
    expect(on.state).toBe("needs-review");
  });

  it("ENG-08@engine FR 16: the new engine's refusal refuses the file", async () => {
    const refusing = (refused: string) => async () => ({ refused }) as EngineReading;
    for (const [reason, code] of [
      ["password-protected", "ENCRYPTED"],
      ["loan-schedule", "LOAN_SCHEDULE"],
      ["investment-statement", "INVESTMENT_STATEMENT"],
      ["investment-without-money", "INVESTMENT_STATEMENT"],
      ["no-transactions", "NO_TRANSACTIONS"],
      ["old-excel", "FORMAT_NOT_PARSED"],
      ["unsupported-encoding", "ENCODING_UNSUPPORTED"],
      ["too-many-cells", "TOO_MANY_CELLS"],
      ["web-page", "WEB_PAGE"],
    ] as const) {
      const on = await run({ flag: true, read: refusing(reason) });
      expect(on.parse).toMatchObject({ state: "failed", refusalCode: code, rowsSealed: null });
    }
    const slow = await run({
      flag: true,
      read: async () => {
        throw new ParseRefused("BACKGROUND_PARSE_TIMEOUT");
      },
    });
    expect(slow.parse.refusalCode).toBe("BACKGROUND_PARSE_TIMEOUT");
  });

  it("ENG-08@engine FR 16: a file the new engine finds no operations in is refused, whatever the old one read", async () => {
    const none = await run({
      flag: true,
      read: async () =>
        ({
          engineVersion: "n1",
          refused: null,
          tables: [],
          blocks: [],
          report: [],
          unplaced: [],
          open: [],
          rejected: [],
          review: true,
          status: { status: "unverified", groups: [], outOfMovement: [] },
        }) as unknown as EngineReading,
    });
    expect(none.parse).toMatchObject({ state: "failed", refusalCode: "NO_TRANSACTIONS" });
  });

  it("ENG-08@engine FR 16: a corrected error file is read the old way", async () => {
    const header = ERROR_FILE_HEADER.en.join(",");
    const line = ["1", "", "", "", "13.05.2026", "-5.00", "EUR", "Shop", "", "", "", "", "", ""].join(",");
    const on = await run({ flag: true, bytes: encode(`${header}\r\n${line}`) });
    expect(on.calls).toEqual([]);
    expect(on.sealed).toMatchObject({ corrected: true });
  });

  it("ENG-08@engine FR 16: a batch the new engine read is not read again by the old one", async () => {
    const on = await run({ flag: true });
    const again = async () => {
      const ctx: ReparseContext = {
        deps: { newId: () => "id", now: () => AT, engineVersion: "27" },
        run: (work) => work(on.tx),
        open: async (_purpose, sealed) => sealed,
        ports: on.ports,
        householdId: HOUSEHOLD,
        gate: createReparseGate(),
      };
      await previewReparse(ctx, BATCH, FILE, { kind: "none" } as never);
    };
    await expect(again()).rejects.toMatchObject({ name: "BatchStateErrorFor" });
  });

  it("ENG-08@engine FR 16: on — the file card's period and row counts are the new reading's", async () => {
    let balance = 100000;
    const open = [
      "Date;Description;Amount;Balance",
      ...[1, 2, 3, 4, 5, 6, 7, 8].map(
        (d) => `0${d}/0${d + 1}/2026;Shop ${d};-1.00;${((balance -= 100) / 100).toFixed(2)}`,
      ),
    ].join("\n");
    const on = await run({ flag: true, bytes: encode(open) });
    expect(on.sealed!.events.events.every((event) => event.date === null)).toBe(true);
    expect(on.review!.checks.card).toMatchObject({ period: null, rows: { parsed: 0, inTable: 8 } });
  });
});
