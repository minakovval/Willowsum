import { describe, expect, it } from "vitest";
import { keyOfImportKeyword, keyOfKeyword } from "./dictionary.ts";

/**
 * BUD-01@poc FR 4 (and BUD-01@main-flows FR 4 «за словником»): well-known shops and services of the three markets by
 * their name as a statement prints it. Every row is invented.
 */
const check = (cases: Readonly<Record<string, readonly string[]>>) => {
  for (const [key, texts] of Object.entries(cases))
    for (const text of texts) expect([text, keyOfKeyword(text)]).toEqual([text, key]);
};
const none = (texts: readonly string[]) => {
  for (const text of texts) expect([text, keyOfKeyword(text)]).toEqual([text, null]);
};

describe("BUD-01@poc FR 4: well-known names of each market", () => {
  it("BUD-01@poc FR 4: Ukraine", () => {
    check({
      groceries: [
        "VARUS 12 DNIPRO",
        "Варус",
        "Ашан Київ",
        "METRO CASH & CARRY",
        "Метро Кеш енд Кері",
        "Фора",
        "Еко маркет 7",
        "ЕКОМАРКЕТ",
        "Восторг",
        "VOSTORG 3",
      ],
      home: ["Епіцентр К", "EPICENTRK.UA", "COMFY 15", "Фокстрот", "FOXTROT LVIV", "JYSK"],
      beauty: ["EVA 123", "Єва", "Watsons Kyiv"],
      fuel: ["UPG 21", "ОККО", "WOG 5"],
      "food-delivery": ["GLOVO 12 KYIV", "Глово"],
      transport: ["UKLON", "Київський метрополітен"],
    });
  });

  it("BUD-01@poc FR 4: Spain", () => {
    check({
      groceries: [
        "MERCADONA 1234 VALENCIA",
        "CARREFOUR EXPRESS",
        "LIDL",
        "DIA 3421",
        "SUPERMERCADOS DIA MADRID",
        "CONSUM",
        "ALCAMPO",
        "EROSKI CITY",
        "HIPERCOR",
        "AHORRAMAS",
        "BONPREU",
        "ALDI",
      ],
      fuel: ["REPSOL 55", "CEPSA", "GALP", "SHELL 1234", "BP 7", "CARREFOUR GASOLINERA"],
      transport: ["RENFE VIRTUAL", "METRO DE MADRID", "CABIFY"],
      home: ["IKEA ALCORCON", "LEROY MERLIN", "MEDIA MARKT", "MEDIAMARKT", "ZARA HOME"],
      clothing: ["ZARA 0042", "PRIMARK", "H&M 0123 MADRID", "ZARA.COM"],
      sport: ["DECATHLON"],
      mobile: ["MOVISTAR", "Orange", "ORANGE ESPANA SA"],
      utilities: ["IBERDROLA CLIENTES", "ENDESA", "NATURGY"],
    });
  });

  it("BUD-01@poc FR 4: international", () => {
    check({
      subscriptions: [
        "GOOGLE *YouTube",
        "APPLE.COM/BILL",
        "OPENAI *CHATGPT",
        "Amazon Prime*AB12",
        "DISNEY+",
        "Disney Plus",
        "Microsoft 365",
        "NETFLIX.COM",
      ],
      entertainment: ["STEAM 99", "STEAMGAMES.COM", "PlayStation Network"],
      travel: ["BOOKING.COM", "Booking 123", "AIRBNB * XY", "RYANAIR", "WIZZ AIR"],
      cafes: ["McDonald's 45", "MCDONALDS", "McDonald’s", "Макдональдз", "KFC", "STARBUCKS", "Burger King"],
      clothing: ["NIKE STORE", "ADIDAS"],
      fuel: ["Shell"],
    });
  });

  it("BUD-01@poc FR 4: food delivery wins over the ride service; glued and starred forms", () => {
    check({
      "food-delivery": [
        "UBER EATS",
        "UBEREATS",
        "UBER*EATS",
        "UBER *EATS HELP.UBER.COM",
        "BOLT FOOD",
        "BoltFood",
        "Glovo",
      ],
      transport: ["UBERTRIP", "UBER *TRIP HELP.UBER.COM", "Uber", "BOLT.EU/O/2312"],
    });
    none(["UBERWEISUNG", "Boltonia Ltd"]);
  });

  it("BUD-01@poc FR 4: an everyday word or a person's name gives nothing inside another name", () => {
    none([
      "Eva López",
      "Переказ Єва Коваль",
      "Un dia de playa",
      "Orange Juice Bar 1",
      "Metro",
      "Метро",
      "Prom night",
      "Apple Pie Studio",
      "Nova Studio",
      "Shell Collector Ltd",
      "BP Consulting",
      "Booking fee",
      "Zara López",
      "Steam cleaning",
      "Disney Pérez",
      "Fora de casa",
      "Consum electric",
      "John H M Smith",
    ]);
  });

  it("BUD-01@poc FR 4: a shop that sells everything, a post office and a payment means give none", () => {
    none([
      "Google Pay",
      "Apple Pay",
      "APPLE STORE",
      "GOOGLE",
      "MICROSOFT",
      "AMAZON MARKETPLACE",
      "AliExpress",
      "Temu",
      "Розетка",
      "ROZETKA.UA",
      "PROM.UA",
      "Нова пошта",
      "Укрпошта",
      "Аврора",
    ]);
    check({ groceries: ["Google Pay SILPO"] });
  });

  it("BUD-01@poc FR 4: the longer phrase wins over a shorter word; interest still needs a loan charge", () => {
    check({ home: ["Carrefour Zara Home"], fuel: ["Carrefour Gasolinera 4"] });
    expect(keyOfImportKeyword("Uber Eats", "-1.00", false)).toBe("food-delivery");
  });
});
