// The words that may stand in a printed statement period (ENG-04 FR 1, FR 3, FR 5), in the languages of
// `status/words.ts`. A closed list: one word outside it and the line names no period.

const words = (list: string): ReadonlySet<string> => new Set(list.split(" "));

/** Name the period or the statement itself: the line says what its dates are. */
export const PERIOD_NOUNS = words(
  [
    "період періоду периоду виписка виписки виписку",
    "period statement",
    "période relevé extrait",
    "zeitraum kontoauszug auszug",
    "periodo período extracto extrato estratto",
    "periode rekeningafschrift afschrift",
    "okres okresie wyciąg wyciągu",
    "období obdobie výpis výpisu",
    "perioada perioadă extras",
    "időszak időszaka számlakivonat",
    "περίοδος περίοδο περιόδου",
    "kontoutdrag kontoutskrift kontoudtog tiliote ajanjakso kausi",
  ].join(" "),
);

export const START_WORDS = words(
  "з із зі від с from start begin beginning du depuis début von vom ab seit beginn desde inicio início dal inizio van od začátek začiatok początek din început από från fra początku початок початку початкова alkaen",
);

export const END_WORDS = words(
  "до по to until till through thru end ending au à jusqu fin bis zum ende hasta até al fine tot einde do koniec konec până pana ig έως ως til кінець кінця кінцева fim asti saakka",
);

/** Change nothing: they only hold the others together. */
export const JOINING_WORDS = words(
  "за на по of for the a and та і й е y e en et und og och i covering this date dates дата дати датою datum fecha data dato de del des la le les el der die den für pour per za pro pentru account card рахунку рахунок картці картки картка операцій операції руху коштів operations transactions activity р рр року г r t z am pm tól től",
);
