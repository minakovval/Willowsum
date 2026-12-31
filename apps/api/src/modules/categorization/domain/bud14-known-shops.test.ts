import { keyOfKnownShop } from "./known-shops.ts";
import { HAND_EXACT, HAND_SHOPS } from "./known-shops-hand.ts";
import { shopKey } from "./known-shop-key.ts";
import directory from "./known-shops.json" with { type: "json" };

/** BUD-14@main-flows FR 10: the directory of known shops — its look-up and the shipped file. */
const of = (text: string, amount = "-50.00") => keyOfKnownShop(text, amount);

describe("BUD-14@main-flows AC14: supermarkets, fuel and pharmacies get their category", () => {
  it.each([
    ["Mercadona", "groceries"],
    ["LIDL 123 MADRID", "groceries"],
    ["АТБ-Маркет 1234", "groceries"],
    ["Сільпо", "groceries"],
    ["Silpo", "groceries"],
    ["Восторг", "groceries"],
    ["OKKO", "fuel"],
    ["WOG АЗС 12", "fuel"],
    ["Аптека 911", "pharmacy"],
    ["Аптека АНЦ", "pharmacy"],
  ])("%s → %s", (text, key) => expect(of(text)).toBe(key));

  it("reads the cleaned name first and then the text as the bank wrote it", () => {
    expect(keyOfKnownShop(["Spotify", "PAYPAL *SPOTIFY"], "-5")).toBe("subscriptions");
    expect(keyOfKnownShop(["Аптека", "Аптека 911"], "-5")).toBe("pharmacy");
    expect(keyOfKnownShop([undefined, null, ""], "-5")).toBeNull();
    expect(keyOfKnownShop(null, "-5")).toBeNull();
  });
});

describe("BUD-14@main-flows AC15: online services as statements print them; the longest name wins", () => {
  it.each([
    ["UBER *EATS", "food-delivery"],
    ["UBER TRIP HELP.UBER.COM", "transport"],
    ["GLOVOAPP", "food-delivery"],
    ["NETFLIX.COM", "subscriptions"],
    ["Spotify AB", "subscriptions"],
    ["BOLT.EU/R/2412", "transport"],
    ["Booking.com", "travel"],
    ["Київстар", "mobile"],
  ])("%s → %s", (text, key) => expect(of(text)).toBe(key));
});

describe("BUD-14@main-flows AC16: banks, marketplaces, app stores, hypermarkets and people get nothing", () => {
  it.each([
    "ПриватБанк",
    "Raiffeisen Bank",
    "Rozetka",
    "Amazon.es",
    "APPLE.COM/BILL",
    "Google Play",
    "Auchan",
    "Ашан",
    "Carrefour",
    "Епіцентр К",
    "MediaMarkt",
    "Нова пошта",
    "Eva Kovalenko",
    "Мрія Іваненко",
    "Zara Petrenko",
    "Bolt Ivanenko",
    "Переказ Петренко",
    "Shellenberg",
    "Невідомий платіж",
  ])("%s → nothing", (text) => expect(of(text)).toBeNull());

  it("an ordinary word counts when it is the whole merchant name, whatever the case and punctuation", () => {
    expect(of("EVA")).toBe("household-supplies");
    expect(of("Zara")).toBe("clothing");
    expect(of("H & M")).toBe("clothing");
    expect(of("McDonald's")).toBe("cafes");
  });
});

describe("BUD-14@main-flows AC17: expenses only", () => {
  it.each(["50.00", "+50.00", "0", "-0.00", "0.00"])("amount %s gives nothing", (amount) =>
    expect(of("Mercadona", amount)).toBeNull(),
  );
  it("a small expense counts", () => expect(of("Mercadona", "-0.05")).toBe("groceries"));
});

describe("BUD-14@main-flows FR 10: the shipped directory file", () => {
  const categories = Object.entries(directory.categories) as [string, string[]][];
  const names = categories.flatMap(([, list]) => list);
  const keys = [
    ...["beauty", "cafes", "car-service", "children", "clothing", "entertainment", "fuel", "garden", "gifts"],
    ...[
      "groceries",
      "healthcare",
      "hobbies",
      "home",
      "household-supplies",
      "pets",
      "pharmacy",
      "sport",
      "travel",
    ],
  ];

  it("names its source, licence, version and date", () => {
    expect(directory.source).toContain(`name-suggestion-index@${directory.version}/`);
    expect(directory.licence).toContain("BSD-3-Clause");
    expect(directory.asOf).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
  });

  it("has known category keys, sorted folded names, none twice and none of digits only", () => {
    expect(Object.keys(directory.categories).filter((k) => !keys.includes(k))).toEqual([]);
    for (const [, list] of categories) expect(list).toEqual([...list].sort());
    expect(new Set(names).size).toBe(names.length);
    expect(names.filter((n) => !/\p{L}/u.test(n) || shopKey(n) !== n)).toEqual([]);
    expect(names.length).toBeGreaterThan(4000);
  });

  it("marks only its own names as exact, every short name but the allowed chains, and blocks nothing it holds", () => {
    const all = new Set(names);
    expect(directory.exact.filter((n) => !all.has(n))).toEqual([]);
    expect(directory.none.filter((n) => all.has(n))).toEqual([]);
    const short = names.filter((n) => n.replace(/ /gu, "").length <= 3 && !directory.exact.includes(n));
    const chains = ["atb", "атб", "wog", "kfc", "bp", "h&m"];
    expect(short.filter((n) => !chains.includes(n))).toEqual([]);
  });

  it("the hand list holds no name twice", () => {
    const hand = HAND_SHOPS.flatMap(([, list]) => list.map(shopKey));
    expect(new Set(hand).size).toBe(hand.length);
    expect(HAND_EXACT.map(shopKey).filter((n) => !hand.includes(n))).toEqual([]);
  });
});
