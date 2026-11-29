import { describe, expect, it } from "vitest";
import { withoutRefunds, type Proposals } from "./pairs.ts";

/** IMP-03@PoC FR 11 hold part: the «Пари» cards come with the UI part; until then a hold item is no transfer card and no «Пари · N». */
const money = (amount: string) => ({ amount, currency: "EUR" });
const item = (pairKind: "transfer" | "refund" | "hold") =>
  ({
    outflow: { transactionId: "a", accountId: "x", amount: money("-45.20"), date: "2026-11-10" },
    inflow: { transactionId: "b", accountId: "x", amount: money("-46.00"), date: "2026-11-12" },
    pairKind,
  }) as unknown as Proposals["items"][number];

describe("IMP-03@PoC FR 11 hold part: hold items in the proposals list", () => {
  it("IMP-03@PoC FR 11 hold part: a hold item is left out of the cards and of the count, as a refund item is", () => {
    const data = {
      items: [item("transfer"), item("hold"), item("refund")],
      count: 3,
      more: false,
    } as Proposals;
    const shown = withoutRefunds(data);
    expect(shown.items.map((p) => p.pairKind)).toEqual(["transfer"]);
    expect(shown.count).toBe(1);
  });
});
