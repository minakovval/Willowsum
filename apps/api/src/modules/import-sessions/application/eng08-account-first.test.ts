// ENG-08@engine FR 4: a new account tells the engine «money», and «Рахунки» is told of the file's accounts before its
// sums are known. Every file, card and account here is invented.
import { describe, expect, it, vi } from "vitest";

import { isolatedStatementParser, type EngineAnswers, type EngineInput } from "../../file-parsers/index.ts";
import { OWN_ACCOUNT } from "./account-ids.ts";
import type { BatchFile, BatchHandOff } from "./batches.ts";
import { holdsOf } from "./engine-read.ts";
import { engineReadingOf } from "./engine-reading.ts";
import {
  rereadForKind,
  runParse,
  type FileParse,
  type ParseBatchesTx,
  type ParseJob,
  type ParsePorts,
  type SealedParse,
} from "./parse.ts";
import { applyAnswers, createReparseGate, type ReparseContext } from "./reparse.ts";
import { slotOf, type Decided, type DecisionInput, type FileReview } from "./review.ts";

const HOUSEHOLD = "00000000-0000-4000-8000-000000000001";
const BATCH = "00000000-0000-4000-8000-000000000002";
const FILE = "00000000-0000-4000-8000-000000000003";
const OTHER = "00000000-0000-4000-8000-000000000004";
const EUR = "00000000-0000-4000-8000-000000000011";
const DEBT = "00000000-0000-4000-8000-000000000012";
const ACCOUNTS: Record<string, { currencies: string[]; kind: string }> = {
  [EUR]: { currencies: ["EUR"], kind: "current" },
  [DEBT]: { currencies: ["EUR"], kind: "credit-card" },
};
const AT = new Date("2026-07-01T10:00:00Z");
const encode = (text: string) => new TextEncoder().encode(text);
const parser = isolatedStatementParser();
const readings = new Map<string, Promise<unknown>>();
const once = async <T>(given: readonly unknown[], read: () => Promise<T>): Promise<T> => {
  const key = JSON.stringify(given);
  if (!readings.has(key)) readings.set(key, read());
  return structuredClone(await readings.get(key)) as T;
};

const CENTS = [-1000, -500, 10000, -2000, -700, 1500, -300, -800];
/** A signed amount the balance chain proves, so only the account's kind is left to say. */
const proven = (...above: string[]) => {
  let balance = 100000;
  const lines = CENTS.map((cents, at) => {
    balance += cents;
    return `${13 + at}.04.2026;Shop ${at};${(cents / 100).toFixed(2)};${(balance / 100).toFixed(2)}`;
  });
  return encode([...above, "Date;Description;Amount;Balance", ...lines].join("\n"));
};
const PLAIN = proven("Opening balance;;;1000.00");
const LIMIT = proven("Credit limit;;;5000.00", "Opening balance;;;1000.00");
/** One balance over the rows of two cards: the split is asked, and what the balance counts. */
const TWO_CARDS = (() => {
  let balance = 100000;
  const lines = CENTS.map((cents, at) => {
    balance += cents;
    const card = at % 2 ? "5168 **** **** 0042" : "4149 **** **** 0043";
    return `${13 + at}.04.2026;Shop ${at};${card};${(cents / 100).toFixed(2)};${(balance / 100).toFixed(2)}`;
  });
  return encode(["Date;Description;Card;Amount;Balance", ...lines].join("\n"));
})();
const CARD = "4111111111111111";
/** Nothing proves which figure is the sum, and the card column names two accounts. */
const UNSUMMED = encode(
  [
    "Date;Description;Card;Amount;Fee total",
    ...[0, 1, 2, 3].map(
      (at) =>
        `${13 + at}.05.2026;Pay ${CARD};${at % 2 ? "5168 **** **** 0042" : "4149 **** **** 0043"};-${at + 1}0.00;1.00`,
    ),
  ].join("\n"),
);
/** One account, two orders of the date: the engine makes no block before the answer. */
const AMBIGUOUS = encode("Date;Description;Amount\n03.04.2026;A;-10.00\n05.04.2026;B;-5.00");

const own = (action: "create" | "skip" | "existing" | "merge", more: object = {}): DecisionInput =>
  ({ kind: "file-account", fileId: FILE, account: OWN_ACCOUNT, action, ...more }) as DecisionInput;
const create = own("create");
const decided = (input: DecisionInput): Decided => ({
  slot: slotOf(input),
  fileId: input.fileId,
  decision: input as Decided["decision"],
  decidedBy: "member",
  decidedAt: AT,
});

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
  let answers: Uint8Array | null = null;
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
    account: async (_household, account) => ACCOUNTS[account] ?? null,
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
  return {
    jobs,
    inputs,
    sealed,
    parse: () => parse,
    stored: () => (answers ? (JSON.parse(new TextDecoder().decode(answers)) as EngineAnswers) : null),
    keep: (kept: EngineAnswers) => void (answers = encode(JSON.stringify(kept))),
    open: () => sealed().engine!.open,
    amounts: () => sealed().events.events.map((e) => e.legs[0]?.amount),
    view: () => engineReadingOf(ctx, BATCH, FILE),
    decisions: () => decisions.map((d) => d.slot),
    accounts: () => reviews[0]!.checks.accounts?.accounts.map((a) => a.key),
    /** The fields that hold «Застосувати». */
    holding: () => reviews[0]!.checks.engine!.open.map((o) => o.field),
    answer: (set: EngineAnswers) =>
      applyAnswers(ctx, "member", BATCH, FILE, { parseId: parse.parseId, set }).then((h) => h.result),
    /** The sealed reading as an earlier version wrote it. */
    age() {
      const old = sealed() as unknown as {
        engine: { splitChoices?: unknown; blocks: Record<string, unknown>[] };
      };
      delete old.engine.splitChoices;
      for (const block of old.engine.blocks) {
        delete block["rows"];
        delete block["example"];
      }
      parse = { ...parse, rowsSealed: encode(JSON.stringify(old)) };
    },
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
  };
}

const asksKind = (w: Awaited<ReturnType<typeof world>>) =>
  w
    .open()
    .some((o) => o.variants.some((v) => Object.values(v.answers.tables ?? {}).some((t) => t.moneyOrDebt)));
const answered = (table: string, moneyOrDebt: "money" | "debt"): EngineAnswers => ({
  tables: { [table]: { moneyOrDebt } },
});

describe("ENG-08@engine FR 4: the account chosen or created on «Рахунки» is what the file is read for", () => {
  it("«Створити рахунок» says money: the kind is not asked, the sums are read, one re-read", async () => {
    const w = await world(PLAIN);
    expect(asksKind(w)).toBe(true);
    expect(await w.choose(create)).toBe(1);
    expect(w.inputs.at(-1)).toMatchObject({ account: null, newAccountHolds: "money" });
    expect(asksKind(w)).toBe(false);
    expect(w.amounts()).toEqual(["-10", "-5", "100", "-20", "-7", "15", "-3", "-8"]);
    expect(await w.choose(create)).toBe(0);
  });

  it("a credit limit in the file still asks", async () => {
    const w = await world(LIMIT);
    await w.choose(create);
    expect(asksKind(w)).toBe(true);
  });

  it("a default «Створити рахунок» and a skipped file say nothing", async () => {
    const w = await world(PLAIN);
    expect(await w.choose(own("create", { byDefault: true }))).toBe(0);
    expect(await w.choose(own("skip"))).toBe(0);
    expect(asksKind(w)).toBe(true);
  });

  it.each([
    ["money", null, false, [create], "money"],
    ["a default", null, false, [own("create", { byDefault: true })], null],
    ["skipped", null, false, [own("skip")], null],
    ["not decided", null, false, [], null],
    [
      "put into a new account",
      null,
      false,
      [own("merge", { intoFile: OTHER }), { ...create, fileId: OTHER } as DecisionInput],
      "money",
    ],
    ["a bound card", DEBT, true, [create], "debt"],
    ["a bound account", EUR, false, [], "money"],
  ] as const)("what a file holds: %s", (_, account, debt, inputs, holds) => {
    expect(holdsOf(FILE, account, debt, (inputs as readonly DecisionInput[]).map(decided))).toBe(holds);
  });

  it("«гроші» answered before stays through «Створити рахунок» and an existing money account", async () => {
    const w = await world(PLAIN);
    w.keep(answered("2", "money"));
    await w.choose(create);
    expect(w.stored()).toEqual(answered("2", "money"));
    await w.choose(own("existing", { accountId: EUR }));
    expect(w.stored()).toEqual(answered("2", "money"));
  });

  it("«борг» answered before is asked again for a new account", async () => {
    const w = await world(PLAIN);
    w.keep(answered("2", "debt"));
    await w.choose(create);
    expect(w.stored()?.tables?.["2"]?.moneyOrDebt).toBeUndefined();
  });
});

describe(
  "ENG-08@engine FR 4: «Створити рахунок» of a file that is several accounts now",
  { timeout: 30_000 },
  () => {
    /** As `decide` stores it: with the name and the currency the account is made under. */
    const named = own("create", { name: "Card", currency: "EUR" });

    it("a file then split into several accounts asks «гроші чи борг» again", async () => {
      const w = await world(TWO_CARDS);
      expect(asksKind(w)).toBe(true);
      await w.choose(named);
      expect(asksKind(w)).toBe(false);
      await w.answer({ accounts: { split: "several" } });
      expect(w.accounts()).toEqual(["a0", "a1"]);
      expect(w.decisions()).toEqual([]);
      expect(w.inputs.at(-1)).not.toHaveProperty("newAccountHolds");
      expect(asksKind(w)).toBe(true);
      expect(w.holding()).toContain("money-or-debt");
    });

    it("an answer given on its word is asked again; the split stays", async () => {
      const w = await world(TWO_CARDS);
      await w.choose(named);
      w.keep(answered("1", "money"));
      const { reopened } = await w.answer({ accounts: { split: "several" } });
      expect(reopened).toContainEqual({ table: 1, field: "moneyOrDebt" });
      expect(w.stored()).toEqual({ accounts: { split: "several" } });
      expect(asksKind(w)).toBe(true);
    });

    it("a file that stays one account keeps the choice and what it says", async () => {
      const w = await world(TWO_CARDS);
      await w.choose(named);
      await w.answer({ accounts: { split: "one" } });
      expect(w.decisions()).toEqual([slotOf(named)]);
      expect(w.inputs.at(-1)).toMatchObject({ newAccountHolds: "money" });
      expect(asksKind(w)).toBe(false);
    });
  },
);

describe("ENG-08@engine FR 4: a change of mind about «Створити рахунок»", () => {
  it.each([
    ["skipped", own("skip")],
    ["only a default", own("create", { byDefault: true })],
  ])("%s: the file is read without the word, and what stood on it is asked again", async (_, next) => {
    const w = await world(PLAIN);
    await w.choose(create);
    w.keep(answered("2", "money"));
    expect(await w.choose(next)).toBe(1);
    expect(w.inputs.at(-1)).not.toHaveProperty("newAccountHolds");
    expect(w.stored()?.tables?.["2"]?.moneyOrDebt).toBeUndefined();
    expect(asksKind(w)).toBe(true);
  });
});

describe("ENG-08@engine AC12: «Рахунки» before any sum is known", () => {
  it("each block has its count and a masked example, and what may be answered stays listed", async () => {
    const w = await world(UNSUMMED);
    const before = (await w.view())!.reading;
    expect(before.accounts).toEqual({ splitChoices: ["one", "several"] });
    expect(before.blocks).toMatchObject([{ rows: 4, example: 1 }]);
    expect(before.lines.find((line) => line.record === 1)).toMatchObject({ text: "Pay …1111" });
    w.keep({ accounts: { split: "several" } });
    await w.choose(create);
    const after = (await w.view())!.reading;
    expect(after.accounts).toEqual({ splitChoices: ["one", "several"] });
    expect(after.blocks.map((b) => b.rows)).toEqual([2, 2]);
    for (const block of after.blocks) expect(after.lines.map((l) => l.record)).toContain(block.example);
  });

  it("a file the engine makes no block of yet shows one account with its rows", async () => {
    const w = await world(AMBIGUOUS);
    const { reading } = (await w.view())!;
    expect(reading.accounts).toBeUndefined();
    expect(reading.blocks).toMatchObject([{ id: 0, rows: 2, example: 1 }]);
    expect(reading.lines.map((l) => l.record)).toContain(1);
  });

  it("a reading sealed before these facts were kept is still shown", async () => {
    const w = await world(UNSUMMED);
    w.age();
    const { reading } = (await w.view())!;
    expect(reading.accounts).toBeUndefined();
    expect(reading.blocks).toHaveLength(1);
    expect(reading.blocks[0]).not.toHaveProperty("rows");
    expect(reading.blocks[0]).not.toHaveProperty("example");
  });
});
