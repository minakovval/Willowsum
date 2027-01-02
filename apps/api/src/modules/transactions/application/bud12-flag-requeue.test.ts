import { describe, expect, it } from "vitest";
import { Money } from "@willowsum/domain-kernel";
import { releaseAudited } from "../adapters/http/services.ts";
import { flagOneSided } from "./one-sided.ts";
import type { StoredTransaction } from "./stored.ts";
import type { TransactionsTx } from "./transactions.ts";

/**
 * BUD-12@PoC FR 17 (#3025): the release from «До розбору» may run before the system's flag «односторонній переказ»; a
 * row it took out goes back in the write of the flag.
 */
const ID = "00000000-0000-4000-8000-000000000001";
/** What the release leaves: an imported row out of the queue, one version after it entered. */
const RELEASED = {
  id: ID,
  accountId: "account",
  subaccountId: "subaccount",
  amount: Money.of("-30.00", "EUR"),
  date: "2026-12-20",
  counterparty: "Demo Shop",
  description: null,
  status: "posted",
  source: "imported",
  hidden: false,
  split: null,
  transfer: null,
  mergedInto: null,
  note: null,
  tagIds: [],
  oneOff: false,
  review: null,
  version: 2,
  createdAt: "2026-12-20T10:00:00.000Z",
} as StoredTransaction;

async function flag(row: Partial<StoredTransaction>, releasedBySystem = true, mark = false) {
  const current = { ...RELEASED, ...row } as StoredTransaction;
  const written: StoredTransaction[] = [];
  const tx = {
    lock: async () => current,
    update: async (_household: string, next: StoredTransaction) => {
      written.push(next);
      return next;
    },
    enqueueHandOff: async () => undefined,
  } as unknown as TransactionsTx;
  const result = await flagOneSided(
    (work) => work(tx),
    async () => releasedBySystem,
    { householdId: "space", accountId: null },
    [{ transactionId: ID, evidence: ["transfer-word"], mark }],
  );
  const review = result.handOffs[0]?.audit.find((c) => c.field === "review");
  return { result, row: written[0], review };
}

describe("BUD-12@PoC FR 17: a row flagged as a transfer after it was released", () => {
  it("BUD-12@PoC FR 17: goes back to «До розбору» and the entry of the flag shows it", async () => {
    for (const mark of [false, true]) {
      const { result, row, review } = await flag({}, true, mark);
      expect(result.flagged).toEqual([ID]);
      expect(result.handOffs).toHaveLength(1);
      expect(row).toMatchObject({ review: "queued", version: 3 });
      expect(row?.oneSided?.state).toBe(mark ? "marked" : "flagged");
      expect(review).toMatchObject({ before: null, after: "queued" });
    }
  });

  it.each([
    ["entered by hand", { source: "manual" }, true],
    ["confirmed by a person", { review: "confirmed" }, true],
    ["changed after the release", { version: 3 }, true],
    ["never in the queue, still unchanged", { version: 1 }, true],
    ["not released by the system (never queued, or its category set by hand)", {}, false],
  ] as const)("BUD-12@PoC FR 17: a row %s is flagged and stays as it was", async (_name, row, released) => {
    const done = await flag(row as Partial<StoredTransaction>, released);
    expect(done.result.flagged).toEqual([ID]);
    expect(done.row?.review).toBe((row as Partial<StoredTransaction>).review ?? null);
    expect(done.review).toBeUndefined();
  });

  it("BUD-12@PoC FR 17: a queued row stays queued; a dismissed one is not flagged", async () => {
    const queued = await flag({ review: "queued", version: 1 });
    expect(queued.row?.review).toBe("queued");
    expect(queued.review).toBeUndefined();
    const dismissed = await flag({ oneSided: { state: "dismissed", evidence: [] } });
    expect(dismissed.result.flagged).toEqual([]);
    expect(dismissed.row).toBeUndefined();
  });

  it("BUD-12@PoC FR 17: the release record is the system taking `queued` away", async () => {
    const entry = (actorKind: string, before: string | null, after: string | null) => ({
      actorKind,
      changes: [{ field: "review", before, after }],
    });
    const told = (entries: ReturnType<typeof entry>[]) =>
      releaseAudited({ entriesFor: async () => entries as never }, "space", ID);
    expect(await told([entry("system", "queued", null)])).toBe(true);
    expect(await told([entry("user", "queued", null)])).toBe(false);
    expect(await told([entry("system", "queued", "confirmed")])).toBe(false);
    expect(await told([entry("system", null, "queued")])).toBe(false);
    expect(await told([])).toBe(false);
  });
});
