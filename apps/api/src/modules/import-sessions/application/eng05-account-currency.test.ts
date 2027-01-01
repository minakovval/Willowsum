// ENG-05@engine FR 10, AC 10, AC 11: the account's currency chosen by the person is read again by the new engine, and a
// contradiction with the file is shown. Every file and account here is invented.
import { describe, expect, it, vi } from "vitest";

import { isolatedStatementParser, type EngineAnswers, type EngineInput } from "../../file-parsers/index.ts";
import { reparseGuarded } from "../adapters/http/reparse-routes.ts";
import { eventsInAccountCurrency } from "./account-currency.ts";
import { currencyFieldsOf, currencyReadings } from "./account-currency-service.ts";
import { accountRows } from "./account-rows.ts";
import type { BatchFile, BatchHandOff } from "./batches.ts";
import { AnswersRefused, reopenedByAccount } from "./engine-answers.ts";
import { engineReadingOf } from "./engine-reading.ts";
import {
  requestParse,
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
import { carryReread, countedByKind } from "./reread-decisions.ts";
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
    decisions: (_batch: string, only?: { slots: string[] }) =>
      only ? decisions.filter((d) => only.slots.includes(d.slot)) : decisions,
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
    tx,
    walletsOf,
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
      balance: { closing: "1062.00" },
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
      { table: null, field: "balance" },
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
    expect(w.audit.flatMap((h) => h.changes)).toContainEqual(
      expect.objectContaining({ field: "files.answers.file.balance", after: "reopened" }),
    );
    expect(JSON.stringify(w.audit)).not.toMatch(/10\.00|1062/);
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
          // Records count from 0: the first operation, «Shop 0» in EUR, under the opening balance and the header.
          example: 2,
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

describe("ENG-05@engine FR 10: the person's decisions about rows after a re-read", () => {
  type World = Awaited<ReturnType<typeof world>>;
  const rowAt = (w: World, at: number) => w.sealed().events.events[at]!.row;
  const typed = (row: number): DecisionInput => ({
    kind: "row-fields",
    fileId: FILE,
    row,
    fields: { amount: "-55.55" },
  });
  const leftOut = (row: number): DecisionInput => ({ kind: "row", fileId: FILE, row, action: "exclude" });
  const lostAudit = (w: World) =>
    w.audit.flatMap((h) => h.changes).filter((c) => c.field === "files.decisions.lost");

  it("ENG-05@engine AC10: typed fields and a group's choice survive another currency", async () => {
    const w = await world(PLAIN);
    await w.choose(create, currency("EUR"));
    await w.choose(typed(rowAt(w, 1)), { kind: "group", fileId: null, group: "review", action: "exclude" });
    const before = w.decisions();
    expect((await w.preview("UAH")).decisionsLost).toEqual([]);
    expect(await w.choose(currency("UAH"))).toBe(1);
    for (const kept of before.filter((d) => d.decision.kind !== "account-currency"))
      expect(w.decisions()).toContainEqual(kept);
    expect(w.decisions()).toHaveLength(before.length);
    expect(lostAudit(w)).toEqual([]);
  });

  it("ENG-05@engine FR10: a decision whose row is gone, or of «імпортувати все одно», is told and audited", async () => {
    const w = await world(PLAIN);
    await w.choose(create, currency("EUR"));
    await w.choose(typed(999), leftOut(rowAt(w, 0)), {
      kind: "row",
      fileId: FILE,
      row: rowAt(w, 1),
      action: "import-anyway",
    });
    const lost = [
      { kind: "row-fields", count: 1, accounts: [] },
      { kind: "row", count: 1, accounts: [] },
    ];
    expect((await w.preview("UAH")).decisionsLost).toEqual(lost);
    await w.choose(currency("UAH"));
    expect(
      w
        .decisions()
        .map((d) => d.decision.kind)
        .sort(),
    ).toEqual(["account-currency", "file-account", "row"]);
    expect(lostAudit(w)).toEqual([expect.objectContaining({ after: "row-fields:1,row:1" })]);
  });

  it("ENG-05@engine FR10: after a reading by the old engine the decisions go as before", async () => {
    const w = await world(PLAIN, { on: false });
    await w.choose(create, currency("EUR"), leftOut(2));
    w.own.on = true;
    Object.assign(w.parse(), { state: "pending" });
    w.own.state = "processing";
    await w.run({ batchId: BATCH, batchFileId: FILE, parseId: w.parse().parseId });
    expect(w.review().checks.engine).toBeDefined();
    expect(w.decisions().map((d) => d.decision.kind)).not.toContain("row");
    // AGENTS.md «Audit»: what goes is still told.
    expect(lostAudit(w)).toEqual([expect.objectContaining({ after: "row:1" })]);
  });

  it("ENG-05@engine FR10: a reading by the old engine after the new one audits what it removes", async () => {
    const w = await world(PLAIN);
    await w.choose(create, currency("EUR"));
    await w.choose(leftOut(rowAt(w, 0)));
    w.own.on = false;
    Object.assign(w.parse(), { state: "pending" });
    w.own.state = "processing";
    await w.run({ batchId: BATCH, batchFileId: FILE, parseId: w.parse().parseId });
    expect(w.review().checks.engine).toBeUndefined();
    expect(lostAudit(w)).toEqual([expect.objectContaining({ after: "row:1" })]);
  });

  const decidedOnRows = async (w: World) => {
    await w.choose(create, currency("EUR"));
    await w.choose(typed(rowAt(w, 1)), leftOut(rowAt(w, 0)));
    w.audit.length = 0;
  };
  const ALL_KINDS = "file-account:1,account-currency:1,row-fields:1,row:1";
  /** The one audit entry of the loss: kinds and counts, nothing read from the file or typed by the person. */
  const toldAsLost = (w: World, kinds = ALL_KINDS) => {
    expect(lostAudit(w)).toEqual([{ field: "files.decisions.lost", before: null, after: kinds }]);
    const entry = w.audit.find((h) => h.changes.some((c) => c.field === "files.decisions.lost"));
    expect(JSON.stringify(entry)).not.toMatch(/Shop|Opening|55\.55|10\.00|2026;/);
  };

  it("ENG-05@engine FR10: a file read again and refused audits the decisions that go with its reading", async () => {
    const w = await world(PLAIN);
    await decidedOnRows(w);
    Object.assign(w.ports, { original: async () => null });
    Object.assign(w.parse(), { state: "pending" });
    w.own.state = "processing";
    await w.run({ batchId: BATCH, batchFileId: FILE, parseId: w.parse().parseId });
    expect(w.parse()).toMatchObject({ state: "failed", refusalCode: "FILE_MISSING" });
    expect(w.decisions()).toEqual([]);
    toldAsLost(w);
  });

  it("ENG-05@engine FR10: «Розібрати» for all files again audits the decisions dropped with the review", async () => {
    const w = await world(PLAIN);
    await decidedOnRows(w);
    const dropReview = vi.fn();
    w.methods.dropReview = dropReview;
    w.own.state = "needs-review";
    await requestParse(w.ctx.deps as never, w.tx, "member", BATCH, []);
    expect(dropReview).toHaveBeenCalledWith(BATCH);
    toldAsLost(w);
  });

  it("ENG-05@engine FR10: «Розібрати» for a named file audits the row decisions it drops", async () => {
    const w = await world(PLAIN);
    await decidedOnRows(w);
    w.methods.dropFileReview = vi.fn();
    w.own.state = "needs-review";
    await requestParse(w.ctx.deps as never, w.tx, "member", BATCH, [{ fileId: FILE }]);
    expect(w.decisions().map((d) => d.decision.kind)).toEqual(["file-account", "account-currency"]);
    toldAsLost(w, "row-fields:1,row:1");
  });

  it("ENG-05@engine FR10: what the new checks no longer take is lost; the rest is kept as it was", async () => {
    const w = await world(PLAIN);
    await w.choose(create, currency("EUR"));
    const review = w.review();
    const row = rowAt(w, 0);
    const made = (
      [
        { kind: "balance", fileId: FILE, choice: "keep" },
        { kind: "reading", fileId: FILE, row, value: "1.234", applyToFile: false },
        { kind: "date-order", fileId: FILE, order: "dmy" },
        { kind: "rows-reviewed", fileId: FILE },
        { kind: "row-fields", fileId: FILE, row, fields: null },
        { kind: "file-categories", fileId: FILE, mode: "none" },
        // The first column of the file is a choice too, not a taken-back one.
        { kind: "fill-amount", fileId: FILE, column: 0, currency: "UAH", header: "Fee" },
      ] as DecisionInput[]
    ).map(decided);
    const other = {
      ...review,
      checks: { ...review.checks, bounds: { ...review.checks.bounds, closing: "1.00" } },
    };
    const { carried, lost } = carryReread(review, other, [review], made, w.sealed().events.events, new Set());
    expect(carried.map((d) => d.decision.kind)).toEqual(["file-categories"]);
    expect(countedByKind(lost)).toBe("fill-amount:1,balance:1,reading:1,date-order:1");
  });

  it("ENG-05@engine AC10: the preview with the port off counts no amount a chosen column filled", async () => {
    const w = await world(PLAIN, { on: false });
    const sealed = w.sealed();
    const [first, ...rest] = sealed.events.events;
    const filler = { column: 4, header: "Fee", amount: "-5.00" };
    const events = [{ ...first!, legs: [], fillers: [filler] }, ...rest];
    Object.assign(w.parse(), {
      rowsSealed: encode(JSON.stringify({ ...sealed, events: { ...sealed.events, events } })),
    });
    await w.choose(create, { kind: "fill-amount", fileId: FILE, column: 4, currency: "UAH", header: "Fee" });
    // An amount typed with no currency over the filled row: a question until the file's currency is the chosen one, so
    // the row as filled differs under the choice, while the stored one still has no amount.
    await w.choose({ kind: "row-fields", fileId: FILE, row: first!.row, fields: { amount: "-6.00" } });
    expect((await w.preview("UAH")).rowsChanged).toBe(ALL - 1);
  });
});

describe("ENG-08@engine FR 7: the balance typed for the file", () => {
  const kept = { balance: { closing: "1062.00" } } as EngineAnswers;
  const told = (code: string | null, holds: "debt" | "money" | null) => ({ currency: code, holds });
  const balance = [{ table: null, field: "balance" }];

  it.each([
    ["another currency", told("EUR", "money"), told("UAH", "money"), balance],
    ["an account of another kind", told("EUR", "money"), told("EUR", "debt"), balance],
    ["the same currency and kind", told("EUR", "money"), told("EUR", "money"), []],
  ])("ENG-08@engine FR7: %s", (_name, was, now, dropped) => {
    expect(reopenedByAccount(kept, was, now).dropped).toEqual(dropped);
  });

  it("ENG-05@engine AC10: an answer about an account the reading does not have is a 422, not a 500", async () => {
    const refused = new AnswersRefused([{ path: "set.accounts.owners", issue: "UNKNOWN_ACCOUNT" }]);
    await expect(reparseGuarded(() => Promise.reject(refused))).rejects.toMatchObject({
      code: "IMPORT_PARSE_INVALID",
    });
  });
});

/** No balance proves a sum to be the account's; only the names of the columns say a currency. */
const headed = (account: string, purchase: string) =>
  encode(
    [
      `Date;Description;MCC;${account};${purchase};Operation currency`,
      ...CENTS.map((cents, at) => {
        const amount = (cents / 100).toFixed(2);
        const code = at % 3 === 2 ? "EUR" : "UAH";
        const bought = code === "EUR" ? `${at + 2}.00` : amount;
        return `${13 + at}.04.2026;Shop ${at};5411;${amount};${bought};${code}`;
      }),
    ].join("\n"),
  );

describe("ENG-05@engine FR 2, FR 3: a code in a sum column's name reaches «Рахунки» as an order of choices", () => {
  const fieldsOf = async (bytes: Uint8Array) => {
    const w = await world(bytes);
    const rows = accountRows(await w.tx.reviews(BATCH), await w.tx.decisions(BATCH));
    const readings = await currencyReadings(w.tx, async (_purpose, sealed) => sealed, BATCH, rows, []);
    return { row: rows[0]!, fields: currencyFieldsOf(rows[0]!, readings, new Map()) };
  };

  it("ENG-05@engine FR 3: hryvnia is offered first; no currency is read or selected", async () => {
    const { row, fields } = await fieldsOf(headed('"Card currency amount, (UAH)"', "Operation amount"));
    expect(row.currency).toBeNull();
    expect(fields).toMatchObject({
      currencyBasis: "unknown",
      multiCurrency: false,
      currencyHints: ["UAH"],
    });
    expect(fields.currency ?? null).toBeNull();
  });

  it("ENG-05@engine FR 3: the one hint comes with the column's name, and the purchases are counted by currency", async () => {
    const { fields } = await fieldsOf(headed('"Card currency amount, (UAH)"', "Operation amount"));
    expect(fields.currencyHintColumn).toBe("Card currency amount, (UAH)");
    expect(fields.purchaseCurrencies).toEqual([
      { currency: "UAH", count: 6 },
      { currency: "EUR", count: 2 },
    ]);
  });

  it("ENG-05@engine FR 2: names of two currencies give both, the purchase's last", async () => {
    const { fields } = await fieldsOf(headed("Card currency amount (UAH)", "Transaction amount (EUR)"));
    expect(fields.currencyHints).toEqual(["UAH", "EUR"]);
    expect(fields).not.toHaveProperty("currencyHintColumn");
  });

  it("ENG-05@engine FR 3: a sign in the name of the sum column is offered first and read into no row", async () => {
    const { row, fields } = await fieldsOf(headed('"Card currency amount, ₴"', "Operation amount"));
    expect(row.currency).toBeNull();
    expect(fields).toMatchObject({ currencyBasis: "unknown", currencyHints: ["UAH"] });
  });

  it("ENG-05@engine FR 3: a sign names no column to propose by, and a code that another column's sign contradicts neither", async () => {
    const sign = await fieldsOf(headed('"Card currency amount, ₴"', "Operation amount"));
    expect(sign.fields.currencyHintsShown).toEqual(["UAH"]);
    expect(sign.fields).not.toHaveProperty("currencyHintColumn");
    const both = await fieldsOf(headed('"Card currency amount, €"', '"Operation amount, (UAH)"'));
    expect(both.fields.currencyHints).toEqual(["UAH"]);
    expect(both.fields).not.toHaveProperty("currencyHintColumn");
  });

  it("ENG-05@engine FR 3: a code in a column's name is no sign", async () => {
    const { fields } = await fieldsOf(headed('"Card currency amount, (UAH)"', "Operation amount"));
    expect(fields).not.toHaveProperty("currencyHintsShown");
  });

  it("IMP-08@main-flows FR 22: the purchases of a file of several accounts are counted for none of them", async () => {
    const w = await world(headed('"Card currency amount, (UAH)"', "Operation amount"));
    const [row] = accountRows(await w.tx.reviews(BATCH), await w.tx.decisions(BATCH));
    const two = [row!, { ...row! }];
    const readings = await currencyReadings(w.tx, async (_purpose, sealed) => sealed, BATCH, two, []);
    for (const one of two) expect(readings.get(one)).not.toHaveProperty("purchaseCurrencies");
  });

  it("ENG-05@engine FR 3: names that print no code give no hint", async () => {
    const { fields } = await fieldsOf(headed("Card currency amount", "Operation amount"));
    expect(fields.currencyBasis).toBe("unknown");
    expect(fields).not.toHaveProperty("currencyHints");
  });
});

describe("IMP-19@main-flows FR 2: the preview of a choice for joined files", () => {
  const SECOND = "00000000-0000-4000-8000-0000000000f2";

  /** The file and a second one put into its account, and what the preview opens, takes and reads. */
  async function joined(perHour: number) {
    const w = await world(PLAIN);
    await w.choose(create, currency("EUR"));
    const review = { ...w.review(), batchFileId: SECOND };
    const parse = { ...w.parse(), batchFileId: SECOND };
    const join: DecisionInput = {
      kind: "file-account",
      fileId: SECOND,
      account: OWN_ACCOUNT,
      action: "merge",
      intoFile: FILE,
    };
    const { files, parses, reviews, decisions } = w.methods;
    Object.assign(w.methods, {
      files: () => [...(files!() as BatchFile[]), { ...(files!() as BatchFile[])[0]!, id: SECOND }],
      parses: () => [...(parses!() as FileParse[]), parse],
      lockParse: (_batch: string, file: string) => (file === SECOND ? parse : w.parse()),
      reviews: () => [...(reviews!() as []), review],
      decisions: () => [
        ...(decisions as () => Decided[])(),
        { ...decided(join), fileId: SECOND, slot: `file-account:${SECOND}:${OWN_ACCOUNT}` },
      ],
    });
    const open = vi.fn(w.ctx.open);
    const gate = createReparseGate(perHour, 2);
    const enter = vi.spyOn(gate, "enter");
    Object.assign(w.ctx, { open, gate });
    const [engine, both] = [vi.mocked(w.ports.readEngine!), vi.mocked(w.ports.readBoth!)];
    engine.mockClear();
    both.mockClear();
    /** The budget each read of the file was given. */
    const reads = () => [...engine.mock.calls.map((c) => c[3]), ...both.mock.calls.map((c) => c[5])];
    const readingsOpened = () =>
      open.mock.calls.filter(([purpose]) => purpose.includes(w.parse().parseId.replaceAll("-", "")));
    return { w, enter, reads, readingsOpened };
  }

  it("IMP-19@main-flows FR 2: two files read again are two of the hour's room and one budget of time", async () => {
    const { w, enter, reads, readingsOpened } = await joined(200);
    await w.preview("UAH");
    expect(readingsOpened().length).toBeGreaterThanOrEqual(2);
    expect(enter.mock.calls).toEqual([[HOUSEHOLD, 0, 2]]);
    expect(reads().length).toBeGreaterThanOrEqual(2);
    const budgets = new Set(reads());
    expect(budgets.size).toBe(1);
    expect([...budgets][0]).toBeDefined();
  });

  it("IMP-19@main-flows FR 2: a choice over the ceiling opens no reading and reads nothing", async () => {
    const { w, reads, readingsOpened } = await joined(1);
    await expect(w.preview("UAH")).rejects.toMatchObject({ name: "ParseRateLimited" });
    expect(reads()).toEqual([]);
    expect(readingsOpened()).toEqual([]);
  });

  it("IMP-19@main-flows FR 2: a choice that changes no file takes nothing of the hour", async () => {
    const { w, enter, reads } = await joined(1);
    await w.preview("EUR");
    expect(enter).not.toHaveBeenCalled();
    expect(reads()).toEqual([]);
  });
});
