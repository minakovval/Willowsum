// Header and state words of statement columns (west), as data: what each word can stand for, not what it means here.
// A change of words needs a new `version` (the pinned list of the tests says which language and which words).
import * as S from "./sources.ts";
import type { Dictionary } from "./types.ts";

// prettier-ignore
export const WEST_DICTIONARIES = {
  en: {
    version: "2026-12-26", sources: [S.multi_leger, S.bank2ynab, S.en_dol_main],
    headers: {
      date: ["date", "transaction date"], booking: ["booking date", "posting date", "posted date",
      "booked date"], value: ["value date"], amount: ["amount", "transaction amount"], credit: ["credit",
      "deposit", "money in", "paid in", "deposits", "credit amount"], debit: ["debit", "withdrawal",
      "money out", "paid out", "withdrawals", "debit amount"], balance: ["balance", "running balance",
      "closing balance", "saldo"], description: ["description", "details", "memo", "narrative",
      "transaction description", "text"], counterparty: ["payee", "counterparty", "merchant", "payer",
      "name"], currency: ["currency"], fee: ["fee", "fees", "commission", "charges"], state: ["status",
      "state"], type: ["type", "transaction type"], account: ["account", "account number", "iban"],
      card: ["card number", "card"], reference: ["reference", "transaction id", "check number"],
    },
    states: {
      pending: ["pending", "processing"], booked: ["booked", "posted", "completed", "cleared"],
      declined: ["declined", "rejected", "failed"], cancelled: ["cancelled", "canceled", "reversed"],
    },
    unverified: ["account", "booked", "booked date", "cancelled", "charges", "check number",
    "closing balance", "commission", "credit amount", "debit amount", "declined", "failed", "fee", "fees",
    "iban", "payer", "pending", "posted", "posted date", "processing", "rejected", "reversed", "state"],
  },
  de: {
    version: "2026-12-26", sources: [S.gc_de, S.de1, S.multi_leger],
    headers: {
      date: ["datum", "buchungsdatum", "transaktionsdatum"], booking: ["buchungstag", "buchungsdatum",
      "buchung"], value: ["wertstellung", "valuta", "valutadatum", "wertstellungsdatum"], amount: ["betrag",
      "umsatz"], credit: ["haben", "gutschrift", "eingang"], debit: ["soll", "lastschrift", "belastung",
      "ausgang"], balance: ["saldo", "kontostand"], description: ["verwendungszweck", "beschreibung",
      "buchungstext", "text"], counterparty: ["empfänger", "auftraggeber", "zahlungsempfänger",
      "beguenstigter zahlungspflichtiger", "name"], currency: ["währung", "waehrung"], fee: ["gebühr",
      "gebühren", "entgelt"], state: ["status"], type: ["buchungstext", "typ", "art", "umsatzart"],
      account: ["konto", "kontonummer", "iban"], card: ["karte", "kartennummer"], reference: ["referenz",
      "kundenreferenz", "belegnummer"],
    },
    states: {
      pending: ["vorgemerkt", "ausstehend", "in bearbeitung"], booked: ["gebucht", "ausgeführt"],
      declined: ["abgelehnt", "fehlgeschlagen"], cancelled: ["storniert", "abgebrochen"],
    },
    unverified: ["abgelehnt", "ausgang", "ausgeführt", "ausstehend", "beguenstigter zahlungspflichtiger",
    "belegnummer", "eingang", "entgelt", "karte", "kartennummer", "kundenreferenz", "umsatzart", "vorgemerkt",
    "waehrung"],
  },
  fr: {
    version: "2026-12-26", sources: [S.gc_fr, S.od_fr, S.fr1],
    headers: {
      date: ["date", "date de transaction", "date d opération", "date opération"],
      booking: ["date de comptabilisation", "date comptable"], value: ["date de valeur", "date valeur"],
      amount: ["montant"], credit: ["crédit"], debit: ["débit"], balance: ["solde"], description: ["libellé",
      "description", "détails"], counterparty: ["bénéficiaire", "tiers", "contrepartie"], currency: ["devise",
      "monnaie"], fee: ["frais", "commission"], state: ["statut", "état"], type: ["type", "type d opération"],
      account: ["compte", "numéro de compte", "iban"], card: ["carte", "numéro de carte"],
      reference: ["référence"],
    },
    states: {
      pending: ["en attente", "en cours"], booked: ["comptabilisé", "effectué"], declined: ["refusé",
      "rejeté"], cancelled: ["annulé"],
    },
    unverified: ["carte", "contrepartie", "date d opération", "date de valeur", "détails", "effectué",
    "en attente", "en cours", "monnaie", "numéro de carte", "refusé", "rejeté", "tiers", "type d opération"],
  },
  es: {
    version: "2026-12-26", sources: [S.es1, S.gc_es, S.mm_es],
    headers: {
      date: ["fecha", "fecha operación", "fecha de operación"], booking: ["fecha contable",
      "fecha de contabilización"], value: ["fecha valor", "fecha de valor"], amount: ["importe", "monto",
      "cantidad"], credit: ["abono", "haber", "crédito", "ingreso"], debit: ["cargo", "debe", "débito",
      "gasto"], balance: ["saldo", "saldo disponible"], description: ["concepto", "descripción", "detalle",
      "movimiento"], counterparty: ["beneficiario", "ordenante", "contraparte"], currency: ["divisa",
      "moneda"], fee: ["comisión"], state: ["estado"], type: ["tipo"], account: ["cuenta", "número de cuenta",
      "iban"], card: ["tarjeta", "número de tarjeta"], reference: ["referencia"],
    },
    states: {
      pending: ["pendiente", "en proceso"], booked: ["contabilizado", "completado"], declined: ["rechazado",
      "denegado"], cancelled: ["cancelado", "anulado"],
    },
    unverified: ["anulado", "contraparte", "denegado", "en proceso", "fecha contable",
    "fecha de contabilización", "fecha operación", "ordenante", "rechazado", "saldo disponible", "tarjeta"],
  },
  pt: {
    version: "2026-12-26", sources: [S.gc_pt, S.mm_pt, S.pt2],
    headers: {
      date: ["data", "data movimento", "data da operação", "data do movimento"],
      booking: ["data de lançamento", "data contabilística"], value: ["data valor"], amount: ["montante",
      "valor", "importância", "quantia"], credit: ["crédito"], debit: ["débito"], balance: ["saldo",
      "saldo contabilístico", "saldo disponível"], description: ["descrição", "descritivo", "histórico"],
      counterparty: ["beneficiário", "ordenante", "contraparte"], currency: ["moeda", "divisa"],
      fee: ["comissão", "taxa"], state: ["estado", "status"], type: ["tipo"], account: ["conta",
      "número da conta", "número de conta", "iban"], card: ["cartão", "número do cartão"],
      reference: ["referência"],
    },
    states: {
      pending: ["pendente", "em processamento"], booked: ["contabilizado", "concluído"],
      declined: ["recusado", "rejeitado"], cancelled: ["cancelado", "anulado"],
    },
    unverified: ["anulado", "cartão", "contabilizado", "contraparte", "data contabilística",
    "data de lançamento", "data do movimento", "data movimento", "em processamento", "histórico", "iban",
    "importância", "número da conta", "ordenante", "quantia", "recusado", "rejeitado", "saldo contabilístico",
    "status"],
  },
  it: {
    version: "2026-12-26", sources: [S.it1, S.gc_it, S.od_it],
    headers: {
      date: ["data", "data operazione"], booking: ["data contabile", "data registrazione"],
      value: ["data valuta", "valuta"], amount: ["importo", "ammontare"], credit: ["accredito", "avere",
      "entrate", "accrediti"], debit: ["addebito", "dare", "uscite", "addebiti"], balance: ["saldo",
      "saldo contabile", "saldo disponibile"], description: ["descrizione", "causale"],
      counterparty: ["beneficiario", "ordinante", "controparte"], currency: ["valuta", "divisa"],
      fee: ["commissione", "commissioni"], state: ["stato"], type: ["tipo", "tipologia"], account: ["conto",
      "numero conto", "iban"], card: ["carta", "numero carta"], reference: ["riferimento"],
    },
    states: {
      pending: ["in sospeso", "in attesa", "in elaborazione"], booked: ["contabilizzato", "completato"],
      declined: ["rifiutato", "respinto"], cancelled: ["annullato", "stornato"],
    },
    unverified: ["accrediti", "addebiti", "carta", "completato", "contabilizzato", "data registrazione",
    "in attesa", "in sospeso", "numero carta", "respinto", "rifiutato", "saldo contabile",
    "saldo disponibile", "stornato"],
  },
  nl: {
    version: "2026-12-26", sources: [S.nl1, S.gc_nl, S.me_nl],
    headers: {
      date: ["datum", "transactiedatum"], booking: ["boekdatum", "boekingsdatum"], value: ["rentedatum",
      "valutadatum"], amount: ["bedrag", "transactiebedrag"], credit: ["bij", "credit"], debit: ["af",
      "debet"], balance: ["saldo", "saldo na mutatie", "saldo na trn"], description: ["omschrijving",
      "mededelingen", "beschrijving"], counterparty: ["naam", "tegenpartij", "naam tegenpartij",
      "naam omschrijving"], currency: ["valuta", "munt", "muntsoort"], fee: ["kosten"], state: ["status"],
      type: ["af bij", "mutatiesoort", "code", "soort", "type"], account: ["rekening", "rekeningnummer",
      "iban", "iban bban"], card: ["kaartnummer", "pasnummer"], reference: ["referentie", "kenmerk",
      "transactiereferentie", "volgnr"],
    },
    states: {
      pending: ["in behandeling", "in afwachting"], booked: ["geboekt", "voltooid"], declined: ["geweigerd",
      "afgewezen"], cancelled: ["geannuleerd"],
    },
    unverified: ["afgewezen", "geweigerd", "iban", "in afwachting", "in behandeling", "kaartnummer",
    "muntsoort", "pasnummer", "transactiebedrag", "voltooid"],
  },
} as const satisfies Readonly<Record<string, Dictionary>>;
