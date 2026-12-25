// Data of the statistics (ENG-01 FR 2, FR 3): the letters outside ASCII of each language, the most frequent first, and
// the words with such letters that sit beside figures (months, currency words). A region is added here, not in code.
export const LANGUAGE_LETTERS: readonly string[] = [
  "оаніивтресклудмпязьбгчйхжєїцшющфґ", // Ukrainian
  "оеаинтсрвлкмдпуяыьгзбчйхжшюцщэфъё", // Russian, Belarusian, Bulgarian
  "аоеинрстјвклдмупзгбчцшжхфњљћђџ", // Serbian, Macedonian
  "αοιετνσρκυπμλίηόάέγωδήύςχθφβώξζψ", // Greek
  "äöüß", // German
  "éèàêçùâîôûëïœ", // French
  "áéíóúñü", // Spanish, Italian
  "ãáçéóíêõâôàú", // Portuguese
  "łóężśąćńź", // Polish
  "íáěéřčžšýůúňťďó", // Czech, Slovak
  "éáőóöüűúí", // Hungarian
  "ăîâșțşţ", // Romanian
  "čšžćđ", // Croatian, Slovenian
  "ıişğüöçİ", // Turkish
  "ėšūčžįąęųāēīģķļņõäöü", // Baltic
  "åäöøæ", // Nordic
];

/** Punctuation and signs outside ASCII that statements print. */
export const COMMON_SIGNS = "\u00a0’‘‚“”„«»–—°№§·…•×±−™®©¿¡";

/** Currency signs weigh as much as a frequent letter: the pound sign is not a rare Serbian letter. */
export const CURRENCY_SIGNS = "€£₴₽";

/** Beginnings of month names and currency words with letters outside ASCII (English and Ukrainian: month-names.ts). */
export const FIGURE_WORDS: readonly string[] = [
  ..."mär févr fév août déc março março styc paź paźdz wrześ grudz luty únor břez duben květ červ září říj pros".split(
    " ",
  ),
  ..."márc ápr máj jún júl szept augusztus şub ağu eylül ekim kasım aralık mayıs".split(" "),
  ..."январ феврал март апрел мая июн июл август сентябр октябр ноябр декабр".split(" "),
  ..."янв фев мар апр авг сен окт ноя дек".split(" "),
  ..."ιαν φεβ μαρ απρ μαΐ μαϊ ιουν ιουλ αυγ σεπ οκτ νοε δεκ".split(" "),
  ..."грн руб zł kč лв дин lei".split(" "),
];
