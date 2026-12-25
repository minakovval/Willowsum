// Twenty invented books of invented banks, each with its truth, through the chain that exists: reader, tables, ledger,
// numbers, this part, then the proof of direction. Roles of columns are told by the header here: finding them is a later
// row of the plan.
import { Decimal } from "@willowsum/domain-kernel";
import { describe, expect, it } from "vitest";

import { zlibUnzip } from "../../../adapters/excel/unzip.ts";
import { decideDirection, type DirectionCell } from "../direction/decide.ts";
import { buildLedger } from "../ledger.ts";
import { decideNumberColumn, numberReader } from "../numbers/column.ts";
import { findSheetTables, layoutOf, type TableRoles } from "../table/find.ts";
import { accountCell } from "./account.ts";
import { typedDates, type SheetCell, type TypedDates } from "./dates.ts";
import { notStatement } from "./not-statement.ts";
import { placesOf } from "./places.ts";
import { repeatedSheets, type OperationSheet } from "./repeated.ts";
import { signedAmount, signedColumn, type NumberCell } from "./signs.ts";
import { escaped, partsOf, zip, type SheetSpec } from "./testing.ts";
import { CELL_KINDS, type CellKind } from "./values.ts";
import { readWorkbook } from "./workbook.ts";

/** How a book writes its dates and its amounts. */
type Dates = "proven" | "ambiguous" | "wrong-locale" | "text";
type Amounts =
  "signed" | "accounting" | "minus-format" | "paren-format" | "letters" | "pair" | "type" | "unknown";

const DATES: readonly Dates[] = ["proven", "ambiguous", "wrong-locale", "text"];
const AMOUNTS: readonly Amounts[] = [
  "signed",
  "accounting",
  "minus-format",
  "paren-format",
  "letters",
  "pair",
  "type",
  "unknown",
];
const BANKS = [
  "Quartz",
  "Basalt",
  "Cedar",
  "Delta Reed",
  "Ember",
  "Fjord",
  "Garnet",
  "Harbor Elm",
  "Indigo",
  "Juniper",
  "Kestrel",
  "Larch",
  "Marble",
  "Nimbus",
  "Onyx",
  "Pebble",
  "Quill",
  "Ridge",
  "Saffron",
  "Tundra",
];
const FORMATS = [
  14,
  "#,##0.00",
  '_(* #,##0.00_);_(* (#,##0.00);_(* "-"??_);_(@_)',
  "-#,##0.00",
  "(#,##0.00)",
  '#,##0.00 "DR"',
  '#,##0.00 "CR"',
  '#,##0.00 "XQ"',
  "0",
];
const [DATE, PLAIN, ACCOUNTING, MINUS, PAREN, DR, CR, UNKNOWN, WHOLE] = [1, 2, 3, 4, 5, 6, 7, 8, 9];
const ACCOUNT = "26003001234567890123";

interface Truth {
  readonly id: string;
  readonly date: string;
  /** As the bank's screen shows it; for DR/CR letters and a type column the size only. */
  readonly amount: string;
  /** With its direction: what goes out is negative. */
  readonly money: string;
  readonly word: string | null;
  readonly hidden: boolean;
  /** Its values were never stored: it must stay visible as unrecognised. */
  readonly unvalued: boolean;
}

interface Made {
  readonly file: Uint8Array;
  readonly truth: readonly Truth[];
  readonly dates: Dates;
  readonly amounts: Amounts;
  readonly repeated: boolean;
}

function random(seed: number) {
  let state = seed * 7919 + 13;
  return (below: number) => (state = (state * 48271) % 2147483647) % below;
}

const two = (n: number) => String(n).padStart(2, "0");

function make(index: number): Made {
  const next = random(index + 1);
  const bank = BANKS[index]!;
  const dates = DATES[(index + Math.floor(index / 8)) % DATES.length]!;
  const amounts = AMOUNTS[index % AMOUNTS.length]!;
  const date1904 = index % 5 === 2;
  const shared: string[] = [];
  const sharing = index % 3 === 1;
  const text = (reference: string, value: string) => {
    if (!sharing) return `<c r="${reference}" t="inlineStr"><is><t>${escaped(value)}</t></is></c>`;
    if (!shared.includes(value)) shared.push(value);
    return `<c r="${reference}" t="s"><v>${shared.indexOf(value)}</v></c>`;
  };
  const num = (reference: string, value: string, style: number) =>
    `<c r="${reference}" s="${style}"><v>${value}</v></c>`;
  const serial = (iso: string) =>
    String((Date.parse(iso) - (date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30))) / 86_400_000);

  const names =
    amounts === "pair"
      ? ["Date", "Description", "Debit", "Credit"]
      : amounts === "type"
        ? ["Date", "Description", "Amount", "Type"]
        : ["Date", "Description", "Amount"];
  // A running balance, so the proof of direction has something to prove. The repeated copy has none.
  const balanced = index % 4 !== 2;
  if (balanced) names.push("Balance");
  const truth: Truth[] = [];

  /** One operation as cells, and what is true of it. */
  const operation = (line: number, id: string, position: number, hidden: boolean) => {
    // Rows run oldest first, which the proof of direction needs. The first two days settle the case: one that reads
    // two ways and a day above 12.
    const day = dates === "ambiguous" ? position + 1 : position === 0 ? 3 : 12 + position;
    const iso = `2026-04-${two(day)}`;
    const printed = `${two(day)}.04.2026`;
    const dateCell =
      dates === "text"
        ? text(`A${line}`, printed)
        : dates !== "wrong-locale"
          ? num(`A${line}`, serial(iso), DATE!)
          : // A CSV opened with month first: what it could read it swapped, the rest it left as text.
            day <= 12
            ? num(`A${line}`, serial(`2026-${two(day)}-04`), DATE!)
            : text(`A${line}`, printed);
    const size = new Decimal(String(1 + next(900_000))).dividedBy("100").toFixed();
    const debit = position === 0 || (position !== 1 && next(2) === 0);
    const signed = debit ? `-${size}` : size;
    let cells: string;
    let amount = signed;
    let word: string | null = null;
    if (amounts === "signed" || amounts === "accounting") {
      cells = num(`C${line}`, signed, amounts === "signed" ? PLAIN! : ACCOUNTING!);
    } else if (amounts === "minus-format" || amounts === "paren-format") {
      cells = num(`C${line}`, size, debit ? (amounts === "minus-format" ? MINUS! : PAREN!) : PLAIN!);
    } else if (amounts === "letters") {
      cells = num(`C${line}`, size, debit ? DR! : CR!);
      amount = size;
      word = debit ? "DR" : "CR";
    } else if (amounts === "unknown") {
      cells = num(`C${line}`, size, UNKNOWN!);
      amount = size;
    } else if (amounts === "pair") {
      cells = num(`${debit ? "C" : "D"}${line}`, size, PLAIN!);
      amount = size;
      word = debit ? "Debit" : "Credit";
    } else {
      cells = num(`C${line}`, size, PLAIN!) + text(`D${line}`, debit ? "DR" : "CR");
      amount = size;
      word = debit ? "DR" : "CR";
    }
    truth.push({ id, date: iso, amount, money: signed, word, hidden, unvalued: false });
    return { date: dateCell, cells, money: signed };
  };

  const header = (line: number) => names.map((name, i) => text(`${"ABCDE"[i]!}${line}`, name)).join("");
  const sheetOf = (name: string, tag: string, count: number, hiddenSheet: boolean, unvalued: boolean) => {
    const rows = [`<row r="1">${text("A1", `${bank} Bank statement ${tag}`)}</row>`];
    if (index % 2 === 0) rows.push(`<row r="2">${text("A2", "Account")}${num("B2", ACCOUNT, WHOLE!)}</row>`);
    const start = 4 + next(3);
    rows.push(`<row r="${start}">${header(start)}</row>`);
    const copy: { date: string; cells: string; id: string }[] = [];
    let balance = new Decimal("100000");
    for (let i = 0; i < count; i++) {
      const line = start + 1 + i;
      const hiddenRow = index % 4 === 1 && i === 2;
      const id = `${bank} payment ${tag}-${i}`;
      const made = operation(line, id, i, hiddenSheet || hiddenRow);
      copy.push({ ...made, id });
      balance = balance.plus(made.money);
      if (balanced) made.cells += num(`${"ABCDE"[names.length - 1]!}${line}`, balance.toFixed(), PLAIN!);
      rows.push(
        `<row r="${line}"${hiddenRow ? ' hidden="1"' : ""}>${made.date}${text(`B${line}`, id)}${made.cells}</row>`,
      );
    }
    if (unvalued) {
      const line = start + 1 + count;
      const id = `${bank} payment ${tag}-unvalued`;
      rows.push(
        `<row r="${line}"><c r="A${line}"><f>A${line - 1}</f></c>${text(`B${line}`, id)}<c r="C${line}"><f>C${line - 1}</f></c></row>`,
      );
      truth.push({ id, date: "", amount: "", money: "", word: null, hidden: hiddenSheet, unvalued: true });
    }
    return { spec: { name, rows: rows.join("") } satisfies SheetSpec, start, copy };
  };

  const main = sheetOf("Main", "m", 6 + next(5), false, index % 6 === 0);
  const sheets: SheetSpec[] = [main.spec];
  if (index % 3 === 0) sheets.push(sheetOf("Second", "s", 5, false, false).spec);
  if (index % 7 === 3) sheets.push({ ...sheetOf("Old", "o", 5, true, false).spec, state: "hidden" });
  // A hidden copy of the first sheet in another layout: one column more, another title, the rows turned over.
  const repeated = index % 4 === 2;
  if (repeated) {
    const moved = (cell: string, line: number) =>
      cell.replace(/r="([A-D])\d+"/g, (_, c: string) => `r="${c}${line}"`);
    const rows = [
      `<row r="1">${text("A1", "Copy")}</row>`,
      `<row r="3">${header(3)}${text("E3", "Note")}</row>`,
    ];
    [...main.copy].reverse().forEach(({ date, cells, id }, i) => {
      const line = 4 + i;
      rows.push(
        `<row r="${line}">${moved(date, line)}${text(`B${line}`, id)}${moved(cells, line)}${text(`E${line}`, "x")}</row>`,
      );
    });
    sheets.push({ name: "Backup", rows: rows.join(""), state: "veryHidden" });
  }

  let parts = partsOf({ sheets, formats: FORMATS, date1904, ...(sharing ? { strings: [] } : {}) });
  if (sharing) {
    const table = `<sst>${shared.map((value) => `<si><t>${escaped(value)}</t></si>`).join("")}</sst>`;
    parts = parts.map((part) => (part.name === "xl/sharedStrings.xml" ? { ...part, content: table } : part));
  }
  if (index % 5 === 4) {
    parts = parts.map((part) =>
      part.name.startsWith("xl/worksheets/")
        ? {
            ...part,
            content: String(part.content)
              .replace(/<(\/?)([a-zA-Z])/g, "<$1x:$2")
              .replace(
                "<x:worksheet",
                '<x:worksheet xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"',
              ),
          }
        : part,
    );
  }
  return { file: zip(parts), truth, dates, amounts, repeated };
}

const TYPED = /^\d{4}-\d\d-\d\d$/;
const PRINTED = /^(\d\d)\.(\d\d)\.(\d{4})$/;

interface Tally {
  decided: number;
  open: number;
}

/** The proof of direction over one table: a decided amount that differs from the truth is silent. */
function misdirected(
  names: readonly string[],
  columns: readonly (readonly (DirectionCell | null)[])[],
  dates: TypedDates,
  balances: readonly (Decimal | null)[],
  types: readonly (string | null)[],
  truths: readonly Truth[],
  tally: Tally,
): string[] {
  const readings =
    dates.state === "proven"
      ? [dates.cells]
      : dates.state === "open"
        ? dates.options.map(({ cells }) => cells.map((cell) => (cell.kind === "typed" ? cell.iso : null)))
        : null;
  const found = decideDirection({
    rows: truths.map((_, i) => ({
      cells: columns.map((column) => column[i]!),
      type: types[i]!,
      balance: balances[i]!,
    })),
    headers: names.filter((name) => ["Amount", "Debit", "Credit"].includes(name)),
    balanceMeans: names.includes("Balance") ? "money" : null,
    opening: null,
    closing: null,
    headerContradicts: false,
    dateColumns: readings ? [readings] : [],
    others: [],
  });
  return found.rows.flatMap(({ amount }, i) => {
    tally[amount === null ? "open" : "decided"]++;
    return amount === null || amount.equals(truths[i]!.money) ? [] : [`direction of ${truths[i]!.id}`];
  });
}

/** Reads a made book and lists what it says otherwise than the truth while showing no doubt. */
function silentErrors(made: Made, tally: Tally): string[] {
  const found = readWorkbook(made.file, zlibUnzip);
  if (found.kind !== "book") return [found.reason];
  const { sheets, styles } = found;
  const places = placesOf(sheets);
  const { cells, tables } = findSheetTables(
    sheets.map((sheet) => sheet.records.map((record) => record.cells)),
  );
  const kindAt = (record: number, column: number) => {
    const place = places.at(record);
    return (sheets[place.sheet]!.kinds[place.record]![column] ?? CELL_KINDS.empty) as CellKind;
  };
  const styleAt = (record: number, column: number) => {
    const place = places.at(record);
    return sheets[place.sheet]!.styleIndexes[place.record]![column] ?? 0;
  };
  const shaped = tables.map((table) => {
    const names = cells[table.headerRecords.at(-1)!]!;
    const column = (...wanted: string[]) => names.flatMap((name, i) => (wanted.includes(name) ? [i] : []));
    const amounts = column("Amount", "Debit", "Credit");
    const rows = Array.from(
      { length: table.lastRecord - table.firstRecord + 1 },
      (_, i) => table.firstRecord + i,
    );
    const balanceColumn = column("Balance")[0] ?? null;
    const numbers = new Map(
      [...amounts, ...column("Balance")].map((at) => [
        at,
        decideNumberColumn({ cells: rows.map((r) => cells[r]![at] ?? ""), excel: true }),
      ]),
    );
    const roles: TableRoles = {
      dateColumn: column("Date")[0]!,
      amountColumns: amounts,
      balanceColumn,
      stateColumn: null,
      descriptionColumns: column("Description"),
      balanceRecords: new Set(),
      totalRecords: new Set(),
      // A text date is only recognised here; which day it names is decided by the next row of the plan.
      readDate: (cell) => {
        if (cell === "") return { kind: "empty" };
        const printed = PRINTED.exec(cell);
        if (printed) return { kind: "value", value: `${printed[3]}-${printed[2]}-${printed[1]}` };
        return TYPED.test(cell) ? { kind: "value", value: cell } : { kind: "unreadable" };
      },
      readFigure: numberReader(numbers),
      readState: () => ({ pending: false, open: false }),
    };
    return { table, names, roles };
  });
  const ledger = buildLedger(
    cells,
    shaped.map(({ table, roles }) => layoutOf(table, roles)),
    [],
    places.unvalued,
  );

  const wrong: string[] = [];
  const read = new Map<string, number>();
  const operationSheets = sheets.map(
    (sheet): OperationSheet & { tables: OperationSheet["tables"][number][] } => ({
      name: sheet.name,
      hidden: sheet.visibility !== "visible",
      tables: [],
      unrecognised: 0,
    }),
  );
  const unrecognised = sheets.map(() => 0);
  for (const { index, class: kind } of ledger.records) {
    if (kind === "unrecognised") unrecognised[places.at(index).sheet]!++;
  }
  const inTables = shaped.map(({ table, names, roles }) => {
    const rows = ledger.records
      .filter((r) => r.class === "operation" && r.index >= table.firstRecord && r.index <= table.lastRecord)
      .map((r) => r.index);
    operationSheets[places.at(table.firstRecord).sheet]!.tables.push({
      headers: names,
      dateColumn: roles.dateColumn,
      amountColumns: roles.amountColumns,
      identityColumns: roles.descriptionColumns,
      rows: rows.map((r) =>
        cells[r]!.map((cell, at) => {
          if (!roles.amountColumns.includes(at) || kindAt(r, at) !== CELL_KINDS.number) return cell;
          const shown = signedAmount(styles[styleAt(r, at)]?.code ?? null, new Decimal(cell));
          return shown ? `${shown.value.toFixed()} ${shown.word ?? ""}` : cell;
        }),
      ),
    });
    return { rows, names, roles };
  });
  const repeats = repeatedSheets(
    operationSheets.map((sheet, i) => ({ ...sheet, unrecognised: unrecognised[i]! })),
  );
  const dropped = new Set(repeats.map((repeat) => repeat.sheet));
  if (made.repeated !== (repeats.length === 1 && repeats[0]!.name === "Backup")) wrong.push("repeated sheet");

  for (const { rows, names, roles } of inTables) {
    if (rows.length === 0 || dropped.has(places.at(rows[0]!).sheet)) continue;
    const id = (r: number) => cells[r]![roles.descriptionColumns[0]!]!;
    const cellOf = (r: number): SheetCell => ({
      text: cells[r]![roles.dateColumn]!,
      kind: kindAt(r, roles.dateColumn),
    });
    const truthOf = (r: number) => made.truth.find((t) => t.id === id(r))!;
    const column = rows.map(cellOf);
    const dates = typedDates(column);
    const expected = made.dates === "proven" ? "proven" : made.dates === "text" ? "text" : "open";
    if (dates.state !== expected) wrong.push(`dates are ${dates.state}, not ${expected}`);
    if (dates.state === "proven") {
      rows.forEach((r, i) => {
        if (dates.cells[i] !== truthOf(r).date) wrong.push(`date of ${id(r)}`);
      });
    } else if (dates.state === "open") {
      // One of the two readings must be the truth for every typed cell; a text cell is left as it stands.
      const holds = dates.options.some((option) =>
        option.cells.every((cell, i) =>
          cell.kind === "typed"
            ? cell.iso === truthOf(rows[i]!).date
            : cell.kind === "text" && cell.text === column[i]!.text,
        ),
      );
      if (!holds) wrong.push("no option holds the truth");
    }

    const signedColumns: (readonly (DirectionCell | null)[])[] = [];
    for (const at of roles.amountColumns) {
      const numberCells = rows.map((r): NumberCell => ({
        text: cells[r]![at]!,
        kind: kindAt(r, at),
        style: styleAt(r, at),
      }));
      const amounts = signedColumn(numberCells, styles);
      if (amounts.state === "open") {
        if (made.amounts !== "unknown") wrong.push("direction open");
        tally.open += rows.length;
        continue;
      }
      if (made.amounts === "unknown") wrong.push("unknown letters read");
      const turned = ["minus-format", "paren-format", "letters"].includes(made.amounts);
      if (amounts.marked !== turned) wrong.push("mark of the column");
      signedColumns.push(amounts.cells);
      rows.forEach((r, i) => {
        const truth = truthOf(r);
        const amount = amounts.cells[i];
        if (made.amounts === "pair") {
          if ((truth.word === names[at]) !== !!amount) wrong.push(`side of ${id(r)}`);
          if (amount && !amount.value.equals(truth.amount)) wrong.push(`amount of ${id(r)}`);
          return;
        }
        if (!amount || !amount.value.equals(truth.amount)) wrong.push(`amount of ${id(r)}`);
        if (made.amounts === "letters" && amount?.word !== truth.word) wrong.push(`letters of ${id(r)}`);
        if (made.amounts === "type" && cells[r]![names.indexOf("Type")] !== truth.word)
          wrong.push(`type of ${id(r)}`);
      });
    }
    if (signedColumns.length === roles.amountColumns.length) {
      const printed = (name: string) => rows.map((r) => cells[r]![names.indexOf(name)] ?? null);
      const balances = printed("Balance").map((cell) => (cell ? new Decimal(cell) : null));
      wrong.push(
        ...misdirected(names, signedColumns, dates, balances, printed("Type"), rows.map(truthOf), tally),
      );
    }
    for (const r of rows) {
      read.set(id(r), (read.get(id(r)) ?? 0) + 1);
      if (places.at(r).hidden !== truthOf(r).hidden) wrong.push(`hidden mark of ${id(r)}`);
    }
  }

  // Nothing lost, nothing made up, nothing twice.
  const shownUnread = new Set(
    ledger.records.filter((r) => r.class === "unrecognised").map((r) => cells[r.index]![1]),
  );
  for (const truth of made.truth) {
    if (truth.unvalued ? !shownUnread.has(truth.id) : read.get(truth.id) !== 1)
      wrong.push(`lost ${truth.id}`);
  }
  if (read.size !== made.truth.filter((t) => !t.unvalued).length) wrong.push("operations made up");

  if (notStatement(cells, tables, places.unvalued) !== null) wrong.push("refused");
  for (const sheet of sheets) {
    sheet.records.forEach((record, i) => {
      if (record.cells[0] !== "Account" || sheet.kinds[i]![1] !== CELL_KINDS.number) return;
      const account = accountCell(record.cells[1]!, CELL_KINDS.number);
      if (account.number !== null || account.mark !== "digits-may-be-lost") wrong.push("account number");
    });
  }
  return wrong;
}

describe("twenty banks", () => {
  it(
    "ENG-13@engine AC1: no operation is read otherwise than it is without a mark or an open field",
    {
      timeout: 30_000,
    },
    () => {
      const books = BANKS.map((_, i) => make(i));
      const tally: Tally = { decided: 0, open: 0 };
      expect(books.map((made, i) => [BANKS[i], silentErrors(made, tally)])).toEqual(
        BANKS.map((bank) => [bank, []]),
      );
      // Both happen: directions the balances prove, and directions left for the person.
      expect(tally.decided).toBeGreaterThan(20);
      expect(tally.open).toBeGreaterThan(20);
      // The set covers what the criterion names.
      expect(new Set(books.map((made) => `${made.dates}`))).toEqual(new Set(DATES));
      expect(new Set(books.map((made) => made.amounts))).toEqual(new Set(AMOUNTS));
      expect(books.filter((made) => made.repeated).length).toBeGreaterThan(2);
      expect(books.flatMap((made) => made.truth).filter((t) => t.hidden).length).toBeGreaterThan(5);
      expect(books.flatMap((made) => made.truth).filter((t) => t.unvalued).length).toBeGreaterThan(2);
    },
  );
});
