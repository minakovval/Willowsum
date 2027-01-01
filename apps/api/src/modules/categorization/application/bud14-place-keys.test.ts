import { describe, expect, it } from "vitest";
import { importChoice, placeKeys } from "./import-categories.ts";

/** BUD-14@main-flows FR 11: the base of places is the last source and is asked once for equal names. Synthetic data. */
const row = (id: string, counterparty: string, originalCurrency: string | null = "PLN") => ({
  id,
  counterparty,
  originalCurrency,
  amount: "-10.00",
});

describe("BUD-14@main-flows FR 11: the look-up in the base of places", () => {
  it("BUD-14@main-flows FR 11: asked only when no earlier source gives an allowed category", async () => {
    let asked = 0;
    const choose = (printed: { mcc?: string; bankCategory?: string }, merchant: string | null = null) =>
      importChoice(
        { counterparty: "Zielony Koszyk", amount: "-10.00", ...printed },
        {
          merchant,
          loan: false,
          tree: new Map([
            ["groceries", "g"],
            ["cafes", "c"],
          ]),
          allowed: async (id) => id ?? null,
          place: async () => {
            asked += 1;
            return "cafes";
          },
        },
      );
    expect(await choose({}, "m")).toMatchObject({ categoryId: "m", source: "merchant" });
    expect(await choose({ bankCategory: "Супермаркети" })).toMatchObject({ categoryId: "g", source: "bank" });
    expect(await choose({ mcc: "5411" })).toMatchObject({ categoryId: "g", source: "dictionary" });
    expect(asked).toBe(0);
    expect(await choose({})).toMatchObject({ categoryId: "c", source: "dictionary" });
    expect(asked).toBe(1);
  });

  it("BUD-14@main-flows FR 11: equal names in equal countries are looked up once per call", async () => {
    const asked: string[] = [];
    const places = {
      find: async (name: string) => {
        asked.push(name);
        return ["cafes"];
      },
    };
    const keys = await placeKeys(
      places,
      [
        row("a", "Zielony Koszyk"),
        row("b", "Zielony Koszyk"),
        row("c", "Zielony Koszyk", null),
        row("d", "Inny Koszyk"),
      ].map((r) => ({ row: r, loan: false })),
    );
    expect([...keys]).toEqual([
      ["a", "cafes"],
      ["b", "cafes"],
      ["d", "cafes"],
    ]);
    expect(asked).toEqual(["Zielony Koszyk", "Inny Koszyk"]);
  });
});
