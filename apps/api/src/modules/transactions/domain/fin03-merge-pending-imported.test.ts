import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { issuesOfRequest, mergeIssues, mergeRoles, replacesPending, type MergeSide } from "./duplicates.ts";

/**
 * «Об'єднати» of the bank's «Очікує» and «Проведена» ones (FIN-03@poc FR 24), pure. The API's scenario is
 * apps/api/test/fin03-merge-pending-imported.it.test.ts.
 */
const side = (id: string, status: "posted" | "pending", source: "manual" | "imported" = "imported") => ({
  id,
  source,
  status,
  accountId: "a",
  subaccountId: "s",
  amount: Money.of("-30.00", "EUR"),
  hidden: false,
  transfer: null,
  mergedInto: null,
});
const pending = side("p", "pending");
const posted = side("b", "posted");

describe("FIN-03@poc FR 24: of two bank transactions the posted one stays", () => {
  it("acted on the pending one — the sides swap; nothing stops the merge", () => {
    const roles = mergeRoles(pending, posted);
    expect(roles).toMatchObject({ kept: posted, duplicate: pending, swapped: true, intoBank: false });
    const kept: MergeSide = roles.kept;
    expect(mergeIssues(kept, roles.duplicate, false)).toEqual([]);
    expect(replacesPending(roles.kept, roles.duplicate)).toBe(true);
  });

  it("acted on the posted one — as asked", () => {
    const roles = mergeRoles(posted, pending);
    expect(roles).toMatchObject({ kept: posted, duplicate: pending, swapped: false });
    expect(replacesPending(roles.kept, roles.duplicate)).toBe(true);
  });

  it("two pending, two posted, two manual ones — as asked, no pending one is replaced", () => {
    for (const [a, b] of [
      [pending, side("p2", "pending")],
      [posted, side("b2", "posted")],
      [side("m", "pending", "manual"), side("m2", "posted", "manual")],
    ] as const) {
      expect(mergeRoles(a, b)).toMatchObject({ kept: a, duplicate: b, swapped: false });
      expect(replacesPending(a, b)).toBe(false);
    }
  });

  it("a manual one and the bank's «Очікує» one — as before (FR 39)", () => {
    const manual = side("m", "posted", "manual");
    expect(mergeRoles(manual, pending)).toMatchObject({ kept: pending, swapped: true, intoBank: true });
    expect(replacesPending(pending, manual)).toBe(false);
  });

  it("each issue names the field of the request after the swap", () => {
    const roles = mergeRoles(pending, posted);
    expect(issuesOfRequest([{ field: "duplicateId", issue: "split" }], roles.swapped)).toEqual([
      { field: "transactionId", issue: "split" },
    ]);
  });
});
