import { describe, expect, it } from "vitest";
import { shopKey } from "./known-shop-key.ts";
import { cellsAround, cityOfRow, placeOfPurchase, type City, type PlaceRow } from "./purchase-place.ts";

/** BUD-14@main-flows FR 11: where an expense was made, as the statement's texts say. */
const cell = (row: number, column: number) => row * 3600 + column;
const city = (country: string, population: number, at = cell(1000, 1000)): City => ({
  country,
  cell: at,
  population,
});
const MADRID = city("ES", 3000, cell(1304, 1763));
const VALENCIA_ES = city("ES", 800, cell(1294, 1796));
const VALENCIA_VE = city("VE", 1400, cell(1001, 1120));
const TOLEDO_ES = city("ES", 85, cell(1298, 1759));
const TOLEDO_US = city("US", 270, cell(1316, 964));
const KYIV = city("UA", 2900, cell(1404, 2105));
const LVIV = city("UA", 720, cell(1398, 2040));
const SAN_SEBASTIAN = city("ES", 188, cell(1333, 1780));
const GAZETTEER: Record<string, readonly City[]> = {
  madrid: [MADRID],
  valencia: [VALENCIA_VE, VALENCIA_ES],
  toledo: [TOLEDO_US, TOLEDO_ES],
  kyiv: [KYIV],
  київ: [KYIV],
  lviv: [LVIV],
  "san sebastian": [SAN_SEBASTIAN],
};
const FOLDED = new Map(Object.entries(GAZETTEER).map(([name, all]) => [shopKey(name), all]));
const cities = (name: string) => FOLDED.get(name) ?? [];

const row = (counterparty: string, more: Partial<PlaceRow> = {}): PlaceRow => ({
  date: "2026-05-10",
  amount: "-10.00",
  currency: "EUR",
  originalCurrency: null,
  counterparty,
  bankDescription: null,
  mcc: null,
  ...more,
});
const own = (counterparty: string, more: Partial<PlaceRow> = {}) =>
  cityOfRow(row(counterparty, more), cities);

describe("BUD-14@main-flows AC25: the city a row names itself", () => {
  it("at the end of the text, after a country code, a postcode and numbers; the name is what is left", () => {
    for (const text of [
      "ZIELONY KOSZYK MADRID",
      "ZIELONY KOSZYK MADRID ES",
      "ZIELONY KOSZYK MADRID ESP",
      "ZIELONY KOSZYK 28001 MADRID",
      "ZIELONY KOSZYK, MADRID 28001 ES 004",
    ])
      expect(own(text), text).toEqual({ city: MADRID, name: "ZIELONY KOSZYK" });
    expect(own("ZIELONY KOSZYK SAN SEBASTIAN")).toEqual({ city: SAN_SEBASTIAN, name: "ZIELONY KOSZYK" });
    expect(own("Зелений Кошик М.Київ", { currency: "UAH" })).toEqual({ city: KYIV, name: "Зелений Кошик" });
  });

  it("or a segment of its own between commas or double spaces", () => {
    expect(own("ZIELONY KOSZYK, MADRID, CALLE MAYOR")).toEqual({ city: MADRID, name: "ZIELONY KOSZYK" });
    expect(own("ZIELONY KOSZYK  28001 MADRID  TERMINAL A")).toEqual({
      city: MADRID,
      name: "ZIELONY KOSZYK",
    });
  });

  it("in the counterparty, else in the bank's text", () => {
    expect(own("ZIELONY KOSZYK", { bankDescription: "CARD ZIELONY KOSZYK LVIV UA" })?.city).toBe(LVIV);
    expect(own("ZIELONY KOSZYK KYIV", { currency: "UAH", bankDescription: "X LVIV" })?.city).toBe(KYIV);
  });

  it("country codes and words with digits stay in the name; only words with no letter leave its end", () => {
    for (const [text, name] of [
      ["CASA DE TOLEDO ES", "CASA DE"],
      ["PIZZA IN MADRID", "PIZZA IN"],
      ["7-ELEVEN MADRID", "7-ELEVEN"],
      ["H2O MADRID", "H2O"],
      ["BAR 1900 MADRID", "BAR"],
      ["ZIELONY KOSZYK MADRID T1234", "ZIELONY KOSZYK"],
    ] as const)
      expect(own(text)?.name, text).toBe(name);
  });

  it("among segments only the last eight are looked at", () => {
    const after = (n: number) => `ZIELONY KOSZYK, MADRID${", X".repeat(n)}`;
    expect(own(after(7))?.city).toBe(MADRID);
    expect(own(after(8))).toBeNull();
  });

  it("a city with no name before it, or a word in the middle of a text, names none", () => {
    for (const text of ["MADRID", "MADRID ES", "28001 MADRID", "MADRID ZIELONY KOSZYK", "ZIELONY KOSZYK"])
      expect(own(text), text).toBeNull();
  });
});

describe("BUD-14@main-flows AC26: cities of one name", () => {
  it("the printed currency's countries only, whatever else says", () => {
    expect(own("X VALENCIA", { originalCurrency: "EUR" })?.city).toBe(VALENCIA_ES);
    expect(own("X VALENCIA VE", { originalCurrency: "EUR" })?.city).toBe(VALENCIA_ES);
    expect(own("X KYIV", { originalCurrency: "EUR" })).toBeNull();
    expect(own("X MADRID", { originalCurrency: "XXX" })).toBeNull();
  });

  it("else the country code in the text", () => {
    expect(own("X TOLEDO ES")?.city).toBe(TOLEDO_ES);
    expect(own("X TOLEDO USA", { currency: "EUR" })?.city).toBe(TOLEDO_US);
    expect(own("X MADRID US")).toBeNull();
  });

  it("else the countries of the account's currency; a city elsewhere is no city at all", () => {
    expect(own("X TOLEDO")?.city).toBe(TOLEDO_ES);
    expect(own("X TOLEDO", { currency: "USD" })?.city).toBe(TOLEDO_US);
    for (const text of ["X MADRID", "X VALENCIA"]) expect(own(text, { currency: "UAH" }), text).toBeNull();
    // A code in the text or a printed currency is stronger than the account's.
    expect(own("X MADRID ES", { currency: "UAH" })?.city).toBe(MADRID);
    expect(own("X MADRID", { currency: "UAH", originalCurrency: "EUR" })?.city).toBe(MADRID);
  });

  it("among them the largest, only five times larger than the next; else no city", () => {
    const big = city("US", 10_000);
    const small = city("EC", 2000);
    const usd = row("X BIG", { currency: "USD" });
    expect(cityOfRow(usd, () => [small, big])?.city).toBe(big);
    expect(cityOfRow(usd, () => [city("EC", 2001), big])).toBeNull();
  });
});

describe("BUD-14@main-flows AC27: a row that names no city", () => {
  const near = (text: string, date: string, more: Partial<PlaceRow> = {}) => row(text, { date, ...more });
  const place = (others: readonly PlaceRow[], more: Partial<PlaceRow> = {}) =>
    placeOfPurchase(row("ZIELONY KOSZYK", more), others, cities);

  it("the cities of the account's other expenses within 3 days, all together", () => {
    const others = [
      near("A MADRID ES", "2026-05-07"),
      near("B TOLEDO ES", "2026-05-13"),
      near("C MADRID", "2026-05-11"),
      near("D LVIV UA", "2026-05-14"),
      near("E KYIV UA", "2026-05-06"),
    ];
    expect(place(others)).toEqual([MADRID, TOLEDO_ES]);
  });

  it("else the usual city: over half of those with a city within 45 days, three at least", () => {
    const usual = (cities: readonly string[]) => cities.map((c) => near(`A ${c} UA`, "2026-04-20"));
    expect(place(usual(["KYIV", "KYIV", "KYIV", "LVIV", "LVIV"]))).toEqual([KYIV]);
    expect(place(usual(["KYIV", "KYIV", "LVIV"]))).toEqual([]);
    expect(place(usual(["KYIV", "KYIV", "KYIV", "LVIV", "LVIV", "LVIV"]))).toEqual([]);
    expect(place(["KYIV", "KYIV", "KYIV"].map((c) => near(`A ${c} UA`, "2026-03-25")))).toEqual([]);
  });

  it("a city of a country that does not pay in the printed currency is dropped", () => {
    const others = [near("A KYIV UA", "2026-05-10"), near("B MADRID", "2026-05-10")];
    expect(place(others, { originalCurrency: "EUR" })).toEqual([MADRID]);
    expect(place([near("A KYIV UA", "2026-05-10")], { originalCurrency: "EUR" })).toEqual([]);
  });

  it("a neighbour whose city does not use its account's currency proves nothing", () => {
    expect(place([near("IVAN MADRID", "2026-05-10", { currency: "UAH" })], { currency: "UAH" })).toEqual([]);
  });

  it("income, money moved and online purchases are no proof", () => {
    const no = [
      near("A MADRID", "2026-05-10", { amount: "10.00" }),
      near("A MADRID", "2026-05-10", { mcc: "4829" }),
      near("A MADRID", "2026-05-10", { mcc: "6011" }),
      near("WWW.SHOP MADRID", "2026-05-10"),
      near("SHOP.COM MADRID", "2026-05-10"),
      near("A MADRID", "2026-05-10", { bankDescription: "shop.ua order" }),
      ...["4816", "4899", "5815", "5818", "5960", "5969"].map((mcc) =>
        near("A MADRID", "2026-05-10", { mcc }),
      ),
    ];
    expect(place(no)).toEqual([]);
    for (const other of no) expect(cityOfRow(other, cities), other.counterparty ?? "").toBeNull();
    expect(cityOfRow(near("A S.A. MADRID", "2026-05-10", { mcc: "5970" }), cities)?.city).toBe(MADRID);
  });
});

describe("BUD-14@main-flows AC25: the cells of a city", () => {
  it("the centre's and the eight around it, across the 180th meridian and at the poles", () => {
    expect([...cellsAround(cell(100, 200))].sort((a, b) => a - b)).toEqual(
      [99, 100, 101].flatMap((r) => [199, 200, 201].map((c) => cell(r, c))),
    );
    expect(cellsAround(cell(100, 3599))).toContain(cell(101, 0));
    expect(cellsAround(cell(100, 0))).toContain(cell(99, 3599));
    expect(cellsAround(cell(0, 5)).size).toBe(6);
    expect(cellsAround(cell(1799, 5)).size).toBe(6);
  });
});
