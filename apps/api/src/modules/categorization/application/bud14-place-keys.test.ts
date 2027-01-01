import { describe, expect, it } from "vitest";
import type { Gazetteer, PlaceRow } from "../domain/purchase-place.ts";
import { shopKey } from "../domain/known-shop-key.ts";
import { AROUND_PAGE, importChoice, placeKeys } from "./import-categories.ts";

/** BUD-14@main-flows FR 11: the base of places is the last source and is asked once for equal names. Synthetic data. */
const row = (
  id: string,
  counterparty: string,
  originalCurrency: string | null = "PLN",
  accountId = "account",
) => ({
  id,
  accountId,
  date: "2026-05-10",
  counterparty,
  originalCurrency,
  currency: "UAH",
  amount: "-10.00",
  eligible: true,
  bankDescription: null,
  mcc: null,
});
type Row = ReturnType<typeof row>;

const MADRID = { country: "ES", cell: 1304 * 3600 + 1762, population: 3000 };
const VALENCIA = { country: "ES", cell: 1294 * 3600 + 1796, population: 800 };
const CITIES = new Map([
  [shopKey("madrid"), [MADRID]],
  [shopKey("valencia"), [VALENCIA]],
]);
const gazetteer: Gazetteer = (name) => CITIES.get(name) ?? [];

/** A base of two shops a city, and each account's neighbours; what was asked of either is kept. */
function world(neighbours: Record<string, readonly PlaceRow[]> = {}) {
  const found: string[] = [];
  const read: number[] = [];
  const deps = {
    places: {
      cities: async () => gazetteer,
      find: async (name: string, _countries: readonly string[], cells?: ReadonlySet<number>) => {
        found.push(name);
        if (cells?.has(MADRID.cell)) return ["cafes"];
        if (cells?.has(VALENCIA.cell)) return ["groceries"];
        return cells ? [] : ["cafes"];
      },
    },
    inputs: {
      around: async (_householdId: string, rows: readonly { id: string; accountId: string }[]) => {
        read.push(rows.length);
        return new Map(rows.map((r) => [r.id, neighbours[r.accountId] ?? []]));
      },
    },
  } as unknown as Parameters<typeof placeKeys>[0];
  const keys = (rows: readonly Row[]) =>
    placeKeys(
      deps,
      "household",
      rows.map((r) => ({ row: r, loan: false })),
    );
  return { found, read, keys, deps };
}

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
    const { found, keys } = world();
    const answered = await keys([
      row("a", "Zielony Koszyk"),
      row("b", "Zielony Koszyk"),
      row("c", "Zielony Koszyk", null),
      row("d", "Inny Koszyk"),
    ]);
    expect([...answered]).toEqual([
      ["a", "cafes"],
      ["b", "cafes"],
      ["d", "cafes"],
    ]);
    expect(found).toEqual(["Zielony Koszyk", "Inny Koszyk"]);
  });

  it("BUD-14@main-flows FR 11, AC27: rows looked up together get what each gets alone", async () => {
    const neighbours = {
      madrid: [row("m", "Sklep A MADRID ES", null, "madrid")],
      valencia: [row("v", "Sklep B VALENCIA ES", null, "valencia")],
    };
    const rows = [
      row("a", "Zielony Koszyk", null, "madrid"),
      row("b", "Zielony Koszyk", null, "valencia"),
      row("c", "Zielony Koszyk", null, "nowhere"),
      row("d", "Zielony Koszyk VALENCIA ES", null, "madrid"),
    ];
    const together = [...(await world(neighbours).keys(rows))];
    const alone = [];
    for (const one of rows) alone.push(...(await world(neighbours).keys([one])));
    expect(together).toEqual(alone);
    expect(together).toEqual([
      ["a", "cafes"],
      ["b", "groceries"],
      ["d", "groceries"],
    ]);
  });

  it("BUD-14@main-flows FR 11: the neighbours of many rows are read by one query for each page of them", async () => {
    const many = Array.from({ length: 2 * AROUND_PAGE + 200 }, (_, i) =>
      row(`r${i}`, "Zielony Koszyk", null),
    );
    const bare = world();
    await bare.keys(many);
    expect(bare.read).toEqual([AROUND_PAGE, AROUND_PAGE, 200]);
    const named = world();
    await named.keys(many.map((r) => ({ ...r, counterparty: "Zielony Koszyk MADRID ES" })));
    expect(named.read).toEqual([]);
    // Equal names in the equal city: one question to the base for all of them.
    expect(named.found).toHaveLength(1);
  });

  it("BUD-14@main-flows AC27: a neighbour of many rows has its text read once per call", async () => {
    const neighbours = { account: [row("m", "Sklep A MADRID ES")] };
    let looked = 0;
    const lookedFor = async (count: number) => {
      const { keys, deps } = world(neighbours);
      deps.places!.cities = async () => (name) => {
        looked += 1;
        return gazetteer(name);
      };
      looked = 0;
      await keys(Array.from({ length: count }, (_, i) => row(`r${i}`, "Zielony Koszyk")));
      return looked;
    };
    const one = await lookedFor(1);
    // Each further row costs only the reading of its own text.
    const own = (await lookedFor(2)) - one;
    expect(await lookedFor(101)).toBe(one + 100 * own);
    expect(own).toBeLessThan(one);
  });

  it("BUD-14@main-flows AC23: cities that cannot be read give no category and no failure", async () => {
    const { keys, deps } = world();
    expect((await keys([row("a", "Zielony Koszyk")])).size).toBe(1);
    deps.places!.cities = () => Promise.reject(new Error("broken"));
    expect((await keys([row("a", "Zielony Koszyk")])).size).toBe(0);
  });
});
