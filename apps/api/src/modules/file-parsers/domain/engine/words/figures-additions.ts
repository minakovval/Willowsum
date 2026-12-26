// Words of balances, totals and directions of the languages `table/figure-words.ts` covers in part or not at all,
// split as there (ENG-02 FR 6, ENG-03 FR 3). Only words that file lacks; nothing reads them yet.
import * as S from "./sources.ts";
import type { FigureAdditions } from "./types.ts";

// prettier-ignore
export const FIGURE_ADDITIONS: Readonly<Record<string, FigureAdditions>> = {
  pt: {
    version: "2026-12-26", sources: [S.gc_pt, S.mm_pt, S.od_pt],
    balance: ["saldo contabilístico", "saldo disponível"], total: ["total geral"], in: ["entradas",
    "recebimentos"], out: ["saídas", "pagamentos", "levantamentos"], neutral: [],
    unverified: ["saldo contabilístico", "saídas"],
  },
  cs: {
    version: "2026-12-26", sources: [S.od_cs, S.mm_cs],
    balance: ["účetní zůstatek", "disponibilní zůstatek"], total: ["celkový součet", "mezisoučet"],
    in: ["příjem", "příjmy", "příchozí"], out: ["výdaj", "výdaje", "odchozí"], neutral: [],
    unverified: ["disponibilní zůstatek"],
  },
  sk: {
    version: "2026-12-26", sources: [S.gc_sk, S.od_sk, S.sk1],
    balance: ["účtovný zostatok", "disponibilný zostatok"], total: ["celková suma", "medzisúčet"],
    in: ["príjem", "príjmy", "prichádzajúce"], out: ["výdavok", "výdavky", "odchádzajúce"],
    neutral: ["neutrálne"], unverified: ["disponibilný zostatok", "neutrálne"],
  },
  ro: {
    version: "2026-12-26", sources: [S.gc_ro, S.od_ro, S.ro1],
    balance: ["sold contabil", "sold disponibil"], total: ["total general"], in: ["încasări", "intrări"],
    out: ["plăți", "ieșiri"], neutral: [], unverified: ["ieșiri", "sold contabil", "total general"],
  },
  hu: {
    version: "2026-12-26", sources: [S.gc_hu],
    balance: ["nyitóegyenleg", "záróegyenleg"], total: ["mindösszesen", "részösszeg"], in: ["jóváírás",
    "bevétel", "bejövő"], out: ["terhelés", "kiadás", "kimenő"], neutral: [], unverified: ["mindösszesen"],
  },
  el: {
    version: "2026-12-26", sources: [S.gc_el],
    balance: ["αρχικό υπόλοιπο", "τελικό υπόλοιπο", "προηγούμενο υπόλοιπο", "νέο υπόλοιπο"], total: ["σύνολο",
    "σύνολα", "μερικό σύνολο"], in: ["πίστωση", "πιστώσεις", "έσοδα"], out: ["χρέωση", "χρεώσεις", "έξοδα"],
    neutral: [], unverified: ["νέο υπόλοιπο", "προηγούμενο υπόλοιπο"],
  },
  sv: {
    version: "2026-12-26", sources: [S.gc_sv, S.sv3],
    balance: ["öppningssaldo", "avslutande saldo"], total: ["delsumma", "totalsumma"], in: ["insättning",
    "insättningar", "inkomster"], out: ["uttag", "utgifter"], neutral: [], unverified: ["avslutande saldo",
    "inkomster", "öppningssaldo"],
  },
  da: {
    version: "2026-12-26", sources: [S.gc_da, S.od_da],
    balance: ["startsaldo", "slutsaldo"], total: [], in: ["indbetalinger", "indtægter", "indsat"],
    out: ["udbetalinger", "udgifter", "hævet"], neutral: [], unverified: ["hævet", "indbetalinger", "indsat",
    "udbetalinger"],
  },
  nb: {
    version: "2026-12-26", sources: [S.od_nb, S.gc_nb],
    balance: ["åpningssaldo"], total: ["delsum", "sum"], in: ["innbetalinger", "inntekter"],
    out: ["utbetalinger", "utgifter"], neutral: [], unverified: ["innbetalinger", "utbetalinger"],
  },
  fi: {
    version: "2026-12-26", sources: [S.gc_fi, S.fi_go],
    balance: ["avaussaldo"], total: ["välisumma", "yhteissumma"], in: ["tulot", "hyvitys", "pano"],
    out: ["menot", "veloitus", "otto"], neutral: [], unverified: ["yhteissumma"],
  },
};
