import { describe, expect, it } from "vitest";
import { createAccountsWorkerQueue } from "./index.ts";

/**
 * sec1341 (ARC-03@PoC FR 7, #1101): a credit-kind hand-off retried by the worker dates the new terms with the
 * space's own today (the `spaceToday` port wired in src/wiring.ts), never with a default zone.
 */
describe("sec1341 ARC-03@PoC FR 7 (#1101): the accounts worker reads the space's today", () => {
  it("sec1341 ARC-03@PoC FR 7 (#1101): the credit-kind job asks the wired spaceToday for the job's space", async () => {
    const asked: string[] = [];
    const queue = createAccountsWorkerQueue({} as never, {
      ledger: {} as never,
      liabilities: {} as never,
      audit: { record: async () => undefined } as never,
      spaceToday: {
        today: async (householdId: string) => {
          asked.push(householdId);
          throw new Error("stop after the read");
        },
      },
    });
    const handler = queue.handlers[0]!;
    await expect(
      handler.run(
        {
          id: "job-1",
          householdId: "hh-1",
          key: "k",
          attempt: 1,
          signal: new AbortController().signal,
          payload: { kind: "credit-kind", accountId: "acc-1", actorAccountId: "actor-1", changeId: "c-1" },
        } as never,
        {} as never,
      ),
    ).rejects.toThrow("stop after the read");
    expect(asked).toEqual(["hh-1"]);
  });
});
