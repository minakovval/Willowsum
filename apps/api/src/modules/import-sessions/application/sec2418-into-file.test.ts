import { describe, expect, it } from "vitest";
import type { StatementChecks } from "../../file-parsers/index.ts";
import { decide, recordChecks } from "./decisions.ts";
import { slotOf, type Decided, type DecisionInput, type FileReview } from "./review.ts";

/** IMP-08@main-flows FR 21, security review of #2418: the guards of `intoFile` in `decide`. Synthetic ids and checks. */
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const BATCH = id(9);
const MINE = "00000000-0000-4000-8000-0000000000a1";

const review = (n: number, more: object = {}, checks: object = {}): FileReview =>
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
      bounds: { start: null, end: null, opening: null, closing: null, currency: null },
      account: { status: "match", reasons: [] },
      ...checks,
    } as unknown as StatementChecks,
    ...more,
  }) as unknown as FileReview;
/** Bound on «Файли» to an account whose currency does not fit: its own account may still be decided (G14 part 2). */
const misfit = (n: number) =>
  review(
    n,
    { accountId: MINE, accountCurrency: "EUR" },
    { account: { status: "mismatch", reasons: [{ kind: "currency", file: "USD", account: "EUR" }] } },
  );

const own = (n: number, more: object) =>
  ({ kind: "file-account", fileId: id(n), account: "own", ...more }) as DecisionInput;
const into = (n: number, target: number) => own(n, { action: "merge", intoFile: id(target) });
const create = (n: number, currency = "EUR") => own(n, { action: "create", name: "Рахунок", currency });
const existing = (n: number) => own(n, { action: "existing", accountId: MINE });

function batch(...reviews: FileReview[]) {
  const files = new Map(reviews.map((r) => [r.batchFileId, r]));
  const slots = new Map<string, Decided>();
  let state = "parsed";
  const tx = {
    lockBatch: async () => ({ id: BATCH, state }),
    files: async () => [...files.keys()].map((k, i) => ({ id: k, fileId: "f", position: i + 1 })),
    failedParses: async () => [],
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
    send: (...inputs: DecisionInput[]) => decide(deps, tx as never, id(8), BATCH, inputs),
    async readAgain(n: number) {
      state = "processing";
      await recordChecks(deps, tx as never, {
        actorId: null,
        batchId: BATCH,
        batchFileId: id(n),
        account: { id: null, currency: null },
        checks: files.get(id(n))!.checks,
      });
      state = "parsed";
    },
    stored: (d: DecisionInput) => slots.get(slotOf(d))?.decision,
    currency: (n: number) => files.get(id(n))!.accountCurrency,
  };
}
const refused = { issue: "NOT_IN_CHECKS" };

describe("IMP-08@main-flows FR 21: `intoFile` is one step into a file whose account is made", () => {
  it("IMP-08@main-flows FR 21: a chain or a cycle is refused in one request and over two, and nothing of it is stored", async () => {
    await expect(batch(review(1), review(2)).send(into(1, 2), into(2, 1))).rejects.toMatchObject(refused);
    await expect(batch(review(1), review(2), review(3)).send(into(2, 1), into(3, 2))).rejects.toMatchObject(
      refused,
    );
    // The target is put into a file already.
    const later = batch(review(1), review(2), review(3));
    await later.send(create(1), into(2, 1));
    await expect(later.send(into(3, 2))).rejects.toMatchObject(refused);
    expect(later.stored(into(3, 2))).toBeUndefined();
    // Something is put into this file already.
    await expect(later.send(into(1, 3))).rejects.toMatchObject(refused);
    expect(later.stored(create(1))).toMatchObject({ action: "create" });
  });

  it("IMP-08@main-flows FR 21: a target that is «Це мій наявний» is refused, now or decided before", async () => {
    await expect(batch(review(1), review(2)).send(existing(1), into(2, 1))).rejects.toMatchObject(refused);
    const before = batch(review(1), review(2));
    await before.send(existing(1));
    await expect(before.send(into(2, 1))).rejects.toMatchObject(refused);
  });

  it("IMP-08@main-flows FR 21: a bound file whose currency does not fit is put into no file; nor is an account of a list, nor with `into`", async () => {
    await expect(batch(review(1), misfit(2)).send(create(1), into(2, 1))).rejects.toMatchObject(refused);
    const list = { source: "column", accounts: [{ key: "a0", name: "x", currency: "EUR" }], unassigned: 0 };
    await expect(
      batch(review(1), review(2, {}, { accounts: list })).send(create(1), {
        ...into(2, 1),
        account: "a0",
      } as DecisionInput),
    ).rejects.toMatchObject(refused);
    await expect(
      batch(review(1), review(2)).send(create(1), { ...into(2, 1), into: "a0" } as DecisionInput),
    ).rejects.toMatchObject(refused);
  });

  it("IMP-08@main-flows FR 21: the merged file reads its rows in the target's currency, follows its change and keeps it when read again", async () => {
    const b = batch(review(1), review(2));
    await b.send(create(1, "EUR"), into(2, 1));
    expect(b.currency(2)).toBe("EUR");
    await b.send(create(1, "UAH"));
    expect(b.currency(2)).toBe("UAH");
    await b.readAgain(2);
    expect(b.currency(2)).toBe("UAH");
    await b.send(own(1, { action: "skip" }));
    expect(b.currency(2)).toBeNull();
  });

  it("IMP-08@main-flows FR 21: a target bound to a space account makes no account, so nothing is put into it", async () => {
    await expect(batch(misfit(1), review(2)).send(create(1), into(2, 1))).rejects.toMatchObject(refused);
  });
});
