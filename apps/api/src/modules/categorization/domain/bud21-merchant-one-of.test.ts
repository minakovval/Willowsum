import { describe, expect, it } from "vitest";
import { deriveSuggestions, type DerivationRow } from "./history-derivation.ts";

/** BUD-21@main-flows FR 9: merchants of one category are one rule «Мерчант — одне з N». Synthetic rows only. */
const TAXI = "00000000-0000-4000-8000-0000000000a1";
const FOOD = "00000000-0000-4000-8000-0000000000a2";
const TRANSFER = "00000000-0000-4000-8000-0000000000a3";

let n = 1;
const rows = (merchant: string, count: number, categoryId: string, amount = "-100.00"): DerivationRow[] =>
  Array.from({ length: count }, () => {
    const i = n++;
    return {
      row: i,
      date: new Date(Date.UTC(2025, 0, 1) + i * 86_400_000).toISOString().slice(0, 10),
      amount,
      currency: "UAH",
      merchant,
      description: null,
      accountId: null,
      tags: [],
    } satisfies Omit<DerivationRow, "categoryId"> as unknown as DerivationRow & { categoryId: string };
  }).map((r) => ({ ...r, categoryId }));

describe("BUD-21@main-flows FR 9: «Мерчант — одне з N»", () => {
  it("BUD-21@main-flows AC12: Uklon and Bolt of one category are one row «Мерчант — одне з 2: Uklon, Bolt»", () => {
    const out = deriveSuggestions([...rows("Uklon", 6, TAXI), ...rows("Bolt", 5, TAXI)]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      kind: "confident",
      categoryId: TAXI,
      matched: 11,
      agreeing: 11,
      conditions: [{ field: "merchant", operator: "oneOf", values: ["Uklon", "Bolt"] }],
    });
  });

  it("BUD-21@main-flows AC9: four merchants of one category give one row with the sum of their rows and amounts, no exceptions", () => {
    const input = [
      ...rows("Сільпо", 200, FOOD, "-500.00"),
      ...rows("АТБ", 100, FOOD, "-500.00"),
      ...rows("Novus", 60, FOOD, "-500.00"),
      ...rows("Варус", 52, FOOD, "-500.00"),
    ];
    const [one, ...rest] = deriveSuggestions(input);
    expect(rest).toEqual([]);
    expect(one).toMatchObject({
      kind: "confident",
      matched: 412,
      exceptions: [],
      totals: [{ currency: "UAH", amount: "206000.00" }],
      conditions: [{ field: "merchant", operator: "oneOf", values: ["Сільпо", "АТБ", "Novus", "Варус"] }],
    });
  });

  it("BUD-21@main-flows FR 9: a lone merchant stays «дорівнює», other categories are not joined, transfers stay one per merchant", () => {
    const out = deriveSuggestions(
      [
        ...rows("Uklon", 6, TAXI),
        ...rows("Сільпо", 6, FOOD),
        ...rows("Моно", 5, TRANSFER),
        ...rows("Приват", 5, TRANSFER),
      ],
      TRANSFER,
    );
    expect(out.map((s) => s.conditions.map((c) => c.operator))).toEqual([
      ["equals"],
      ["equals"],
      ["equals"],
      ["equals"],
    ]);
  });
});
