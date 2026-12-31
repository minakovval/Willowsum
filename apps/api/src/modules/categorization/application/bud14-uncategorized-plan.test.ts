import { describe, expect, it } from "vitest";
import type { ManualAmong } from "./import-categories.ts";
import type { RuleInputRow, StoredRule } from "./rules.ts";
import { uncategorizedPlan } from "./uncategorized.ts";

/**
 * BUD-14@poc FR 18: the plan of «Поставити категорії транзакціям без категорії» — where each category comes from, their
 * order, and that the number of reads does not grow with the transactions. The ports are faked; synthetic data only.
 */
const H = "11111111-1111-4111-8111-111111111111";
const TREE = new Map([
  ["groceries", "c-groceries"],
  ["cafes", "c-cafes"],
  ["pharmacy", "c-pharmacy"],
  ["loan-interest", "c-interest"],
]);

const row = (id: string, over: Partial<RuleInputRow> = {}): RuleInputRow => ({
  id,
  accountId: "a-card",
  date: "2026-12-10",
  amount: "-10.00",
  currency: "EUR",
  counterparty: `Synth ${id}`,
  eligible: true,
  imported: true,
  bankCategory: null,
  mcc: null,
  ...over,
});

const rule = (id: string, position: number, merchant: string, over: Partial<StoredRule> = {}) =>
  ({
    id,
    position,
    conditions: [{ field: "merchant", operator: "contains", value: merchant }],
    accountIds: [],
    categoryId: `c-${id}`,
    enabled: true,
    tags: [],
    ...over,
  }) as unknown as StoredRule;

interface Manual {
  readonly row: RuleInputRow;
  readonly categoryId: string;
  readonly setAt: number;
}

function space(
  rows: readonly RuleInputRow[],
  manual: readonly Manual[] = [],
  category: (id: string) => object | null = () => ({ kind: "expense", state: "active" }),
) {
  const reads: string[] = [];
  const all = [...rows, ...manual.map((m) => m.row)];
  const counted = <T>(name: string, value: T): Promise<T> => {
    reads.push(name);
    return Promise.resolve(value);
  };
  const deps = {
    categories: { category: (_h: string, id: string) => counted("category", category(id)) },
    accounts: {
      exists: () => counted("exists", true),
      kindOf: (_h: string, id: string) => counted("kindOf", id === "a-loan" ? "loan" : "current"),
    },
    merchants: {
      names: () => {
        throw new Error("the plan writes nothing");
      },
      // «Synth X 12» and «Synth X 34» are one merchant, «Synth X».
      knownNames: (_h: string, list: readonly string[]) =>
        counted("knownNames", new Map(list.map((c) => [c, c.replace(/ \d+$/, "")]))),
    },
    inputs: {
      candidates: () => counted("candidates", { items: rows, more: false }),
      counterparties: () => counted("counterparties", [...new Set(all.map((r) => r.counterparty!))]),
      idsOfCounterparties: (_h: string, list: readonly string[]) =>
        counted(
          "ids",
          all.filter((r) => list.includes(r.counterparty!)).map((r) => r.id),
        ),
      inputs: (_h: string, ids: readonly string[]) =>
        counted("inputs", new Map(all.filter((r) => ids.includes(r.id)).map((r) => [r.id, r]))),
    },
    systemCategories: () => counted("tree", TREE),
  } as unknown as Parameters<typeof uncategorizedPlan>[0];
  const manualAmong: ManualAmong = (ids) =>
    counted(
      "manual",
      manual
        .filter((m) => ids.includes(m.row.id))
        .map((m) => ({ transactionId: m.row.id, categoryId: m.categoryId, setAt: m.setAt })),
    );
  const plan = async (rules: readonly StoredRule[] = [], sources: ManualAmong | null = manualAmong) => {
    const p = await uncategorizedPlan(
      deps,
      H,
      rules,
      () => counted("had", new Set<string>()),
      20_000,
      sources,
    );
    return Object.fromEntries(
      p.transactionIds.map((id, i) => [id, [p.rules[i]!.source ?? "rule", p.rules[i]!.categoryId]]),
    );
  };
  return { plan, reads };
}

describe("BUD-14@poc FR 18: the plan over the transactions without a category", () => {
  it("BUD-14@poc FR 18 / AC22: a rule, then «як раніше», «з банку», the MCC, a known shop, a keyword; nothing — not in the plan", async () => {
    const all = { bankCategory: "Супермаркети", mcc: "5812" };
    const s = space(
      [
        row("rule", { counterparty: "Synth One 1", ...all }),
        row("merchant", { counterparty: "Synth Two 1", ...all }),
        row("bank", all),
        row("mcc", { counterparty: "Аптека Чотири", mcc: "5812" }),
        row("shop", { counterparty: "LIDL 123" }),
        row("keyword", { counterparty: "Аптека П'ять" }),
        row("nothing"),
      ],
      [
        { row: row("m1", { counterparty: "Synth One 2" }), categoryId: "c-home", setAt: 1 },
        { row: row("m2", { counterparty: "Synth Two 2" }), categoryId: "c-home", setAt: 1 },
      ],
    );
    expect(await s.plan([rule("one", 1, "Synth One")])).toEqual({
      rule: ["rule", "c-one"],
      merchant: ["merchant", "c-home"],
      bank: ["bank", "c-groceries"],
      mcc: ["dictionary", "c-cafes"],
      shop: ["dictionary", "c-groceries"],
      keyword: ["dictionary", "c-pharmacy"],
    });
  });

  it("BUD-14@poc FR 18 / AC22: «як раніше» is the latest manual category still in use — a hidden or a deleted one is passed over; at one instant the later transaction decides", async () => {
    const m = (id: string, counterparty: string, categoryId: string, setAt: number, date = "2026-12-01") => ({
      row: row(id, { counterparty, date }),
      categoryId,
      setAt,
    });
    const s = space(
      [row("x", { counterparty: "Synth X 9" }), row("y", { counterparty: "Synth Y 9" })],
      [
        m("x1", "Synth X 1", "c-old", 1),
        m("x2", "Synth X 2", "c-kept", 2),
        m("x3", "Synth X 3", "c-hidden", 3),
        m("x4", "Synth X 4", "c-deleted", 4),
        m("y1", "Synth Y 1", "c-later", 5, "2026-11-20"),
        m("y2", "Synth Y 2", "c-earlier", 5, "2026-11-02"),
      ],
      (id) =>
        id === "c-deleted" ? null : { kind: "expense", state: id === "c-hidden" ? "hidden" : "active" },
    );
    expect(await s.plan()).toEqual({ x: ["merchant", "c-kept"], y: ["merchant", "c-later"] });
  });

  it("BUD-14@poc FR 18: a category that may not be taken gives way to the next source; interest is a loan's only", async () => {
    const s = space(
      [
        row("retired-bank", { bankCategory: "Супермаркети", mcc: "5812" }),
        row("loan", { accountId: "a-loan", counterparty: "Відсотки" }),
        row("card", { counterparty: "Відсотки" }),
      ],
      [],
      (id) => ({ kind: "expense", state: id === "c-groceries" ? "retired" : "active" }),
    );
    expect(await s.plan()).toEqual({
      "retired-bank": ["dictionary", "c-cafes"],
      loan: ["dictionary", "c-interest"],
    });
  });

  it("BUD-14@poc FR 18 / AC24, AC25: a transaction entered by hand, or any with the import's categories off, takes the rules only", async () => {
    const s = space([
      row("hand", { imported: false, mcc: "5411" }),
      row("hand-rule", { imported: false, counterparty: "Synth One 1" }),
      row("imported", { mcc: "5411" }),
    ]);
    const rules = [rule("one", 1, "Synth One")];
    expect(await s.plan(rules)).toEqual({
      "hand-rule": ["rule", "c-one"],
      imported: ["dictionary", "c-groceries"],
    });
    expect(await s.plan(rules, null)).toEqual({ "hand-rule": ["rule", "c-one"] });
    expect(await s.plan([], null)).toEqual({});
  });

  it("BUD-14@poc FR 18: the number of reads is the same for 5 and for 5 000 transactions and merchants", async () => {
    const readsOf = async (n: number) => {
      const mccs = ["5411", "5812", "5912"];
      const rows = Array.from({ length: n }, (_, i) =>
        row(`t${i}`, { counterparty: `Synth M${i} shop`, mcc: mccs[i % 3]! }),
      );
      const manual = [{ row: row("m", { counterparty: "Synth M0 shop" }), categoryId: "c-home", setAt: 1 }];
      const s = space(rows, manual);
      expect(Object.keys(await s.plan([rule("one", 1, "Nothing")]))).toHaveLength(n);
      return [...s.reads].sort();
    };
    expect(await readsOf(5_000)).toEqual(await readsOf(5));
  });
});
