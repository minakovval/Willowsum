import {
  NSI_SOURCE,
  buildKnownShops,
  formatKnownShops,
  transliterate,
  type NsiItem,
  isPinnedSource,
} from "./known-shops.ts";

/** BUD-14@main-flows FR 10: the generator of the directory of known shops, on invented entries. */
const item = (name: string, include: string[] = ["ua"], tags: Record<string, string> = {}): NsiItem => ({
  locationSet: { include },
  tags: { name, ...tags },
});
const nsi = (groups: Record<string, NsiItem[]>) => ({
  nsi: Object.fromEntries(Object.entries(groups).map(([path, items]) => [path, { items }])),
});
const build = (groups: Record<string, NsiItem[]>) => buildKnownShops(nsi(groups), "2026-12-31").file;

describe("BUD-14@main-flows FR 10: what the generator keeps", () => {
  it("keeps brands of Ukraine, the EU, Europe and the world, and of no other place", () => {
    const file = build({
      "brands/shop/supermarket": [
        item("Приклад", ["ua"]),
        item("Ejemplo", ["es-ct"]),
        item("Worldmart", ["001"]),
        { tags: { name: "Anywhere Mart" } },
        item("Faraway", ["us"]),
      ],
      "operators/shop/supermarket": [item("Operator Mart")],
    });
    expect(file.categories["groceries"]).toEqual([
      "anywhere mart",
      "ejemplo",
      "pryklad",
      "worldmart",
      "приклад",
    ]);
  });

  it("drops a name with two categories or also used by a bank or a department store, but not by a totem or ATM", () => {
    const { file, dropped } = buildKnownShops(
      nsi({
        "brands/shop/supermarket": [item("Twofold"), item("Bankish"), item("Signed")],
        "brands/amenity/fuel": [item("Twofold")],
        "brands/amenity/bank": [item("Bankish")],
        "brands/advertising/totem": [item("Signed")],
        "brands/amenity/atm": [item("Signed")],
      }),
      "2026-12-31",
    );
    expect(file.categories).toEqual({ groceries: ["signed"] });
    expect([...dropped.keys()].sort()).toEqual(["bankish", "twofold"]);
  });

  it("decides a few names by hand and never takes a generic word", () => {
    const file = build({
      "brands/shop/furniture": [item("IKEA", ["001"])],
      "brands/amenity/restaurant": [item("IKEA", ["001"])],
      "brands/amenity/pharmacy": [item("Аптека")],
    });
    expect(file.categories).toEqual({ home: ["ikea"] });
  });

  it("marks every name but a chain of the hand list as exact, and blocks a longer name without a category", () => {
    const file = build({
      "brands/shop/clothes": [item("Zara"), item("Longname"), item("Tom Ford"), item("Longname Wear")],
      "brands/shop/supermarket": [item("ATB")],
      "brands/amenity/bank": [item("Longname Bank")],
    });
    expect(file.exact).toEqual(["longname", "tom ford", "zara"]);
    expect(file.none).toEqual(["longname bank"]);
  });

  it("takes no Wikidata id and no dropped supermarket", () => {
    const file = build({ "brands/amenity/fuel": [item("Q903198"), item("Walmart"), item("Pumpco")] });
    expect(file.categories).toEqual({ fuel: ["pumpco"] });
  });

  it("reads names of the tags and matchNames, and no digits-only or foreign-script names", () => {
    const file = build({
      "brands/shop/toys": [
        {
          ...item("Toyland", ["001"], {
            "name:ru": "Игрушки",
            short_name: "TL Toys",
            alt_name: "Toys A;Toys B",
          }),
          matchNames: ["toyworld", "1234", "おもちゃ"],
        },
      ],
    });
    expect(file.categories["children"]).toEqual(["tl toys", "toyland", "toys a", "toys b", "toyworld"]);
  });

  it("writes one line per list and rejects a file without entries", () => {
    const file = build({ "brands/shop/toys": [item("Toyland")] });
    expect(file.source).toBe(NSI_SOURCE);
    const text = formatKnownShops(file);
    expect(JSON.parse(text)).toEqual(file);
    expect(text).toContain('\n    "children": ["toyland"]\n');
    expect(() => buildKnownShops({}, "2026-12-31")).toThrow(/nsi/u);
  });
});

describe("BUD-14@main-flows FR 10: the official Latin transliteration (resolution 55, 2010)", () => {
  it.each([
    ["Згурський", "zghurskyi"],
    ["Юрій", "yurii"],
    ["Мар'яна", "mariana"],
    ["Ярошенко", "yaroshenko"],
    ["Щедрий ґедзь", "shchedryi gedz"],
  ])("%s → %s", (name, latin) => expect(transliterate(name)).toBe(latin));

  it("leaves Latin names and other Cyrillic alone", () => {
    expect(transliterate("Lidl")).toBeNull();
    expect(transliterate("Пятёрочка")).toBeNull();
    expect(transliterate("Ђорђе")).toBeNull();
  });
});

describe("BUD-14@main-flows FR 10: the source file is pinned by content", () => {
  const abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";

  it("accepts only the bytes with the pinned digest", () => {
    expect(isPinnedSource(new TextEncoder().encode("abc"), abc)).toBe(true);
    expect(isPinnedSource(new TextEncoder().encode("abd"), abc)).toBe(false);
    expect(isPinnedSource(new TextEncoder().encode("abc"))).toBe(false);
  });
});
