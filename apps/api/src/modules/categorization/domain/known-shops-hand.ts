/**
 * BUD-14@main-flows: names that give no category and stop a shorter one (and the keywords of the dictionary), spelled
 * as statements print them: app stores, marketplaces and universal stores sell everything. The names that do give a
 * category are the generated file and the keyword tables (dictionary.ts).
 */
export const BLOCKED_SHOPS: readonly string[] = [
  ...["apple com bill", "app store", "google play"],
  ...["amazon", "rozetka", "розетка", "prom", "prom ua", "olx", "aliexpress"],
  ...["аврора", "avrora", "el corte ingles", "costco"],
];

/** Blocked names that are ordinary words: only as the whole merchant name. */
export const BLOCKED_EXACT: readonly string[] = ["prom"];

/** Never in the directory nor asked of the base of places: generic words that a source item carries as its name. */
export const NEVER_NAMES: readonly string[] = [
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
];

/**
 * Names of several words that are a person's name or plain everyday words: like a one-word name outside `CHAINS`, they
 * count only as the whole merchant name.
 */
export const PLAIN_PHRASES: readonly string[] =
  `paul smith|tom ford|tom tailor|michael kors|karl lagerfeld|calvin klein|hugo boss|marc jacobs|marc cain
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
    bazhaiemo zdorovia|бажаємо здоровя`.split(/\||\n/u);
