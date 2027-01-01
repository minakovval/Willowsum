import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { enteredByPerson, mergeIssues, mergeRoles, pendingBesidePosted } from "./duplicates.ts";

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
  it("acted on the pending one — the sides swap and nothing stops the merge", () => {
    expect(pendingBesidePosted(pending, posted)).toBe(true);
    const roles = mergeRoles(pending, posted, true);
    expect(roles).toEqual({ kept: posted, duplicate: pending, swapped: true, intoBank: false });
    expect(mergeIssues(roles.kept, roles.duplicate, false)).toEqual([]);
  });

  it("not swapped (the pending one holds a person's entry) — refused as before", () => {
    const { kept, duplicate } = mergeRoles(pending, posted, false);
    expect(mergeIssues(kept, duplicate, false)).toEqual([{ field: "transactionId", issue: "pending" }]);
  });

  it.each([
    ["the posted one acted on", posted, pending],
    ["two pending", pending, side("p2", "pending")],
    ["two posted", posted, side("b2", "posted")],
    ["two manual", side("m", "pending", "manual"), side("m2", "posted", "manual")],
    ["a manual pending and the bank's posted", side("m", "pending", "manual"), posted],
    ["the bank's pending and a manual posted", pending, side("m", "posted", "manual")],
  ])("%s — no such pair, the roles as before", (_name, requested, other) => {
    expect(pendingBesidePosted(requested, other)).toBe(false);
  });
});

describe("FIN-03@poc FR 24: what a person entered on a bank transaction", () => {
  const untouched = {
    description: "SYNTH CAFE *0001",
    note: null,
    tagIds: [],
    oneOff: false,
    split: null,
    review: "queued",
  } as const;

  it("nothing — as the bank gave it; «Статус» alone is no entry that would be lost", () => {
    expect(enteredByPerson(untouched)).toBe(false);
    expect(enteredByPerson({ ...untouched, manualFields: ["status"] })).toBe(false);
    expect(enteredByPerson({ ...untouched, oneSided: { state: "flagged" } })).toBe(false);
    expect(enteredByPerson({ ...untouched, bankDescription: untouched.description })).toBe(false);
  });

  it.each(["account", "amount", "date", "counterparty", "description", "note", "tags", "oneOff", "split"])(
    "the field %s changed by hand, even when its value is empty now",
    (field) => {
      expect(enteredByPerson({ ...untouched, manualFields: ["status", field] })).toBe(true);
    },
  );

  it.each([
    ["a note", { note: "синтетична нотатка" }],
    ["tags", { tagIds: ["t"] }],
    ["«Одноразова витрата»", { oneOff: true }],
    ["a split", { split: { mode: "categories" } }],
    ["a description other than the bank's", { bankDescription: "SYNTH" }],
    ["the confirmation of «До розбору»", { review: "confirmed" as const }],
    ["«Це переказ»", { oneSided: { state: "marked" as const } }],
    ["«Це не переказ»", { oneSided: { state: "dismissed" as const } }],
  ])("%s, on a row whose changes were not recorded", (_name, entry) => {
    expect(enteredByPerson({ ...untouched, ...entry })).toBe(true);
  });
});
