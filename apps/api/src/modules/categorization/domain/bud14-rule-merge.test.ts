import { describe, expect, it } from "vitest";
import {
  findMergeGroups,
  groupSignature,
  mergedConditions,
  mergeOffer,
  type MergeRule,
  type RuleCondition,
} from "./index.ts";

/** BUD-14@main-flows FR 2–FR 5 (row G8 part 2): which rules can be merged — pure rules. Everything is synthetic. */
const FOOD = "0f0a5c3f-2b10-4c1e-9a77-8a6f4f6e2001";
const CAFE = "0f0a5c3f-2b10-4c1e-9a77-8a6f4f6e2002";
const TRANSPORT = "0f0a5c3f-2b10-4c1e-9a77-8a6f4f6e2003";
const ACC1 = "0f0a5c3f-2b10-4c1e-9a77-8a6f4f6e1001";
const ACC2 = "0f0a5c3f-2b10-4c1e-9a77-8a6f4f6e1002";

const merchant = (value: string): RuleCondition => ({ field: "merchant", operator: "equals", value });
const description = (operator: "equals" | "contains", value: string): RuleCondition => ({
  field: "description",
  operator,
  value,
});
let n = 0;
const rule = (over: Partial<MergeRule> & { conditions: readonly RuleCondition[] }): MergeRule => {
  n += 1;
  return {
    id: `0f0a5c3f-2b10-4c1e-9a77-8a6f4f6e${String(3000 + n)}`,
    position: n,
    categoryId: FOOD,
    enabled: true,
    accountIds: [],
    tags: [],
    ...over,
  };
};
const fresh = () => {
  n = 0;
};

describe("BUD-14@main-flows FR 2: which rules can be merged", () => {
  it("BUD-14@main-flows FR 2: rules with the same category, tags and accounts that differ in one «дорівнює» of a field are one group; the kept rule is the highest", () => {
    fresh();
    const a = rule({ conditions: [merchant("Сільпо")] });
    const b = rule({ conditions: [merchant("АТБ")] });
    const c = rule({ conditions: [merchant("Novus")] });
    const [group] = findMergeGroups([c, a, b]);
    expect(group).toMatchObject({
      kind: "mergeable",
      ruleIds: [a.id, b.id, c.id],
      keepRuleId: a.id,
      field: "merchant",
    });
    expect(mergedConditions(a, group as never)).toEqual([
      { field: "merchant", operator: "oneOf", values: ["Сільпо", "АТБ", "Novus"] },
    ]);
  });

  it("BUD-14@main-flows FR 2: the other conditions must be identical — a rule with another second condition is not in the group", () => {
    fresh();
    const a = rule({ conditions: [merchant("Сільпо"), description("contains", "карта")] });
    const b = rule({ conditions: [merchant("АТБ"), description("contains", "карта")] });
    const other = rule({ conditions: [merchant("Novus"), description("contains", "готівка")] });
    const groups = findMergeGroups([a, b, other]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.ruleIds).toEqual([a.id, b.id]);
  });

  it("BUD-14@main-flows FR 2, AC8: «Опис містить UBER» and «Опис містить BOLT» are not offered — «містить» is not merged", () => {
    fresh();
    const a = rule({ categoryId: TRANSPORT, conditions: [description("contains", "UBER")] });
    const b = rule({ categoryId: TRANSPORT, conditions: [description("contains", "BOLT")] });
    expect(findMergeGroups([a, b])).toEqual([]);
  });

  it("BUD-14@main-flows FR 2: another category, other tags, another «Лише для рахунків» or a disabled rule is not merged (owner 2026-12-12, Q2: the logic must not change)", () => {
    fresh();
    const base = rule({ conditions: [merchant("Сільпо")] });
    expect(findMergeGroups([base, rule({ categoryId: CAFE, conditions: [merchant("АТБ")] })])).toEqual([]);
    expect(findMergeGroups([base, rule({ tags: ["їжа"], conditions: [merchant("АТБ")] })])).toEqual([]);
    expect(findMergeGroups([base, rule({ accountIds: [ACC1], conditions: [merchant("АТБ")] })])).toEqual([]);
    expect(findMergeGroups([base, rule({ enabled: false, conditions: [merchant("АТБ")] })])).toEqual([]);
    // The same tags in another case and order, the same accounts in another order: merged.
    const t1 = rule({ tags: ["Їжа", "дім"], accountIds: [ACC1, ACC2], conditions: [merchant("Varus")] });
    const t2 = rule({ tags: ["ДІМ", "їжа"], accountIds: [ACC2, ACC1], conditions: [merchant("Fora")] });
    expect(findMergeGroups([t1, t2])[0]).toMatchObject({ kind: "mergeable", ruleIds: [t1.id, t2.id] });
  });

  it("BUD-14@main-flows FR 2: a rule that needs attention is never offered", () => {
    fresh();
    const a = rule({ conditions: [merchant("Сільпо")] });
    const b = rule({ conditions: [merchant("АТБ")] });
    expect(findMergeGroups([a, b], new Set([b.id]))).toEqual([]);
  });

  it("BUD-14@main-flows FR 2, Q2: a lower rule is not raised over a rule between them that could match it with another category", () => {
    fresh();
    const a = rule({ conditions: [merchant("Сільпо")] });
    const between = rule({ categoryId: CAFE, conditions: [description("contains", "атб")] });
    const b = rule({ conditions: [merchant("АТБ")] });
    expect(findMergeGroups([a, between, b])).toEqual([]);
    // A rule that provably cannot match the lower one does not block it.
    const apart = rule({ categoryId: CAFE, conditions: [merchant("Кафе")] });
    expect(findMergeGroups([a, apart, b])[0]?.ruleIds).toEqual([a.id, b.id]);
  });

  it("BUD-14@main-flows FR 2: a rule «одне з» and a rule «дорівнює» of the same field merge into one list; more than 100 values are not merged", () => {
    fresh();
    const many = rule({
      conditions: [
        { field: "merchant", operator: "oneOf", values: Array.from({ length: 100 }, (_, i) => `М${i}`) },
      ],
    });
    expect(findMergeGroups([many, rule({ conditions: [merchant("Ще один")] })])).toEqual([]);
    fresh();
    const two = rule({ conditions: [{ field: "merchant", operator: "oneOf", values: ["А", "Б"] }] });
    const one = rule({ conditions: [merchant("В")] });
    const [g] = findMergeGroups([two, one]);
    expect(g).toMatchObject({ kind: "mergeable", values: ["А", "Б", "В"] });
  });
});

describe("BUD-14@main-flows FR 4: duplicates and conflicts", () => {
  it("BUD-14@main-flows FR 4: rules of different kinds («Переказ» and a category rule) with the same conditions are no conflict (lead decision #1621)", () => {
    fresh();
    const flag = rule({ categoryId: TRANSPORT, conditions: [merchant("Сільпо")] });
    const food = rule({ conditions: [merchant("Сільпо")] });
    expect(findMergeGroups([flag, food], new Set(), new Set([flag.id]))).toEqual([]);
    expect(findMergeGroups([flag, food])[0]).toMatchObject({ kind: "conflict" });
    const flag2 = rule({ categoryId: TRANSPORT, conditions: [merchant("Сільпо")] });
    expect(findMergeGroups([flag, flag2], new Set(), new Set([flag.id, flag2.id]))[0]).toMatchObject({
      kind: "duplicate",
    });
  });

  it("BUD-14@main-flows AC4: two rules «Мерчант дорівнює Сільпо → Їжа › Продукти» are a duplicate; «Об'єднати» keeps the highest", () => {
    fresh();
    const a = rule({ conditions: [merchant("Сільпо")] });
    const b = rule({ conditions: [merchant("сільпо")] });
    expect(findMergeGroups([a, b])).toEqual([{ kind: "duplicate", ruleIds: [a.id, b.id], keepRuleId: a.id }]);
  });

  it("BUD-14@main-flows AC5: the same condition with two categories is a conflict — the person chooses", () => {
    fresh();
    const a = rule({ conditions: [merchant("Сільпо")] });
    const b = rule({ categoryId: CAFE, conditions: [merchant("Сільпо")] });
    expect(findMergeGroups([a, b])).toEqual([{ kind: "conflict", ruleIds: [a.id, b.id], keepRuleId: null }]);
  });

  it("BUD-14@main-flows FR 4: the same condition and category with other tags is neither a duplicate nor mergeable", () => {
    fresh();
    const a = rule({ conditions: [merchant("Сільпо")] });
    const b = rule({ tags: ["їжа"], conditions: [merchant("Сільпо")] });
    expect(findMergeGroups([a, b])).toEqual([]);
  });
});

describe("BUD-14@main-flows FR 3: the check on the creation of a rule", () => {
  it("BUD-14@main-flows AC3: «Мерчант дорівнює Варус → Продукти» is offered to go into «Мерчант — одне з 3 → Продукти»", () => {
    fresh();
    const existing = rule({
      conditions: [{ field: "merchant", operator: "oneOf", values: ["Сільпо", "АТБ", "Novus"] }],
    });
    const offer = mergeOffer(
      { conditions: [merchant("Варус")], accountIds: [], categoryId: FOOD, enabled: true, tags: [] },
      [existing],
    );
    expect(offer).toMatchObject({ ruleId: existing.id, field: "merchant", addedValues: ["Варус"] });
    expect(offer?.values).toHaveLength(4);
  });

  it("BUD-14@main-flows FR 3, owner 2026-12-12 Q3 option а: identical conditions give no offer (the duplicate warning stays); another category or another second condition give none", () => {
    fresh();
    const existing = rule({ conditions: [merchant("Сільпо")] });
    const same = {
      conditions: [merchant("сільпо")],
      accountIds: [],
      categoryId: FOOD,
      enabled: true,
      tags: [],
    };
    expect(mergeOffer(same, [existing])).toBeNull();
    expect(mergeOffer({ ...same, conditions: [merchant("АТБ")], categoryId: CAFE }, [existing])).toBeNull();
    expect(
      mergeOffer({ ...same, conditions: [merchant("АТБ"), description("contains", "x")] }, [existing]),
    ).toBeNull();
    expect(mergeOffer({ ...same, conditions: [merchant("АТБ")], enabled: false }, [existing])).toBeNull();
  });
});

describe("BUD-14@main-flows FR 5: the signature of a closed group", () => {
  it("BUD-14@main-flows FR 5: a change of a rule's category, conditions, tags or «Увімкнено» changes the signature; a move does not", () => {
    fresh();
    const a = rule({ conditions: [merchant("Сільпо")] });
    const b = rule({ conditions: [merchant("АТБ")] });
    const ids = [a.id, b.id];
    const sig = groupSignature([a, b], ids);
    expect(groupSignature([{ ...a, position: 9 }, b], ids)).toBe(sig);
    expect(groupSignature([{ ...a, categoryId: CAFE }, b], ids)).not.toBe(sig);
    expect(groupSignature([a, { ...b, conditions: [merchant("Novus")] }], ids)).not.toBe(sig);
    expect(groupSignature([a, { ...b, tags: ["x"] }], ids)).not.toBe(sig);
    expect(groupSignature([a, { ...b, enabled: false }], ids)).not.toBe(sig);
  });
});

describe("BUD-14@main-flows FR 2, FR 3: a rule between is proved apart only when it cannot match (security review)", () => {
  it("BUD-14@main-flows FR 2, Q2: a rule between with the same category but other tags that could match blocks the lower rule", () => {
    fresh();
    const a = rule({ conditions: [merchant("Сільпо")] });
    const between = rule({ tags: ["акція"], conditions: [description("contains", "атб")] });
    const b = rule({ conditions: [merchant("АТБ")] });
    expect(findMergeGroups([a, between, b])).toEqual([]);
  });

  it("BUD-14@main-flows FR 2, Q2: the same «Лише для рахунків» on the rule between is no proof that it cannot match; other accounts are", () => {
    fresh();
    const a = rule({ accountIds: [ACC1], conditions: [merchant("Сільпо")] });
    const between = rule({
      accountIds: [ACC1],
      categoryId: CAFE,
      conditions: [description("contains", "атб")],
    });
    const b = rule({ accountIds: [ACC1], conditions: [merchant("АТБ")] });
    expect(findMergeGroups([a, between, b])).toEqual([]);
    fresh();
    const a2 = rule({ accountIds: [ACC1], conditions: [merchant("Сільпо")] });
    const apart = rule({
      accountIds: [ACC2],
      categoryId: CAFE,
      conditions: [description("contains", "атб")],
    });
    const b2 = rule({ accountIds: [ACC1], conditions: [merchant("АТБ")] });
    expect(findMergeGroups([a2, apart, b2])[0]?.ruleIds).toEqual([a2.id, b2.id]);
  });

  it("BUD-14@main-flows FR 2, Q2: a rule between with «дорівнює» of the lower rule's value and one more condition blocks it", () => {
    fresh();
    const a = rule({ conditions: [merchant("Сільпо")] });
    const between = rule({
      categoryId: CAFE,
      conditions: [merchant("АТБ"), description("contains", "кава")],
    });
    const b = rule({ conditions: [merchant("АТБ")] });
    expect(findMergeGroups([a, between, b])).toEqual([]);
  });

  it("BUD-14@main-flows FR 3: no offer when a rule below the existing one could match the new rule with another category", () => {
    fresh();
    const existing = rule({ conditions: [merchant("Сільпо")] });
    const between = rule({ categoryId: CAFE, conditions: [description("contains", "варус")] });
    const offer = mergeOffer(
      { conditions: [merchant("Варус")], accountIds: [], categoryId: FOOD, enabled: true, tags: [] },
      [existing, between],
    );
    expect(offer).toBeNull();
  });
});
