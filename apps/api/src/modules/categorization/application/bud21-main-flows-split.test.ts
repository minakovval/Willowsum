import { describe, expect, it } from "vitest";
import {
  deriveSuggestions,
  MAIN_FLOWS_UNCERTAIN_FROM_PERCENT,
  historySplitCheck,
  type DerivationRow,
  type DerivedSuggestion,
} from "../domain/index.ts";
import {
  executeDerivation,
  type DerivationDeps,
  type DerivationsTx,
  type HistorySourceRow,
} from "./derivations.ts";

/**
 * BUD-21@main-flows (G7 part 1): the 80/20 check on the history (FR 6) and the evaluation of a rule candidate (FR 4).
 * Every row and name is synthetic; categories are opaque ids.
 */
const CAT = {
  groceries: "00000000-0000-4000-8000-000000000001",
  tech: "00000000-0000-4000-8000-000000000002",
  home: "00000000-0000-4000-8000-000000000003",
  gifts: "00000000-0000-4000-8000-000000000004",
  sport: "00000000-0000-4000-8000-000000000005",
  hobby: "00000000-0000-4000-8000-000000000006",
  cafes: "00000000-0000-4000-8000-000000000007",
} as const;

const START = Date.UTC(2023, 0, 1);
const dayOf = (i: number) => new Date(START + i * 86_400_000).toISOString().slice(0, 10);

function rowOf(n: number, merchant: string, categoryId: string, date = dayOf(n)): DerivationRow {
  return {
    row: n,
    date,
    amount: "-100.00",
    currency: "UAH",
    merchant,
    description: merchant.toUpperCase(),
    accountId: null,
    categoryId,
    tags: [],
  };
}

/** `count` rows of one merchant from row number `from`, the categories taken from `pick(i)`. */
function rows(from: number, count: number, merchant: string, pick: (i: number) => string): DerivationRow[] {
  return Array.from({ length: count }, (_, i) => rowOf(from + i, merchant, pick(i)));
}

const only = (list: readonly DerivedSuggestion[], merchant: string) =>
  list.filter(
    (s) => s.conditions.length === 1 && (s.conditions[0] as { value?: unknown }).value === merchant,
  );

describe("BUD-21@main-flows FR 6: перевірка на історії 80/20", () => {
  /**
   * 4 000 early rows: 3 000 of a confident merchant and 1 000 of an unconfident one (70 %); 1 000 late rows: 740 of the
   * confident merchant (688 as the human filed them), 30 of the unconfident one and 230 of rare merchants.
   */
  function fiveThousand(): DerivationRow[] {
    const early = [
      ...rows(1, 3000, "Сільпо", () => CAT.groceries),
      // 70 % tech; the rest alternates two categories so no change of habit is read from the latest rows.
      ...rows(3001, 1000, "Rozetka", (i) => (i % 10 < 7 ? CAT.tech : i % 2 === 0 ? CAT.home : CAT.gifts)),
    ];
    const late = [
      ...rows(4001, 688, "Сільпо", () => CAT.groceries),
      ...rows(4689, 52, "Сільпо", () => CAT.cafes),
      ...rows(4741, 30, "Rozetka", () => CAT.tech),
      ...Array.from({ length: 230 }, (_, i) => rowOf(4771 + i, `Рідкісний ${i}`, CAT.cafes)),
    ];
    return [...early, ...late];
  }

  it("BUD-21@main-flows AC5: покриття і збіг — на пізніх 1 000 з 5 000, правила — з ранніх 4 000", () => {
    const check = historySplitCheck(fiveThousand());
    expect(check.status).toBe("ready");
    expect(check.rows).toBe(1000);
    if (check.status !== "ready") return;
    expect(check.from).toBe(dayOf(4001));
    expect(check.to).toBe(dayOf(5000));
  });

  it("BUD-21@main-flows AC6: 74 % покриття і 93 % збігу; невпевнене правило до покриття не входить", () => {
    const check = historySplitCheck(fiveThousand());
    if (check.status !== "ready") throw new Error("ready expected");
    expect(check.covered).toBe(740);
    expect(check.agreeing).toBe(688);
    expect(Math.round((check.covered * 100) / check.rows)).toBe(74);
    expect(Math.round((check.agreeing * 100) / check.covered)).toBe(93);
  });

  it("BUD-21@main-flows FR 6: the numbers do not depend on the order of the rows", () => {
    const all = fiveThousand();
    expect(historySplitCheck([...all].reverse())).toEqual(historySplitCheck(all));
  });

  it("BUD-21@main-flows FR 6: a merchant seen only in the late 20 % is not covered", () => {
    const early = rows(1, 200, "Сільпо", () => CAT.groceries);
    const late = rows(201, 50, "Новий", () => CAT.cafes);
    const check = historySplitCheck([...early, ...late]);
    expect(check).toMatchObject({ status: "ready", rows: 50, covered: 0, agreeing: 0 });
  });

  it("BUD-21@main-flows AC8: 200 рядків — у пізніх 20 % лише 40: історія закоротка, період відомий", () => {
    const check = historySplitCheck(rows(1, 200, "Сільпо", () => CAT.groceries));
    expect(check).toEqual({ status: "too_short", rows: 40, from: dayOf(161), to: dayOf(200) });
  });

  it("BUD-21@main-flows FR 6: 250 і 249 рядків дають рівно 50, 245 — 49 перевірочних — достатньо; 80 % округлено вниз", () => {
    expect(historySplitCheck(rows(1, 250, "Сільпо", () => CAT.groceries)).status).toBe("ready");
    expect(historySplitCheck(rows(1, 249, "Сільпо", () => CAT.groceries))).toMatchObject({
      status: "ready",
      rows: 50,
    });
    expect(historySplitCheck(rows(1, 245, "Сільпо", () => CAT.groceries))).toMatchObject({
      status: "too_short",
      rows: 49,
    });
  });

  it("BUD-21@main-flows FR 6: an empty array is too short with no period", () => {
    expect(historySplitCheck([])).toEqual({ status: "too_short", rows: 0, from: null, to: null });
  });
});

describe("BUD-21@main-flows FR 4: оцінка кандидата правила", () => {
  const mixed = (top: number, total: number): string[] => {
    // The others come first, alternating two categories; the latest rows are the top one (no change of habit).
    return Array.from({ length: total }, (_, i) =>
      i >= total - top ? CAT.groceries : i % 2 === 0 ? CAT.home : CAT.gifts,
    );
  };
  const verdict = (cats: string[]): string | null =>
    deriveSuggestions(
      rows(1, cats.length, "Мерчант", (i) => cats[i]!),
      null,
      MAIN_FLOWS_UNCERTAIN_FROM_PERCENT,
    )[0]?.kind ?? null;

  it("BUD-21@main-flows FR 4: впевнене — N ≥ 5 і частка ≥ 90 %", () => {
    expect(verdict(mixed(9, 10))).toBe("confident");
    expect(verdict(mixed(5, 5))).toBe("confident");
  });

  it("BUD-21@main-flows FR 4: впевнене — N від 3 до 4 і всі в одній категорії; 2 з 3 — правила немає", () => {
    expect(verdict(mixed(3, 3))).toBe("confident");
    expect(verdict(mixed(4, 4))).toBe("confident");
    expect(verdict(mixed(2, 3))).toBeNull();
    expect(verdict(mixed(2, 2))).toBeNull();
  });

  it("BUD-21@main-flows FR 4: невпевнене — N ≥ 5 і частка від 40 % до менше ніж 90 %; нижче 40 % правила немає (див. 39 %)", () => {
    expect(verdict(mixed(8, 10))).toBe("conflicting");
    expect(verdict(mixed(6, 10))).toBe("conflicting");
    expect(verdict(mixed(5, 10))).toBe("conflicting");
    expect(verdict(mixed(4, 10))).toBe("conflicting");
  });

  it("BUD-21@main-flows FR 4: межа 40 % — 39 % правила немає, 40 % невпевнене; N = 4 з 10 — це 40 %", () => {
    expect(verdict(mixed(39, 100))).toBeNull();
    expect(verdict(mixed(40, 100))).toBe("conflicting");
    expect(verdict(mixed(2, 5))).toBe("conflicting");
  });

  it("BUD-21@main-flows FR 4: межа 90 % — 89 % невпевнене, 90 % впевнене", () => {
    expect(verdict(mixed(89, 100))).toBe("conflicting");
    expect(verdict(mixed(90, 100))).toBe("confident");
  });

  it("BUD-21@main-flows FR 4, AC4: приклад Rozetka — 12 з 26 (46 %) невпевнене, а в PoC (60 %) правила немає", () => {
    const cats = mixed(12, 26);
    const poc = deriveSuggestions(rows(1, 26, "Мерчант", (i) => cats[i]!))[0]?.kind ?? null;
    expect(verdict(cats)).toBe("conflicting");
    expect(poc).toBeNull();
  });

  it("BUD-21@main-flows FR 4: категорія невпевненого правила — найчастіша", () => {
    const [s] = deriveSuggestions(
      rows(1, 10, "Мерчант", (i) => mixed(7, 10)[i]!),
      null,
      MAIN_FLOWS_UNCERTAIN_FROM_PERCENT,
    );
    expect(s).toMatchObject({ kind: "conflicting", categoryId: CAT.groceries, matched: 10, agreeing: 7 });
  });
});

describe("BUD-21@main-flows FR 5: найновіша категорія мерчанта", () => {
  it("BUD-21@main-flows AC7: Atlas Gym — правило на нову категорію, на стару правила немає", () => {
    const old = Array.from({ length: 20 }, (_, i) => rowOf(i + 1, "Atlas Gym", CAT.sport, dayOf(i * 20)));
    const fresh = Array.from({ length: 12 }, (_, i) =>
      rowOf(21 + i, "Atlas Gym", CAT.hobby, dayOf(455 + i * 40)),
    );
    const found = only(deriveSuggestions([...old, ...fresh]), "Atlas Gym");
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ kind: "confident", categoryId: CAT.hobby, matched: 12, agreeing: 12 });
    expect(found[0]!.since).toBe(dayOf(455));
  });
});

describe("BUD-21@main-flows FR 6: the run stores the 80/20 check", () => {
  it("BUD-21@main-flows FR 6: a completed run's check carries the split beside the rolling one", async () => {
    const SPACE = "00000000-0000-4000-8000-00000000a001";
    const run = {
      id: "00000000-0000-4000-8000-000000000a01",
      batchId: "00000000-0000-4000-8000-00000000b001",
      actorAccountId: "00000000-0000-4000-8000-00000000c001",
      status: "running" as const,
      count: 300,
      processed: 0,
      createdAt: 0,
      endedAt: null,
    };
    let stored: unknown = null;
    const tx = {
      run: async () => run,
      finish: async (_h: string, _id: string, _status: string, _s: unknown, _at: number, check: unknown) => {
        stored = check;
      },
    } as unknown as DerivationsTx;
    const source: HistorySourceRow[] = Array.from({ length: 300 }, (_, i) => ({
      row: i + 1,
      date: dayOf(i),
      amount: "-100.00",
      currency: "UAH",
      counterparty: "SILPO",
      description: "SILPO",
      shown: "SILPO",
      accountId: null,
      categoryId: CAT.groceries,
      transfer: false,
      tags: [],
    }));
    const deps: DerivationDeps = {
      source: { rows: async () => source, existing: async () => new Set() },
      merchants: { knownNames: async (_h, texts) => new Map(texts.map((t) => [t, "Сільпо"])) },
      transferCategory: async () => null,
      now: () => 0,
      newId: () => run.id,
    };
    await executeDerivation(deps, (_h, work) => work(tx), SPACE, run.id, source);
    expect(stored).toMatchObject({
      status: "ready",
      split: { status: "ready", rows: 60, covered: 60, agreeing: 60, from: dayOf(240), to: dayOf(299) },
    });
  });
});
