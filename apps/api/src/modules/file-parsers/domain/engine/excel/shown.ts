// The cells of a book as its screen shows them, where a number format adds a sign or letters (ENG-13 FR 7): the value is
// signed, the letters are kept beside it. Every pass is linear in the cells.
import { Decimal } from "@willowsum/domain-kernel";

import type { FoundTable } from "../table/find.ts";
import { signedAmount, signedColumn, textOfFormat, type NumberCell } from "./signs.ts";
import type { CellStyle } from "./styles.ts";
import { CELL_KINDS, type CellKind } from "./values.ts";

/** What the formats add to the columns of one table. */
export interface FormatSigns {
  /** The letters a format shows beside the number of a cell. */
  readonly word: (record: number, column: number) => string | null;
  /** Columns a format added a sign or letters to: each carries a mark. */
  readonly marked: ReadonlySet<number>;
  /** Columns with a format that cannot be told: their values are as stored, and their direction is open. */
  readonly unknown: ReadonlySet<number>;
  /** The texts the formats of a column's numbers show, each once: a currency may be named there (ENG-05@engine FR 3). */
  readonly formatTexts: (column: number) => readonly string[];
}

export interface ShownBook {
  readonly cells: readonly (readonly string[])[];
  readonly signs: (table: FoundTable) => FormatSigns;
}

export interface BookCells {
  readonly cells: readonly (readonly string[])[];
  readonly kinds: readonly Uint8Array[];
  readonly styleIndexes: readonly Uint16Array[];
}

export function shownBook(
  { cells, kinds, styleIndexes }: BookCells,
  styles: readonly CellStyle[],
  tables: readonly FoundTable[],
): ShownBook {
  const shown: (readonly string[])[] = [...cells];
  const words = new Map<number, Map<number, string>>();
  const found = new Map<number, { marked: Set<number>; unknown: Set<number> }>();
  const inTable = new Uint8Array(cells.length);
  const write = (record: number, column: number, text: string) => {
    if (shown[record] === cells[record]) shown[record] = [...cells[record]!];
    (shown[record] as string[])[column] = text;
  };
  const numberAt = (record: number, column: number): NumberCell | null => {
    const kind = (kinds[record]?.[column] ?? CELL_KINDS.empty) as CellKind;
    if (kind !== CELL_KINDS.number) return null;
    return { text: cells[record]![column]!, kind, style: styleIndexes[record]![column]! };
  };
  for (const table of tables) {
    const marked = new Set<number>();
    const unknown = new Set<number>();
    found.set(table.firstRecord, { marked, unknown });
    inTable.fill(1, table.firstRecord, table.lastRecord + 1);
    for (let column = 0; column < table.columns; column++) {
      const records: number[] = [];
      const own: NumberCell[] = [];
      for (let record = table.firstRecord; record <= table.lastRecord; record++) {
        const cell = numberAt(record, column);
        if (!cell) continue;
        records.push(record);
        own.push(cell);
      }
      if (own.length === 0) continue;
      const signed = signedColumn(own, styles);
      if (signed.state === "open") {
        unknown.add(column);
        continue;
      }
      if (signed.marked) marked.add(column);
      signed.cells.forEach((amount, i) => {
        if (!amount) return;
        const record = records[i]!;
        // Only a sign the format adds rewrites a cell: every other one stays as stored.
        if (!amount.value.equals(new Decimal(own[i]!.text))) write(record, column, amount.value.toFixed());
        if (amount.word === null) return;
        const row = words.get(record) ?? new Map<number, string>();
        words.set(record, row.set(column, amount.word));
      });
    }
  }
  // A figure printed around the tables (an opening balance) is shown with its sign too.
  for (let record = 0; record < cells.length; record++) {
    if (inTable[record]) continue;
    for (let column = 0; column < cells[record]!.length; column++) {
      const cell = numberAt(record, column);
      if (!cell) continue;
      const code = styles.length === 0 && cell.style === 0 ? "General" : (styles[cell.style]?.code ?? null);
      const amount = signedAmount(code, new Decimal(cell.text));
      if (amount && !amount.value.equals(new Decimal(cell.text)))
        write(record, column, amount.value.toFixed());
    }
  }
  const formatTexts = (table: FoundTable, column: number): readonly string[] => {
    const used = new Set<number>();
    for (let record = table.firstRecord; record <= table.lastRecord; record++) {
      const cell = numberAt(record, column);
      if (cell) used.add(cell.style);
    }
    const texts = [...used].flatMap((style) => textOfFormat(styles[style]?.code ?? "") ?? []);
    return [...new Set(texts)];
  };
  return {
    cells: shown,
    signs: (table) => ({
      word: (record, column) => words.get(record)?.get(column) ?? null,
      formatTexts: (column) => formatTexts(table, column),
      ...found.get(table.firstRecord)!,
    }),
  };
}
