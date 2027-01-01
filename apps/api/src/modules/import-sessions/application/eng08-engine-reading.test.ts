// ENG-08@engine FR 5–7, FR 13: answers stored with the file of a batch and the file read again with them. Every file
// here is invented.
import { afterEach, describe, expect, it, vi } from "vitest";

import { namedWorkbook } from "../../../../test/xlsx.test-helper.ts";
import { isolatedStatementParser } from "../../file-parsers/index.ts";
import type { BatchFile, BatchHandOff } from "./batches.ts";
import { reopenedByAccount, without } from "./engine-answers.ts";
import { engineReadingOf, engineRowsOf, plainMoney, rowCounts } from "./engine-reading.ts";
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
import { applyAnswers, createReparseGate, type AnswersRequest, type ReparseContext } from "./reparse.ts";
import { readiness, type Decided, type FileReview } from "./review.ts";

const HOUSEHOLD = "00000000-0000-4000-8000-000000000001";
const BATCH = "00000000-0000-4000-8000-000000000002";
const FILE = "00000000-0000-4000-8000-000000000003";
const ACCOUNT = "00000000-0000-4000-8000-000000000005";
const SAME = "00000000-0000-4000-8000-000000000006";
const USD = "00000000-0000-4000-8000-000000000007";
const DEBT = "00000000-0000-4000-8000-000000000008";
const ACCOUNTS: Readonly<Record<string, { currencies: string[]; kind: string }>> = {
  [ACCOUNT]: { currencies: ["EUR"], kind: "current" },
  [SAME]: { currencies: ["EUR"], kind: "savings" },
  [USD]: { currencies: ["USD"], kind: "current" },
  [DEBT]: { currencies: ["EUR"], kind: "credit-card" },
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

/** Both orders of the date fit every row, and the signs are only the column's: two open questions. */
const AMBIGUOUS = encode(
  ["Date;Description;Amount", "03.04.2026;A;-10.00", "05.04.2026;B;-5.00", "07.04.2026;C;100.00"].join("\n"),
);
/** Two tables, no sign in either: each asks for its own direction. */
const TWO = encode(
  [
    "Date;Description;Amount",
    "13.04.2026;A;10.00",
    "15.04.2026;B;5.00",
    "17.04.2026;C;100.00",
    "",
    "",
    "Date;Description;Amount;Note",
    "14.04.2026;A;10.00;x",
    "16.04.2026;B;5.00;y",
    "18.04.2026;C;100.00;z",
  ].join("\n"),
);
const CARD = "4111111111111111";
const IBAN = "DE89370400440532013000";
/** A status column whose words hold numbers that must never leave. */
const SECRET = encode(
  [
    "Date;Description;Amount;Balance;Status",
    "03.04.2026;Secretshop;-10.00;90.00;ok",
    "05.04.2026;Secretname;-5.00;85.00;ok",
    `07.04.2026;${IBAN};100.00;185.00;Held ${CARD}`,
  ].join("\n"),
);

interface World {
  bytes: Uint8Array;
  on: boolean;
  state: string;
}

/** One batch of one file, with everything written to it. */
async function world(bytes: Uint8Array, initial: Partial<World> = {}) {
  const own: World = { bytes, on: true, state: "processing", ...initial };
  let id = 0;
  const newId = () => `00000000-0000-4000-9000-${String(id++).padStart(12, "0")}`;
  const deps = { newId, now: () => AT, engineVersion: "27" };
  let parse = {
    batchFileId: FILE,
    batchId: BATCH,
    parseId: newId(),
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
  let answers: Uint8Array | null = null;
  const writes: string[] = [];
  const purposes: string[] = [];
  const audit: BatchHandOff[] = [];
  let reviews: FileReview[] = [];
  const jobs: ParseJob[] = [];
  let decisions: Decided[] = [];
  const file = { id: FILE, batchId: BATCH, position: 1, fileId: "stored", format: "csv", createdAt: AT };
  const batch = () => ({ id: BATCH, state: own.state });
  const methods: Record<string, (...args: never[]) => unknown> = {
    findBatch: (of: string) => (of === BATCH ? batch() : null),
    lockBatch: (of: string) => (of === BATCH ? batch() : null),
    files: () => [file as BatchFile],
    lockParse: () => parse,
    parses: () => [parse],
    upsertParse: (next: FileParse) => {
      writes.push("parse");
      parse = next;
    },
    reviews: () => reviews,
    upsertReview: (review: FileReview) => {
      writes.push("review");
      reviews = [review];
    },
    dropReview: () => {
      reviews = [];
      decisions = [];
    },
    dropFileReview: () => {
      reviews = [];
      decisions = [];
    },
    decisions: () => decisions,
    upsertDecision: (_batch: string, decided: Decided) => {
      decisions = [...decisions.filter((d) => d.slot !== decided.slot), decided];
    },
    dropDecisions: () => {
      decisions = [];
    },
    statementEnds: () => [],
    previousStatement: () => null,
    parsesInLastHour: () => 0,
    updateBatch: (_id: string, next: string) => ({ id: BATCH, state: (own.state = next) }),
    enqueueHandOff: (entry: BatchHandOff) => void audit.push(entry),
    enqueueParse: (one: ParseJob) => void jobs.push(one),
    engineAnswers: () => answers,
    saveEngineAnswers: (_batch: string, _file: string, sealed: Uint8Array) => {
      writes.push("answers");
      answers = sealed;
    },
    dropEngineAnswers: () => {
      const dropped = answers ? 1 : 0;
      answers = null;
      return dropped;
    },
  };
  const tx = new Proxy(methods, {
    get:
      (of, name: string) =>
      async (...args: never[]) =>
        of[name]?.(...args),
  }) as unknown as ParseBatchesTx;
  const ports: ParsePorts = {
    original: async () => own.bytes,
    recipe: async () => null,
    recipeForFormat: async () => null,
    account: async (_household, account) => ACCOUNTS[account] ?? null,
    parse: (_household, from, options, statement) =>
      once(["parse", [...from], options, statement], () => parser.parse(from, options, statement)),
    seal: async (_household, purpose, plain) => {
      purposes.push(purpose);
      return plain;
    },
    open: async (_household, _purpose, sealed) => sealed,
    recordUse: async () => {},
    newEngine: async () => own.on,
    readEngine: (from, input, given) =>
      once(["engine", [...from], input, given], () =>
        parser.readEngine(() => Promise.resolve(from), input, given),
      ),
    readBoth: (_household, from, statement, input, given) =>
      once(["both", [...from], statement, input, given], () =>
        parser.readBoth(() => Promise.resolve(from), statement, input, given),
      ),
  };
  // One transaction at a time, as the database's row locks make two writers of one batch.
  let last: Promise<unknown> = Promise.resolve();
  const ctx: ReparseContext = {
    deps,
    run: (work) => {
      const next = last.then(() => work(tx));
      last = next.catch(() => {});
      return next;
    },
    open: async (_purpose, sealed) => sealed,
    ports,
    householdId: HOUSEHOLD,
    gate: createReparseGate(),
  };
  const job = () =>
    runParse(deps, tx, ports, HOUSEHOLD, { batchId: BATCH, batchFileId: FILE, parseId: parse.parseId });
  await job();
  writes.length = 0;
  const sealed = () => JSON.parse(new TextDecoder().decode(parse.rowsSealed!)) as SealedParse;
  return {
    own,
    ports,
    deps,
    ctx,
    tx,
    writes,
    jobs,
    purposes,
    audit,
    job,
    sealed,
    parse: () => parse,
    review: () => reviews[0]!,
    decisions: () => decisions,
    decide: (decided: Decided) => void (decisions = [...decisions, decided]),
    stored: () => (answers ? (JSON.parse(new TextDecoder().decode(answers)) as unknown) : null),
    open: () => sealed().engine!.open.map((o) => `${o.table}:${o.field}`),
    dates: () => sealed().events.events.map((e) => e.date),
    amounts: () => sealed().events.events.map((e) => e.legs[0]!.amount),
    answer: (change: Omit<AnswersRequest, "parseId">, parseId = parse.parseId) =>
      applyAnswers(ctx, "member", BATCH, FILE, { parseId, ...change }),
    view: () => engineReadingOf(ctx, BATCH, FILE),
    again: (named: boolean, accountId?: string | null) =>
      requestParse(
        deps,
        tx,
        "member",
        BATCH,
        named ? [{ fileId: FILE, ...(accountId !== undefined && { accountId }) }] : [],
        { ports, householdId: HOUSEHOLD, before: [] },
      ).then(job),
  };
}

const marked = [{ field: "table", value: "as-marked" }] as const;
const reversed = [{ field: "table", value: "reversed" }] as const;
// A variant of the reading carries the columns it was made with; a sign alone is not applied without them.
const roles = { amount: 2, balance: null } as const;
const DAY_FIRST = { set: { tables: { "1": { dateOrder: "dmy", roles, direction: marked } } } } as const;

afterEach(() => vi.restoreAllMocks());

describe("ENG-08@engine FR 5: an answer is applied to the file at once", () => {
  it("ENG-08@engine FR 6: the answers are kept sealed with the file and the rows are read with them", async () => {
    const w = await world(AMBIGUOUS);
    expect(w.open()).toContain("1:date-order");
    const parseId = w.parse().parseId;
    const { result, handOffs } = await w.answer(DAY_FIRST);
    expect(w.stored()).toEqual(DAY_FIRST.set);
    expect(w.purposes).toContain(`engine-answers:${FILE.replaceAll("-", "")}`);
    expect(result).toMatchObject({ reopened: [], rowsBefore: 3, rowsAfter: 3 });
    expect(result.parseId).not.toBe(parseId);
    expect(w.parse()).toMatchObject({ parseId: result.parseId, state: "parsed", engineVersion: "n1" });
    expect(w.dates()).toEqual(["2026-04-03", "2026-04-05", "2026-04-07"]);
    expect(w.open()).not.toContain("1:date-order");
    expect(handOffs.at(-1)!.changes.map((c) => c.field)).toEqual([
      "files.answers.t1.roles",
      "files.answers.t1.dateOrder",
      "files.answers.t1.direction",
    ]);
  });

  it("ENG-05@engine FR 10: an answer whose new reading removes the look tells the audit", async () => {
    const w = await world(AMBIGUOUS);
    await w.answer(DAY_FIRST);
    w.decide({
      slot: `rows-reviewed:${FILE}`,
      fileId: FILE,
      decision: { kind: "rows-reviewed", fileId: FILE },
      decidedBy: "member",
      decidedAt: AT,
    });
    const { handOffs } = await w.answer({ set: { tables: { "1": { direction: reversed } } } });
    expect(w.decisions()).toEqual([]);
    expect(handOffs.at(-1)!.changes).toContainEqual({
      field: "files.decisions.lost",
      before: null,
      after: "rows-reviewed:1",
    });
  });

  it("ENG-08@engine AC4: a changed date order reads the dates again, the other answers stay", async () => {
    const w = await world(AMBIGUOUS);
    await w.answer(DAY_FIRST);
    const { result } = await w.answer({ set: { tables: { "1": { direction: reversed } } } });
    expect(w.amounts()).toEqual(["10", "5", "-100"]);
    expect(w.dates()[0]).toBe("2026-04-03");
    expect(result).toMatchObject({ reopened: [], changed: 3 });
    await w.answer({ set: { tables: { "1": { dateOrder: "mdy" } } } });
    expect(w.dates()[0]).toBe("2026-03-04");
    expect(w.stored()).toEqual({ tables: { "1": { dateOrder: "mdy", roles, direction: reversed } } });
  });

  it("ENG-08@engine FR 7: a cleared answer is asked again", async () => {
    const w = await world(AMBIGUOUS);
    await w.answer(DAY_FIRST);
    await w.answer({ clear: [{ table: 1, field: "dateOrder" }] });
    expect(w.open()).toContain("1:date-order");
    expect(w.stored()).toEqual({ tables: { "1": { roles, direction: marked } } });
  });

  it("ENG-08@engine FR 6: the same answer again writes nothing", async () => {
    const w = await world(AMBIGUOUS);
    await w.answer(DAY_FIRST);
    w.writes.length = 0;
    const parseId = w.parse().parseId;
    const { result, handOffs } = await w.answer(DAY_FIRST);
    expect(w.writes).toEqual([]);
    expect(handOffs).toEqual([]);
    expect(result).toMatchObject({ parseId, changed: 0, added: 0, removed: 0, reopened: [] });
  });

  it("ENG-08@engine FR 6: the direction answered in one of two tables leaves the other open", async () => {
    const w = await world(TWO);
    const asked = w.sealed().engine!.open.filter((o) => o.field === "amount");
    expect(asked).toHaveLength(2);
    const [first, second] = asked.map((o) => o.table!) as [number, number];
    await w.answer({ set: asked[0]!.variants[0]!.answers });
    expect(w.open().some((o) => o.startsWith(`${first}:`))).toBe(false);
    expect(w.open().some((o) => o.startsWith(`${second}:`))).toBe(true);
    expect(w.stored()).toEqual(asked[0]!.variants[0]!.answers);
  });

  it("ENG-08@engine FR 6: an answer the reading cannot use is not kept and is told as reopened", async () => {
    const w = await world(AMBIGUOUS);
    const { result, handOffs } = await w.answer({
      set: { tables: { "1": { dateOrder: "dmy" }, "99": { dateOrder: "mdy" } } },
    });
    expect(result.reopened).toEqual([{ table: 99, field: "dateOrder" }]);
    expect(w.stored()).toEqual({ tables: { "1": { dateOrder: "dmy" } } });
    expect(handOffs.at(-1)!.changes).toContainEqual({
      field: "files.answers.t99.dateOrder",
      before: null,
      after: "reopened",
    });
  });

  it("ENG-08@engine FR 5: an encoding the file does not read in is refused, and nothing is written", async () => {
    const w = await world(AMBIGUOUS);
    await w.answer(DAY_FIRST);
    w.writes.length = 0;
    await expect(w.answer({ set: { encoding: "utf-16le" } })).rejects.toMatchObject({ name: "ParseRefused" });
    expect(w.writes).toEqual([]);
    expect(w.stored()).toEqual(DAY_FIRST.set);
  });

  it("ENG-08@engine FR 6: a misshaped answer or an account that is not the space's is refused", async () => {
    const w = await world(AMBIGUOUS);
    for (const set of [
      { tables: { "1": { feeIncluded: "yes" } } },
      { tables: { "1": { words: "x" } } },
      { accounts: { owners: { "0": "00000000-0000-4000-8000-0000000000ff" } } },
    ])
      await expect(w.answer({ set: set as never })).rejects.toMatchObject({ name: "AnswersRefused" });
    expect(w.writes).toEqual([]);
  });
});

describe("ENG-08@engine FR 9: an answer against the file", () => {
  it("ENG-08@engine FR 9: an answer the file disproves is told as reopened, and the dates stay", async () => {
    const w = await world(
      encode(
        ["Date;Description;Amount", "03/04/2026;A;-10.00", "03/25/2026;B;-5.00", "04/07/2026;C;100.00"].join(
          "\n",
        ),
      ),
    );
    await w.answer({ set: { tables: { "1": { roles, direction: marked } } } });
    const dates = w.dates();
    const { result } = await w.answer({ set: { tables: { "1": { dateOrder: "dmy" } } } });
    expect(dates).toEqual(["2026-03-04", "2026-03-25", "2026-04-07"]);
    expect(w.dates()).toEqual(dates);
    expect(result.reopened).toEqual([{ table: 1, field: "dateOrder" }]);
    expect(w.stored()).toEqual({ tables: { "1": { roles, direction: marked } } });
  });
});

describe("ENG-08@engine FR 6: against which reading an answer is made", () => {
  it("ENG-08@engine FR 6: a parse since the question was shown is a state conflict", async () => {
    const w = await world(AMBIGUOUS);
    const shown = w.parse().parseId;
    await w.answer(DAY_FIRST);
    w.writes.length = 0;
    await expect(w.answer({ set: { tables: { "1": { dateOrder: "mdy" } } } }, shown)).rejects.toMatchObject({
      name: "BatchStateErrorFor",
    });
    expect(w.writes).toEqual([]);
  });

  it("ENG-08@engine FR 6: an applied or rolled-back batch takes no answers", async () => {
    for (const state of ["applied", "rolled-back"]) {
      const w = await world(AMBIGUOUS);
      w.own.state = state;
      await expect(w.answer(DAY_FIRST)).rejects.toMatchObject({ name: "BatchAppliedError" });
      expect(w.writes).toEqual([]);
    }
  });

  it("ENG-08@engine FR 16: flag off — no answer is taken and no reading is told, stored answers are not read", async () => {
    const w = await world(AMBIGUOUS);
    await w.answer(DAY_FIRST);
    w.own.on = false;
    w.writes.length = 0;
    await expect(w.answer({ set: { tables: { "1": { dateOrder: "mdy" } } } })).rejects.toMatchObject({
      name: "BatchStateErrorFor",
    });
    expect(await w.view()).toBeNull();
    expect(w.writes).toEqual([]);
    const read = vi.spyOn(w.tx, "engineAnswers");
    await w.again(true);
    expect(read).not.toHaveBeenCalled();
    expect(w.sealed().engine).toBeUndefined();
  });

  it("ENG-08@engine FR 6: a file read again by name keeps the answers, the whole batch from the start drops them", async () => {
    const w = await world(AMBIGUOUS);
    await w.answer({ set: { tables: { "1": { dateOrder: "mdy", roles, direction: reversed } } } });
    await w.again(true);
    expect(w.dates()[0]).toBe("2026-03-04");
    expect(w.amounts()[0]).toBe("10");
    await w.again(false);
    expect(w.stored()).toBeNull();
    expect(w.open()).toContain("1:date-order");
  });

  it("ENG-08@engine FR 7: the person's decisions on the rows are carried to the new reading", async () => {
    const w = await world(AMBIGUOUS);
    const row = w.sealed().events.events[1]!.row;
    w.decide({
      fileId: FILE,
      slot: `row-fields:${FILE}:${row}`,
      decision: { kind: "row-fields", fileId: FILE, row, fields: { description: "typed by hand" } },
      decidedBy: "member",
      decidedAt: AT,
    } as Decided);
    const { result } = await w.answer({ set: { tables: { "1": { roles, direction: marked } } } });
    expect(result).toMatchObject({ decisionsCarried: 1, decisionsAtRisk: 0 });
    expect(w.decisions()).toHaveLength(1);
  });

  it("ENG-08@engine FR 7: a row the person left out stays out after an answer", async () => {
    const w = await world(AMBIGUOUS);
    const row = w.sealed().events.events[1]!.row;
    w.decide({
      fileId: FILE,
      slot: `row:${FILE}:${row}`,
      decision: { kind: "row", fileId: FILE, row, action: "exclude" },
      decidedBy: "member",
      decidedAt: AT,
    } as Decided);
    const { result } = await w.answer({ set: { tables: { "1": { roles, direction: marked } } } });
    expect(result).toMatchObject({ decisionsCarried: 1, decisionsAtRisk: 0 });
    expect(w.decisions()).toMatchObject([{ decision: { kind: "row", row, action: "exclude" } }]);
  });

  it.each([
    ["the other date order", { dateOrder: "mdy" }],
    ["the reversed direction", { direction: reversed }],
  ] as const)(
    "ENG-08@engine FR 7: a row the person left out stays out after %s changes its facts",
    async (_name, answer) => {
      const w = await world(AMBIGUOUS);
      await w.answer(DAY_FIRST);
      const row = w.sealed().events.events[1]!.row;
      w.decide({
        fileId: FILE,
        slot: `row:${FILE}:${row}`,
        decision: { kind: "row", fileId: FILE, row, action: "exclude" },
        decidedBy: "member",
        decidedAt: AT,
      } as Decided);
      const { result } = await w.answer({ set: { tables: { "1": answer } } });
      expect(result).toMatchObject({ decisionsCarried: 1, decisionsAtRisk: 0 });
      expect(w.decisions()).toMatchObject([{ decision: { kind: "row", row, action: "exclude" } }]);
    },
  );

  it("ENG-08@engine FR 7: a row left out in a draft of the earlier numbering never moves to another operation after an answer", async () => {
    const sheet = (tag: string, cents: string) => [
      ["Date", "Description", "Amount"],
      ...["03", "05", "07", "09"].map((day) => [
        `${day}.04.2026`,
        `${tag}${day}`,
        `-${Number(day)}.${cents}`,
      ]),
    ];
    const w = await world(
      namedWorkbook([
        { name: "May", rows: sheet("a", "10") },
        { name: "June", rows: sheet("b", "20") },
      ]),
    );
    // The draft as the version before #2787 kept it: rows numbered in file order, no mark of the numbering.
    const old = w.sealed();
    const engine = { ...old.engine!, numbering: undefined };
    // The second sheet's own header counted too.
    const events = old.events.events.map((e) => ({
      ...e,
      row: e.description!.startsWith("b") ? e.row + 1 : e.row,
    }));
    const draft = { ...old, engine, events: { ...old.events, events } };
    Object.assign(w.parse(), { rowsSealed: encode(JSON.stringify(draft)) });
    delete (w.review().checks.engine as { numbering?: string }).numbering;
    const left = events.find((e) => e.description === "b05")!;
    w.decide({
      fileId: FILE,
      slot: `row:${FILE}:${left.row}`,
      decision: { kind: "row", fileId: FILE, row: left.row, action: "exclude" },
      decidedBy: "member",
      decidedAt: AT,
    } as Decided);
    await w.answer({ set: { tables: { "1": { dateOrder: "dmy", roles, direction: marked } } } });
    const named = w.decisions().map(({ decision }) => "row" in decision && decision.row);
    const out = w.sealed().events.events.filter((e) => named.includes(e.row));
    expect(out.map((e) => e.description).filter((name) => name !== "b05")).toEqual([]);
  });
});

describe("ENG-08@engine FR 13: what the audit, the errors and the answers shown never hold", () => {
  it("ENG-08@engine AC16: a change of the date order is audited with its field and values", async () => {
    const w = await world(AMBIGUOUS);
    await w.answer(DAY_FIRST);
    const { handOffs } = await w.answer({ set: { tables: { "1": { dateOrder: "mdy" } } } });
    expect(handOffs.at(-1)).toMatchObject({ actorAccountId: "member", entityId: BATCH });
    expect(handOffs.at(-1)!.changes).toEqual([
      { field: "files.answers.t1.dateOrder", before: "dmy", after: "mdy" },
    ]);
  });

  const SLOW = { timeout: 60_000 };

  it(
    "ENG-08@engine FR 13: no word of the file, typed sum, account number or IBAN in the audit, errors or logs",
    SLOW,
    async () => {
      const logged = (["log", "info", "warn", "error", "debug"] as const).map((level) =>
        vi.spyOn(console, level),
      );
      const w = await world(SECRET);
      const heard: unknown[] = [];
      const secrets = ["Secretshop", "Secretname", "Held", "98765.43", CARD, IBAN];
      const changes = [
        { tables: { "1": { states: [{ value: `Held ${CARD}`, meaning: "void" }] } } },
        { tables: { "1": { states: [{ value: "ok", meaning: "passed" }] } } },
        { tables: { "1": { recordClasses: [{ record: 3, value: "info" }] } } },
        { tables: { "1": { debited: [{ record: 3, value: "98765.43" }] } } },
        { tables: { "1": { direction: [{ field: "type", type: IBAN, value: "as-marked" }] } } },
        { delimiter: ";", encoding: "Secretname" },
        { accounts: { owners: { [IBAN]: CARD } } },
        { tables: { "1": { currency: { kind: "one", code: CARD } } } },
      ];
      for (const set of changes) {
        try {
          const { handOffs } = await w.answer({ set: set as never });
          heard.push(handOffs);
        } catch (error) {
          const { message, stack, ...rest } = error as Error;
          heard.push({ message, stack, rest });
        }
      }
      const all = JSON.stringify([heard, w.audit, logged.flatMap((spy) => spy.mock.calls)]);
      expect(w.audit.length).toBeGreaterThan(0);
      for (const secret of secrets) expect(all).not.toContain(secret);
    },
  );

  it("ENG-08@engine FR 13: what the file proves of a table stays sealed and is not in the reading shown", async () => {
    const w = await world(SECRET);
    const [kept] = w.sealed().engine!.tables;
    expect(kept).toHaveProperty("facts");
    expect(kept!.columns[0]).toHaveProperty("look");
    const view = await w.view();
    const [shown] = view!.reading!.tables;
    expect(shown).not.toHaveProperty("facts");
    // Only how the role is known is told beside it (ENG-06@engine FR 7).
    for (const column of shown!.columns)
      expect(Object.keys(column)).toEqual(["column", "header", "role", "basis", "because"]);
  });

  it("ENG-08@engine FR 6: the reading shown keeps only the last 4 characters of a card or an IBAN", async () => {
    const w = await world(SECRET);
    await w.answer({ set: { tables: { "1": { dateOrder: "dmy" } } } });
    // Words of a file with numbers in them, wherever a reading or an answer holds them.
    const sealed = w.sealed();
    const [first, ...others] = sealed.engine!.open;
    const word = { tables: { "1": { states: [{ value: `Held ${CARD}`, meaning: "void" as const }] } } };
    const open = [
      { ...first!, variants: [{ answers: word, reads: [{ record: 1, words: `${IBAN} 123456789012345` }] }] },
      ...others,
    ];
    const rows = encode(JSON.stringify({ ...sealed, engine: { ...sealed.engine!, open, rejected: [] } }));
    await w.tx.upsertParse({ ...w.parse(), rowsSealed: rows });
    await w.tx.saveEngineAnswers(BATCH, FILE, encode(JSON.stringify(word)), AT);
    const view = (await w.view())!;
    const shown = JSON.stringify(view);
    expect(view.parseId).toBe(w.parse().parseId);
    expect(view.answers.tables!["1"]!.states![0]!.value).toBe("Held …1111");
    expect(shown).toContain("…2345");
    for (const secret of [CARD, IBAN, "123456789012345"]) expect(shown).not.toContain(secret);
    expect(shown).not.toContain('"cells"');
  });

  it("ENG-08@engine FR 13: only a money key keeps its decimals, and only under 12 whole digits", async () => {
    const w = await world(SECRET);
    const sealed = w.sealed();
    const [first, ...others] = sealed.engine!.open;
    const read = {
      record: 1,
      magnitude: "12345678901.5",
      fee: "123456789012.5",
      words: "0.123456789012345",
    };
    const open = [{ ...first!, variants: [{ answers: {}, reads: [read] }] }, ...others];
    const rows = encode(JSON.stringify({ ...sealed, engine: { ...sealed.engine!, open } }));
    await w.tx.upsertParse({ ...w.parse(), rowsSealed: rows });
    const [shown] = (await w.view())!.reading.open[0]!.variants[0]!.reads!;
    // 11 whole digits are a sum, 12 may be a card's number.
    expect(shown).toMatchObject({ magnitude: "12345678901.5", fee: "…9012.5", words: "0.…2345" });
  });

  it("IMP-17@engine AC3: the pairs of a break keep their sums and mask a number in their words; a reading stored without them still opens", async () => {
    const w = await world(SECRET);
    expect((await w.view())!.reading.status.groups[0]!.breaks).toBeUndefined();
    const sealed = w.sealed();
    const [group] = sealed.engine!.status.groups;
    const row = {
      record: 1,
      date: "2026-04-13",
      text: `To ${IBAN}`,
      amount: "-10.5",
      balance: "90000000000.25",
    };
    const pair = { before: row, after: row, expected: "-7.5", difference: "100.25" };
    const groups = [{ ...group!, breaks: { count: 1, pairs: [pair] } }];
    const engine = { ...sealed.engine!, status: { ...sealed.engine!.status, groups } };
    await w.tx.upsertParse({ ...w.parse(), rowsSealed: encode(JSON.stringify({ ...sealed, engine })) });
    const [shown] = (await w.view())!.reading.status.groups[0]!.breaks!.pairs;
    expect(shown).toMatchObject({
      before: { amount: "-10.5", balance: "90000000000.25", text: "To …3000" },
      expected: "-7.5",
      difference: "100.25",
    });
  });

  /** The reading of SECRET with the first operation's fields replaced. */
  const withOperation = async (over: Readonly<Record<string, unknown>>) => {
    const w = await world(SECRET);
    const sealed = w.sealed();
    const [table, ...others] = sealed.engine!.tables;
    const [operation, ...rest] = table!.operations;
    const operations = [{ ...operation!, ...over }, ...rest];
    const engine = { ...sealed.engine!, tables: [{ ...table!, operations }, ...others] };
    await w.tx.upsertParse({ ...w.parse(), rowsSealed: encode(JSON.stringify({ ...sealed, engine })) });
    const rows = { view: "operations" as const, limit: 1, after: null };
    return (await engineRowsOf(w.ctx, BATCH, FILE, rows)).rows[0]!;
  };

  it("ENG-05@engine FR 6: a card number written over several cells of a row shows its last 4 only", async () => {
    for (const parts of [
      ["4111", "1111", "2222", "3334"],
      ["3711", "222222", "33334"],
    ]) {
      const { text } = await withOperation({ text: ["Переказ", ...parts].join(" · ") });
      expect(text).toContain(parts.at(-1)!.slice(-4));
      expect(text).not.toContain(parts[0]);
      expect(text).not.toContain(parts[1]);
    }
  });

  it("ENG-05@engine FR 6: a sum of 12 whole digits with decimals is shown as a sum, a whole number is not", async () => {
    const amount = "-123456789012.5";
    const balance = "900000000000.25";
    const shown = await withOperation({ amount, balance, fee: "4111111111111111" });
    expect(shown).toMatchObject({ amount, balance, fee: "…1111" });
  });

  it("ENG-08@engine FR 2: an answer touches a table's operations and its unrecognised rows, no other line", () => {
    const table = (firstRecord: number) => ({ firstRecord, operations: [{ record: firstRecord + 1 }] });
    const line = (record: number, kind: string) => ({ record, class: kind });
    const reading = {
      tables: [table(1), table(10)],
      report: [
        line(2, "operation"),
        line(3, "unrecognised"),
        line(4, "total"),
        line(12, "unrecognised"),
        line(13, "unrecognised"),
      ],
    } as unknown as Parameters<typeof rowCounts>[0];
    expect(rowCounts(reading)).toEqual([2, 3]);
  });

  it("ENG-08@engine FR 6: the reading shown holds no name of an account, only its last 4 digits", async () => {
    const w = await world(SECRET);
    const sealed = w.sealed();
    const owner = { value: null, basis: "open" };
    const named = { id: 0, name: "Olena's savings", last4: "6001", sheets: [], currency: null, owner };
    const blocks = [{ ...named, records: 1, marks: [] }];
    const rows = encode(JSON.stringify({ ...sealed, engine: { ...sealed.engine!, blocks } }));
    await w.tx.upsertParse({ ...w.parse(), rowsSealed: rows });
    const shown = JSON.stringify((await w.view())!.reading.blocks);
    expect(shown).toContain("6001");
    expect(shown).not.toContain("Olena");
  });

  it("ENG-08@engine FR 6: a file of another batch is not found", async () => {
    const w = await world(AMBIGUOUS);
    const other = "00000000-0000-4000-8000-0000000000aa";
    await expect(engineReadingOf(w.ctx, other, FILE)).rejects.toMatchObject({ name: "BatchNotFoundError" });
    await expect(engineReadingOf(w.ctx, BATCH, other)).rejects.toMatchObject({ name: "BatchNotFoundError" });
  });
});

describe("ENG-08@engine FR 5: the time of an answer", () => {
  it(
    "ENG-08@engine FR 5: an answer on a file of 5000 rows with a balance column",
    { timeout: 60_000 },
    async () => {
      let balance = 10_000_000;
      const lines = Array.from({ length: 5000 }, (_, at) => {
        const cents = at % 5 === 0 ? 1500 : -(100 + (at % 700));
        balance += cents;
        const day = `${String(Math.floor((at % 1000) / 84) + 1).padStart(2, "0")}.0${1 + Math.floor(at / 1000)}.2026`;
        return `${day};Shop ${at};${(cents / 100).toFixed(2)};${(balance / 100).toFixed(2)}`;
      });
      const w = await world(encode(["Date;Description;Amount;Balance", ...lines].join("\n")));
      const started = performance.now();
      const { result } = await w.answer({ set: { tables: { "1": { dateOrder: "dmy" } } } });
      const took = performance.now() - started;
      process.stdout.write(`ENG-08 FR 5: an answer on 5000 rows took ${Math.round(took)} ms\n`);
      expect(result.rowsAfter).toBe(5000);
      // Loosely, so a loaded runner does not fail it; FR 5 says 2 s.
      expect(took).toBeLessThan(30_000);
    },
  );
});

const told = (audit: readonly BatchHandOff[], after: string) =>
  audit.flatMap((e) => e.changes.filter((c) => c.after === after).map((c) => c.field)).sort();

describe("ENG-08@engine FR 13: answers dropped with a parse of the whole batch", () => {
  it("ENG-08@engine FR 13: a whole-batch parse says how many files lose their answers, and nothing when none", async () => {
    const w = await world(AMBIGUOUS);
    await w.answer(DAY_FIRST);
    w.audit.length = 0;
    await w.again(false);
    expect(told(w.audit, "1")).toContain("files.answers.dropped");
    w.audit.length = 0;
    await w.again(false);
    expect(w.audit.flatMap((e) => e.changes.map((c) => c.field))).not.toContain("files.answers.dropped");
  });
});

const KEPT = {
  tables: {
    "1": {
      dateOrder: "dmy",
      roles,
      direction: marked,
      currency: { kind: "one", code: "EUR" },
      debited: [{ record: 3, value: "1.00" }],
    },
  },
} as const;
const LEFT = { tables: { "1": { dateOrder: "dmy", roles } } };
const OF_CURRENCY = { tables: { "1": { ...LEFT.tables["1"], direction: marked } } };
const OF_KIND = { tables: { "1": { ...LEFT.tables["1"], currency: KEPT.tables["1"].currency } } };
const reopenedFields = (...fields: string[]) => fields.map((f) => `files.answers.t1.${f}`);

describe("ENG-08@engine FR 7: another account of the file reopens the answers about money", () => {
  const kept = async () => {
    const w = await world(AMBIGUOUS);
    await w.tx.saveEngineAnswers(BATCH, FILE, encode(JSON.stringify(KEPT)), AT);
    return w;
  };

  it.each([
    ["of another currency", USD, OF_CURRENCY, reopenedFields("currency", "debited")],
    ["of a debt", DEBT, OF_KIND, reopenedFields("debited", "direction")],
    ["none", null, LEFT, reopenedFields("currency", "debited", "direction")],
  ])(
    "ENG-08@engine FR 7: a file read again by name for an account %s asks again",
    async (_name, to, left, fields) => {
      const w = await kept();
      await w.again(true, to);
      expect(w.stored()).toEqual(left);
      expect(told(w.audit, "reopened").toSorted()).toEqual(fields);
    },
  );

  it("ENG-08@engine FR 7: an account of the same currency and kind keeps every answer", async () => {
    const w = await kept();
    await w.again(true, SAME);
    expect(w.stored()).toEqual(KEPT);
    expect(told(w.audit, "reopened")).toEqual([]);
    // The job carries the amount column of the reading before (undecided here), so another one reopens the answers on it.
    expect(w.jobs.at(-1)!.columns).toEqual([{ table: 1, column: null }]);
  });

  it("ENG-08@engine FR 7: a file read with no account keeps the kind answered, another kind drops it", () => {
    const answers = { tables: { "1": { moneyOrDebt: "debt", direction: marked } } } as const;
    const none = { currency: null, holds: null };
    expect(reopenedByAccount(answers, none, { currency: null, holds: "debt" }).answers).toEqual(answers);
    expect(reopenedByAccount(answers, none, { currency: null, holds: "money" }).answers).toEqual({});
  });

  it("ENG-08@engine FR 16: flag off — another account neither reads nor rewrites the kept answers", async () => {
    const w = await kept();
    w.own.on = false;
    const read = vi.spyOn(w.tx, "engineAnswers");
    w.writes.length = 0;
    await w.again(true, USD);
    expect(read).not.toHaveBeenCalled();
    expect(w.writes).not.toContain("answers");
  });

  it("ENG-08@engine FR 7: a file bound to a card on «Рахунки» and read again for it asks again", async () => {
    const w = await kept();
    w.own.state = "needs-review";
    const own = {
      kind: "file-account",
      account: "own",
      fileId: FILE,
      action: "existing",
      accountId: DEBT,
    } as const;
    const handOffs = await rereadForKind(
      w.deps,
      w.tx,
      "member",
      BATCH,
      [own],
      new Map([[DEBT, "credit-card"]]),
      new Set([FILE]),
      { ports: w.ports, householdId: HOUSEHOLD, before: [] },
    );
    expect(w.stored()).toEqual(OF_KIND);
    expect(told(handOffs, "reopened").toSorted()).toEqual(reopenedFields("debited", "direction"));
  });
});

describe("ENG-08@engine FR 7: an answer that moves the amount column reopens the answers on the column", () => {
  /** The engine takes another amount column once the dates are read month first. */
  async function moving() {
    const w = await world(AMBIGUOUS);
    const read = w.ports.readBoth!;
    w.ports.readBoth = async (...args) => {
      const both = await read(...args);
      if (args[4].tables?.["1"]?.dateOrder !== "mdy") return both;
      const tables = both.engine.tables.map((t) => ({ ...t, roles: { ...t.roles, amount: 1 } }));
      return { ...both, engine: { ...both.engine, tables, rejected: [] } };
    };
    const before = { tables: { "1": { dateOrder: "dmy", number: "dot", feeIncluded: true } } };
    await w.tx.saveEngineAnswers(BATCH, FILE, encode(JSON.stringify(before)), AT);
    return w;
  }

  it("ENG-08@engine FR 7: the answers on the column are dropped, told in `reopened` and audited", async () => {
    const w = await moving();
    const { result, handOffs } = await w.answer({ set: { tables: { "1": { dateOrder: "mdy" } } } });
    const reopened = [
      { table: 1, field: "number" },
      { table: 1, field: "feeIncluded" },
    ];
    expect(result.reopened).toEqual(expect.arrayContaining(reopened));
    expect(w.stored()).toEqual({ tables: { "1": { dateOrder: "mdy" } } });
    expect(told(handOffs, "reopened")).toEqual(
      expect.arrayContaining(["files.answers.t1.feeIncluded", "files.answers.t1.number"]),
    );
  });
});

describe("ENG-08@engine FR 6, FR 13: the guards of an answer (security review of #2645)", () => {
  it("ENG-08@engine FR 7: of two answers made at once against one reading, one is kept and the other is a state conflict", async () => {
    const w = await world(AMBIGUOUS);
    const { parseId } = w.parse();
    const both = await Promise.allSettled([
      w.answer({ set: { tables: { "1": { dateOrder: "dmy" } } } }, parseId),
      w.answer({ set: { tables: { "1": { dateOrder: "mdy" } } } }, parseId),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(both.find((r) => r.status === "rejected")).toMatchObject({
      reason: { name: "BatchStateErrorFor" },
    });
    expect(w.writes.filter((x) => x === "answers")).toHaveLength(1);
  });

  it("ENG-08@engine FR 7: a batch applied while the file is read again takes no answer", async () => {
    const w = await world(AMBIGUOUS);
    const { readBoth } = w.ports;
    w.ports.readBoth = async (...args) => {
      const read = await readBoth!(...args);
      w.own.state = "applied";
      return read;
    };
    await expect(w.answer(DAY_FIRST)).rejects.toMatchObject({ name: "BatchAppliedError" });
    expect(w.writes).toEqual([]);
  });

  it("ENG-08@engine FR 5: an answer is under the space's limit of re-parses", async () => {
    const w = await world(AMBIGUOUS);
    const ctx = { ...w.ctx, gate: createReparseGate(0) };
    await expect(
      applyAnswers(ctx, "member", BATCH, FILE, { parseId: w.parse().parseId, ...DAY_FIRST }),
    ).rejects.toMatchObject({ name: "ParseRateLimited" });
    expect(w.writes).toEqual([]);
  });

  it("ENG-08@engine FR 13: the audit entry is queued in the transaction that keeps the answer", async () => {
    const w = await world(AMBIGUOUS);
    w.audit.length = 0;
    await w.answer(DAY_FIRST);
    expect(w.audit.flatMap((e) => e.changes.map((c) => c.field))).toContain("files.answers.t1.dateOrder");
  });

  it("ENG-08@engine FR 4: an account of 26 digits without its country code keeps its last 4", async () => {
    const w = await world(AMBIGUOUS);
    const long = "12".repeat(13);
    const word = { tables: { "1": { states: [{ value: long, meaning: "void" as const }] } } };
    await w.tx.saveEngineAnswers(BATCH, FILE, encode(JSON.stringify(word)), AT);
    expect((await w.view())!.answers.tables!["1"]!.states![0]!.value).toBe("…1212");
  });
});

describe("ENG-08@engine FR 6: defects of the security review of #2645", () => {
  it("ENG-08@engine FR 5: answers of thousands of unknown tables do not hold the process", () => {
    const refused = Array.from({ length: 14_000 }, (_, at) => ({ table: at + 10, field: "tables" }));
    const tables = Object.fromEntries(refused.map(({ table }) => [table, { year: 1 }]));
    const from = performance.now();
    expect(without({ tables }, refused).dropped).toHaveLength(14_000);
    expect(performance.now() - from).toBeLessThan(500);
  });

  it("ENG-08@engine FR 4: a card in dotted groups and a spaced 26-digit account keep their last 4", async () => {
    const w = await world(AMBIGUOUS);
    const states = ["4111.2222.3333.4444", "12 1212 1212 1212 1212 1212 1212"].map((value) => ({
      value,
      meaning: "void" as const,
    }));
    await w.tx.saveEngineAnswers(BATCH, FILE, encode(JSON.stringify({ tables: { "1": { states } } })), AT);
    const shown = (await w.view())!.answers.tables!["1"]!.states!;
    expect(shown.map((s) => s.value)).toEqual(["…4444", "…1212"]);
  });
});

describe("ENG-08@engine FR 7: a row left out where the file leaves its delimiter open", () => {
  it("ENG-08@engine FR 7: an answer that settles the delimiter never leaves out another operation", async () => {
    // Two delimiters fit; the note of the first row holds a line break only «|» keeps in one record.
    const rows = [
      ["01/04/2026", "-10.00", "90.00", '"x\ny"'],
      ["02/04/2026", "-5.37", "84.63", "n"],
      ["03/04/2026", "100.00", "184.63", "n"],
      ["04/04/2026", "-20.11", "164.52", "n"],
      ["05/05/2026", "-3.33", "161.19", "n"],
      ["06/05/2026", "-42.75", "118.44", "n"],
      ["07/05/2026", "51.20", "169.64", "n"],
      ["08/05/2026", "-8.18", "161.46", "n"],
    ].map(([day, amount, balance, note], i) =>
      [`${day};${i + 1}.00;${"ABCDEFGH"[i]}`, day, `Shop ${i}`, amount, balance, note].join("|"),
    );
    const w = await world(encode(["Date;Sum;Info|Day|Text|Amount|Balance|Note", ...rows].join("\n")));
    expect(w.open()).toContain("null:delimiter");
    const row = 5;
    // The third operation, 100.00.
    expect(w.sealed().events.events.find((e) => e.row === row)!.description).toMatch(/^C\|/);
    w.decide({
      fileId: FILE,
      slot: `row:${FILE}:${row}`,
      decision: { kind: "row", fileId: FILE, row, action: "exclude" },
      decidedBy: "member",
      decidedAt: AT,
    } as Decided);
    const { result } = await w.answer({ set: { tables: { "1": { dateOrder: "dmy" } } } });
    // The same number is now the next operation.
    expect(w.sealed().events.events.find((e) => e.row === row)!.legs[0]!.amount).toBe("-20.11");
    expect(w.decisions()).toEqual([]);
    expect(result).toMatchObject({ decisionsCarried: 0, decisionsLost: [{ kind: "row", count: 1 }] });
  });
});

describe("ENG-07@engine FR 9: the answers route and the look", () => {
  /** Every field is proven but the status: nothing is asked, and the rows are to be looked at. */
  const NOTHING_ASKED = encode(
    [
      "Date;Description;Amount;Balance",
      "13.05.2026;Shop 0;-10.00;990.00",
      "14.05.2026;Shop 1;-5.00;985.00",
      "15.05.2026;Shop 2;100.00;1085.00",
      "16.05.2026;Shop 3;-20.00;1065.00",
      "17.05.2026;Shop 4;-7.00;1058.00",
      "18.05.2026;Shop 5;15.00;1073.00",
      "19.05.2026;Shop 6;-3.00;1070.00",
      "20.05.2026;Shop 7;-8.00;1062.00",
    ].join("\n"),
  );

  it("ENG-07@engine FR 9: an answer to nothing asked leaves the look in force", async () => {
    const w = await world(NOTHING_ASKED);
    expect(w.review().checks.engine).toMatchObject({ open: [], review: { reason: "not-covered" } });
    await w.answer({ set: { delimiter: ";" } });
    expect(w.stored()).toEqual({ delimiter: ";" });
    expect(w.review().checks.engine).toMatchObject({ open: [], review: { reason: "not-covered" } });
  });

  it("ENG-07@engine FR 9: an open encoding that changes only a name is no question answered", async () => {
    const named = NOTHING_ASKED.slice();
    named.set([0x80, 0x8a], named.lastIndexOf("o".charCodeAt(0)));
    const w = await world(named);
    expect(w.open()).toContain("null:encoding");
    expect(w.review().checks.engine).toMatchObject({ open: [], review: { reason: "not-covered" } });
    await w.answer({ set: { delimiter: ";" } });
    expect(w.review().checks.engine).toMatchObject({ open: [], review: { reason: "not-covered" } });
  });

  it("ENG-07@engine AC14: a table without a printed balance is looked at after the card too", async () => {
    const w = await world(AMBIGUOUS);
    await w.answer(DAY_FIRST);
    expect(w.review().checks.engine).toMatchObject({ open: [], review: { reason: "no-printed-figure" } });
    expect(w.sealed().engine!.status.groups.map((g) => g.status)).toEqual(["unverified"]);
    expect(readiness([w.review()], []).refusals.map(({ code }) => code)).not.toContain("engine-fields");
    expect(readiness([w.review()], []).refusals.map(({ code }) => code)).toContain("review-rows");
  });
});

describe("ENG-06@engine FR 7: the basis of a column's role", () => {
  const columns = async (w: Awaited<ReturnType<typeof world>>) =>
    (await w.view())!.reading.tables[0]!.columns;
  /** Words and numbers that must not leave, and enough rows for the balances to prove the amount. */
  const PROVEN = encode(
    [
      "Date;Description;Amount;Balance",
      "03.04.2026;Secretshop;-10.00;90.00",
      "05.04.2026;Secretname;-5.00;85.00",
      `07.04.2026;${IBAN};100.00;185.00`,
      `09.04.2026;${CARD};-1.00;184.00`,
      "11.04.2026;E;-2.00;182.00",
      "13.04.2026;F;-3.00;179.00",
      "15.04.2026;G;-4.00;175.00",
    ].join("\n"),
  );

  it("ENG-06@engine FR 7: a used column carries its basis, and no variant, rejected role or cell of the file", async () => {
    const w = await world(PROVEN);
    const read = await columns(w);
    expect(read.find((c) => c.header === "Amount")).toMatchObject({ role: "amount", basis: "proof" });
    for (const column of read)
      expect(Object.keys(column).sort()).toEqual(["basis", "because", "column", "header", "role"]);
    for (const secret of ["Secretshop", "Secretname", CARD, IBAN])
      expect(JSON.stringify(read)).not.toContain(secret);
  });

  it("ENG-06@engine FR 7: a role the person chose says «person»", async () => {
    const w = await world(PROVEN);
    const [table] = (await w.view())!.reading.tables;
    await w.answer({ set: { tables: { [table!.firstRecord]: { roles: { amount: 2, balance: 3 } } } } });
    expect((await columns(w)).find((c) => c.header === "Amount")).toMatchObject({
      role: "amount",
      basis: "person",
      because: "person-answer",
    });
  });

  it("ENG-06@engine FR 7: a reading stored before the basis was kept is shown with its roles alone", async () => {
    const w = await world(PROVEN);
    const old = w.sealed();
    for (const column of old.engine!.tables[0]!.columns as unknown as {
      basis?: string;
      because?: string;
    }[]) {
      delete column.basis;
      delete column.because;
    }
    (w.parse() as { rowsSealed: Uint8Array }).rowsSealed = encode(JSON.stringify(old));
    const read = await columns(w);
    expect(read.find((c) => c.header === "Amount")).toMatchObject({ role: "amount" });
    for (const column of read) expect(Object.keys(column).sort()).toEqual(["column", "header", "role"]);
  });
});

describe("ENG-08@engine FR 2: the sums of a variant's read", () => {
  it("ENG-08@engine FR 2: a very small sum is plain decimal text, never with an exponent", () => {
    const read = {
      record: 1,
      amount: "-1e-8",
      magnitude: "1e-8",
      fee: null,
      balance: "1.234",
      original: { amount: "2e-9" },
    };
    expect(plainMoney([read, null])).toEqual([
      {
        record: 1,
        amount: "-0.00000001",
        magnitude: "0.00000001",
        fee: null,
        balance: "1.234",
        original: { amount: "0.000000002" },
      },
      null,
    ]);
  });
});

describe("ENG-08@engine FR 2: what the view of a reading keeps and costs", () => {
  const withEngine = async (w: Awaited<ReturnType<typeof world>>, change: object) => {
    const sealed = w.sealed();
    const rows = encode(JSON.stringify({ ...sealed, engine: { ...sealed.engine!, ...change } }));
    await w.tx.upsertParse({ ...w.parse(), rowsSealed: rows });
  };

  it("ENG-08@engine FR 2: the words of a shown row keep only the last 4 of a card or an IBAN", async () => {
    const w = await world(AMBIGUOUS);
    const { report, tables } = w.sealed().engine!;
    const text = `Held ${CARD} ${IBAN}`;
    await withEngine(w, {
      report: report.map((line) => ({ ...line, text })),
      tables: tables.map((t) => ({ ...t, operations: t.operations.map((o) => ({ ...o, text })) })),
    });
    const { lines } = (await w.view())!.reading;
    expect(lines.length).toBeGreaterThan(0);
    for (const secret of [CARD, IBAN]) expect(JSON.stringify(lines)).not.toContain(secret);
  });

  it("ENG-08@engine FR 2: a sum with 18 decimals is shown whole, a card number read as a sum is not", async () => {
    const w = await world(AMBIGUOUS);
    const [first] = w.sealed().engine!.open;
    const read = {
      record: 1,
      amount: "-0.123456789012345678",
      magnitude: "1e-13",
      fee: `${CARD}.5`,
      balance: CARD,
    };
    await withEngine(w, { open: [{ ...first!, variants: [{ answers: {}, reads: [read] }] }] });
    const [got] = (await w.view())!.reading.open[0]!.variants[0]!.reads as (typeof read)[];
    expect(got).toMatchObject({
      amount: "-0.123456789012345678",
      magnitude: "0.0000000000001",
      balance: "…1111",
    });
    expect(got!.fee).not.toContain(CARD);
  });

  it("ENG-08@engine FR 2: counting the rows of many tables reads each line a fixed number of times", () => {
    let reads = 0;
    const counted = <T extends object>(value: T): T =>
      new Proxy(value, { get: (of, key) => (reads++, Reflect.get(of, key)) });
    const many = 500;
    const tables = Array.from({ length: many }, (_, at) =>
      counted({ firstRecord: at * 3 + 1, operations: [] }),
    );
    const report = Array.from({ length: many * 3 }, (_, at) =>
      counted({ class: "operation", record: at + 1 }),
    );
    expect(new Set(rowCounts({ tables, report } as unknown as Parameters<typeof rowCounts>[0]))).toEqual(
      new Set([3]),
    );
    // Table by table it would be hundreds of reads for each line.
    expect(reads).toBeLessThan(10 * (tables.length + report.length));
  });
});
