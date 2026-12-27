// One balance column may print a running balance of each currency (ENG-07 FR 2). The chain is then built per currency.
// Splitting a chain must never make it hold by itself: only a column of currencies splits it, and only where the split
// chain holds strictly more links than any chain of the whole column, and most of its own.
import { mentionOf, headerKind } from "../currency/mention.ts";
import { namesCurrency } from "../words/currency.ts";
import { heldLinks, scaledColumns } from "./enumerate.ts";
import { namesFee, type Figure, type Split, type Table } from "./roles.ts";

/** Bounds of the look, so that a wide table costs no more than a narrow one. */
const MAX_BALANCES = 4;
const MAX_AMOUNTS = 6;
const MAX_CURRENCY_COLUMNS = 3;
/** More currencies than this in one table are no running balances to tell apart. */
const MAX_PARTS = 8;

/** The one currency a cell names; a sign or a name that several share is none. */
function codeOf(cell: string): string | null {
  const { codes, shared } = mentionOf(cell, "cell");
  if (codes.length === 1 && shared.length === 0) return codes[0]!;
  const [only] = shared;
  return codes.length === 0 && shared.length === 1 && only!.length === 1 ? only![0]! : null;
}

/** The currency of each data row by this column, where every row with a figure names one; a row without goes on. */
function partsBy(
  cells: readonly (readonly string[])[],
  table: Table,
  column: number,
): readonly string[] | null {
  const figures = [...table.figures.values()];
  const parts: (string | null)[] = [];
  for (let row = 0; row < table.data.length; row++) {
    const code = codeOf(cells[table.data[row]!]![column] ?? "");
    const filled = figures.some((figure) => figure.values[row] !== null || figure.unread[row]);
    if (code === null && filled) return null;
    parts.push(code);
  }
  const codes = new Set(parts.filter((code) => code !== null));
  if (codes.size < 2 || codes.size > MAX_PARTS) return null;
  let last = parts.find((code) => code !== null)!;
  return parts.map((code) => (last = code ?? last));
}

export function splitOf(cells: readonly (readonly string[])[], table: Table): Split | null {
  const columns = [...table.currencies, ...table.texts.filter((c) => namesCurrency(table.headers[c]!))]
    .filter((c) => !["original", "purchase"].includes(headerKind(table.headers[c]!) ?? ""))
    // The currency of a fee is not that of the amounts.
    .filter((c) => !namesFee(table.headers[c]!))
    .slice(0, MAX_CURRENCY_COLUMNS);
  if (columns.length === 0) return null;
  const usable = [...table.figures.values()].filter((f) => !f.excluded && !table.fees.includes(f.column));
  const balances = usable.filter((f) => f.hint.balance).slice(0, MAX_BALANCES);
  if (balances.length === 0) return null;
  const candidates = columns.flatMap((column) => partsBy(cells, table, column) ?? []);
  if (candidates.length === 0) return null;
  const parts: (readonly string[])[] = [];
  for (let i = 0; i < candidates.length; i += table.data.length) {
    parts.push(candidates.slice(i, i + table.data.length));
  }
  const scaled = scaledColumns(table);
  const moves = (figure: Figure, row: number) => !!figure.values[row] && !figure.values[row].isZero();
  let best: (Split & { readonly held: number }) | null = null;
  let whole = 0;
  for (const balance of balances) {
    const amounts = usable
      .filter((f) => f.column !== balance.column && !f.hint.balance)
      .slice(0, MAX_AMOUNTS);
    // A column alone, or two that never fill one row: the sides of a debit and a credit.
    const sets = amounts.flatMap((first, i) => [
      [first],
      ...amounts
        .slice(i + 1)
        .filter((second) => first.values.every((_, row) => !(moves(first, row) && moves(second, row))))
        .map((second) => [first, second]),
    ]);
    for (const set of sets) {
      const own = set.map((figure) => figure.column);
      whole = Math.max(whole, heldLinks(table, scaled, own, balance.column, null).held);
      for (const split of parts) {
        const { held, links } = heldLinks(table, scaled, own, balance.column, split);
        if (held * 2 > links && held > (best?.held ?? 0)) {
          best = { balance: balance.column, parts: split, held };
        }
      }
    }
  }
  return best && best.held > whole ? { balance: best.balance, parts: best.parts } : null;
}
