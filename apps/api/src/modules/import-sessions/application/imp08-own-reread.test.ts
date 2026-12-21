import { describe, expect, it } from "vitest";
import { OWN_ACCOUNT } from "./account-ids.ts";
import { recordChecks } from "./decisions.ts";
import { rereadForKind } from "./parse.ts";

/**
 * IMP-08@main-flows FR 3, FR 7: «Файли» asks no account, so a file that names none is parsed with none. A card's or a
 * loan's debt is printed positive and is read as a debt only when the file is read for that account — so «Рахунки»
 * binding the file to such an account (`own` / «Це мій наявний») reads it again and keeps the decision. Synthetic ids.
 */
const BATCH = "00000000-0000-4000-8000-00000000000b";
const FILE = "00000000-0000-4000-8000-0000000000f1";
const LOAN = "00000000-0000-4000-8000-0000000000a1";
const NOW = new Date(0);

const own = { kind: "file-account", account: OWN_ACCOUNT, fileId: FILE, action: "existing", accountId: LOAN };

function fake(reviewAccount: string | null = null) {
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
      state: "parsed",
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
    const bound = fake("00000000-0000-4000-8000-0000000000a2");
    expect(await rereadForKind(deps, bound.tx, "u", BATCH, [own], kinds)).toEqual([]);
    const create = fake();
    expect(await rereadForKind(deps, create.tx, "u", BATCH, [{ ...own, action: "create" }], kinds)).toEqual(
      [],
    );
    expect(await rereadForKind(deps, create.tx, "u", BATCH, [{ ...own, account: "a1" }], kinds)).toEqual([]);
    expect(create.log.jobs).toBe(0);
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
});
