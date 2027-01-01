// ENG-05@engine FR 7 (security review of PR #2984): only an account the PERSON chose closes the question about signs.
// One the server picked itself from the file's facts (IMP-08 FR 2) was chosen by nobody, so the question stays.
// Every file and account here is invented.
import { describe, expect, it } from "vitest";

import { isolatedStatementParser, type EngineAnswers } from "../../file-parsers/index.ts";
import type { BatchFile } from "./batches.ts";
import { requestParse, runParse } from "./parse.ts";
import type { FileParse, ParseBatchesTx, ParseJob, ParsePorts, SealedParse } from "./parse.ts";
import { applyAnswers, createReparseGate, type ReparseContext } from "./reparse.ts";
import type { Decided, FileReview } from "./review.ts";

const HOUSEHOLD = "00000000-0000-4000-8000-000000000001";
const BATCH = "00000000-0000-4000-8000-000000000002";
const FILE = "00000000-0000-4000-8000-000000000003";
const MONEY = "00000000-0000-4000-8000-000000000011";
const OTHER = "00000000-0000-4000-8000-000000000012";
const AT = new Date("2026-07-01T10:00:00Z");
const encode = (text: string) => new TextEncoder().encode(text);
const parser = isolatedStatementParser();

const ROWS = [
  "Date;Description;Amount;Currency",
  "13.04.2026;Shop one;25.10;EUR",
  "14.04.2026;Shop two;6.40;EUR",
  "15.04.2026;Transfer in;-300.00;EUR",
  "16.04.2026;Shop three;41.00;EUR",
];
/** A card's file with its signs reversed: purchases are pluses. Nothing in it says debt. */
const BY_NUMBER = encode(["Card;**** 5678", ...ROWS].join("\n"));
const BY_BANK = encode(["Bank;Invented Bank", ...ROWS].join("\n"));

/** Which column is the sum and that no balance is printed: without it the rows are not read, nor their signs asked of. */
const SUM = { tables: { "2": { roles: { amount: 2, balance: null } } } } as EngineAnswers;

interface Candidate {
  readonly accountId: string;
  readonly institution: string | null;
  readonly last4: string | null;
}

async function world(bytes: Uint8Array, candidate: Candidate, accountId: string | null = null, kept = true) {
  let n = 0;
  let state = "processing";
  const newId = () => `00000000-0000-4000-9000-${String(n++).padStart(12, "0")}`;
  const deps = { newId, now: () => AT, engineVersion: "27" };
  let parse = {
    batchFileId: FILE,
    batchId: BATCH,
    parseId: newId(),
    recipeId: null,
    usedRecipeId: null,
    recipeFormat: null,
    accountId,
    state: "pending",
    refusalCode: null,
    engineVersion: "27",
    rowsSealed: null,
    rowCount: null,
    requestedBy: "member",
    requestedAt: AT,
    parsedAt: null,
  } as FileParse;
  let answers: Uint8Array | null = kept ? encode(JSON.stringify(SUM)) : null;
  let reviews: FileReview[] = [];
  const decisions: Decided[] = [];
  const jobs: ParseJob[] = [];
  let missing = false;
  const file = { id: FILE, batchId: BATCH, position: 1, fileId: "stored", format: "csv", createdAt: AT };
  const batch = () => ({ id: BATCH, state });
  const methods: Record<string, (...args: never[]) => unknown> = {
    findBatch: batch,
    lockBatch: batch,
    files: () => [file as BatchFile],
    lockParse: () => parse,
    // As the store: the sealed rows only of the file asked for.
    parses: (_batch: string, rowsOf?: string) => [rowsOf === FILE ? parse : { ...parse, rowsSealed: null }],
    upsertParse: (next: FileParse) => void (parse = next),
    reviews: () => reviews,
    upsertReview: (review: FileReview) => void (reviews = [review]),
    decisions: () => decisions,
    statementEnds: () => [],
    previousStatement: () => null,
    parsesInLastHour: () => 0,
    updateBatch: (_id: string, next: string) => ({ id: BATCH, state: (state = next) }),
    enqueueHandOff: () => undefined,
    enqueueParse: (job: ParseJob) => void jobs.push(job),
    engineAnswers: () => answers,
    saveEngineAnswers: (_batch: string, _file: string, sealed: Uint8Array) => void (answers = sealed),
  };
  const tx = new Proxy(methods, {
    get:
      (of, name: string) =>
      async (...args: never[]) =>
        of[name]?.(...args),
  }) as unknown as ParseBatchesTx;
  const ports: ParsePorts = {
    original: async () => (missing ? null : bytes),
    recipe: async () => null,
    recipeForFormat: async () => null,
    institutions: () => [],
    candidates: async () => [candidate],
    account: async (_household, account) =>
      account === MONEY || account === OTHER ? { currencies: ["EUR"], kind: "current" } : null,
    parse: (_household, from, options, statement) => parser.parse(from, options, statement),
    seal: async (_household, _purpose, plain) => plain,
    open: async (_household, _purpose, sealed) => sealed,
    recordUse: async () => {},
    newEngine: async () => true,
    readEngine: (from, input, given) => parser.readEngine(() => Promise.resolve(from), input, given),
    readBoth: (_household, from, statement, input, given) =>
      parser.readBoth(() => Promise.resolve(from), statement, input, given),
  };
  const run = (job: ParseJob) => runParse(deps, tx, ports, HOUSEHOLD, job);
  await run({ batchId: BATCH, batchFileId: FILE, parseId: parse.parseId, initial: true });
  const reread = { ports, householdId: HOUSEHOLD, before: [] as readonly Decided[] };
  const ctx: ReparseContext = {
    deps,
    run: (work) => work(tx),
    open: async (_purpose, sealed) => sealed,
    ports,
    householdId: HOUSEHOLD,
    gate: createReparseGate(),
  };
  const open = () => (JSON.parse(new TextDecoder().decode(parse.rowsSealed!)) as SealedParse).engine!.open;
  return {
    bound: () => parse.accountId,
    state: () => parse.state,
    /** Whether the question about the direction of the amounts is asked and blocks. */
    asks: () => open().some(({ field, blocks }) => field === "direction" && blocks),
    open,
    /** The person answers on the file's card, which reads the file again at once. */
    answer: (set: EngineAnswers) => applyAnswers(ctx, "member", BATCH, FILE, { parseId: parse.parseId, set }),
    /** The stored file cannot be read for now, so a reading of it is refused. */
    lose: (now: boolean) => void (missing = now),
    /** The file is read again; `accountId` as the request holds it (the web repeats the one the file is bound to). */
    async again(named: { accountId?: string; asStatement?: boolean }) {
      await requestParse(deps, tx, "member", BATCH, [{ fileId: FILE, ...named }], reread);
      await run(jobs.at(-1)!);
    },
  };
}

const NUMBER: Candidate = { accountId: MONEY, institution: null, last4: "5678" };
const BANK: Candidate = { accountId: MONEY, institution: "Invented Bank", last4: null };

describe("ENG-05@engine FR 7: an account the server picked itself is not one the person chose", () => {
  it("control: the account the person named closes the question", async () => {
    const w = await world(BY_NUMBER, NUMBER, MONEY);
    expect([w.state(), w.bound(), w.asks()]).toEqual(["parsed", MONEY, false]);
  });

  it("picked by the card's last 4 characters: the question about signs stays", async () => {
    const w = await world(BY_NUMBER, NUMBER);
    expect([w.state(), w.bound(), w.asks()]).toEqual(["parsed", MONEY, true]);
  });

  it("picked as the only account of the bank: the question about signs stays", async () => {
    const w = await world(BY_BANK, BANK);
    expect([w.state(), w.bound(), w.asks()]).toEqual(["parsed", MONEY, true]);
  });

  it("read again with the person's answer on the amount column: the question about signs is asked", async () => {
    const w = await world(BY_NUMBER, NUMBER, null, false);
    expect(w.open().map(({ field }) => field)).toEqual(["amount"]);
    await w.answer(SUM);
    expect([w.bound(), w.asks()]).toEqual([MONEY, true]);
    // The mark outlives each reading.
    await w.answer({ tables: { "2": { feeIncluded: true } } } as EngineAnswers);
    expect([w.bound(), w.asks()]).toEqual([MONEY, true]);
  });

  it("read again by a request that names no account: the question about signs stays", async () => {
    const w = await world(BY_NUMBER, NUMBER);
    await w.again({ asStatement: true });
    expect([w.state(), w.bound(), w.asks()]).toEqual(["parsed", MONEY, true]);
  });

  it("read again by a request that only repeats the picked account, as the web does: the question stays", async () => {
    const w = await world(BY_NUMBER, NUMBER);
    await w.again({ accountId: MONEY, asStatement: true });
    expect([w.state(), w.bound(), w.asks()]).toEqual(["parsed", MONEY, true]);
    await w.again({ accountId: MONEY.toUpperCase() });
    expect(w.asks()).toBe(true);
  });

  it("read again after a reading that was refused: the question about signs stays", async () => {
    const w = await world(BY_NUMBER, NUMBER);
    w.lose(true);
    await w.again({});
    expect(w.state()).toBe("failed");
    w.lose(false);
    await w.again({});
    expect([w.state(), w.bound(), w.asks()]).toEqual(["parsed", MONEY, true]);
  });

  it("read again for another account the person names: the question closes and stays closed", async () => {
    const w = await world(BY_NUMBER, NUMBER);
    await w.again({ accountId: OTHER });
    expect([w.state(), w.bound(), w.asks()]).toEqual(["parsed", OTHER, false]);
    await w.again({});
    expect([w.state(), w.bound(), w.asks()]).toEqual(["parsed", OTHER, false]);
  });
});
