// ENG-05@engine FR 10, AC 10, AC 11: the account's currency chosen by the person is read again by the new engine, and a
// contradiction with the file is shown. Every file and account here is invented.
import { describe, expect, it, vi } from "vitest";

import { isolatedStatementParser, type EngineAnswers, type EngineInput } from "../../file-parsers/index.ts";
import { eventsInAccountCurrency } from "./account-currency.ts";
import type { BatchFile, BatchHandOff } from "./batches.ts";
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
import { createReparseGate, previewCurrencyChoice, type ReparseContext } from "./reparse.ts";
import { OWN_ACCOUNT } from "./account-ids.ts";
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
/** Every row says EUR for the account. */
const EUR_ROWS = proven("EUR");
const ALL = CENTS.length;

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

const contradicted = (w: Awaited<ReturnType<typeof world>>) =>
  w.open().filter((o) => o.field === "account-currency");

describe("ENG-05@engine FR 10: the person's currency of the account is read by the engine", () => {
  it("ENG-05@engine FR10: the decision of a new account reaches the engine; «у кількох валютах» gives none", async () => {
    const w = await world(PLAIN);
    expect(w.inputs.at(-1)!.chosenCurrency).toBeNull();
    expect(await w.choose(create, currency("UAH"))).toBe(1);
    expect(w.inputs.at(-1)!.chosenCurrency).toBe("UAH");
    expect(w.review().accountId).toBeNull();
    expect(w.decisions().map((d) => d.slot)).toContain(`account-currency:${FILE}:own`);
    expect(await w.choose(currency(null, true))).toBe(1);
    expect(w.inputs.at(-1)!.chosenCurrency).toBeNull();
  });

  it("ENG-05@engine FR10: the same value queues nothing", async () => {
    const w = await world(PLAIN);
    await w.choose(create, currency("UAH"));
    expect(await w.choose(currency("UAH"))).toBe(0);
    expect(await w.choose(create)).toBe(0);
    const x = await world(PLAIN, { accountId: EUR });
    expect(await x.choose(existing(EUR))).toBe(0);
  });

  it("ENG-05@engine FR10: an existing account of another currency, none, or added currencies are read again", async () => {
    const w = await world(PLAIN, { accountId: EUR });
    expect(w.inputs.at(-1)!.chosenCurrency).toBe("EUR");
    expect(await w.choose(existing(UAH))).toBe(1);
    expect(w.review().accountId).toBe(UAH);
    expect(w.inputs.at(-1)!.chosenCurrency).toBe("UAH");
    expect(await w.choose(existing(UAH, ["USD"]))).toBe(1);
    expect(w.inputs.at(-1)!.chosenCurrency).toBeNull();
    expect(await w.choose(create)).toBe(1);
    expect(w.review().accountId).toBeNull();
    expect(w.parse().accountId).toBeNull();
  });

  it("ENG-05@engine AC10: read in euro, «гривня» chosen — changed rows shown, the file read again, answers reopened", async () => {
    const w = await world(PLAIN);
    await w.choose(create, currency("EUR"));
    const kept = {
      tables: {
        "2": {
          moneyOrDebt: "money",
          currency: { kind: "one", code: "EUR" },
          debited: [{ record: 3, value: "10.00" }],
        },
      },
    } as EngineAnswers;
    w.keep(kept);
    const parseId = w.parse().parseId;
    const shown = await w.preview("UAH");
    expect(shown).toMatchObject({ rowsChanged: ALL, rowsToAsk: 0 });
    expect(shown.examples[0]).toMatchObject({
      before: { amount: "-10", currency: "EUR" },
      after: { amount: "-10", currency: "UAH" },
    });
    expect(shown.reopened).toEqual([
      { table: 2, field: "currency" },
      { table: 2, field: "debited" },
    ]);
    // Nothing is stored by the preview.
    expect(w.parse().parseId).toBe(parseId);
    expect(w.stored()).toEqual(kept);
    expect(w.jobs).toHaveLength(1);
    w.audit.length = 0;
    expect(await w.choose(currency("UAH"))).toBe(1);
    expect(w.stored()).toEqual(MONEY);
    expect(w.audit.flatMap((h) => h.changes)).toContainEqual({
      field: "files.answers.t2.currency",
      before: "one:EUR",
      after: "reopened",
    });
    expect(JSON.stringify(w.audit)).not.toContain("10.00");
  });

  it("ENG-05@engine AC10: a table read with another amount column reopens the answers that depend on it", async () => {
    const w = await world(PLAIN);
    w.keep({ tables: { "2": { moneyOrDebt: "money", number: "dot", feeIncluded: true } } } as EngineAnswers);
    await w.choose(create, currency("UAH"));
    const job = w.jobs.at(-1)!;
    expect(job.columns).toEqual([{ table: 2, column: 2 }]);
    w.keep({ tables: { "2": { moneyOrDebt: "money", number: "dot", feeIncluded: true } } } as EngineAnswers);
    // As if the earlier reading had taken another column.
    Object.assign(w.parse(), { state: "pending" });
    w.own.state = "processing";
    await w.run({ ...job, columns: [{ table: 2, column: 9 }] });
    expect(w.stored()).toEqual(MONEY);
  });
});

describe("ENG-05@engine FR 10: a choice against the file's proof", () => {
  it.each([
    ["the account's", { accountId: CHF }],
    ["a new account's", {}],
  ])(
    "ENG-05@engine AC11: %s CHF against rows in EUR — both facts, an example row, «Застосувати» held",
    async (_name, setup: { readonly accountId?: string }) => {
      const w = await world(EUR_ROWS, setup);
      if (!setup.accountId) await w.choose(create, currency("CHF"));
      expect(contradicted(w)).toEqual([
        expect.objectContaining({
          field: "account-currency",
          blocks: true,
          variants: [],
          example: expect.any(Number),
          contradiction: { chosen: "CHF", file: ["EUR"] },
        }),
      ]);
      const view = await engineReadingOf(w.ctx, BATCH, FILE);
      expect(view!.reading!.open).toEqual(w.open());
      expect(w.review().checks.engine!.open).toContainEqual({ field: "account-currency", table: 2 });
      expect(w.refusals()).toContainEqual(expect.objectContaining({ code: "engine-fields" }));
    },
  );

  it.each([
    ["an account in EUR", [existing(EUR)]],
    ["another account in EUR", [existing(EUR2)]],
  ])("ENG-05@engine AC11: %s settles it", async (_name, made) => {
    const w = await world(EUR_ROWS, { accountId: CHF });
    expect(await w.choose(...made)).toBe(1);
    expect(contradicted(w)).toEqual([]);
  });

  it("ENG-05@engine AC11: «рахунок має кілька валют» settles it", async () => {
    const w = await world(EUR_ROWS);
    await w.choose(create, currency("CHF"));
    expect(await w.choose(currency(null, true))).toBe(1);
    expect(contradicted(w)).toEqual([]);
    expect(w.review().checks.engine!.open.map((o) => o.field)).not.toContain("account-currency");
  });

  it("ENG-05@engine AC11: the preview never relabels a proven EUR into CHF, the row is a question", async () => {
    const w = await world(EUR_ROWS);
    await w.choose(create);
    const shown = await w.preview("CHF");
    expect(shown).toMatchObject({ rowsChanged: ALL, rowsToAsk: ALL });
    expect(shown.examples[0]).toMatchObject({ before: { currency: "EUR" }, after: null });
  });

  it("ENG-05@engine AC11: the old reading's header does not relabel what the engine proved", async () => {
    const w = await world(EUR_ROWS);
    await w.choose(create);
    const { events, analysis } = w.sealed();
    const header = {
      ...analysis,
      columns: [{ role: { chosen: { value: "amount" } }, header: "Amount (CHF)" }],
    } as never;
    const rows = eventsInAccountCurrency(events.events, w.review(), [decided(currency("CHF"))], header);
    expect(rows.map((e) => [e.currency, e.legs[0]?.currency])).toEqual(Array(ALL).fill([null, null]));
    // Without the engine's mark the header is taken, as before.
    const old = { ...w.review(), checks: { ...w.review().checks, engine: undefined } } as never;
    const relabelled = eventsInAccountCurrency(events.events, old, [decided(currency("CHF"))], header);
    expect(relabelled.map((e) => e.legs[0]?.currency)).toEqual(Array(ALL).fill("CHF"));
  });
});

describe("ENG-05@engine FR 10: the flag off", () => {
  it("ENG-05@engine FR10: nothing is queued, the engine is not read, the preview reads the stored rows", async () => {
    const w = await world(PLAIN, { on: false });
    expect(await w.choose(create, currency("UAH"))).toBe(0);
    const shown = await w.preview("USD");
    expect(shown).not.toHaveProperty("reopened");
    expect(w.ports.readEngine).not.toHaveBeenCalled();
    expect(w.ports.readBoth).not.toHaveBeenCalled();
  });

  it("ENG-05@engine FR10: a preview of another batch or of a currency the account does not hold is refused", async () => {
    const w = await world(PLAIN, { accountId: EUR });
    await expect(w.preview("UAH")).rejects.toMatchObject({ name: "DecisionRefused" });
    await expect(
      previewCurrencyChoice(w.ctx, async () => undefined, id(99), currency("UAH") as never),
    ).rejects.toMatchObject({ name: "BatchNotFoundError" });
  });
});
