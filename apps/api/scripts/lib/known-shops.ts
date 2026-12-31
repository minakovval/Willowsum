/**
 * The generator of the directory of known shops (BUD-14@main-flows): name-suggestion-index (BSD-3-Clause,
 * docs/legal/third-party-licences.md) → one sorted list of folded names per system category. Pure: the file is only
 * read as data by scripts/shops.ts. Which types, countries and names count is written here; how a row is looked up is
 * `keyOfKnownShop` (domain).
 */
import { createHash } from "node:crypto";
import { shopKey } from "../../src/modules/categorization/domain/known-shop-key.ts";

/** The pinned release of the source (`shops:update` without `--from` downloads exactly it). */
export const NSI_VERSION = "9.0.20261121";
export const NSI_URL = `https://cdn.jsdelivr.net/npm/name-suggestion-index@${NSI_VERSION}/dist/json/nsi.min.json`;
/** SHA-256 of the file at `NSI_URL`: changes together with `NSI_VERSION`. */
export const NSI_SHA256 = "3ee52cb76f1058cd47198310f098bc20c08af1ca765d1de599d0da0139235c32";

/** Whether the downloaded bytes are exactly the pinned file. */
export function isPinnedSource(bytes: Uint8Array, sha256: string = NSI_SHA256): boolean {
  return createHash("sha256").update(bytes).digest("hex") === sha256;
}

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

/** Names whose types disagree (or mislead) but whose purchases do not: decided by hand, the name as folded. */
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
  caltex: "fuel",
  exxon: "fuel",
  // Food hypermarkets: as their MCC 5411, whatever else carries the name (a pump, a bank, a travel desk).
  ...Object.fromEntries(
    [
      ...["carrefour", "alcampo", "auchan", "ashan", "ашан", "hipercor", "eroski", "leclerc", "e leclerc"],
      ...["metro cash&carry", "metro cash and carry"],
    ].map((name) => [name, "groceries"]),
  ),
  // Building and electronics hypermarkets.
  ...Object.fromEntries(
    [
      ...["epicentr", "epicentr k", "epitsentr", "epitsentr k", "епіцентр", "епіцентр к"],
      ...["leroy merlin", "mediamarkt", "media markt", "comfy", "foxtrot", "фокстрот"],
    ].map((name) => [name, "home"]),
  ),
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
    // Supermarkets with pumps that only the list of fuel stations names, and a film studio with shops.
    "walmart",
    "safeway",
    "disney",
  ].map(shopKey),
);

/**
 * Names of several words that are a person's name or plain everyday words: like a one-word name outside `CHAINS`, they
 * count only as the whole merchant name.
 */
const PLAIN_PHRASES = new Set(
  [
    ...`paul smith|tom ford|tom tailor|michael kors|karl lagerfeld|calvin klein|hugo boss|marc jacobs|marc cain
    jimmy choo|jil sander|liu jo|vanessa bruno|brunello cucinelli|pierre cardin|ted baker|tory burch|donna karan
    betty barclay|gerry weber|lee cooper|elena miro|elisabetta franchi|marina rinaldi|roberto cavalli|max mara
    salvatore ferragamo|stella mccartney|giorgio armani|ermenegildo zegna|tommy hilfiger|luisa spagnoli
    gudrun sjoden|claudie pierlot|salvador artesano|howard johnson|thomas cook|jo malone|bobbi brown|jean louis david
    marco aldany|alain afflelou|oliver peoples|tony roma|tony romas|papa john|papa johns|juan valdez|martin martin
    dan john|dr kong|giovanni l|max et moi|van der valk|yves rocher|yves delorme|jeff de bruges|anabel arto
    анабель арто|black red white|grand line|first stop|on air|six senses|golden goose|happy socks|off white|old navy
    green motion|hot pot|happy lemon|sushi story|sushi wok|pizza day|beer market|food market|mix market|mix mart
    mix markt|mini mix|good beer|family bakery|family cash|farmers milk|economy cash|food basics|market basket
    super c|star mart|my gym|fashion market|second cup|coffee time|clean park|total wash|best hotels|design hotels
    peter hahn|bruno banani|jack wills|tara jarmon|kurt geiger|room mate|royal hideaway|the coffee|upper crust
    la place|plus vision|no plus|tea shop|block house|well booked|bud zdorov|будь здоров|dobroho dnia|доброго дня|біле сухе|bile sukhe|вина світу|vyna svitu
    el rincon|el jamon|la despensa|il forno|the space|the works|the stone|u store|das macht sinn
    alexander mcqueen|anna van toor|armand thiery|ben sherman|bram ladage|brandy melville|cabrera medina|camille albane
    claudia strater|clas ohlson|cole haan|emil reimann|emilio adani|eric bompard|eric kayser|franck provost|franco manca
    freddy fresh|fritz berger|georg jos kaes|gina laura|gina tricot|hans anders|harald nyborg|harry corry|harry ramsdens
    heinrich von allworden|von allworden|helly hansen|herman miller|j m weston|jack wolfskin|jan linders|johnny rocket
    julius meinl|kate spade|laura todd|lila backer|loro piana|louis vuitton|madame coco|marc opolo|martin auer|massimo dutti
    max fashion|max rischart|pascal coste|patrizia pepe|peter pane|r m williams|rolf benz|s oliver|agnes b|sadaharu aoki|sam 73
    serge blanco|simon levelt|stuart weitzman|t hansen|thom browne|ulla popken|van dal|van graaf|van heusen|van laack|de fursac
    walther konig|yves saint laurent|yves thuries|dr martens|doc martens|doc marten|doctor martens|doctor marten|dr max|д р стефанов|der beck
    agent provocateur|america today|american golf|american vintage|au bureau|b eat|big star|blue style|buenas migas|call it spring
    camp david|carre blanc|carry out|chilli beans|christian tour|citta del sole|la citta del sole|cotton club|cotton on|d and g
    day today|de beren|der mann|die grenze|die lohners|din din|din x|dis car|du pareil au meme|duzy ben|e center|eat happy
    el ganso|endlich ohne|english home|erster wiener|ese o ese|executive residency|fat face|first day|five oclock|flight club
    four seasons|fox in a box|free people|french connection|gato preto|goraco polecam|gut gebucht|help net|il fornaio|il gigante
    il pane quotidiano|just over the top|koh i noor|la boucherie|la doi pasi|la halle|la martina|la romana|la sirena
    la vie claire|la vie en rose|le five|le temps des cerises|leau vive|let koeb|let køb|liberty woman|life among people
    magic form|market in|meli melo|monkey town|name it|new balance|new look|new style|next level|nur hier|office 1|okay city
    old wild west|orange center|pan pacific|panta rhei|park plaza|pavilion 24|phase eight|pink woman|point vert|prix quality
    real pont|red wing|river island|rock point|rock up|runners need|saint laurent|saint regis|st regis|san marina|si con te
    simply basic|simply city|street one|studio 6|sud express|sunset boulevard|super 8|super cut|the barn|the body shop|the gap
    the hoxton|the ivy|the range|the ritz|the social hub|the sting|top secret|u express|u save|urban air|we fashion|white stuff
    world class|wyjatkowy prezent|moi sam|мои сам|nash krai|наш краи|равно поле|чистыи дом|1 sotsialna|1 соціальна
    bazhaiemo zdorovia|бажаємо здоровя`.split(/\||\n/u),
  ].map((name) => shopKey(name)),
);

/**
 * The one-word names that may be followed by a city or a street in a statement: distinctive chains only, never a
 * surname, a first name or an everyday word of uk, en, es, de or pl — a transfer to «Novak Ivan» is not a shop. Every
 * other one-word name counts only as the whole merchant name (numbers aside). Kept although someone's surname or name
 * too, because statements of these chains carry a city: lidl, aldi, mcdonalds, starbucks, okko, sephora, nandos.
 */
const CHAINS = new Set(
  `atb атб ashan billa delvi kulinichi kulinychy kulynychi кулиничі kyivkhlib киівхліб marketopt маркетопт
  novus новус okwine optovychok оптовичок poltavpyvo poltavpivo полтавпиво roshen рошен silpo sylpo сільпо сильпо
  vaintaim ваинтаим varus варус velmart велмарт winetime wineworld yelika єліка білла ашан
  okko окко wog вог socar ukrnafta укрнафта upg юпг brsm брсм glusco avantage7 avantazh7 авантаж7
  mcdonalds макдональдз curaprox shyk&blysk шик&блиск ikea
  intertop інтертоп megasport мегаспорт esotiq synevo sinevo синево сінево eskulab ескулаб luxoptica liuksoptyka
  люксоптика nikolab ніколаб decathlon dekatlon декатлон masterzoo zoobonus ksd ксд
  mercadona lidl aldi ahorramas alimerka bonpreu caprabo coaliment condis coviran dialprix eroski hiperber hipercor
  hiperdino masymas panishop primaprix santagloria supeco supercor superdino superspar superverd unide vomfass
  levaduramadre macxipa
  repsol cepsa galp petronor petroprix petrocat plenoil plenergy ballenoil esclatoil eurowag meroil moeve
  q8italia tamoil agip
  abercrombie&fitch brooksfield chaussea cortefiel ikks koroshi lululemon merkal okaidi pepco
  pimkie undiz yamamay primark bershka oysho uniqlo sinsay h&m c&a takko calzedonia
  intimissimi tezenis kiabi
  ace&tate audika multiopticas quironprevencion soloptical visionlab vitaldent specsavers
  autogrill brewdog cigkoftem exki kebhouze llaollao masqmenos otacos pans&co pans&company pizzaexpress
  pokawa smooy sushisom tgb wingstop xiaolongkan starbucks kfc telepizza vapiano dunkin popeyes nandos wagamama
  anantara iberostar travelodge kyriad sercotel grupotel novotel sofitel scandic europcar
  anicura kiwoko fressnapf
  easyfitness mcfit orangetheory skiset vivagym intersport sportisimo sportmaster
  bricorama conforama hagebau hagebaumarkt maxcolchon ofiprix jysk castorama
  xxxlutz
  warhammer empik interflora cinesa kinepolis megarama cinemaxx
  confortauto euromaster glassdrive norauto druni equivalenza laserum nomasvello sephora
  nocibe juguettos suavinex
  kaufland rewe franprix monoprix carrefour alcampo auchan
  interspar eurospar despar conad esselunga eurospin migros nahkauf marktkauf konzum plodine
  minipreco jack&jones peek&cloppenburg kastner&ohler`
    .split(/\s+/u)
    .filter(Boolean)
    .map(shopKey),
);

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
  // A Wikidata id («Q903198») is not a name.
  return key.length >= 2 && /\p{L}/u.test(key) && !/^q\d+$/u.test(key) ? key : null;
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
  const exact = [...kept.keys()].filter((name) =>
    name.includes(" ") ? PLAIN_PHRASES.has(name) || name.replace(/ /gu, "").length <= 3 : !CHAINS.has(name),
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
