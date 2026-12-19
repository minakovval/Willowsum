import { describe, expect, it } from "vitest";
import { carriedBack, carryTakes, staleMergeEvent, type CarryRecord } from "./carry.ts";

/**
 * «Роз'єднати» of a manual transaction merged into the bank's (FIN-03@poc FR 11, EC3; owner, 2026-11-28, question 1 —
 * a): the category the bank's row took from the manual one at the merge is taken off again, unless it was changed
 * after the merge. Pure; the API's scenario is apps/api/test/fin03-unmerge-pending.it.test.ts. Ids are synthetic.
 */
const CAFE = "00000000-0000-4000-8000-0000000000c1";

const carried: CarryRecord = {
  merged: true,
  mergeVersion: 2,
  carriedVersion: 3,
  before: { categoryId: null, source: "none", ruleId: null },
  revertedVersion: null,
};

describe("FIN-03@poc EC3: «Роз'єднати» takes the carried category off the bank's row", () => {
  it("FIN-03@poc EC3, FIN-03@main-flows AC2: the bank's row (its own category «Супермаркети» before the merge) still at the version the merge wrote — back to what it had before the merge", () => {
    expect(carriedBack(carried, { version: 3 })).toEqual({ categoryId: null, source: "none", ruleId: null });
    const fromBank: CarryRecord = { ...carried, before: { categoryId: CAFE, source: "bank", ruleId: null } };
    expect(carriedBack(fromBank, { version: 3 })).toEqual({ categoryId: CAFE, source: "bank", ruleId: null });
  });

  it("FIN-03@poc FR 11: the category changed after the merge (a later version) is the user's choice — it stays", () => {
    expect(carriedBack(carried, { version: 4 })).toBeNull();
  });

  it("FIN-03@poc FR 11: nothing was carried (the bank's row had the user's own category) — nothing to take off", () => {
    expect(carriedBack({ ...carried, carriedVersion: null, before: null }, { version: 3 })).toBeNull();
    expect(carriedBack(null, { version: 3 })).toBeNull();
  });

  it("FIN-03@poc FR 11: a pair unmerged already is not taken off twice", () => {
    expect(carriedBack({ ...carried, merged: false }, { version: 3 })).toBeNull();
  });
});

describe("FIN-03@poc FR 11: the merge and «Роз'єднати» events apply in the order of the merge, whatever order their jobs run in", () => {
  it("FIN-03@poc FR 11: an event of an earlier or the same version than the one applied already changes nothing", () => {
    expect(staleMergeEvent(null, 2)).toBe(false);
    expect(staleMergeEvent(carried, 2)).toBe(true);
    expect(staleMergeEvent(carried, 1)).toBe(true);
    expect(staleMergeEvent(carried, 3)).toBe(false);
  });

  it("FIN-03@poc FR 11: merged again after «Роз'єднати» — the «Без категорії» the unmerge wrote is no user's choice, the manual one's category goes over again", () => {
    const unmerged: CarryRecord = {
      merged: false,
      mergeVersion: 3,
      carriedVersion: null,
      before: null,
      revertedVersion: 4,
    };
    const manual = { categoryId: CAFE, source: "manual" as const };
    expect(carryTakes(manual, { categoryId: null, source: "none", version: 4 }, unmerged)).toBe(true);
    // The user set «Без категорії» after the unmerge: a later version — it stays.
    expect(carryTakes(manual, { categoryId: null, source: "none", version: 5 }, unmerged)).toBe(false);
  });

  it("FIN-03@poc FR 11: the first merge — as before: an untouched row or a weaker source takes it, the user's own does not", () => {
    const manual = { categoryId: CAFE, source: "manual" as const };
    expect(carryTakes(manual, null, null)).toBe(true);
    expect(carryTakes(manual, { categoryId: null, source: "none", version: 1 }, null)).toBe(true);
    expect(carryTakes(manual, { categoryId: null, source: "none", version: 2 }, null)).toBe(false);
    expect(carryTakes(manual, { categoryId: CAFE, source: "bank", version: 1 }, null)).toBe(true);
    expect(carryTakes(manual, { categoryId: CAFE, source: "manual", version: 1 }, null)).toBe(false);
  });
});
