// Header rows as banks of each language print them (ENG-06@engine AC 5), written by hand, not built from the
// dictionaries. Invented statements: no real bank and no real data.
export interface HeaderRows {
  readonly date: string;
  readonly amount: string;
  readonly text: string;
  readonly balance: string;
  /** Where banks of the language print two columns: what goes out, what comes in. */
  readonly pair?: readonly [out: string, into: string];
}

// prettier-ignore
export const HEADER_ROWS: Readonly<Record<string, HeaderRows>> = {
  en: { date: "Transaction Date", amount: "Amount (GBP)", text: "Description", balance: "Running Balance", pair: ["Money out", "Money in"] },
  de: { date: "Buchungsdatum", amount: "Betrag (EUR)", text: "Verwendungszweck", balance: "Kontostand", pair: ["Soll", "Haben"] },
  fr: { date: "Date d'opération", amount: "Montant (EUR)", text: "Libellé", balance: "Solde (EUR)", pair: ["Débit", "Crédit"] },
  es: { date: "Fecha operación", amount: "Importe (EUR)", text: "Concepto", balance: "Saldo disponible", pair: ["Cargo", "Abono"] },
  pt: { date: "Data movimento", amount: "Montante (EUR)", text: "Descrição", balance: "Saldo contabilístico", pair: ["Débito", "Crédito"] },
  it: { date: "Data operazione", amount: "Importo (EUR)", text: "Descrizione", balance: "Saldo contabile", pair: ["Uscite", "Entrate"] },
  nl: { date: "Transactiedatum", amount: "Bedrag (EUR)", text: "Omschrijving", balance: "Saldo na mutatie", pair: ["Af", "Bij"] },
  pl: { date: "Data operacji", amount: "Kwota (PLN)", text: "Tytuł", balance: "Saldo po operacji", pair: ["Obciążenia", "Uznania"] },
  cs: { date: "Datum transakce", amount: "Částka (CZK)", text: "Popis", balance: "Účetní zůstatek", pair: ["Výdaj", "Příjem"] },
  sk: { date: "Dátum transakcie", amount: "Suma (EUR)", text: "Popis", balance: "Účtovný zostatok", pair: ["Výdavok", "Príjem"] },
  ro: { date: "Data tranzacției", amount: "Sumă (RON)", text: "Descriere", balance: "Sold contabil", pair: ["Debit", "Credit"] },
  hu: { date: "Tranzakció dátuma", amount: "Összeg (HUF)", text: "Közlemény", balance: "Könyvelt egyenleg", pair: ["Terhelés", "Jóváírás"] },
  el: { date: "Ημερομηνία συναλλαγής", amount: "Ποσό (EUR)", text: "Περιγραφή", balance: "Λογιστικό υπόλοιπο", pair: ["Χρέωση", "Πίστωση"] },
  uk: { date: "Дата і час операції", amount: "Сума в валюті картки (UAH)", text: "Деталі операції", balance: "Залишок після операції", pair: ["Витрата", "Зарахування"] },
  sv: { date: "Transaktionsdatum", amount: "Belopp (SEK)", text: "Beskrivning", balance: "Bokfört saldo", pair: ["Uttag", "Insättning"] },
  da: { date: "Dato", amount: "Beløb (DKK)", text: "Tekst", balance: "Saldo", pair: ["Hævet", "Indsat"] },
  nb: { date: "Dato", amount: "Beløp (NOK)", text: "Forklaring", balance: "Saldo", pair: ["Ut fra konto", "Inn på konto"] },
  fi: { date: "Tapahtumapäivä", amount: "Määrä EUROA", text: "Selitys", balance: "Saldo", pair: ["Veloitus", "Hyvitys"] },
  "en-GB": { date: "Date", amount: "Amount (£)", text: "Transaction Description", balance: "Balance (£)", pair: ["Paid out", "Paid in"] },
  "en-US": { date: "Posting Date", amount: "Amount", text: "Description", balance: "Running Bal.", pair: ["Debit", "Credit"] },
  "en-CA": { date: "Transaction Date", amount: "CAD$", text: "Description 1", balance: "Balance" },
  "fr-CA": { date: "Date", amount: "Montant ($)", text: "Description", balance: "Solde ($)", pair: ["Retrait", "Dépôt"] },
};
