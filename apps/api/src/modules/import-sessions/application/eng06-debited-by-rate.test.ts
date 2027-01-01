// ENG-06@engine FR 9, edge case 13 and IMP-06@engine FR 3, AC 5: the debited sum a file does not print is calculated at the
// app's rate, from the parse step to the review rows. Every file and rate here is invented.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { isolatedStatementParser, type EngineAnswers, type EngineReading } from "../../file-parsers/index.ts";
import type { BatchFile, BatchHandOff } from "./batches.ts";
import { readAtRates, type DailyRates } from "./debited-by-rate.ts";
import {
  ParseRefused,
  runParse,
  type FileParse,
  type ParseBatchesTx,
  type ParsePorts,
  type SealedParse,
} from "./parse.ts";
import { AnswersRefused, reopenedByAccount } from "./engine-answers.ts";
import { applyAnswers, createReparseGate, type AnswersRequest, type ReparseContext } from "./reparse.ts";
import { reviewRows, reviewRowsOf } from "./review-rows.ts";
import { readiness, type Decided, type FileReview } from "./review.ts";

const HOUSEHOLD = "00000000-0000-4000-8000-000000000001";
const BATCH = "00000000-0000-4000-8000-000000000002";
const FILE = "00000000-0000-4000-8000-000000000003";
const ACCOUNT = "00000000-0000-4000-8000-000000000005";
const AT = new Date("2026-07-01T10:00:00Z");
const parser = isolatedStatementParser();
// Each reading starts a fresh worker that loads the code again (~0.5–1 s, more under CI's coverage), and a reading is a
// pure function of what it is given: the same one is made once in this file and copied to each test that asks again.
const readings = new Map<string, Promise<unknown>>();
const once = async <T>(given: readonly unknown[], read: () => Promise<T>): Promise<T> => {
  const key = JSON.stringify(given);
  if (!readings.has(key)) readings.set(key, read());
  return structuredClone(await readings.get(key)) as T;
};

/** A card statement: the GBP purchase prints no sum of the account. */
const lines = (...rows: string[]) =>
  new TextEncoder().encode(
    ["Date;Description;Original amount;Original currency;Billing amount", ...rows].join("\n"),
  );
const CARD = lines(
  "13.04.2026;a;-12,00;EUR;-12,00",
  "14.04.2026;b;-12,00;GBP;",
  "15.04.2026;c;-7,00;EUR;-7,00",
);
const PRINTED = lines("13.04.2026;a;-12,00;EUR;-12,00", "14.04.2026;b;-12,00;GBP;-14,10");

interface World {
  bytes: Uint8Array;
  on: boolean;
  state: string;
  /** The app's rate of EUR by operation date: the rate and the date it is of. */
  rates: Record<string, readonly [string, string]>;
  ratesFail: boolean;
}

/** One batch of one file, with everything written to it. */
async function world(bytes: Uint8Array, initial: Partial<World> = {}) {
  const own: World = {
    bytes,
    on: true,
    state: "processing",
    rates: { "2026-04-14": ["1.17", "2026-04-14"] },
    ratesFail: false,
    ...initial,
  };
  const asked: Parameters<DailyRates>[0][number][][] = [];
  let reads = 0;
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
    enqueueParse: () => {},
    engineAnswers: () => answers,
    saveEngineAnswers: (_batch: string, _file: string, sealed: Uint8Array) => {
      writes.push("answers");
      answers = sealed;
    },
    dropEngineAnswers: () => {
      answers = null;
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
    account: async (_household, account) =>
      account === ACCOUNT ? { currencies: ["EUR"], kind: "current" } : null,
    parse: (_household, from, options, statement) =>
      once(["parse", [...from], options, statement], () => parser.parse(from, options, statement)),
    seal: async (_household, purpose, plain) => {
      purposes.push(purpose);
      return plain;
    },
    open: async (_household, _purpose, sealed) => sealed,
    recordUse: async () => {},
    newEngine: async () => own.on,
    rates: async (requests) => {
      asked.push([...requests]);
      if (own.ratesFail) throw new Error("rates are down");
      return requests.map(({ from, to, date }) => {
        const found = own.rates[date];
        return found
          ? { base: from, quote: to, rate: new Decimal(found[0]), date: found[1], source: "NBU" }
          : null;
      });
    },
    readEngine: (from, input, given) => {
      reads += 1;
      return once(["engine", [...from], input, given], () =>
        parser.readEngine(() => Promise.resolve(from), input, given),
      );
    },
    readBoth: (_household, from, statement, input, given) => {
      reads += 1;
      return once(["both", [...from], statement, input, given], () =>
        parser.readBoth(() => Promise.resolve(from), statement, input, given),
      );
    },
  };
  const ctx: ReparseContext = {
    deps,
    run: (work) => work(tx),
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
  const events = () => sealed().events.events;
  return {
    own,
    asked,
    audit,
    events,
    sealed,
    review: () => reviews[0]!,
    reads: () => reads,
    stored: () => (answers ? (JSON.parse(new TextDecoder().decode(answers)) as unknown) : null),
    answer: (change: Omit<AnswersRequest, "parseId">) =>
      applyAnswers(ctx, "member", BATCH, FILE, { parseId: parse.parseId, ...change }),
    rows: async () => (await reviewRowsOf(tx as never, ctx.open, BATCH, FILE, { limit: 100, after: 0 })).rows,
  };
}

/** The person's answer to the one question of the file: the billed column is the amount, in the account's money. */
const BILLED = {
  set: {
    tables: {
      "1": {
        roles: { amount: 4, balance: null },
        currency: { kind: "one", code: "EUR" },
        direction: [{ field: "table", value: "as-marked" }],
      },
    },
  },
} as const;
const typed = (value: string) => ({ set: { tables: { "1": { debited: [{ record: 2, value }] } } } });

async function answered(bytes = CARD, initial: Partial<World> = {}) {
  const w = await world(bytes, initial);
  await w.answer(BILLED);
  return w;
}
const gbp = (w: Awaited<ReturnType<typeof world>>) => w.events().find((event) => event.row === 3)!;
const amounts = (w: Awaited<ReturnType<typeof world>>) => w.events().map((e) => e.legs[0]?.amount ?? null);

describe("a debited sum calculated at the app's rate", () => {
  it("IMP-06@engine AC5: 12.00 GBP at 1.17 is 14.04 EUR with the rate date and 12.00 GBP beside", async () => {
    const w = await answered();
    expect(gbp(w)).toMatchObject({
      currency: "EUR",
      legs: [{ amount: "-14.04", currency: "EUR" }],
      original: { amount: "12", currency: "GBP" },
      rateDate: "2026-04-14",
      flags: [],
    });
    const row = (await w.rows()).find((r) => r.row === 3)!;
    expect(row).toMatchObject({
      state: "ok",
      byRate: { rateDate: "2026-04-14", original: { amount: "12", currency: "GBP" } },
    });
    expect((await w.rows()).filter((r) => r.byRate)).toHaveLength(1);
    // Rates are public data: only the codes and the date go to them.
    expect(w.asked.at(-1)).toEqual([{ from: "GBP", to: "EUR", date: "2026-04-14" }]);
  });

  it("ARC-06@poc FR 4: no time for the reading with the rate — the sums stay asked, nothing is calculated", async () => {
    const input = { uploadedOn: "2026-07-01", country: null, account: null, previous: null };
    const first = await parser.readEngine(() => Promise.resolve(CARD), input as never, BILLED.set);
    const rates: DailyRates = async (requests) =>
      requests.map(({ from, to, date }) => ({
        base: from,
        quote: to,
        rate: new Decimal("1.17"),
        date,
        source: "NBU",
      }));
    const fail = (error: Error) => () => Promise.reject(error);
    const got = await readAtRates(
      rates,
      first,
      BILLED.set,
      fail(new ParseRefused("BACKGROUND_PARSE_TIMEOUT")),
    );
    expect(got).toBe(first);
    await expect(readAtRates(rates, first, BILLED.set, fail(new ParseRefused("CORRUPTED")))).rejects.toThrow(
      "CORRUPTED",
    );
  });

  it("ENG-06@engine FR 9: the nearest previous rate is told by its own date, rounded half to even", async () => {
    const w = await answered(CARD, { rates: { "2026-04-14": ["1.17125", "2026-04-10"] } });
    expect(gbp(w)).toMatchObject({ legs: [{ amount: "-14.06" }], rateDate: "2026-04-10" });
  });

  describe("ENG-05@engine FR 12: a skipped account when a sum is typed", () => {
    const book = new TextEncoder().encode(
      [
        "Date;Description;Original amount;Original currency;Billing amount;Account",
        "13.04.2026;t;-12,00;GBP;;00111111",
        "14.04.2026;e;-20,00;EUR;-20,00;00222222",
        "15.04.2026;e;-21,00;GBP;;00222222",
        "16.04.2026;s;-7,00;EUR;-7,00;00333333",
      ].join("\n"),
    );
    const accounts = { split: "several", owners: { "1": "skip" } } as const;
    const debited = (record: number, value: string) => ({
      set: { tables: { "1": { debited: [{ record, value }] } } },
    });
    const skipping = async () => {
      const w = await world(book, { rates: {} });
      await w.answer({ set: { ...BILLED.set, accounts } } as Omit<AnswersRequest, "parseId">);
      return w;
    };
    const skipped = (w: Awaited<ReturnType<typeof world>>) =>
      w.sealed().engine!.blocks.flatMap(({ last4, owner }) => (owner.value === "skip" ? [last4] : []));

    it("the skip is of the account it was given to", async () => {
      expect(skipped(await skipping())).toEqual(["3333"]);
    });

    it("a sum of an account already told moves no number: the skip stays", async () => {
      const w = await skipping();
      await w.answer(debited(3, "-21.00"));
      expect(skipped(w)).toEqual(["3333"]);
    });

    it("a sum that makes one more account: the skip never passes to another, it is asked again", async () => {
      const w = await skipping();
      const { result } = await w.answer(debited(1, "-14.00"));
      expect(result.reopened).toEqual([{ table: null, field: "owners" }]);
      expect(skipped(w)).toEqual([]);
      expect(amounts(w)).toEqual(["-14", "-20", null, "-7"]);
      expect(w.sealed().engine!.blocks.every(({ owner }) => owner.basis === "open")).toBe(true);
    });
  });

  it("ENG-05@engine FR 12: the owners are asked again with a typed sum that another currency drops", () => {
    const accounts = { split: "several", owners: { "1": "skip" } } as const;
    const row = { record: 1, value: "-14.00" };
    const was = { currency: "EUR", holds: null };
    const now = { currency: "USD", holds: null };
    const left = reopenedByAccount({ accounts, tables: { "1": { debited: [row] } } }, was, now);
    expect(left.answers).toEqual({ accounts: { split: "several" } });
    // Nothing typed is dropped: no number moves.
    expect(reopenedByAccount({ accounts }, was, now).answers).toEqual({ accounts });
  });

  it("ENG-06@engine FR 9: a rate date is the app's to say: a client's answer with one is refused", async () => {
    const w = await answered();
    const claimed = { record: 2, value: "-99.00", rateDate: "2026-04-14" };
    await expect(w.answer({ set: { tables: { "1": { debited: [claimed] } } } })).rejects.toThrow(
      AnswersRefused,
    );
    expect(gbp(w)).toMatchObject({ legs: [{ amount: "-14.04" }] });
  });

  it("ENG-06@engine edge case 13: with no rate the row is no operation, stays visible and takes a typed sum", async () => {
    const w = await answered(CARD, { rates: {} });
    expect(gbp(w)).toMatchObject({ legs: [], flags: expect.arrayContaining(["amount-unreadable"]) });
    expect(gbp(w)).not.toHaveProperty("rateDate");
    expect((await w.rows()).find((r) => r.row === 3)).toMatchObject({ state: "error" });
    expect(w.sealed().engine!.report).toContainEqual(
      expect.objectContaining({ record: 2, reason: "no-account-amount" }),
    );
    await w.answer(typed("-14.50"));
    expect(gbp(w)).toMatchObject({ legs: [{ amount: "-14.5", currency: "EUR" }] });
  });

  it("IMP-06@engine FR 3: a rate service that fails does not fail the file", async () => {
    const w = await answered(CARD, { ratesFail: true });
    expect(amounts(w)).toEqual(["-12", null, "-7"]);
  });

  it("ENG-06@engine FR 9: a sum the person typed wins and carries no mark", async () => {
    const w = await answered();
    const asked = w.asked.length;
    await w.answer(typed("-14.50"));
    expect(gbp(w)).toMatchObject({ legs: [{ amount: "-14.5" }] });
    expect(gbp(w)).not.toHaveProperty("rateDate");
    expect((await w.rows()).filter((r) => r.byRate)).toEqual([]);
    expect(w.asked).toHaveLength(asked);
  });

  it("ENG-06@engine FR 9: a calculated sum is no answer: not stored, not audited, calculated at every read", async () => {
    const w = await answered();
    expect(w.stored()).toEqual(BILLED.set);
    w.own.rates = { "2026-04-14": ["1.2", "2026-04-14"] };
    const { handOffs } = await w.answer({ set: { tables: { "1": { dateOrder: "dmy" } } } });
    expect(gbp(w)).toMatchObject({ legs: [{ amount: "-14.4" }] });
    expect(JSON.stringify([handOffs, w.audit])).not.toContain("debited");
    expect(JSON.stringify(w.stored())).not.toContain("debited");
  });

  it("ENG-07@engine FR 9: a calculated sum forces no review and proves nothing", async () => {
    const w = await answered();
    expect(w.sealed().engine!.status.status).not.toMatch(/^verified/);
    expect(w.sealed().engine!.review).toBe(false);
    expect((await w.rows()).map((r) => r.state)).toEqual(["ok", "ok", "ok"]);
  });

  // The bank debited 14.10 for the GBP purchase: 66.90 is the true closing balance.
  describe.each(["1.17", "1.175"])("with a rate of %s that is not the bank's", (rate) => {
    const rates = { "2026-04-14": [rate, "2026-04-14"] } as const;
    const above = (...rows: string[]) =>
      new TextEncoder().encode([...rows, new TextDecoder().decode(CARD)].join("\n"));

    it("ENG-06@engine FR 9: the bank's totals are neither proven nor broken by a calculated sum", async () => {
      const w = await world(above("Opening balance;100,00", "Closing balance;66,90"), { rates });
      await w.answer({ set: { tables: { "3": BILLED.set.tables["1"] } } });
      expect(w.events().filter((event) => event.rateDate)).toHaveLength(1);
      expect(w.sealed().engine!.status.groups).toMatchObject([{ status: "unverified" }]);
    });

    const opened = async () => {
      const w = await world(above("Opening balance;100,00"), { rates });
      const table = String(w.sealed().engine!.tables[0]!.firstRecord);
      await w.answer({ set: { tables: { [table]: BILLED.set.tables["1"] } } });
      return { w, table };
    };

    it("ENG-07@engine FR 12: with a calculated sum no balance is asked for", async () => {
      const { w } = await opened();
      expect(w.events().filter((event) => event.rateDate)).toHaveLength(1);
      expect(w.sealed().engine!.balanceEntry).toBeNull();
    });

    it("ENG-07@engine FR 12: a typed balance is neither proven nor broken by a calculated sum", async () => {
      const { w } = await opened();
      await w.answer({ set: { balance: { closing: "66.90", opening: "100.00" } } }).catch(() => {});
      expect(w.sealed().engine!.status.status).toBe("unverified");
    });

    it("ENG-07@engine FR 12: the bank's own sum typed: the balance is offered again", async () => {
      const { w, table } = await opened();
      const debited = [{ record: Number(table) + 1, value: "-14.50" }];
      await w.answer({ set: { tables: { [table]: { debited } } } });
      expect(w.sealed().engine!.balanceEntry).not.toBeNull();
    });
  });

  it("ENG-06@engine FR 9: a sum that rounds to nothing is none, and takes no other row's away", async () => {
    const two = lines(
      "13.04.2026;a;-12,00;EUR;-12,00",
      "14.04.2026;b;-12,00;GBP;",
      "15.04.2026;c;-7,00;GBP;",
    );
    const rates = { "2026-04-14": ["1.17", "2026-04-14"], "2026-04-15": ["0.0001", "2026-04-15"] } as const;
    expect(amounts(await answered(two, { rates }))).toEqual(["-12", "-14.04", null]);
  });

  it("ENG-06@engine FR 9: calculated sums the reading refuses never cost the person's own", async () => {
    const row = { record: 2, amount: new Decimal("-12"), currency: "GBP", date: "2026-04-14", into: "EUR" };
    const first = {
      refused: null,
      tables: [{ firstRecord: 1, byRate: [row] }],
      rejected: [],
      status: { groups: [] },
    } as unknown as EngineReading;
    // The whole list of the table is refused, the sums the person typed in it too.
    const rejected = [{ code: "ANSWER_INVALID", table: 1, field: "debited" }];
    const rates: DailyRates = async (requests) =>
      requests.map(({ from, to, date }) => ({
        base: from,
        quote: to,
        rate: new Decimal("1.17"),
        date,
        source: "NBU",
      }));
    let reads = 0;
    const read = async () => ({ ...first, rejected: (reads++, rejected) });
    expect(await readAtRates(rates, first, {}, read)).toBe(first);
    expect(reads).toBe(1);
  });

  it("IMP-06@engine FR 3: a sum typed over a calculated one in the review carries no mark", async () => {
    const w = await answered();
    const review = w.review();
    const event = gbp(w);
    const marked = (e: object) =>
      reviewRows([e as typeof event], w.sealed().analysis, review, [], readiness([review], []).files[0]!)[0]!
        .byRate;
    expect(marked(event)).toMatchObject({ rateDate: "2026-04-14" });
    expect(marked({ ...event, typed: { fields: { amount: "-15.00" }, read: event } })).toBeUndefined();
  });

  it("ENG-06@engine FR 9: the file is read once more only where there is something to calculate", async () => {
    const readsOf = async (file: Uint8Array) => {
      const w = await world(file);
      const before = w.reads();
      await w.answer(BILLED);
      return { reads: w.reads() - before, asked: w.asked };
    };
    const printed = await readsOf(PRINTED);
    expect(printed.asked).toEqual([]);
    expect((await readsOf(CARD)).reads).toBe(printed.reads + 1);
  });

  it("ENG-06@engine FR 9: with the new engine's port off no rate is asked", async () => {
    const w = await world(CARD, { on: false });
    expect(w.reads()).toBe(0);
    expect(w.asked).toEqual([]);
    expect(w.events().some((event) => "rateDate" in event)).toBe(false);
  });
});

describe("ENG-06@engine FR 9: how the rates are asked", () => {
  const table = (firstRecord: number, dates: readonly string[]) => ({
    firstRecord,
    byRate: dates.map((date, at) => ({
      record: firstRecord + at,
      date,
      amount: "-12",
      currency: "GBP",
      into: "EUR",
    })),
  });

  it("ENG-06@engine FR 9: once per currency pair and day; a list too long for an answer is not asked about", async () => {
    const tables = [
      table(1, ["2026-04-14", "2026-04-15", "2026-04-14"]),
      table(2000, Array<string>(1001).fill("2026-04-16")),
    ];
    const first = { refused: null, rejected: [], tables, status: { status: "unverified", groups: [] } };
    const asked: string[] = [];
    const given: EngineAnswers[] = [];
    await readAtRates(
      async (requests) => {
        asked.push(...requests.map(({ date }) => date));
        return requests.map(({ from, to, date }) => ({
          base: from,
          quote: to,
          rate: new Decimal("1.17"),
          date,
          source: "NBU",
        }));
      },
      first as unknown as EngineReading,
      {},
      async (answers) => {
        given.push(answers);
        return first as unknown as EngineReading;
      },
    );
    expect(asked).toEqual(["2026-04-14", "2026-04-15"]);
    expect(Object.keys(given[0]!.tables!)).toEqual(["1"]);
    expect(given[0]!.tables!["1"]!.debited).toHaveLength(3);
  });
});
