import { KEYWORD_ENTRIES, keyOfKeyword } from "./dictionary.ts";
import { keyOfKnownShop, keyOfMerchant, lookUpShop } from "./known-shops.ts";
import { BLOCKED_EXACT, BLOCKED_SHOPS } from "./known-shops-hand.ts";
import { shopKey } from "./known-shop-key.ts";
import directory from "./known-shops.json" with { type: "json" };

/** BUD-14@main-flows FR 10: the directory of known shops with the keywords behind it, and the shipped file. */
const of = (text: string, amount = "-50.00") => keyOfMerchant(undefined, text, amount, false);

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
    ["Mercadona Madrid Atocha", "groceries"],
    ["Carrefour Express", "groceries"],
    ["Carrefour Gasolinera 4", "fuel"],
    ["Alcampo", "groceries"],
    ["Auchan", "groceries"],
    ["Ашан", "groceries"],
    ["Hipercor", "groceries"],
    ["Eroski", "groceries"],
    ["METRO CASH & CARRY", "groceries"],
    ["E.Leclerc", "groceries"],
    ["Епіцентр К", "home"],
    ["Leroy Merlin", "home"],
    ["MediaMarkt", "home"],
    ["COMFY 15", "home"],
    ["Фокстрот", "home"],
    ["ZARA 0042", "clothing"],
    ["EVA 123", "household-supplies"],
    ["ROSSMANN 123", "household-supplies"],
    ["DIA 3421", "groceries"],
  ])("%s → %s", (text, key) => expect(of(text)).toBe(key));

  it("reads the cleaned name first and then the text as the bank wrote it", () => {
    expect(keyOfMerchant("Spotify", "PAYPAL *SPOTIFY", "-5", false)).toBe("subscriptions");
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
    ["Amazon Prime*AB12", "subscriptions"],
    ["STEAMGAMES.COM", "entertainment"],
  ])("%s → %s", (text, key) => expect(of(text)).toBe(key));
});

describe("BUD-14@main-flows AC16: banks, marketplaces, universal stores, app stores and people get nothing", () => {
  it.each([
    "ПриватБанк",
    "Raiffeisen Bank",
    "Rozetka",
    "Amazon.es",
    "Amazon Coffee",
    "APPLE.COM/BILL",
    "Google Play",
    "El Corte Ingles",
    "Аврора",
    "Costco",
    "Walmart",
    "Нова пошта",
    "Переказ Петренко",
    "Shellenberg",
    "Невідомий платіж",
  ])("%s → nothing", (text) => expect(of(text)).toBeNull());

  it.each([
    ...["Eva Kovalenko", "Мрія Іваненко", "Zara Petrenko", "Zara Petrenko", "Novak Ivan"],
    ...[
      "Veronika Kovalenko",
      "Klara Novak",
      "Schmidt Peter",
      "Fischer Hans",
      "Schneider Anna",
      "Hoffner Jan",
    ],
    ...[
      "Lilly Rose",
      "Betty Smith",
      "Dona Maria",
      "Jasmin Kaya",
      "Adam Nowak",
      "Lucy Brown",
      "Celine Dubois",
    ],
    ...["Morgan Lee", "Odin Larsen", "Lloyd George", "Gabriels Ana", "Andrews Tom", "Marshal Ivan"],
    ...["Marriott Petro", "Hilton John", "Tom Ford Smith", "Real Madrid fans", "Quick loan", "Story time"],
    ...["Depot 5 rent", "Stark Tony", "Roller skates", "Ticket office", "Element of surprise"],
    ...["Edition one", "Practical course", "Forever young", "Five stars", "Hooks and lines", "Stadium tour"],
    ...["Kind regards", "Gamma ray", "Pause cafeteria"],
    ...["Rossmann Anna", "Marionnaud Claire", "Misako Tanaka"],
    ...["El Rincon de Pepe", "El Jamon Iberico Bar", "La Despensa Restaurante", "Il Forno Pizzeria"],
    ...["The Space Coworking", "The Works Barbershop", "The Stone Masonry", "U Store Self Storage"],
    ...["Biedronka Anna", "Kik Tomasz", "Hunkemoller Jan", "Brocard Marie", "Sklavenitis Nikos"],
    ...[
      "Van Dal Peter",
      "Louis Vuitton Martin",
      "Dr Martens Praxis",
      "Four Seasons Landscaping",
      "New Balance 100 EUR",
    ],
  ])("a transfer or a plain phrase «%s» gets no category", (text) => expect(of(text)).toBeNull());

  it("a one-word name outside the chains counts when it is the whole merchant name, numbers aside", () => {
    expect(of("EVA")).toBe("household-supplies");
    expect(of("Zara")).toBe("clothing");
    expect(of("H & M Gran Via")).toBe("clothing");
    expect(of("McDonald's Puerta del Sol")).toBe("cafes");
    expect(of("COMPRA TARJ. MERCADONA")).toBe("groceries");
  });
});

describe("BUD-14@main-flows AC17: expenses only", () => {
  it.each(["50.00", "+50.00", "0", "-0.00", "0.00"])("amount %s gives nothing", (amount) =>
    expect(keyOfKnownShop("Mercadona", amount)).toBeNull(),
  );
  it("a small expense counts", () => expect(keyOfKnownShop("Mercadona", "-0.05")).toBe("groceries"));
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

  it("marks only its own names as exact, every short name but a few chains, and blocks nothing it holds", () => {
    const all = new Set(names);
    expect(directory.exact.filter((n) => !all.has(n))).toEqual([]);
    expect(directory.none.filter((n) => all.has(n))).toEqual([]);
    const short = names.filter((n) => n.replace(/ /gu, "").length <= 3 && !directory.exact.includes(n));
    const chains = [
      "atb",
      "атб",
      "wog",
      "вог",
      "upg",
      "юпг",
      "kfc",
      "h&m",
      "c&a",
      "ksd",
      "ксд",
      "tgb",
      "omv",
    ];
    expect(short.filter((n) => !chains.includes(n))).toEqual([]);
  });

  it("holds no Wikidata id and no name of a supermarket as a station", () => {
    expect(names.filter((n) => /^q\d+$/u.test(n))).toEqual([]);
    expect(names.filter((n) => ["walmart", "safeway"].includes(n))).toEqual([]);
  });

  it("the keyword tables and the directory give a name of both one category", () => {
    const conflicts = KEYWORD_ENTRIES.map((n) => [n, lookUpShop(n, "-1"), keyOfKeyword(n)] as const).filter(
      ([, shop, keyword]) => shop !== undefined && shop !== keyword,
    );
    expect(conflicts).toEqual([]);
  });

  it("the blocked list holds no name twice", () => {
    const blocked = BLOCKED_SHOPS.map(shopKey);
    expect(new Set(blocked).size).toBe(blocked.length);
    expect(BLOCKED_EXACT.map(shopKey).filter((n) => !blocked.includes(n))).toEqual([]);
  });
});

describe("BUD-14@main-flows AC16: the names the generated file gives nothing are loaded", () => {
  it("every name of its `none` list is known and gives nothing", () => {
    expect(directory.none.length).toBeGreaterThan(0);
    for (const name of directory.none) expect(lookUpShop(name, "-5.00"), name).not.toBeUndefined();
    expect(lookUpShop("epitsentr k ekspres", "-5.00")).toBeNull();
  });
});
