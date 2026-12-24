/**
 * Shape reproductions of real bank files: the columns, their order, quoting, byte-order mark, preamble, second table and
 * merged title row are those of a file a bank really exports; every value is invented. Unlike a profile (`profiles.ts`),
 * which draws a statement from a seed, a reproduction writes its rows as listed here. All are in the working group.
 */
import { num, text, xlsx, type XlsxCell } from "../../../../../tools/synthetic/src/family/xlsx.ts";
import { encodeText } from "./encode.ts";
import type { Expected } from "./model.ts";

export interface Reproduction {
  /** `<cc>-<variant>`, as a profile's. */
  readonly id: string;
  readonly extension: "csv" | "xlsx";
  readonly bytes: Uint8Array;
  readonly expected: Expected;
  /** A spreadsheet with the same content and its columns in another order (ENG-12@engine FR 5). */
  readonly reordered?: Uint8Array;
}

type Truth = Expected["rows"][number];

const lines = (list: readonly string[]): string => list.map((l) => `${l}\n`).join("");

function reproduction(
  id: string,
  extension: Reproduction["extension"],
  bytes: Uint8Array,
  meta: Omit<Expected, "format" | "heldOut" | "multiCurrency">,
): Reproduction {
  return {
    id,
    extension,
    bytes,
    expected: { ...meta, format: extension, heldOut: false, multiCurrency: false },
  };
}

// ── Nubank card (Я-065): purchases positive, the payment negative; the truth is in the holder's sign ──────────────────
const NUBANK: readonly (readonly [string, string, string])[] = [
  ["2026-11-02", "Padaria Inventada", "18.70"],
  ["2026-11-03", "Posto Exemplar *Comb", "210.45"],
  ["2026-11-04", "Spotify Br Demo", "21.90"],
  ["2026-11-06", "Pagamento recebido", "-980.00"],
  ["2026-11-07", "Loja Ficticia - Parcela 2/4", "64.35"],
  ["2026-11-09", "Bar Imaginario", "97.20"],
  ["2026-11-11", "Livraria Modelo", "45.00"],
];
/** The card's sign turned into the holder's. */
const holder = (amount: string): string => (amount.startsWith("-") ? amount.slice(1) : `-${amount}`);

// ── Scotiabank credit card (Я-065): a Filter column, pending and posted rows ─────────────────────────────────────────
/** date (M/D/YYYY), description, sub-description, status, Debit or Credit, amount as printed. */
const SCOTIA: readonly (readonly [
  string,
  string,
  string,
  "pending" | "posted",
  "Debit" | "Credit",
  string,
])[] = [
  ["11/27/2026", "online payment", "", "pending", "Credit", "-75"],
  ["11/25/2026", "fuel stop", "", "pending", "Debit", "34.12"],
  ["11/24/2026", "music service", "Ottawa ON", "pending", "Debit", "11.99"],
  ["11/22/2026", "bakery", "Halifax NS", "posted", "Debit", "8.5"],
  ["11/20/2026", "payment - thank you", "", "posted", "Credit", "-300"],
  ["11/19/2026", "garden centre", "", "posted", "Debit", "66.04"],
  ["11/18/2026", "bus pass", "Halifax NS", "posted", "Debit", "98"],
  ["11/15/2026", "web shop", "Ottawa ON", "posted", "Debit", "23.7"],
  ["11/12/2026", "grocery market", "Halifax NS", "posted", "Debit", "141.33"],
  ["11/9/2026", "payment - thank you", "", "posted", "Credit", "-200"],
  ["11/6/2026", "pharmacy", "Halifax NS", "posted", "Debit", "19.8"],
  ["11/3/2026", "cinema", "", "posted", "Debit", "27"],
];
const isoOfUs = (d: string): string => {
  const [m, day, y] = d.split("/");
  return `${y}-${m!.padStart(2, "0")}-${day!.padStart(2, "0")}`;
};
/** «8.5» → «8.50», the sign turned into the holder's. */
const cents = (amount: string): string => {
  const [whole, frac = ""] = holder(amount).split(".");
  return `${whole}.${frac.padEnd(2, "0")}`;
};

// ── Intesa Sanpaolo, list format 2 (Я-016): a preamble, the booked table, then the not-booked table ──────────────────
/** booking date (DD.MM.YY), description, Accrediti, Addebiti. */
const INTESA: readonly (readonly [string, string, string, string])[] = [
  ["03.06.24", "ACCREDITO", "315.00", ""],
  ["04.06.24", "ACCREDITO", "72.50", ""],
  ["04.06.24", "ACCREDITO", "1200.00", ""],
  ["07.06.24", "ACCREDITO", "58.00", ""],
  ["10.06.24", "ACCREDITO", "410.40", ""],
  ["10.06.24", "ACCREDITO", "95.00", ""],
  ["11.06.24", "PAGAMENTO", "", "-31.60"],
  ["12.06.24", "ACCREDITO", "660.00", ""],
  ["14.06.24", "PAGAMENTO", "", "-12.90"],
  ["17.06.24", "ACCREDITO", "230.00", ""],
  ["19.06.24", "ADDEBITO SALDO E/C CARTA DI CREDITO", "", "-87.00"],
];
const isoOfIt = (d: string): string => {
  const [day, m, y] = d.split(".");
  return `20${y}-${m}-${day}`;
};
const EMPTY = ";;;;;;;;";
const times = (n: number): string[] => Array.from({ length: n }, () => EMPTY);
const intesaFile = lines([
  ...times(5),
  ";;;;;N.B.: I dati esposti nella presente lista hanno carattere puramente informativo.;;;",
  ";;Intestatario conto:;DITTA ESEMPIO;;;;;",
  ";;Numero conto:;222222222222;;;;;",
  ";;Filiale:;TORINO (TO);;;;;",
  EMPTY,
  ";;Saldo contabile iniziale al:;01.06.2024;500;;;;",
  ";;Saldo contabile finale al:;30.06.2024;900;;;;",
  EMPTY,
  ";;Saldo disponibile  al (escluso Fido):;30.06.2024;500;;;;",
  ";;Importo Fido:;;-;;;;",
  EMPTY,
  ";;Entrate/Uscite:;Tutte;;;;;",
  EMPTY,
  ";;Ricerca Per:;-;;;;;",
  ";;Importo:;-;;;;;",
  ";;Tipologia movimenti selezionata:;Tutti;;;;;",
  ";;Controvalore in:;EUR;;;;;",
  ";;I movimenti selezionati sono:;12;;;;;",
  ...times(2),
  ";;;Operazioni contabilizzate;;;;;",
  EMPTY,
  "Data contabile;Data valuta;Descrizione;Accrediti;Addebiti;Descrizione estesa;Effettuata tramite:;;",
  ";;Saldo contabile iniziale in Euro;;8421.30;;;;",
  ...INTESA.map(
    ([d, what, credit, debit]) =>
      `${d};${d};${what};${credit};${debit};${what.startsWith("ADDEBITO SALDO") ? "" : "DESCRIZIONE"};;;`,
  ),
  ";;Saldo contabile finale in Euro;;27760.15;;;;",
  EMPTY,
  ";;;Operazioni non contabilizzate;;;;;",
  EMPTY,
  ";Data;Descrizione;Accrediti;Addebiti;Descrizione estesa;;;",
  ";28.06.24;PRENOTAZIONE BOLLETTA CBILL;;-212.40;PAGAMENTO BOLLETTINO SU C-BILL;;;",
  ...times(5),
]);

// ── T-Bank: a status column with a declined row; every value invented ──────────────────────────────────────────────────────────────────────
const TBANK = lines([
  '"Дата операции";"Дата платежа";"Номер карты";"Статус";"Сумма операции";"Валюта операции";"Сумма платежа";"Валюта платежа";"Кэшбэк";"Категория";"MCC";"Описание";"Бонусы (включая кэшбэк)";"Округление на инвесткопилку";"Сумма операции с округлением"',
  '"02.09.2025 10:00:00";"02.09.2025";"";"OK";"7250,00";"RUB";"7250,00";"RUB";"";"Переводы";"";"Демо Д.";"0,00";"0,00";"7250,00"',
  '"21.04.2024 18:00:00";"21.04.2024";"*0042";"FAILED";"-2340,00";"RUB";"-2340,00";"RUB";"23";"Маркетплейсы";"5300";"Ozon.demo";"23,00";"0,00";"2340,00"',
]);

// ── PrivatBank xlsx: a merged title row, two cards and a row without a card ──────────────────────────────────────────
/** datetime, category, card, description, amount (card currency), transaction amount and currency, balance. */
const PRIVAT: readonly (readonly [string, string, string, string, string, string, string, string])[] = [
  [
    "29.11.2026 20:11:37",
    "Цифрові товари",
    "5168 **** **** 0042",
    "Demo Cloud",
    "-215.8",
    "4.99",
    "USD",
    "6310.2",
  ],
  [
    "27.11.2026 17:40:02",
    "Супермаркети",
    "5168 **** **** 0042",
    "Маркет Приклад",
    "-987.35",
    "987.35",
    "UAH",
    "6526",
  ],
  [
    "25.11.2026 08:15:00",
    "Поповнення",
    "5168 **** **** 0042",
    "Переказ з власної картки",
    "1800",
    "1800",
    "UAH",
    "7513.35",
  ],
  [
    "24.11.2026 12:03:59",
    "Аптеки",
    "4149 **** **** 0043",
    "Аптека Зразок",
    "-64.2",
    "64.2",
    "UAH",
    "5713.35",
  ],
  [
    "23.11.2026 00:05:00",
    "Кредити",
    "",
    "Списання відсотків за використання кредиту",
    "-3",
    "3",
    "UAH",
    "5777.55",
  ],
];
const privatRows: readonly (readonly XlsxCell[])[] = [
  [text("Виписка з Ваших карток за період 01.11.2026 - 30.11.2026")],
  [
    "Дата",
    "Категорія",
    "Картка",
    "Опис операції",
    "Сума в валюті картки",
    "Валюта картки",
    "Сума в валюті транзакції",
    "Валюта транзакції",
    "Залишок на кінець періоду",
    "Валюта залишку",
  ].map(text),
  ...PRIVAT.map(([when, category, card, what, amount, original, currency, balance]) => [
    text(when),
    text(category),
    card ? text(card) : null,
    text(what),
    num(amount),
    text("UAH"),
    num(original),
    text(currency),
    num(balance),
    text("UAH"),
  ]),
];
/** The table's columns turned by one; the merged title row stays. */
const privatReordered = privatRows.map((r, i) => (i === 0 ? r : [...r.slice(1), r[0]!]));
const fixed2 = (amount: string): string => {
  const [whole, frac = ""] = amount.split(".");
  return `${whole}.${frac.padEnd(2, "0")}`;
};

const booked = (date: string, amount: string, currency: string, description: string): Truth => ({
  date,
  amount,
  currency,
  description,
});

const LIST: readonly Reproduction[] = [
  reproduction(
    "br-card-sign",
    "csv",
    encodeText(lines(["date,title,amount", ...NUBANK.map((r) => r.join(","))]), "utf-8"),
    {
      country: "BR",
      region: "americas",
      locale: "pt-BR",
      encoding: "utf-8",
      accountCurrency: "BRL",
      nuances: ["Я-065: виписка картки, покупки додатні, платіж від'ємний"],
      source: "відтворення форми реального файлу: Nubank, CSV картки",
      rows: NUBANK.map(([d, what, amount]) => booked(d, holder(amount), "BRL", what)),
    },
  ),
  reproduction(
    "ca-card-pending",
    "csv",
    encodeText(
      lines([
        "Filter,Date,Description,Sub-description,Status,Type of Transaction,Amount,Associated card number",
        ...SCOTIA.map(
          ([d, what, sub, status, type, amount], i) =>
            `${i === 0 ? "All available transactions (up to 2 years)" : ""},${d},${what},${sub},${status},${type},${amount},***********0042`,
        ),
      ]),
      "utf-8-bom",
    ),
    {
      country: "CA",
      region: "americas",
      locale: "en-CA",
      encoding: "utf-8-bom",
      accountCurrency: "CAD",
      nuances: [
        "Я-065: кредитна картка, витрати (Debit) додатні",
        "рядки в очікуванні (pending) серед проведених",
        "колонка Filter",
        "UTF-8 з BOM",
      ],
      source: "відтворення форми реального файлу: Scotiabank, CSV кредитної картки",
      rows: SCOTIA.map(([d, what, , status, , amount]) => ({
        ...booked(isoOfUs(d), cents(amount), "CAD", what),
        ...(status === "pending" ? { status: "processing" as const } : {}),
      })),
    },
  ),
  reproduction("it-two-sections", "csv", encodeText(intesaFile, "utf-8"), {
    country: "IT",
    region: "europe",
    locale: "it-IT",
    encoding: "utf-8",
    accountCurrency: "EUR",
    nuances: [
      "Я-016: дві таблиці в одному файлі (проведені й непроведені операції)",
      "шапка з реквізитами й залишками",
      "Accrediti/Addebiti окремими колонками",
    ],
    source: "відтворення форми реального файлу: Intesa Sanpaolo, список операцій, формат 2",
    rows: [
      ...INTESA.map(([d, what, credit, debit]) => booked(isoOfIt(d), credit || debit, "EUR", what)),
      { ...booked("2024-06-28", "-212.40", "EUR", "PRENOTAZIONE BOLLETTA CBILL"), status: "processing" },
    ],
  }),
  reproduction("ru-failed-row", "csv", encodeText(TBANK, "utf-8"), {
    country: "RU",
    region: "europe",
    locale: "ru-RU",
    encoding: "utf-8",
    accountCurrency: "RUB",
    nuances: ["колонка «Статус» з відхиленою операцією (FAILED)", "усі клітинки в лапках"],
    source: "відтворення форми реального файлу: Т-Банк, CSV операцій",
    rows: [
      booked("2025-09-02", "7250.00", "RUB", "Демо Д."),
      { ...booked("2024-04-21", "-2340.00", "RUB", "Ozon.demo"), status: "failed" },
    ],
  }),
  reproduction("ua-cards-xlsx", "xlsx", xlsx("Виписки", privatRows, ["A1:J1"]), {
    country: "UA",
    region: "europe",
    locale: "uk-UA",
    encoding: "utf-8",
    accountCurrency: "UAH",
    accounts: 2,
    nuances: ["XLSX з об'єднаним рядком назви", "дві картки й рядок без картки", "сума у валюті картки"],
    source: "відтворення форми реального файлу: ПриватБанк, XLSX виписки по картках",
    rows: PRIVAT.map(([when, , , what, amount]) =>
      booked(`${when.slice(6, 10)}-${when.slice(3, 5)}-${when.slice(0, 2)}`, fixed2(amount), "UAH", what),
    ),
  }),
];

export const REPRODUCTIONS: readonly Reproduction[] = LIST.map((r) =>
  r.id === "ua-cards-xlsx" ? { ...r, reordered: xlsx("Виписки", privatReordered, ["A1:J1"]) } : r,
);
