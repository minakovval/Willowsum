import { describe, expect, it } from "vitest";
import { OWN_ACCOUNT } from "./account-ids.ts";
import { recordChecks } from "./decisions.ts";
import { rereadForKind } from "./parse.ts";
import type { DecisionInput } from "./review.ts";

/**
 * IMP-08@main-flows FR 3, FR 7: «Файли» asks no account, so a file that names none is parsed with none. A card's or a
 * loan's debt is printed positive and is read as a debt only when the file is read for that account — so «Рахунки»
 * binding the file to such an account (`own` / «Це мій наявний») reads it again and keeps the decision. Synthetic ids.
 */
const BATCH = "00000000-0000-4000-8000-00000000000b";
const FILE = "00000000-0000-4000-8000-0000000000f1";
const LOAN = "00000000-0000-4000-8000-0000000000a1";
const NOW = new Date(0);

const CARD2 = "00000000-0000-4000-8000-0000000000a2";
const own: DecisionInput = {
  kind: "file-account",
  account: OWN_ACCOUNT,
  fileId: FILE,
  action: "existing",
  accountId: LOAN,
};

function fake(reviewAccount: string | null = null, parseState = "parsed") {
  const log = {
    parses: [] as { accountId: string | null; state: string }[],
    jobs: 0,
    states: [] as string[],
  };
  const tx = {
    lockBatch: async () => ({ id: BATCH, state: "parsed" }),
    reviews: async () => [{ batchFileId: FILE, accountId: reviewAccount }],
    lockParse: async () => ({
      batchFileId: FILE,
      batchId: BATCH,
      state: parseState,
      accountId: null,
      recipeId: null,
    }),
    parsesInLastHour: async () => 0,
    upsertParse: async (p: { accountId: string | null; state: string }) => void log.parses.push(p),
    enqueueParse: async () => void (log.jobs += 1),
    updateBatch: async (_: string, state: string) => (log.states.push(state), { id: BATCH, state }),
    enqueueHandOff: async () => undefined,
  };
  return { tx: tx as never, log };
}
const deps = {
  now: () => NOW,
  newId: () => "00000000-0000-4000-8000-0000000000c1",
  engineVersion: "t",
} as never;

describe("IMP-08@main-flows FR 7: a file bound on «Рахунки» to a card or a loan is read again for it", () => {
  it("IMP-08@main-flows FR 7: «Це мій наявний» with a loan or a card queues one parse for the account; a current account queues none", async () => {
    const a = fake();
    const out = await rereadForKind(deps, a.tx, "u", BATCH, [own], new Map([[LOAN.toLowerCase(), "loan"]]));
    expect(out).toHaveLength(1);
    expect(a.log.parses).toEqual([expect.objectContaining({ accountId: LOAN, state: "pending" })]);
    expect(a.log.jobs).toBe(1);
    expect(a.log.states).toEqual(["processing"]);
    const b = fake();
    expect(
      await rereadForKind(deps, b.tx, "u", BATCH, [own], new Map([[LOAN.toLowerCase(), "current"]])),
    ).toEqual([]);
    expect(b.log.jobs).toBe(0);
  });

  it("IMP-08@main-flows FR 7: a file already bound, another decision and «Створити рахунок» queue nothing", async () => {
    const kinds = new Map([[LOAN.toLowerCase(), "credit-card"]]);
    const bound = fake(CARD2);
    expect(await rereadForKind(deps, bound.tx, "u", BATCH, [own], kinds)).toEqual([]);
    const create = fake();
    expect(await rereadForKind(deps, create.tx, "u", BATCH, [{ ...own, action: "create" }], kinds)).toEqual(
      [],
    );
    expect(await rereadForKind(deps, create.tx, "u", BATCH, [{ ...own, account: "a1" }], kinds)).toEqual([]);
    expect(create.log.jobs).toBe(0);
  });

  it("IMP-08@main-flows FR 7: a file whose read for the account is refused or still pending is not queued again", async () => {
    for (const state of ["refused", "pending"]) {
      const f = fake(null, state);
      const kinds = new Map([[LOAN.toLowerCase(), "loan"]]);
      expect(await rereadForKind(deps, f.tx, "u", BATCH, [own], kinds)).toEqual([]);
      expect(f.log.jobs).toBe(0);
    }
  });

  it("IMP-05 FR 10: a file bound by its own decision to a card is read again for none when the choice is a current account, «Створити рахунок» or «Пропустити»", async () => {
    const kinds = new Map([
      [LOAN.toLowerCase(), "loan"],
      [CARD2, "current"],
    ]);
    const choices: DecisionInput[] = [
      { ...own, accountId: CARD2 },
      { ...own, action: "create", name: "N", currency: "UAH" },
      { ...own, action: "skip" },
    ];
    for (const choice of choices) {
      const f = fake(LOAN);
      const out = await rereadForKind(deps, f.tx, "u", BATCH, [choice], kinds, new Set([FILE]));
      expect(out).toHaveLength(1);
      expect(f.log.parses).toEqual([expect.objectContaining({ accountId: null, state: "pending" })]);
      expect(f.log.jobs).toBe(1);
    }
    // not by its own decision: never unbound
    const other = fake(LOAN);
    expect(await rereadForKind(deps, other.tx, "u", BATCH, [{ ...own, action: "skip" }], kinds)).toEqual([]);
    expect(other.log.jobs).toBe(0);
  });

  it("IMP-05 FR 10: a file bound by its own decision to a card is read again for the other card, and not for the same one", async () => {
    const kinds = new Map([
      [LOAN.toLowerCase(), "credit-card"],
      [CARD2, "credit-card"],
    ]);
    const f = fake(LOAN);
    const out = await rereadForKind(
      deps,
      f.tx,
      "u",
      BATCH,
      [{ ...own, accountId: CARD2 }],
      kinds,
      new Set([FILE]),
    );
    expect(out).toHaveLength(1);
    expect(f.log.parses).toEqual([expect.objectContaining({ accountId: CARD2, state: "pending" })]);
    const same = fake(LOAN);
    expect(
      await rereadForKind(
        deps,
        same.tx,
        "u",
        BATCH,
        [{ ...own, accountId: LOAN.toUpperCase() }],
        kinds,
        new Set([FILE]),
      ),
    ).toEqual([]);
    expect(same.log.jobs).toBe(0);
  });

  it("IMP-08@main-flows FR 7: the new record of the file keeps the «Це мій наявний» decision for the account it was read for, and drops any other", async () => {
    const run = async (stored: Record<string, unknown>) => {
      const kept: unknown[] = [];
      const tx = {
        lockBatch: async () => ({ id: BATCH, state: "processing" }),
        files: async () => [{ id: FILE, fileId: "f", position: 1 }],
        previousStatement: async () => null,
        upsertReview: async () => undefined,
        decisions: async () => [{ slot: `file-account:${FILE}:${OWN_ACCOUNT}`, decision: stored }],
        dropDecisions: async () => undefined,
        upsertDecision: async (_: string, d: unknown) => void kept.push(d),
        updateBatch: async () => undefined,
        enqueueHandOff: async () => undefined,
      };
      await recordChecks(deps, tx as never, {
        actorId: null,
        batchId: BATCH,
        batchFileId: FILE,
        account: { id: LOAN, currency: "EUR" },
        checks: {
          currency: null,
          bounds: { start: null, end: null, opening: null, closing: null, currency: null },
          flags: [],
          clarifications: [],
          account: { status: "not-checked", reasons: [] },
        } as never,
      });
      return kept;
    };
    expect(await run(own)).toHaveLength(1);
    expect(await run({ ...own, accountId: "00000000-0000-4000-8000-0000000000a2" })).toEqual([]);
    expect(await run({ ...own, action: "create" })).toEqual([]);
  });

  it("IMP-05 FR 10: read again for none, the file keeps the own decision and the currency of that choice", async () => {
    const run = async (stored: Record<string, unknown>, before: string | null) => {
      const kept: unknown[] = [];
      const reviews: { accountCurrency: string | null }[] = [];
      const tx = {
        lockBatch: async () => ({ id: BATCH, state: "processing" }),
        files: async () => [{ id: FILE, fileId: "f", position: 1 }],
        reviews: async () => [{ batchFileId: FILE, accountCurrency: before }],
        previousStatement: async () => null,
        upsertReview: async (r: { accountCurrency: string | null }) => void reviews.push(r),
        decisions: async () => [{ slot: `file-account:${FILE}:${OWN_ACCOUNT}`, decision: stored }],
        dropDecisions: async () => undefined,
        upsertDecision: async (_: string, d: unknown) => void kept.push(d),
        updateBatch: async () => undefined,
        enqueueHandOff: async () => undefined,
      };
      await recordChecks(deps, tx as never, {
        actorId: null,
        batchId: BATCH,
        batchFileId: FILE,
        account: { id: null, currency: null },
        checks: {
          currency: null,
          bounds: { start: null, end: null, opening: null, closing: null, currency: null },
          flags: [],
          clarifications: [],
          account: { status: "not-checked", reasons: [] },
        } as never,
      });
      return { kept, currency: reviews[0]!.accountCurrency };
    };
    const current = await run({ ...own, accountId: CARD2 }, "EUR");
    expect(current.kept).toHaveLength(1);
    expect(current.currency).toBe("EUR");
    const made = await run({ ...own, action: "create", name: "N", currency: "UAH" }, null);
    expect(made.kept).toHaveLength(1);
    expect(made.currency).toBe("UAH");
    const skipped = await run({ ...own, action: "skip" }, "EUR");
    expect(skipped.kept).toHaveLength(1);
    expect(skipped.currency).toBeNull();
  });
});
