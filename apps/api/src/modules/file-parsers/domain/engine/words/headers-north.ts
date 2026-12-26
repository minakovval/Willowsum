// Header and state words of statement columns (north), as data: what each word can stand for, not what it means here.
// A change of words needs a new `version` (the pinned list of the tests says which language and which words).
import * as S from "./sources.ts";
import type { Dictionary } from "./types.ts";

// prettier-ignore
export const NORTH_DICTIONARIES = {
  sv: {
    version: "2026-12-26", sources: [S.sv3, S.gc_sv, S.mm_sv],
    headers: {
      date: ["datum", "transaktionsdag", "transaktionsdatum"], booking: ["bokföringsdag", "bokföringsdatum",
      "bokförd"], value: ["valutadag", "valutadatum"], amount: ["belopp"], credit: ["insättning", "kredit"],
      debit: ["uttag", "debet"], balance: ["saldo", "bokfört saldo"], description: ["text", "beskrivning",
      "meddelande", "rubrik"], counterparty: ["mottagare", "avsändare", "motpart", "namn"],
      currency: ["valuta"], fee: ["avgift"], state: ["status"], type: ["typ", "transaktionstyp"],
      account: ["konto", "kontonummer", "iban"], card: ["kort", "kortnummer"], reference: ["referens",
      "verifikationsnummer", "ocr"],
    },
    states: {
      pending: ["väntande", "reserverat", "pågående"], booked: ["bokförd", "genomförd"], declined: ["nekad",
      "avvisad"], cancelled: ["makulerad", "avbruten", "annullerad"],
    },
    unverified: ["avvisad", "genomförd", "iban", "kort", "makulerad", "motpart", "nekad", "pågående",
    "reserverat", "väntande"],
  },
  da: {
    version: "2026-12-26", sources: [S.gc_da, S.od_da, S.da1],
    headers: {
      date: ["dato", "transaktionsdato"], booking: ["bogføringsdato", "bogført"], value: ["valørdato",
      "rentedato"], amount: ["beløb"], credit: ["indsat", "kredit"], debit: ["hævet", "debet"],
      balance: ["saldo"], description: ["tekst", "beskrivelse"], counterparty: ["modtager", "afsender",
      "modpart", "navn"], currency: ["valuta"], fee: ["gebyr"], state: ["status"], type: ["type"],
      account: ["konto", "kontonummer", "iban"], card: ["kort", "kortnummer"], reference: ["reference"],
    },
    states: {
      pending: ["afventer", "reserveret"], booked: ["bogført", "gennemført"], declined: ["afvist"],
      cancelled: ["annulleret"],
    },
    unverified: ["afventer", "afvist", "gennemført", "hævet", "iban", "indsat", "kort", "kortnummer",
    "modpart", "rentedato", "reserveret"],
  },
  nb: {
    version: "2026-12-26", sources: [S.gc_nb, S.od_nb, S.nb1],
    headers: {
      date: ["dato", "transaksjonsdato"], booking: ["bokføringsdato", "bokført"], value: ["rentedato",
      "valuteringsdato", "valutadato"], amount: ["beløp", "sum"], credit: ["inn", "inn på konto", "kredit"],
      debit: ["ut", "ut fra konto", "debet"], balance: ["saldo"], description: ["forklaring", "tekst",
      "beskrivelse"], counterparty: ["mottaker", "avsender", "motpart", "navn"], currency: ["valuta"],
      fee: ["gebyr"], state: ["status"], type: ["type", "transaksjonstype"], account: ["konto", "kontonummer",
      "iban"], card: ["kort", "kortnummer"], reference: ["referanse", "arkivref"],
    },
    states: {
      pending: ["venter", "reservert", "under behandling"], booked: ["bokført", "fullført"],
      declined: ["avvist", "avslått"], cancelled: ["kansellert", "annullert"],
    },
    unverified: ["arkivref", "avsender", "avslått", "avvist", "bokføringsdato", "bokført", "fullført", "iban",
    "inn", "inn på konto", "kortnummer", "motpart", "reservert", "under behandling", "ut", "valutadato",
    "venter"],
  },
  fi: {
    version: "2026-12-26", sources: [S.fi_rs, S.gc_fi, S.db_fi],
    headers: {
      date: ["päivämäärä", "päivä", "tapahtumapäivä"], booking: ["kirjauspäivä"], value: ["arvopäivä"],
      amount: ["määrä", "summa", "määrä euroa"], credit: ["hyvitys", "kredit", "pano"], debit: ["veloitus",
      "debet", "otto"], balance: ["saldo"], description: ["selitys", "viesti", "kuvaus"],
      counterparty: ["saaja", "maksaja", "saaja maksaja", "saajan nimi"], currency: ["valuutta"],
      fee: ["maksu", "palvelumaksu", "kulut"], state: ["tila"], type: ["laji", "tapahtumalaji", "tyyppi"],
      account: ["tili", "tilinumero", "iban"], card: ["kortti", "kortin numero"], reference: ["viite",
      "viitenumero", "arkistointitunnus"],
    },
    states: {
      pending: ["odottaa", "käsittelyssä", "katevaraus"], booked: ["kirjattu", "suoritettu"],
      declined: ["hylätty"], cancelled: ["peruutettu", "mitätöity"],
    },
    unverified: ["katevaraus", "kirjattu", "kortin numero", "kortti", "käsittelyssä", "odottaa",
    "palvelumaksu", "peruutettu", "päivä", "suoritettu"],
  },
} as const satisfies Readonly<Record<string, Dictionary>>;
