/** The labels of a statement's control figures (`figures.ts`), apart from their reading: `format.ts` needs them too. */
type FigureKind = "opening" | "closing" | "debit-total" | "credit-total" | "operations" | "period" | "total";

/** Labels as printed, lower case; a label matches the start of a cell, followed by anything but a letter. Debit and
 * credit totals come before the plain «Разом», which is read in the debit and credit columns. */
const LABELS: readonly (readonly [FigureKind, readonly string[]])[] = [
  [
    "opening",
    [
      "вхідний залишок",
      "початковий залишок",
      "залишок на початок",
      "вхідне сальдо",
      "сальдо на початок",
      "opening balance",
      "beginning balance",
      "starting balance",
      "start balance",
      "balance brought forward",
    ],
  ],
  [
    "closing",
    [
      "вихідний залишок",
      "кінцевий залишок",
      "залишок на кінець",
      "вихідне сальдо",
      "сальдо на кінець",
      "closing balance",
      "ending balance",
      "end balance",
      "balance carried forward",
    ],
  ],
  [
    "debit-total",
    [
      "сума списань",
      "списання разом",
      "усього списань",
      "всього списань",
      "обороти дебет",
      "оборот дебет",
      "дебетовий оборот",
      "total debits",
      "total debit",
      "debit total",
      "total withdrawals",
      "total paid out",
    ],
  ],
  [
    "credit-total",
    [
      "сума надходжень",
      "надходження разом",
      "усього надходжень",
      "всього надходжень",
      "обороти кредит",
      "оборот кредит",
      "кредитовий оборот",
      "total credits",
      "total credit",
      "credit total",
      "total deposits",
      "total paid in",
    ],
  ],
  [
    "operations",
    [
      "кількість операцій",
      "кількість транзакцій",
      "number of transactions",
      "number of operations",
      "transaction count",
      "transactions count",
    ],
  ],
  ["period", ["період", "за період", "statement period", "period"]],
  ["total", ["разом", "усього", "всього", "підсумок", "підсумки", "обороти", "оборот", "total", "totals"]],
];

/** Characters of a cell looked at for a label: a longer cell is a description, not a figure's label. */
const LABEL_CHARS = 120;

/** The figure a cell is the label of, and the rest of the cell after the label; null — no label. */
export function labelOf(cell: string): { kind: FigureKind; rest: string } | null {
  const text = cell.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ");
  if (text === "" || text.length > LABEL_CHARS) return null;
  for (const [kind, labels] of LABELS)
    for (const label of labels)
      if (text.startsWith(label) && !/\p{L}/u.test(text.charAt(label.length)))
        return { kind, rest: text.slice(label.length).replace(/^[\s:,.—–-]*/, "") };
  return null;
}

/** Words of balances, turnovers, totals and limits anywhere in a cell («Available balance», «Ліміт кредиту»). */
const FIGURE_WORD =
  /(?<!\p{L})(?:balances?|(?:sub)?totals?|turnovers?|limits?|overdraft|saldo|solde|kontostand|limite|totale|сальдо|баланс\p{L}*|залиш(?:ок|к)\p{L}*|ліміт\p{L}*|оборот\p{L}*|підсум\p{L}*|разом|усього|всього|остат(?:ок|к)\p{L}*|итог\p{L}*|лимит\p{L}*)(?!\p{L})/iu;

/**
 * Whether a row holds a figure's label or word in any cell: a dated balance line writes its date first. Wider than
 * `labelOf`: used only for the block above a second table's header, whose lines are else left out as preamble.
 */
export const holdsFigureLabel = (row: readonly string[]): boolean =>
  row.some((c) => labelOf(c) !== null || (c.length <= LABEL_CHARS && FIGURE_WORD.test(c.normalize("NFKC"))));
