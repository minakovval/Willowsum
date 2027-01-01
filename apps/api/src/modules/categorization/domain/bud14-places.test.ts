import { describe, expect, it } from "vitest";
import { countriesOfCurrency, keyOfPlaces, namesForPlaces } from "./places.ts";

/** BUD-14@main-flows FR 11: what is asked of the base of places and how its answer is read. */
describe("BUD-14@main-flows AC19: the currency of the purchase names the countries", () => {
  it("a currency of one country names it; the euro and the dollar name every country that pays in them", () => {
    expect(countriesOfCurrency("PLN")).toEqual(["PL"]);
    expect(countriesOfCurrency("UAH")).toEqual(["UA"]);
    expect(countriesOfCurrency("EUR")).toEqual(expect.arrayContaining(["ES", "DE", "FR", "HR", "ME", "XK"]));
    expect(countriesOfCurrency("EUR")).not.toContain("PL");
    expect(countriesOfCurrency("USD")).toEqual(expect.arrayContaining(["US", "EC", "PA", "PR"]));
    expect(countriesOfCurrency("GBP")).toEqual(["GB", "GG", "IM", "JE"]);
    expect(countriesOfCurrency("ZAR")).toEqual(["ZA", "LS", "NA", "SZ"]);
    expect(countriesOfCurrency("SGD")).toEqual(["SG", "BN"]);
    for (const none of ["", "XXX", "BTC"]) expect(countriesOfCurrency(none), none).toEqual([]);
  });

  it("no country is listed for two currencies, and every code is two capital letters", () => {
    const seen = new Set<string>();
    for (const currency of Intl.supportedValuesOf("currency"))
      for (const cc of countriesOfCurrency(currency)) {
        expect(cc).toMatch(/^[A-Z]{2}$/u);
        expect(seen.has(cc), `${cc} ${currency}`).toBe(false);
        seen.add(cc);
      }
    expect(seen.size).toBeGreaterThan(150);
  });
});

describe("BUD-14@main-flows AC20: only one category, named, of every place decides", () => {
  it("all the places agree", () => {
    expect(keyOfPlaces(["cafes"])).toBe("cafes");
    expect(keyOfPlaces(["cafes", "cafes", "cafes"])).toBe("cafes");
  });

  it("several categories, a place without one, or no place: nothing, whatever the majority", () => {
    expect(keyOfPlaces([])).toBeNull();
    expect(keyOfPlaces(["other"])).toBeNull();
    expect(keyOfPlaces([...Array<string>(20).fill("cafes"), "other"])).toBeNull();
    expect(keyOfPlaces([...Array<string>(20).fill("cafes"), "groceries"])).toBeNull();
    expect(keyOfPlaces(["other", "cafes"])).toBeNull();
  });
});

describe("BUD-14@main-flows AC21: what is never looked up", () => {
  const names = (text: string, amount = "-5.00", cleaned?: string) =>
    namesForPlaces(cleaned, text, amount, false);

  it("asks by the cleaned name first, then by the bank's text", () => {
    expect(names("POS 77 ZIELONY KOSZYK", "-5", "Zielony Koszyk")).toEqual([
      "Zielony Koszyk",
      "POS 77 ZIELONY KOSZYK",
    ]);
    expect(names("Zielony Koszyk", "-5", "Zielony Koszyk")).toEqual(["Zielony Koszyk"]);
    // The base folds both to one name: asked once.
    expect(names("ZIELONY KOSZYK", "-5", "Zielony Koszyk")).toEqual(["Zielony Koszyk"]);
  });

  const asked = (mcc: string | null, bankCategory: string | null = null) =>
    namesForPlaces(undefined, "Zielony Koszyk", "-5", false, { mcc, bankCategory });

  it("not money sent or taken in cash, by its MCC", () => {
    for (const mcc of ["4829", "6010", "6011", "6012", "6051", "6536", "6537", "6538", "6540"])
      expect(asked(mcc), mcc).toEqual([]);
  });

  it("BUD-14@main-flows AC22: nor a row whose MCC or bank category names a category itself", () => {
    // Whether the space still has that category or not: the base does not stand in for it.
    expect(asked("5411")).toEqual([]);
    expect(asked(null, "Супермаркети")).toEqual([]);
    expect(asked("9999", "Щось невідоме")).toEqual(["Zielony Koszyk"]);
  });

  it("not income or zero, not a name the directory or the keywords speak for, not a generic name", () => {
    expect(names("Zielony Koszyk", "5.00")).toEqual([]);
    expect(names("Zielony Koszyk", "0.00")).toEqual([]);
    expect(namesForPlaces(undefined, null, "-5", false)).toEqual([]);
    // Known with a category; known and gives nothing; a keyword.
    for (const known of ["Biedronka", "Rozetka", "Аптека 911"]) expect(names(known), known).toEqual([]);
    // A generic word, an everyday phrase of a name.
    for (const generic of ["маркет", "Express", "Paul Smith"]) expect(names(generic), generic).toEqual([]);
  });
});
