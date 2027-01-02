import { describe, expect, it } from "vitest";
import { mergeDuplicate } from "./duplicates.ts";
import type { TransactionsDeps, TransactionsTx } from "./transactions.ts";

/**
 * FIN-03@poc FR 24: «Об'єднати» reads the settled charge and the refund pair of both while it holds no `transactions` connection — «Зарахувати за
 * місяць» takes the pools in the other order. Every id is synthetic.
 */
const HOUSEHOLD = "00000000-0000-4000-8000-000000000001";
const KEPT = "00000000-0000-4000-8000-000000000002";
const DUPLICATE = "00000000-0000-4000-8000-000000000003";

describe("FIN-03@poc FR 24: the order of the reads of «Об'єднати»", () => {
  it("the charge and the refund pair of both are read before the transaction opens", async () => {
    const events: string[] = [];
    const deps = {
      enteredElsewhere: {
        charge: async (householdId: string, id: string) => {
          events.push(`charge ${householdId} ${id}`);
          return false;
        },
        refundPair: async (householdId: string, id: string) => {
          events.push(`pair ${householdId} ${id}`);
          return false;
        },
      },
    } as unknown as TransactionsDeps;
    const tx = { lock: async () => null } as unknown as TransactionsTx;

    const result = await mergeDuplicate(
      deps,
      (work) => {
        events.push("transaction");
        return work(tx);
      },
      { householdId: HOUSEHOLD, accountId: KEPT },
      KEPT,
      DUPLICATE,
    );

    expect(result).toEqual({ kind: "not-found" });
    expect(events).toEqual([
      `charge ${HOUSEHOLD} ${KEPT}`,
      `pair ${HOUSEHOLD} ${KEPT}`,
      `charge ${HOUSEHOLD} ${DUPLICATE}`,
      `pair ${HOUSEHOLD} ${DUPLICATE}`,
      "transaction",
    ]);
  });
});
