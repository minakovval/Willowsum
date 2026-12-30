// ENG-07@engine: defects noted in issues, reproduced with invented data.
import { describe, expect, it } from "vitest";

import {
  isolatedStatementParser,
  statementOfEngine,
  type EngineReading,
  type StatementChecks,
} from "../../file-parsers/index.ts";
import { decide } from "./decisions.ts";
import { holdsOf } from "./engine-read.ts";
import { carryReread, sameMismatch } from "./reread-decisions.ts";
import { slotOf, type Decided, type DecisionInput, type FileReview } from "./review.ts";

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const BATCH = id(9);
const ENGINE = { open: [], systemAnswered: 0, review: { reason: "check-failed", rows: [2] } };

const review = (n: number, checks: object = {}): FileReview =>
  ({
    batchFileId: id(n),
    batchId: BATCH,
    accountId: null,
    accountCurrency: null,
    suggestedAccountId: null,
    checks: {
      currency: null,
      controls: [],
      flags: [],
      clarifications: [],
      signs: { rows: [], unconfirmed: [], card: null },
      bounds: { start: null, end: null, opening: null, closing: null, currency: null },
      account: { status: "match", reasons: [] },
      ...checks,
    } as unknown as StatementChecks,
  }) as unknown as FileReview;

function batch(...reviews: FileReview[]) {
  const space = { on: true };
  const files = new Map(reviews.map((r) => [r.batchFileId, r]));
  const slots = new Map<string, Decided>();
  const tx = {
    lockBatch: async () => ({ id: BATCH, state: "parsed" }),
    files: async () => [...files.keys()].map((k, i) => ({ id: k, fileId: "f", position: i + 1 })),
    failedParses: async () => [],
    parses: async () => [...files.keys()].map((k) => ({ batchFileId: k, parseId: id(7), state: "parsed" })),
    reviews: async () => [...files.values()],
    upsertReview: async (r: FileReview) => void files.set(r.batchFileId, r),
    previousStatement: async () => null,
    decisions: async (_: string, page?: { slots?: readonly string[] }) =>
      [...slots.values()].filter((d) => !page?.slots || page.slots.includes(d.slot)),
    upsertDecision: async (_: string, d: Decided) => void slots.set(d.slot, d),
    dropDecisions: async (_: string, fileId: string) => {
      for (const [k, d] of slots) if (d.fileId === fileId) slots.delete(k);
    },
    updateBatch: async () => undefined,
    enqueueHandOff: async () => undefined,
  };
  const deps = { now: () => new Date(0), newId: () => id(7) } as never;
  return {
    send: (...inputs: DecisionInput[]) =>
      decide(
        deps,
        tx as never,
        id(8),
        BATCH,
        inputs,
        undefined,
        undefined,
        undefined,
        new Map([[id(1), new Set([2])]]) as never,
        async () => space.on,
      ),
    space,
    stored: (d: DecisionInput) => slots.get(slotOf(d))?.decision,
    all: () => [...slots.values()],
  };
}

const looked: DecisionInput = { kind: "rows-reviewed", fileId: id(1), parseId: id(7) };
const own = (n: number, more: object) =>
  ({ kind: "file-account", fileId: id(n), account: "own", ...more }) as DecisionInput;
const create = (n: number) => own(n, { action: "create", name: "Рахунок", currency: "EUR" });
const merge = (n: number, into: number) => own(n, { action: "merge", intoFile: id(into) });
const decided = (input: DecisionInput): Decided =>
  ({
    slot: slotOf(input),
    fileId: id(1),
    decision: input,
    decidedBy: "m",
    decidedAt: new Date(0),
  }) as Decided;

describe("ENG-07@engine FR 14: the look at the rows", () => {
  it("noted 2: a row decision after «Я переглянув рядки» removes the mark", async () => {
    const b = batch(review(1, { engine: ENGINE }));
    await b.send(looked);
    await b.send({ kind: "row", fileId: id(1), row: 2, action: "exclude" });
    expect(b.stored(looked)).toBeUndefined();
  });

  it.each(["flip-sign", "exclude"] as const)(
    "noted 2: the group decision «%s» after the look removes the mark",
    async (action) => {
      const b = batch(review(1, { engine: ENGINE }));
      await b.send(looked);
      await b.send({ kind: "group", fileId: id(1), group: "review", action });
      expect(b.stored(looked)).toBeUndefined();
    },
  );

  it("noted 2: a group decision of the whole batch removes the mark of every file looked at", async () => {
    const b = batch(review(1, { engine: ENGINE }));
    await b.send(looked);
    await b.send({ kind: "group", fileId: null, group: "review", action: "exclude" });
    expect(b.stored(looked)).toBeUndefined();
  });

  it("noted 2: a look sent after a whole-batch change keeps only the mark of its own file", async () => {
    const b = batch(review(1, { engine: ENGINE }), review(2, { engine: ENGINE }));
    const second: DecisionInput = { kind: "rows-reviewed", fileId: id(2), parseId: id(7) };
    await b.send(looked, second);
    await b.send({ kind: "group", fileId: null, group: "review", action: "exclude" }, looked);
    expect(b.stored(looked)).toBeDefined();
    expect(b.stored(second)).toBeUndefined();
  });

  it("noted 2: the group decision «accept» keeps the mark", async () => {
    const b = batch(review(1, { engine: ENGINE }));
    await b.send(looked);
    await b.send({ kind: "group", fileId: id(1), group: "review", action: "accept" });
    expect(b.stored(looked)).toBeDefined();
  });
});

describe("ENG-08@engine FR 10: the reading a decision was made on", () => {
  it("noted 4: «Я переглянув рядки» of a new-engine file without parseId is refused", async () => {
    const b = batch(review(1, { engine: ENGINE }));
    await expect(b.send({ kind: "rows-reviewed", fileId: id(1) })).rejects.toMatchObject({
      issue: "PARSE_ID_REQUIRED",
    });
  });
});

describe("IMP-17@engine FR 1: «Лишити як є» with several currencies", () => {
  it("noted 3: another difference of the second currency is another mismatch", async () => {
    const bytes = new TextEncoder().encode(
      ["Date;Description;Amount", "13.05.2026;A;-10.00", "14.05.2026;B;-5.00"].join("\n"),
    );
    const parser = isolatedStatementParser();
    const old = await parser.parse(bytes);
    const read = await parser.readEngine(
      () => Promise.resolve(bytes),
      { uploadedOn: "2026-07-01", account: { id: "acc", currency: "EUR", holds: "money" } },
      {},
    );
    const group = read.status.groups[0]!;
    const off = (value: string) => ({
      ...group,
      status: "mismatch" as const,
      difference: { ...group.difference, kind: "closing-balance", value },
    });
    const made = (second: string) => {
      const reading = {
        ...read,
        status: { ...read.status, status: "mismatch", groups: [off("-1"), off(second)] },
      } as unknown as EngineReading;
      const { parsed } = statementOfEngine(old, reading, "money");
      return { batchFileId: id(1), checks: parsed.checks } as unknown as FileReview;
    };
    expect(sameMismatch(made("-2"), made("-900"))).toBe(false);
  });
});

describe("ENG-05@engine FR 10: decisions a re-read removes are audited", () => {
  it("noted 5: a new-engine file read again by the old engine reports the person's decisions as lost", () => {
    const before = review(1, { engine: ENGINE });
    const after = review(1);
    const choice = decided({ kind: "row", fileId: id(1), row: 2, action: "exclude" });
    const { carried, lost } = carryReread(before, after, [before], [choice], [], new Set());
    expect([...carried, ...lost]).toEqual([choice]);
  });
});

describe("ENG-08@engine FR 4: «Розділити» and «Об'єднати» answer only about the accounts", () => {
  it("noted 7: the create of «Розділити» is no answer that the file is money's", async () => {
    const b = batch(review(1), review(2));
    await b.send(create(1), merge(2, 1));
    await b.send(create(1), create(2));
    expect(holdsOf(id(1), null, false, b.all())).toBeNull();
  });

  it("noted 7: the create of «Об'єднати» is no answer that the file is money's", async () => {
    const b = batch(review(1), review(2));
    await b.send(create(1), merge(2, 1));
    expect(holdsOf(id(1), null, false, b.all())).toBeNull();
  });
});

describe("ENG-07@engine FR 14: a look given after the row decision", () => {
  it("noted 2: «Я переглянув рядки» sent with a row decision, after it, stays", async () => {
    const b = batch(review(1, { engine: ENGINE }));
    await b.send({ kind: "row", fileId: id(1), row: 2, action: "exclude" }, looked);
    expect(b.stored(looked)).toBeDefined();
  });
});

describe("ENG-08@engine FR 10: a balance choice names its reading", () => {
  it("noted 4: a balance choice of a new-engine file without parseId is refused", async () => {
    const b = batch(review(1, { engine: ENGINE }));
    await expect(b.send({ kind: "balance", fileId: id(1), choice: "keep" })).rejects.toMatchObject({
      issue: "PARSE_ID_REQUIRED",
    });
    expect(b.all()).toEqual([]);
  });
});

describe("IMP-17@engine FR 1: what «Лишити як є» was said of", () => {
  const made = (checks: object) =>
    review(1, { engine: ENGINE, bounds: { closing: "1.00", currency: "EUR" }, ...checks });
  const mismatch = (group: number) => ({ group, currency: "EUR", kind: "closing-balance", value: "-1" });

  it("noted 3: another difference of an account's balance is another mismatch", () => {
    const of = (difference: string) =>
      made({ accountBalances: [{ key: "a", status: "mismatch", difference, row: 2, breaks: [] }] });
    expect(sameMismatch(of("-1"), of("-2"))).toBe(false);
    expect(sameMismatch(of("-1"), of("-1"))).toBe(true);
  });

  it("noted 3: a choice saved without the list holds only while there is one difference", () => {
    const saved = made({ engine: ENGINE });
    const now = (...groups: number[]) => made({ engine: { ...ENGINE, mismatches: groups.map(mismatch) } });
    expect(sameMismatch(saved, now(0))).toBe(true);
    expect(sameMismatch(saved, now(0, 1))).toBe(false);
  });
});

describe("ENG-08@engine FR 16: nothing is put into a file of the engine that is off", () => {
  it("noted 10: an old file is not merged into a new-engine file", async () => {
    const b = batch(review(1), review(2, { engine: ENGINE }));
    b.space.on = false;
    await expect(b.send(merge(1, 2))).rejects.toMatchObject({ issue: "read-again" });
    expect(b.all()).toEqual([]);
  });

  it("noted 10: a skipped new-engine file is not taken back", async () => {
    const b = batch(review(1), review(2, { engine: ENGINE }));
    await b.send(own(2, { action: "skip" }));
    b.space.on = false;
    await expect(b.send(create(2))).rejects.toMatchObject({ issue: "read-again" });
  });
});
