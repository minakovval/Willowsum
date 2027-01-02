import { Money } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";
import { mergeIssues, mergeRoles, pendingBesidePosted, personTexts, staysOnPending } from "./duplicates.ts";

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

  it("not swapped (the pending one holds an entry that cannot go over) — refused as before", () => {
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

describe("FIN-03@poc FR 24: what of a person's entries on an «Очікує» one cannot go over", () => {
  it.each([[[]], [["status", "counterparty", "description", "note", "tags", "oneOff", "split"]]])(
    "the fields %j changed by hand — nothing",
    (manualFields) => {
      expect(staysOnPending({ manualFields })).toBe(false);
      expect(staysOnPending({ manualFields, oneSided: { state: "flagged" } })).toBe(false);
    },
  );

  it.each(["account", "amount", "date"])("the field %s changed by hand", (field) => {
    expect(staysOnPending({ manualFields: ["status", field] })).toBe(true);
  });

  it.each(["marked", "dismissed"] as const)("the transfer's answer %s", (state) => {
    expect(staysOnPending({ oneSided: { state } })).toBe(true);
  });
});

describe("FIN-03@poc FR 24: which texts the person typed", () => {
  it("by the record of changes, even when empty now", () => {
    expect(personTexts({ description: null, manualFields: ["counterparty", "description", "note"] })).toEqual(
      ["counterparty", "description"],
    );
    expect(personTexts({ description: "SYNTH", manualFields: ["status"] })).toEqual([]);
  });

  it("a description other than the bank's, on a row whose changes were not recorded", () => {
    expect(personTexts({ description: "опис", bankDescription: "SYNTH" })).toEqual(["description"]);
    expect(personTexts({ description: "SYNTH", bankDescription: "SYNTH" })).toEqual([]);
    expect(personTexts({ description: "опис", bankDescription: null })).toEqual([]);
  });
});
