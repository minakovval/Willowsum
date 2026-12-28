// ENG-05@engine FR 10, AC 10 (security review of PR #2647): a re-read for another currency or account keeps the rows the
// person left out, and every reopened answer is audited. Every file and account here is invented.
import { beforeAll, describe, expect, it, vi } from "vitest";

import { isolatedStatementParser, type EngineAnswers, type EngineInput } from "../../file-parsers/index.ts";
import { PARSE_FILES_PER_HOUR } from "../domain/parse.ts";
import { BatchStateErrorFor, type BatchFile, type BatchHandOff } from "./batches.ts";
import {
  ParseRateLimited,
  rereadForKind,
  runParse,
  type FileParse,
  type ParseBatchesTx,
  type ParseJob,
  type ParsePorts,
  type SealedParse,
} from "./parse.ts";
import { createReparseGate, previewCurrencyChoice, type ReparseContext } from "./reparse.ts";
import { OWN_ACCOUNT } from "./account-ids.ts";
import { carryReread } from "./reread-decisions.ts";
import { readiness, slotOf, type Decided, type DecisionInput, type FileReview } from "./review.ts";

const HOUSEHOLD = "00000000-0000-4000-8000-000000000001";
const BATCH = "00000000-0000-4000-8000-000000000002";
const FILE = "00000000-0000-4000-8000-000000000003";
const id = (n: number) => `00000000-0000-4000-8000-0000000000${n}`;
const EUR = id(11);
const UAH = id(12);
const CHF = id(13);
const EUR2 = id(14);
const ACCOUNTS: Record<string, readonly string[]> = {
  [EUR]: ["EUR"],
  [UAH]: ["UAH"],
  [CHF]: ["CHF"],
  [EUR2]: ["EUR"],
};
const AT = new Date("2026-07-01T10:00:00Z");
const encode = (text: string) => new TextEncoder().encode(text);
const parser = isolatedStatementParser();
// Each reading starts a fresh worker that loads the code again (~0.5–1 s, more under CI's coverage), and a reading is a
// pure function of what it is given: the same one is made once in this file and copied to each test that asks again.
const readings = new Map<string, Promise<unknown>>();
const once = async <T>(given: readonly unknown[], read: () => Promise<T>): Promise<T> => {
  const key = JSON.stringify(given);
  if (!readings.has(key)) readings.set(key, read());
  return structuredClone(await readings.get(key)) as T;
};

const CENTS = [-1000, -500, 10000, -2000, -700, 1500, -300, -800];
/** The balance chain proves the amounts, so the reading has rows: it starts on record 2, under the opening balance. */
const proven = (account: string | null) => {
  let balance = 100000;
  return encode(
    [
      account ? "Opening balance;;;;1000.00" : "Opening balance;;;1000.00",
      `Date;Description;Amount;${account ? "Account currency;" : ""}Balance`,
      ...CENTS.map((cents, at) => {
        balance += cents;
        const [amount, after] = [(cents / 100).toFixed(2), (balance / 100).toFixed(2)];
        return `${13 + at}.04.2026;Shop ${at};${amount};${account ? `${account};` : ""}${after}`;
      }),
    ].join("\n"),
  );
};
/** No currency anywhere: the account's is what the person says. */
const PLAIN = proven(null);

const currency = (code: string | null, multiCurrency = false): DecisionInput => ({
  kind: "account-currency",
  fileId: FILE,
  account: OWN_ACCOUNT,
  currency: code,
  multiCurrency,
});
const existing = (accountId: string, currencies?: string[]): DecisionInput => ({
  kind: "file-account",
  fileId: FILE,
  account: OWN_ACCOUNT,
  action: "existing",
  accountId,
  ...(currencies ? { addCurrencies: currencies } : {}),
});
const create: DecisionInput = { kind: "file-account", fileId: FILE, account: OWN_ACCOUNT, action: "create" };
const decided = (input: DecisionInput): Decided => ({
  slot: slotOf(input),
  fileId: FILE,
  decision: input as Decided["decision"],
  decidedBy: "member",
  decidedAt: AT,
});

const MONEY = { tables: { "2": { moneyOrDebt: "money" } } } as EngineAnswers;

interface Setup {
  accountId?: string | null;
  on?: boolean;
}

/** One batch of one file, parsed once, with everything written to it. */
async function world(bytes: Uint8Array, setup: Setup = {}) {
  const own = { on: setup.on ?? true, state: "processing" };
  let n = 0;
  const newId = () => `00000000-0000-4000-9000-${String(n++).padStart(12, "0")}`;
  const deps = { newId, now: () => AT, engineVersion: "27" };
  let parse = {
    batchFileId: FILE,
    batchId: BATCH,
    parseId: newId(),
    recipeId: null,
    usedRecipeId: null,
    recipeFormat: null,
    accountId: setup.accountId ?? null,
    state: "pending",
    refusalCode: null,
    engineVersion: "27",
    rowsSealed: null,
    rowCount: null,
    requestedBy: "member",
    requestedAt: AT,
    parsedAt: null,
  } as FileParse;
  // A new account: the person has said the file is money's, not a debt's, or its amounts stay unread.
  let answers: Uint8Array | null = setup.accountId ? null : encode(JSON.stringify(MONEY));
  const audit: BatchHandOff[] = [];
  const jobs: ParseJob[] = [];
  const inputs: Omit<EngineInput, "country">[] = [];
  let reviews: FileReview[] = [];
  let decisions: Decided[] = [];
  const file = { id: FILE, batchId: BATCH, position: 1, fileId: "stored", format: "csv", createdAt: AT };
  const batch = () => ({ id: BATCH, state: own.state });
  const methods: Record<string, (...args: never[]) => unknown> = {
    findBatch: (of: string) => (of === BATCH ? batch() : null),
    lockBatch: (of: string) => (of === BATCH ? batch() : null),
    files: () => [file as BatchFile],
    lockParse: () => parse,
    parses: () => [parse],
    upsertParse: (next: FileParse) => void (parse = next),
    reviews: () => reviews,
    upsertReview: (review: FileReview) => void (reviews = [review]),
    dropFileReview: () => {
      reviews = [];
      decisions = [];
    },
    decisions: () => decisions,
    upsertDecision: (_batch: string, one: Decided) => {
      decisions = [...decisions.filter((d) => d.slot !== one.slot), one];
    },
    dropDecisions: () => void (decisions = []),
    statementEnds: () => [],
    previousStatement: () => null,
    parsesInLastHour: () => 0,
    updateBatch: (_id: string, next: string) => ({ id: BATCH, state: (own.state = next) }),
    enqueueHandOff: (entry: BatchHandOff) => void audit.push(entry),
    enqueueParse: (job: ParseJob) => void jobs.push(job),
    engineAnswers: () => answers,
    saveEngineAnswers: (_batch: string, _file: string, sealed: Uint8Array) => void (answers = sealed),
    dropEngineAnswers: () => void (answers = null),
  };
  const tx = new Proxy(methods, {
    get:
      (of, name: string) =>
      async (...args: never[]) =>
        of[name]?.(...args),
  }) as unknown as ParseBatchesTx;
  const ports: ParsePorts = {
    original: async () => bytes,
    recipe: async () => null,
    recipeForFormat: async () => null,
    account: async (_household, account) =>
      ACCOUNTS[account] ? { currencies: ACCOUNTS[account], kind: "current" } : null,
    parse: (_household, from, options, statement) =>
      once(["parse", [...from], options, statement], () => parser.parse(from, options, statement)),
    seal: async (_household, _purpose, plain) => plain,
    open: async (_household, _purpose, sealed) => sealed,
    recordUse: async () => {},
    newEngine: async () => own.on,
    readEngine: vi.fn((from, input, given) => {
      inputs.push(input);
      return once(["engine", [...from], input, given], () =>
        parser.readEngine(() => Promise.resolve(from), input, given),
      );
    }),
    readBoth: vi.fn((_household, from, statement, input, given) => {
      inputs.push(input);
      return once(["both", [...from], statement, input, given], () =>
        parser.readBoth(() => Promise.resolve(from), statement, input, given),
      );
    }),
  };
  const ctx: ReparseContext = {
    deps,
    run: (work) => work(tx),
    open: async (_purpose, sealed) => sealed,
    ports,
    householdId: HOUSEHOLD,
    gate: createReparseGate(),
  };
  const run = (job: ParseJob) => runParse(deps, tx, ports, HOUSEHOLD, job);
  await run({ batchId: BATCH, batchFileId: FILE, parseId: parse.parseId });
  const sealed = () => JSON.parse(new TextDecoder().decode(parse.rowsSealed!)) as SealedParse;
  const walletsOf = async (accountId: string) => ACCOUNTS[accountId];
  return {
    methods,
    own,
    ctx,
    audit,
    jobs,
    inputs,
    ports,
    sealed,
    parse: () => parse,
    review: () => reviews[0]!,
    decisions: () => decisions,
    stored: () => (answers ? (JSON.parse(new TextDecoder().decode(answers)) as EngineAnswers) : null),
    keep: (kept: EngineAnswers) => void (answers = encode(JSON.stringify(kept))),
    open: () => sealed().engine!.open,
    currencies: () => sealed().events.events.map((e) => e.currency),
    refusals: () => readiness([reviews[0]!], decisions).refusals,
    preview: (code: string | null, multiCurrency = false) =>
      previewCurrencyChoice(ctx, walletsOf, BATCH, currency(code, multiCurrency) as never),
    /** The decisions as `decide` stores them, then the file read again where the route would queue it; the jobs run. */
    async choose(...made: DecisionInput[]) {
      const before = [...decisions];
      for (const input of made) {
        const one = decided(input);
        decisions = [...decisions.filter((d) => d.slot !== one.slot), one];
      }
      const queued = jobs.length;
      await rereadForKind(deps, tx, "member", BATCH, made, new Map(), new Set(), {
        ports,
        householdId: HOUSEHOLD,
        before,
      });
      const added = jobs.slice(queued);
      for (const job of added) await run(job);
      return added.length;
    },
    run,
  };
}

describe("ENG-05@engine: rows left out and reopened answers after a re-read", () => {
  // The first readings the tests below start from, each made once (`once`), outside the time of a single test.
  beforeAll(async () => void (await world(PLAIN)));
  beforeAll(async () => void (await world(PLAIN, { accountId: EUR })));

  const leaveOut = (w: Awaited<ReturnType<typeof world>>): DecisionInput => ({
    kind: "row",
    fileId: FILE,
    row: w.sealed().events.events[2]!.row,
    action: "exclude",
  });
  const excluded = (w: Awaited<ReturnType<typeof world>>) =>
    readiness([w.review()], w.decisions()).files[0]!.excluded;

  it("ENG-05@engine AC10: a row the person left out stays out when the currency of a new account changes", async () => {
    const w = await world(PLAIN);
    await w.choose(create, currency("EUR"));
    const row = leaveOut(w);
    await w.choose(row);
    expect(await w.choose(currency("UAH"))).toBe(1);
    expect(excluded(w)).toEqual([(row as { row: number }).row]);
  });

  it("ENG-05@engine FR10: a row the person left out stays out when an existing account is named instead", async () => {
    const w = await world(PLAIN, { accountId: EUR });
    await w.choose(existing(EUR));
    const row = leaveOut(w);
    await w.choose(row, { kind: "rows-reviewed", fileId: FILE });
    expect(w.refusals()).toEqual([]);
    expect(await w.choose(existing(UAH))).toBe(1);
    // The rows are looked at again; the row left out is not imported by that confirmation.
    await w.choose({ kind: "rows-reviewed", fileId: FILE });
    expect(w.refusals()).toEqual([]);
    expect(excluded(w)).toEqual([(row as { row: number }).row]);
  });

  it("ENG-05@engine FR10: answers reopened by a job whose second reading refuses the file are audited", async () => {
    const w = await world(PLAIN);
    const kept = {
      tables: { "2": { moneyOrDebt: "money", number: "dot", feeIncluded: true } },
    } as EngineAnswers;
    w.keep(kept);
    await w.choose(create, currency("UAH"));
    const job = w.jobs.at(-1)!;
    w.keep(kept);
    Object.assign(w.parse(), { state: "pending" });
    w.own.state = "processing";
    w.audit.length = 0;
    const engine = vi.mocked(w.ports.readEngine!);
    const read = engine.getMockImplementation()!;
    let turn = 0;
    engine.mockImplementation(async (...given) => {
      turn += 1;
      const answer = await read(...given);
      return turn === 2 ? ({ ...answer, refused: "no-transactions" } as typeof answer) : answer;
    });
    await w.run({ ...job, columns: [{ table: 2, column: 9 }] });
    expect(w.parse().state).toBe("failed");
    expect(w.stored()).toEqual(MONEY);
    expect(w.audit.flatMap((h) => h.changes)).toContainEqual(expect.objectContaining({ after: "reopened" }));
  });

  // The guards below hold on the head; each test fails when its guard is removed.
  const reads = (w: Awaited<ReturnType<typeof world>>) => {
    const [both, engine] = [vi.mocked(w.ports.readBoth!), vi.mocked(w.ports.readEngine!)];
    return both.mock.calls.length + engine.mock.calls.length;
  };

  it("ENG-08@engine FR16: the port gone off — a currency chosen for a file it read queues and reads nothing", async () => {
    const w = await world(PLAIN);
    await w.choose(create, currency("EUR"));
    w.own.on = false;
    const before = reads(w);
    const shown = await w.preview("UAH");
    expect(shown.reopened).toBeUndefined();
    expect(await w.choose(currency("UAH"))).toBe(0);
    expect(reads(w)).toBe(before);
  });

  it("ENG-05@engine FR10: a file chosen to be a new account is not bound to the account its number names", async () => {
    const w = await world(PLAIN);
    const real = w.ports.parse;
    Object.assign(w.ports, {
      candidates: async () => [{ accountId: EUR, institution: null, last4: "1234" }],
      parse: async (...given: Parameters<typeof real>) => {
        const read = await real(...given);
        return { ...read, checks: { ...read.checks, detected: { mask: "…1234" } } };
      },
    });
    await w.choose(create, currency("UAH"));
    expect(w.parse().state).toBe("parsed");
    expect(w.parse().accountId).toBeNull();
    expect(w.review().accountId).toBeNull();
    expect(w.inputs.at(-1)!.chosenCurrency).toBe("UAH");
  });

  it("ENG-05@engine FR10: a re-read for another currency counts in the parses of an hour", async () => {
    const w = await world(PLAIN);
    w.methods.parsesInLastHour = () => PARSE_FILES_PER_HOUR;
    await expect(w.choose(create, currency("UAH"))).rejects.toBeInstanceOf(ParseRateLimited);
    expect(w.jobs).toHaveLength(0);
  });

  it("ENG-05@engine AC10: the preview reads nothing past the gate of re-parses", async () => {
    const w = await world(PLAIN);
    await w.choose(create, currency("EUR"));
    const before = reads(w);
    w.methods.parsesInLastHour = () => PARSE_FILES_PER_HOUR;
    await expect(w.preview("UAH")).rejects.toBeInstanceOf(ParseRateLimited);
    expect(reads(w)).toBe(before);
  });

  it("ENG-05@engine AC10: a preview of a reading replaced meanwhile is refused", async () => {
    const w = await world(PLAIN);
    await w.choose(create, currency("EUR"));
    const both = vi.mocked(w.ports.readBoth!);
    const read = both.getMockImplementation()!;
    both.mockImplementation(async (...given) => {
      const answer = await read(...given);
      w.methods.upsertParse!({ ...w.parse(), parseId: id(99) } as never);
      return answer;
    });
    await expect(w.preview("UAH")).rejects.toBeInstanceOf(BatchStateErrorFor);
  });
});

describe("IMP-05 FR 4: «Так, це правильний рахунок» is about one account", () => {
  beforeAll(async () => void (await world(proven("EUR"), { accountId: CHF })));

  it("IMP-05 FR4: asks again when the file moves to another account it does not match either", async () => {
    const w = await world(proven("EUR"), { accountId: CHF });
    expect(w.refusals().map((r) => r.code)).toContain("confirm-account");
    await w.choose({ kind: "account", fileId: FILE } as DecisionInput);
    expect(w.refusals().map((r) => r.code)).not.toContain("confirm-account");
    await w.choose(existing(UAH));
    expect(w.review().checks.account.status).toBe("mismatch");
    expect(w.refusals().map((r) => r.code)).toContain("confirm-account");
  });
});

describe("IMP-17@engine FR 2: «оновити залишок» is about one account's balance", () => {
  const mismatch = (accountId: string | null) =>
    ({
      batchFileId: FILE,
      accountId,
      accountCurrency: "EUR",
      checks: {
        bounds: { closing: "799.99", currency: "EUR" },
        flags: [{ code: "checksum-mismatch", severity: "blocking", difference: "-0.01" }],
        signs: { rows: [], unconfirmed: [], card: null },
        account: { status: "match" },
        engine: { open: [], systemAnswered: 0, review: null },
      },
    }) as unknown as FileReview;
  const update = decided({ kind: "balance", fileId: FILE, choice: "update" });

  it.each([
    ["the same account keeps it", EUR, ["balance"], []],
    ["another account of the same currency is asked again", EUR2, [], ["balance"]],
  ])("IMP-17@engine FR2: %s", (_name, accountId, kept, asked) => {
    const [before, after] = [mismatch(EUR), mismatch(accountId)];
    const { carried, lost } = carryReread(before, after, [before], [update], [], new Set());
    expect(carried.map((d) => d.decision.kind)).toEqual(kept);
    expect(lost.map((d) => d.decision.kind)).toEqual(asked);
  });
});
