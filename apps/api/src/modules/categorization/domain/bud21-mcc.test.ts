import { describe, expect, it } from "vitest";
import { deriveSuggestions, type DerivationRow } from "./history-derivation.ts";

/** BUD-21@PoC FR 32: MCC is an extra check only. Every row is synthetic; the category is an opaque id. */
const UTILITIES = "00000000-0000-4000-8000-000000000008";
const GROCERIES = "00000000-0000-4000-8000-000000000001";
const day = (i: number) => new Date(Date.UTC(2025, 0, 1) + i * 86_400_000).toISOString().slice(0, 10);

/** 12 rows without a merchant whose descriptions contain «оплата», all «Комунальні», with the given MCCs in turn. */
function payments(mccs: readonly (string | null)[]): DerivationRow[] {
  return mccs.map((mcc, i) => ({
    row: i + 1,
    date: day(i),
    amount: "-100.00",
    currency: "UAH",
    merchant: null,
    description: `Оплата послуги ${i + 1}`,
    accountId: null,
    categoryId: UTILITIES,
    tags: [],
    mcc,
  }));
}
const repeat = (code: string, n: number) => Array.from({ length: n }, () => code);

const noMccCondition = (s: ReturnType<typeof deriveSuggestions>) =>
  s.every((x) => x.conditions.every((c) => (c.field as string) !== "mcc"));

describe("BUD-21@PoC FR 32: MCC as an additional check only", () => {
  it("BUD-21@PoC FR 32, MCC evidence of the uniform branch (the demotion branch is not tested yet): 12 rows «оплата» all with MCC 4900 give a confident «Опис містить оплата» with the evidence «MCC 4900 — 12 рядків» and no MCC condition", () => {
    const out = deriveSuggestions(payments(repeat("4900", 12)));
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      kind: "confident",
      categoryId: UTILITIES,
      matched: 12,
      mcc: { code: "4900", rows: 12 },
    });
    expect(out[0]!.conditions).toHaveLength(1);
    expect(out[0]!.conditions[0]).toMatchObject({ field: "description", operator: "contains" });
    expect(noMccCondition(out)).toBe(true);
  });

  it("BUD-21@PoC FR 32, MCC evidence of the uniform branch (the demotion branch is not tested yet): 5 rows with MCC 4900, 4 with 5411 and 3 with 5812 show «4900 — 5 рядків» as the evidence and still have no MCC condition", () => {
    const out = deriveSuggestions(
      payments([...repeat("4900", 5), ...repeat("5411", 4), ...repeat("5812", 3)]),
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.mcc).toEqual({ code: "4900", rows: 5 });
    expect(noMccCondition(out)).toBe(true);
  });

  it("BUD-21@PoC FR 32: the most frequent MCC counts only the agreeing rows; on a tie the smaller code; rows without an MCC are not counted", () => {
    const rows = payments([...repeat("5812", 3), ...repeat("4900", 3), null, null, null, null, null, null]);
    expect(deriveSuggestions(rows)[0]!.mcc).toEqual({ code: "4900", rows: 3 });
  });

  it("BUD-21@PoC FR 32: a file without an MCC column gives no MCC evidence", () => {
    const out = deriveSuggestions(payments(Array.from({ length: 12 }, () => null)));
    expect(out).toHaveLength(1);
    expect(out[0]!.mcc).toBeNull();
  });

  it("BUD-21@PoC FR 32: MCC changes no merchant suggestion, no verdict and no order — the same rows without MCCs give the same suggestions", () => {
    const rows: DerivationRow[] = [
      ...payments([...repeat("4900", 5), ...repeat("5411", 4), ...repeat("5812", 3)]),
      ...Array.from({ length: 14 }, (_, i): DerivationRow => ({
        row: 100 + i,
        date: day(100 + i),
        amount: "-50.00",
        currency: "UAH",
        merchant: "Сільпо",
        description: null,
        accountId: null,
        categoryId: GROCERIES,
        tags: [],
        mcc: i % 2 === 0 ? "5411" : "5499",
      })),
    ];
    const withMcc = deriveSuggestions(rows);
    const without = deriveSuggestions(rows.map((r) => ({ ...r, mcc: null })));
    expect(withMcc.map((s) => ({ ...s, mcc: null }))).toEqual(without.map((s) => ({ ...s, mcc: null })));
    expect(withMcc.find((s) => s.conditions[0]!.field === "merchant")!.mcc).toEqual({
      code: "5411",
      rows: 7,
    });
    expect(noMccCondition(withMcc)).toBe(true);
  });

  it("BUD-21@PoC AC29: the same rows with MCCs give the same suggestions and order, also when they come in another order", () => {
    const rows = payments([...repeat("4900", 5), ...repeat("5411", 4), ...repeat("5812", 3)]);
    const first = deriveSuggestions(rows);
    expect(deriveSuggestions(rows)).toEqual(first);
    expect(deriveSuggestions([...rows].reverse())).toEqual(first);
  });
});
