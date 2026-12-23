import { Money } from "@willowsum/domain-kernel";
import { expect, it } from "vitest";
import { chooseProposals, proposalOf, scored } from "./index.ts";

/** IMP-03@PoC FR 34: a total chooses among all candidates, so choosing must not compare each with every other. */
it("IMP-03@PoC FR 34: 20 000 candidates are chosen from in seconds, each beaten one still named", () => {
  const side = (transactionId: string, accountId: string, amount: string) => ({
    transactionId,
    accountId,
    amount: Money.of(amount, "EUR"),
    date: "2026-10-01",
    importBatchId: null,
  });
  const candidates = Array.from({ length: 10_000 }, (_, n) =>
    ["x", "y"].map((v) =>
      scored(
        proposalOf({ outflow: side(`o${n}`, "a", "-10.00"), inflow: side(`i${n}${v}`, "b", "10.00") }, null)!,
      )!,
    ),
  ).flat();
  const started = performance.now();
  const chosen = chooseProposals(candidates);
  expect(performance.now() - started).toBeLessThan(5_000);
  expect(chosen).toHaveLength(10_000);
  expect(chosen.every((p) => p.ambiguousWith.length === 1)).toBe(true);
});
