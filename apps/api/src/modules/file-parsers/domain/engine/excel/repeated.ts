// A hidden sheet that repeats a visible one is not imported again (ENG-13 FR 4): every operation of it has its own row
// there, compared by the columns both name alike. Where that cannot be shown, the sheet is read like any other.

export interface OperationTable {
  /** The header cell of each column. */
  readonly headers: readonly string[];
  readonly dateColumn: number;
  readonly amountColumns: readonly number[];
  /** Description, currency, account: what tells two operations of one day and amount apart. */
  readonly identityColumns: readonly number[];
  /**
   * The cells of the operation rows. The caller gives an amount with the sign and letters its format shows
   * (`signedColumn`): rows stored alike but shown otherwise are different operations.
   */
  readonly rows: readonly (readonly string[])[];
}

export interface OperationSheet {
  readonly name: string;
  readonly hidden: boolean;
  readonly tables: readonly OperationTable[];
  /** Records nobody could read: with one, a sheet is not shown to repeat another. */
  readonly unrecognised: number;
}

/** Indexes into the sheets given. */
export interface RepeatedSheet {
  readonly sheet: number;
  readonly name: string;
  readonly of: number;
  readonly ofName: string;
}

/** A header that names a column, to its place; a second «Amount» is another column than the first. */
function columnsOf(headers: readonly string[]): Map<string, number> {
  const columns = new Map<string, number>();
  const seen = new Map<string, number>();
  headers.forEach((header, column) => {
    const name = header.trim().toLowerCase().replace(/\s+/g, " ");
    if (name === "") return;
    const nth = (seen.get(name) ?? 0) + 1;
    seen.set(name, nth);
    columns.set(`${nth}\u0000${name}`, column);
  });
  return columns;
}

interface Read {
  readonly tables: readonly (OperationTable & { readonly columns: Map<string, number> })[];
  /** The names of the date, amount and identity columns of all its tables; null where one has no name. */
  readonly needed: ReadonlySet<string> | null;
  readonly names: readonly string[];
  readonly size: number;
}

function readOf({ tables }: OperationSheet): Read {
  const read = tables.map((table) => ({ ...table, columns: columnsOf(table.headers) }));
  const [first, ...rest] = read;
  const names = [...(first?.columns.keys() ?? [])].filter((name) =>
    rest.every((table) => table.columns.has(name)),
  );
  const needed = new Set<string>();
  let named = true;
  for (const table of read) {
    const nameAt = new Map([...table.columns].map(([name, column]) => [column, name]));
    if (table.amountColumns.length === 0) named = false;
    for (const column of [table.dateColumn, ...table.amountColumns, ...table.identityColumns]) {
      const name = nameAt.get(column);
      if (name === undefined) named = false;
      else needed.add(name);
    }
  }
  return {
    tables: read,
    needed: named ? needed : null,
    names,
    size: read.reduce((sum, table) => sum + table.rows.length, 0),
  };
}

/**
 * The columns compared: named alike in every table of both, with each table's date, all its amounts and all its identity
 * columns among them.
 */
function sharedColumns(hidden: Read, other: Read): string[] | null {
  const known = new Set(other.names);
  const names = hidden.names.filter((name) => known.has(name)).sort();
  const shared = new Set(names);
  // What the other sheet does not have could not be compared, and an operation that differs in it would be lost.
  return hidden.needed && [...hidden.needed].every((name) => shared.has(name)) ? names : null;
}

/** How many times over the cells of the book may be looked at: a hostile book must not cost its square. */
const WORK_PER_CELL = 8;

export function repeatedSheets(sheets: readonly OperationSheet[]): RepeatedSheet[] {
  const read = sheets.map(readOf);
  const cellsOf = ({ size, names }: Read) => (size + 1) * (names.length + 1);
  let budget = 10_000 + WORK_PER_CELL * read.reduce((sum, sheet) => sum + cellsOf(sheet), 0);
  const counts = new Map<string, Map<string, number>>();
  /** Each different text once: a key of a row holds numbers, not copies of its cells, which may be long. */
  const texts = new Map<string, number>();
  const idOf = (text: string): number => {
    let id = texts.get(text);
    if (id === undefined) texts.set(text, (id = texts.size));
    return id;
  };
  /** The rows of a sheet by their compared cells, counted once for each set of columns. */
  const countOf = (index: number, names: readonly string[], key: string) => {
    const id = `${index}\u0000${key}`;
    let count = counts.get(id);
    if (!count) {
      counts.set(id, (count = new Map()));
      for (const table of read[index]!.tables) {
        const at = names.map((name) => table.columns.get(name)!);
        // A table costs its columns also when it has no rows.
        budget -= names.length;
        for (const row of table.rows) {
          const cells = at.map((column) => idOf((row[column] ?? "").trim())).join();
          count.set(cells, (count.get(cells) ?? 0) + 1);
          budget -= names.length;
        }
      }
    }
    return count;
  };
  const repeats = (index: number, other: number): boolean => {
    const names = sharedColumns(read[index]!, read[other]!);
    if (!names) return false;
    // Numbers, not the headings themselves: a key is kept for every set of columns.
    const key = names.map(idOf).join();
    const theirs = countOf(other, names, key);
    for (const [cells, count] of countOf(index, names, key)) {
      budget -= names.length;
      if ((theirs.get(cells) ?? 0) < count) return false;
    }
    return true;
  };

  const found: RepeatedSheet[] = [];
  /** What a hidden sheet may repeat: the visible ones first, then the hidden ones already kept. */
  const kept = sheets.flatMap((sheet, index) => (sheet.hidden || read[index]!.size === 0 ? [] : [index]));
  sheets.forEach((sheet, index) => {
    if (!sheet.hidden || read[index]!.size === 0) return;
    if (sheet.unrecognised === 0) {
      for (const other of kept) {
        if (budget <= 0) break;
        budget -= read[index]!.names.length + read[other]!.names.length + 1;
        if (read[other]!.size < read[index]!.size || !repeats(index, other)) continue;
        found.push({ sheet: index, name: sheet.name, of: other, ofName: sheets[other]!.name });
        return;
      }
    }
    kept.push(index);
  });
  return found;
}
