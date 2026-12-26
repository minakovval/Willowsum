// Month names are data: the 17 languages of ENG-06 FR 2 and Ukrainian. Each line is one language, January first; the
// spellings of one month are parted by «|» (nominative, the form after a day, short ones). Keys are compared without
// case and without diacritics. A spelling that names two months in the whole set is ambiguous and names none.
const LANGUAGES: readonly string[] = [
  // English
  "january|jan february|feb march|mar april|apr may june|jun july|jul august|aug september|sep|sept october|oct november|nov december|dec",
  // German
  "januar|jänner|jän februar|feber märz|mär|mrz april mai juni juli august september oktober|okt november dezember|dez",
  // French
  "janvier|janv février|févr|fév mars avril|avr mai juin juillet|juil août septembre octobre novembre décembre|déc",
  // Spanish
  "enero|ene febrero marzo abril|abr mayo junio julio agosto|ago septiembre|setiembre octubre noviembre diciembre|dic",
  // Portuguese
  "janeiro fevereiro|fev março abril maio junho julho agosto setembro|set outubro|out novembro dezembro",
  // Italian
  "gennaio|gen febbraio marzo aprile maggio|mag giugno|giu luglio|lug agosto settembre ottobre|ott novembre dicembre",
  // Dutch
  "januari februari maart|mrt april mei juni juli augustus september oktober november december",
  // Polish
  "styczeń|stycznia|sty luty|lutego|lut marzec|marca kwiecień|kwietnia|kwi maj|maja czerwiec|czerwca|cze lipiec|lipca|lip sierpień|sierpnia|sie wrzesień|września|wrz październik|października|paź listopad|listopada|lis grudzień|grudnia|gru",
  // Czech
  "leden|ledna|led únor|února|úno březen|března|bře duben|dubna|dub květen|května|kvě červen|června|čvn|čer červenec|července|čvc|čer srpen|srpna|srp září|zář říjen|října|říj listopad|listopadu prosinec|prosince|pro",
  // Slovak
  "január|januára február|februára marec|marca apríl|apríla máj|mája jún|júna júl|júla august|augusta september|septembra október|októbra november|novembra december|decembra",
  // Romanian
  "ianuarie|ian februarie martie aprilie mai iunie|iun iulie|iul august septembrie octombrie noiembrie|noi decembrie",
  // Hungarian
  "január február|febr március|márc április|ápr május|máj június|jún július|júl augusztus szeptember|szept október november december",
  // Greek
  "ιανουάριος|ιανουαρίου|ιαν φεβρουάριος|φεβρουαρίου|φεβ μάρτιος|μαρτίου|μαρ απρίλιος|απριλίου|απρ μάιος|μαΐου|μαι ιούνιος|ιουνίου|ιουν ιούλιος|ιουλίου|ιουλ αύγουστος|αυγούστου|αυγ σεπτέμβριος|σεπτεμβρίου|σεπ οκτώβριος|οκτωβρίου|οκτ νοέμβριος|νοεμβρίου|νοε δεκέμβριος|δεκεμβρίου|δεκ",
  // Swedish, Danish, Norwegian
  "januari februari mars april maj juni juli augusti september oktober november december",
  "januar februar marts april maj juni juli august september oktober november december",
  "januar februar mars april mai juni juli august september oktober november desember|des",
  // Finnish
  "tammikuu|tammikuuta|tammi helmikuu|helmikuuta|helmi maaliskuu|maaliskuuta|maalis huhtikuu|huhtikuuta|huhti toukokuu|toukokuuta|touko kesäkuu|kesäkuuta|kesä heinäkuu|heinäkuuta|heinä elokuu|elokuuta|elo syyskuu|syyskuuta|syys lokakuu|lokakuuta|loka marraskuu|marraskuuta|marras joulukuu|joulukuuta|joulu",
  // Ukrainian
  "січень|січня|січ лютий|лютого|лют березень|березня|бер квітень|квітня|квіт|кві травень|травня|трав|тра червень|червня|черв|чер липень|липня|лип серпень|серпня|серп|сер вересень|вересня|вер жовтень|жовтня|жовт|жов листопад|листопада|лист|лис грудень|грудня|груд|гру",
];

const fold = (word: string): string => word.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

const MONTHS: ReadonlyMap<string, number | null> = (() => {
  const months = new Map<string, number | null>();
  for (const language of LANGUAGES) {
    language.split(" ").forEach((spellings, i) => {
      for (const name of spellings.split("|").map(fold)) {
        months.set(name, months.has(name) && months.get(name) !== i + 1 ? null : i + 1);
      }
    });
  }
  return months;
})();

/** The month (1–12) a whole word names, or null for no month and for two. */
export const monthOfName = (word: string): number | null => MONTHS.get(fold(word)) ?? null;

/** Words of a language outside the set, where they name another month: Croatian «listopad» and «lis» are October,
 * «lip» June, «srp» July. The month of the set is still read, but never silently. */
const DOUBTFUL: ReadonlySet<string> = new Set(["listopad", "listopada", "lis", "lip", "srp"]);

export const isDoubtfulMonth = (word: string): boolean => DOUBTFUL.has(fold(word));
