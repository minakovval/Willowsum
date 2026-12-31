/**
 * The generator of the directory of known shops (BUD-14@main-flows): name-suggestion-index (BSD-3-Clause,
 * docs/legal/third-party-licences.md) → one sorted list of folded names per system category. Pure: the file is only
 * read as data by scripts/shops.ts. Which types, countries and names count is written here; how a row is looked up is
 * `keyOfKnownShop` (domain).
 */
import { shopKey } from "../../src/modules/categorization/domain/known-shop-key.ts";

/** The pinned release of the source (`shops:update` without `--from` downloads exactly it). */
export const NSI_VERSION = "9.0.20261121";
export const NSI_URL = `https://cdn.jsdelivr.net/npm/name-suggestion-index@${NSI_VERSION}/dist/json/nsi.min.json`;

const TYPES_OF: Readonly<Record<string, string>> = {
  groceries:
    "shop/supermarket shop/convenience shop/bakery shop/butcher shop/greengrocer shop/beverages shop/alcohol shop/wine shop/frozen_food shop/confectionery shop/pastry shop/dairy shop/cheese shop/deli shop/seafood shop/chocolate shop/coffee shop/tea",
  fuel: "amenity/fuel",
  pharmacy: "amenity/pharmacy",
  // Rossmann, dm, Eva, Prostor: household goods and cosmetics — the catalogue's «Побутова хімія».
  "household-supplies": "shop/chemist",
  cafes: "amenity/cafe amenity/fast_food amenity/restaurant amenity/bar amenity/pub amenity/ice_cream",
  clothing: "shop/clothes shop/shoes shop/bag shop/fashion_accessories",
  "car-service": "shop/car_repair amenity/car_wash shop/car_parts shop/tyres amenity/vehicle_inspection",
  travel: "tourism/hotel tourism/hostel tourism/motel amenity/car_rental shop/travel_agency",
  home: "shop/doityourself shop/furniture shop/houseware shop/kitchen shop/bed shop/interior_decoration shop/household_linen shop/lighting",
  garden: "shop/garden_centre",
  healthcare:
    "shop/optician amenity/dentist amenity/clinic amenity/hospital healthcare/laboratory healthcare/sample_collection shop/hearing_aids shop/medical_supply",
  beauty: "shop/hairdresser shop/beauty shop/cosmetics shop/perfumery",
  sport: "leisure/fitness_centre shop/sports leisure/sports_centre shop/outdoor shop/bicycle",
  entertainment:
    "amenity/cinema tourism/theme_park leisure/bowling_alley leisure/escape_game leisure/trampoline_park leisure/indoor_play leisure/miniature_golf",
  children: "shop/toys shop/baby_goods amenity/kindergarten",
  pets: "shop/pet amenity/veterinary",
  hobbies: "shop/books shop/stationery shop/craft shop/music shop/games",
  gifts: "shop/florist shop/gift",
};

export const CATEGORY_OF_TYPE: ReadonlyMap<string, string> = new Map(
  Object.entries(TYPES_OF).flatMap(([key, types]) => types.split(" ").map((t) => [t, key] as const)),
);

/**
 * Signs and machines that carry a brand's name but are not a shop or a bank of their own: they neither give a category
 * nor make a name ambiguous. Every other type without a category does (a bank, a department store, a pickup point…).
 */
const IGNORED_TYPES = new Set([
  "advertising/totem",
  "amenity/atm",
  "amenity/vending_machine",
  "amenity/parcel_locker",
  "amenity/payment_terminal",
  "amenity/charging_station",
  "man_made/charge_point",
  "amenity/bicycle_parking",
  "amenity/bicycle_repair_station",
  "amenity/recycling",
  "amenity/waste_basket",
  "amenity/public_bookcase",
  "amenity/photo_booth",
  "amenity/trolley_bay",
  "amenity/parking",
]);

/** Ukraine, the countries of the EU, the world and the regions of Europe (UN M.49). */
const COUNTRIES = new Set(
  "ua at be bg hr cy cz dk ee fi fr de gr hu ie it lv lt lu mt nl pl pt ro sk si es se 001 150 155 039 151 154".split(
    " ",
  ),
);

/** Names whose types disagree but whose purchases do not: decided by hand (the key, the name as folded). */
export const OVERRIDES: Readonly<Record<string, string>> = {
  ikea: "home",
  avia: "fuel",
  атб: "groceries",
  atb: "groceries",
  "атб маркет": "groceries",
  "atb market": "groceries",
  shell: "fuel",
  bp: "fuel",
  repsol: "fuel",
  lidl: "groceries",
  aldi: "groceries",
  eva: "household-supplies",
  mcdonalds: "cafes",
  макдональдс: "cafes",
  макдоналдс: "cafes",
};

/** Names that are never in the directory: generic words that a source item carries as its name. */
const NEVER = new Set(
  [
    "аптека",
    "apteka",
    "farmacia",
    "pharmacy",
    "маркет",
    "market",
    "shop",
    "store",
    "super",
    "express",
    "центральний",
    "tsentralnyi",
    "центральный",
    "народная",
  ].map(shopKey),
);

/**
 * Ordinary words and personal names among the brands: they count only when they are the whole merchant name («Eva
 * Kovalenko» is a person, not the shop «Eva»). Names of three letters or fewer are whole-name too.
 */
const EXACT_WORDS =
  `mango eva dino zara douglas next action партнер partner пульс puls мрія mriia вікторія viktoriia
victoria дар dar коло kolo кошик koshyk квартал kvartal посад posad box копійка kopiika фора fora наш край корона
paul boss guess gap lee esprit orange house medicine respect top shop brain sezon torba vovk dini duna blisk sister
ярослав yaroslav благо мода стиль сім сімі simi фаворит favorit гурман арсенал оазис лада надія віта діана алена
anna maria marta sofia julia laura elena olga irina natalia victor alex max leon hugo oscar bruno mario
marco carlos jose juan pablo pedro antonio luis diego david daniel martin thomas john george charles peter paula
rosa carmen lola nina sara eric erik ivan petro petrenko kovalenko bella clara luna stella nova star sun sky
day one go coop spar plus mix city centro central park house home family king queen royal gold green red blue black
white orchid lotus olive mint cherry apple banana lemon melon pepper salt sugar honey cream milk bread fresh good
best smart easy first new old big mini maxi mega super extra prima bravo alfa alpha beta delta omega sigma
vital vita life live love joy hope happy lucky magic dream angel sole mare monte rio sol luz mas si no
camel canada cortefiel springfield mayoral kiabi celio brice jules caroll naf hema ask bon ben dan sam tom joe
jack jill kim lea mia eva ana eve amy zoe liz ian roy ray guy kay max moda vogue chic style look trend
boutique atelier studio salon cafe bar pub grill pizza sushi burger kebab coffee tea wine beer
fitness sport sports energy power force fit gym club play toys book books music art craft flower gift
travel tour hotel auto moto bike wheel tire service master expert pro lux luxe elite premium classic modern
aroma ants шар shar relax agla alice bauhaus canopy carlin casa catalonia charter claudio coach familia folder gama
giraffe globales globo granier habitat lupa muller munich nasas normal oasis occidental passaro ribs salsa sibuya
spartan sprinter suma vidal vips vibra tuco renoir alila belmond bench bene bonjour bosco budget champion chloe coco
coles colins columbia costa courtyard curves dollar emma emme enterprise giant giordano gulf hackett hampton hermes
hollister humana hooters kenzo lush macs marathon millennium mobile moxy mustang national neste only orchestra penny
persona picture pink quickly reserved ritz sonic specialized tribe trek vans wash sonder светофор karma natura
sprint orange eni valero merkal регма claude notion steam bolt adobe
вітамін панацея подорожник медея ескулаб медіс діла анц бам віват весна зоря мир перлина веселка калина барвінок
смак ласунка гурман добробут достаток родина сімейний економ простор prostor свято радість успіх везунчик бадьорий`
    .split(/\s+/u)
    .filter(Boolean);
const EXACT = new Set(
  [...EXACT_WORDS, "наш край", "top shop", "cash converters", "be happy", "la vie", "good food"].map(shopKey),
);

/** Chains whose short or frequent name may be followed by a city or a street in a statement. */
const PREFIX_ALLOWED = new Set(["atb", "атб", "wog", "okko", "окко", "kfc", "bp", "h&m", "coop", "spar"]);

/** Cabinet of Ministers of Ukraine, resolution 55 of 2010-01-27: the official Latin transliteration of Ukrainian. */
const LATIN: Readonly<Record<string, string>> = {
  а: "a",
  б: "b",
  в: "v",
  г: "h",
  ґ: "g",
  д: "d",
  е: "e",
  ж: "zh",
  з: "z",
  и: "y",
  і: "i",
  к: "k",
  л: "l",
  м: "m",
  н: "n",
  о: "o",
  п: "p",
  р: "r",
  с: "s",
  т: "t",
  у: "u",
  ф: "f",
  х: "kh",
  ц: "ts",
  ч: "ch",
  ш: "sh",
  щ: "shch",
};
/** [at the start of a word, elsewhere]. */
const IOTATED: Readonly<Record<string, readonly [string, string]>> = {
  є: ["ye", "ie"],
  ї: ["yi", "i"],
  й: ["y", "i"],
  ю: ["yu", "iu"],
  я: ["ya", "ia"],
};

/** Null when the text is not Ukrainian Cyrillic (no Cyrillic letter, or one Ukrainian does not have). */
export function transliterate(text: string): string | null {
  const s = text
    .normalize("NFC")
    .toLocaleLowerCase("uk")
    .replace(/[ь'’ʼ‘`´]/gu, "");
  if (!/\p{Script=Cyrillic}/u.test(s) || /[ыэъёў]/u.test(s)) return null;
  let out = "";
  let previous = " ";
  for (const c of s) {
    const iotated = IOTATED[c];
    if (iotated) out += iotated[/\p{L}/u.test(previous) ? 1 : 0];
    else if (c === "г" && previous === "з") out += "gh";
    else if (/\p{Script=Cyrillic}/u.test(c)) {
      const latin = LATIN[c];
      if (latin === undefined) return null;
      out += latin;
    } else out += c;
    previous = c;
  }
  return out;
}

export interface NsiItem {
  readonly locationSet?: { readonly include?: readonly unknown[] };
  readonly matchNames?: readonly string[];
  readonly tags: Readonly<Record<string, string>>;
}

const NAME_TAG = /^(?:(?:name|brand)(?::(?:uk|en|es))?|short_name|alt_name)$/u;
const SCRIPTS = /^[^\p{L}]*(?:[\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}][^\p{L}]*)+$/u;

function inScope(item: NsiItem): boolean {
  const include = item.locationSet?.include;
  if (!include) return true;
  return include.some((c) => typeof c === "string" && COUNTRIES.has(c.split("-")[0]!));
}

function usableKey(name: string): string | null {
  if (!SCRIPTS.test(name)) return null;
  const key = shopKey(name);
  return key.length >= 2 && /\p{L}/u.test(key) ? key : null;
}

/** The folded names of an entry, its Ukrainian ones also in Latin letters (statements are often printed so). */
function namesOf(item: NsiItem): Set<string> {
  const names = Object.entries(item.tags)
    .filter(([tag]) => NAME_TAG.test(tag))
    .flatMap(([, value]) => value.split(";"));
  names.push(...(item.matchNames ?? []));
  const ukrainian = item.locationSet?.include?.includes("ua") === true;
  const out = new Set<string>();
  for (const name of names) {
    const key = usableKey(name);
    if (key === null) continue;
    out.add(key);
    const latin = ukrainian || name === item.tags["name:uk"] ? transliterate(name) : null;
    const latinKey = latin === null ? null : usableKey(latin);
    if (latinKey !== null) out.add(latinKey);
  }
  return out;
}

export interface KnownShopsFile {
  readonly version: string;
  readonly source: string;
  readonly licence: string;
  readonly asOf: string;
  /** Category key → the folded names, sorted. */
  readonly categories: Readonly<Record<string, readonly string[]>>;
  /** Names of `categories` that count only as the whole merchant name. */
  readonly exact: readonly string[];
  /** Names without a category that begin with a name of `categories` («… bank»): they stop the shorter name. */
  readonly none: readonly string[];
}

export interface BuildResult {
  readonly file: KnownShopsFile;
  /** Names left out as ambiguous, with the countries of their entries. */
  readonly dropped: ReadonlyMap<string, ReadonlySet<string>>;
}

export function buildKnownShops(nsi: unknown, asOf: string): BuildResult {
  const root = (nsi as { nsi?: Record<string, { items?: NsiItem[] }> }).nsi;
  if (!root) throw new Error("name-suggestion-index: no «nsi» object");
  const seen = new Map<string, { keys: Set<string>; other: boolean; countries: Set<string> }>();
  for (const [path, group] of Object.entries(root)) {
    if (!path.startsWith("brands/")) continue;
    const type = path.slice("brands/".length);
    if (IGNORED_TYPES.has(type)) continue;
    const category = CATEGORY_OF_TYPE.get(type);
    for (const item of group.items ?? []) {
      if (!inScope(item)) continue;
      for (const name of namesOf(item)) {
        let entry = seen.get(name);
        if (!entry) seen.set(name, (entry = { keys: new Set(), other: false, countries: new Set() }));
        if (category === undefined) entry.other = true;
        else entry.keys.add(category);
        for (const c of item.locationSet?.include ?? ["001"])
          if (typeof c === "string") entry.countries.add(c);
      }
    }
  }
  const kept = new Map<string, string>();
  const dropped = new Map<string, ReadonlySet<string>>();
  for (const [name, entry] of seen) {
    if (NEVER.has(name)) continue;
    const override = Object.hasOwn(OVERRIDES, name) ? OVERRIDES[name]! : undefined;
    if (override !== undefined) kept.set(name, override);
    else if (entry.keys.size === 1 && !entry.other) kept.set(name, [...entry.keys][0]!);
    else if (entry.keys.size > 0) dropped.set(name, entry.countries);
  }
  const startsWithKept = (name: string) => {
    const words = name.split(" ");
    for (let n = words.length - 1; n > 0; n--) if (kept.has(words.slice(0, n).join(" "))) return true;
    return false;
  };
  const sorted = (names: Iterable<string>) => [...names].sort();
  const categories: Record<string, string[]> = {};
  for (const key of sorted(new Set(kept.values())))
    categories[key] = sorted([...kept].filter(([, k]) => k === key).map(([name]) => name));
  const exact = [...kept.keys()].filter(
    (name) => !PREFIX_ALLOWED.has(name) && (EXACT.has(name) || name.replace(/ /gu, "").length <= 3),
  );
  const none = [...seen.keys()].filter((name) => !kept.has(name) && !NEVER.has(name) && startsWithKept(name));
  return {
    file: {
      version: NSI_VERSION,
      source: NSI_URL,
      licence: "BSD-3-Clause, Copyright 2026 name-suggestion-index contributors",
      asOf,
      categories,
      exact: sorted(exact),
      none: sorted(none),
    },
    dropped,
  };
}

/** One line per list, so an update shows which category changed. */
export function formatKnownShops(file: KnownShopsFile): string {
  const line = (v: unknown) => JSON.stringify(v);
  const categories = Object.entries(file.categories)
    .map(([key, names]) => `    ${line(key)}: ${line(names)}`)
    .join(",\n");
  return `{
  "version": ${line(file.version)},
  "source": ${line(file.source)},
  "licence": ${line(file.licence)},
  "asOf": ${line(file.asOf)},
  "categories": {
${categories}
  },
  "exact": ${line(file.exact)},
  "none": ${line(file.none)}
}
`;
}
