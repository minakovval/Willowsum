// The operations of a file as parts (ENG-05 FR 5, FR 8, FR 9, FR 11): a part is the rows of one table that one account
// column value or one line above them names. An account line starts a part wherever it stands, so no operation below it
// is silently left with the account above. One pass over the records, one over the operations.
import { mentionOf, type Mention } from "../currency/mention.ts";
import { rowOrder, type RowOrder } from "../direction/chain.ts";
import type { LedgerRecord } from "../ledger.ts";
import type { AccountsInput, AccountsTable, FileMark, SkippedSheet } from "./input.ts";
import {
  accountOf,
  compact,
  isOtherNumber,
  lineAccount,
  numberedName,
  shownText,
  unreadAccountLine,
  type AccountRef,
} from "./identity.ts";
import { blockHeadings, columnPerAccount, DATE, doubtfulColumn, holdsMoney } from "./signs.ts";
import { ACCOUNT_HEADERS, BARE_ACCOUNT, NUMBER_HEADER } from "./words.ts";

/** A column with more values than this is not split into accounts (marked ✱ in the PR). */
export const MAX_ACCOUNTS = 50;

export interface Part {
  readonly sheet: number;
  readonly table: number;
  /** Null: nothing names the account. */
  readonly ref: AccountRef | null;
  /** Words of the line that named it, or of the sheet. */
  readonly name: string | null;
  /** Operation records in file order. */
  readonly records: number[];
  /** Its rows of `AccountsInput.waiting`. */
  readonly waiting: number[];
  order: RowOrder | null;
  /** The column names, to tell tables with the same columns. */
  readonly columns: string;
  /** Codes and signs of the lines, headers, sheet name and rows. */
  readonly codes: Set<string>;
  readonly signs: Set<readonly string[]>;
}

/** The lines above a run of operations. */
interface Head {
  readonly refs: AccountRef[];
  readonly said: Said;
}

/** Each code and each list of candidates once, however often the lines repeat them. */
interface Said {
  readonly codes: Set<string>;
  readonly signs: Set<readonly string[]>;
}

const emptyHead = (): Head => ({ refs: [], said: { codes: new Set(), signs: new Set() } });
function say(to: Said, { codes, shared }: Mention): void {
  for (const code of codes) to.codes.add(code);
  for (const candidates of shared) to.signs.add(candidates);
}

interface Section {
  readonly id: number;
  readonly ref: AccountRef | null;
  readonly name: string | null;
  readonly said: Said;
}

interface Row {
  readonly record: number;
  readonly section: Section;
}

const KINDS = ["iban", "number", "card", "masked", "name"];
const kindOf = (ref: AccountRef): number => KINDS.indexOf(ref.key.slice(0, ref.key.indexOf(":")));
const strongest = (refs: readonly AccountRef[]): AccountRef | null =>
  [...refs].sort((a, b) => kindOf(a) - kindOf(b))[0] ?? null;

/** The one account the lines name; two of one kind are not chosen between. */
function sectionOf(id: number, head: Head, marks: Set<FileMark>): Section {
  // A card beside an account's own number says nothing more (ENG-05 FR 11).
  const accounts = head.refs.filter((found) => !found.card);
  const said = accounts.length > 0 ? accounts : head.refs;
  const refs = [...new Map(said.map((found) => [found.key, found])).values()];
  const several = new Set(refs.map(kindOf)).size < refs.length;
  if (several) marks.add("several-numbers-in-line");
  const ref = several ? null : strongest(refs);
  const name = several ? null : (refs.find((found) => found.name)?.name ?? null);
  return { id, ref, name, said: head.said };
}

const headerOf = (cell: string): string =>
  cell
    .trim()
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[\s:.№#]+$/u, "");

const sameCells = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((cell, i) => cell === b[i]);

/** The line with the column names: the last header line above the rows. */
export const columnLine = (table: Pick<AccountsTable, "headerRecords" | "firstRecord">): number =>
  table.headerRecords.reduce((at, index) => (index < table.firstRecord && index > at ? index : at), -1);

/** The account a row's cells of the account columns name; null when they are all empty. */
function rowRef(
  cells: readonly string[],
  columns: readonly number[],
  known: Map<string, AccountRef | null>,
  marks?: Set<FileMark>,
  cards?: ReadonlySet<number>,
): AccountRef | null {
  const found: AccountRef[] = [];
  for (const column of columns) {
    const text = cells[column] ?? "";
    // A column of cards keeps no number of a value, and differs from no account's number (ENG-05 FR 11).
    const card = !!cards?.has(column);
    const id = card ? `\u0001${text}` : text;
    let ref = known.get(id);
    if (ref === undefined) {
      ref = accountOf(text, card);
      known.set(id, (ref = ref && card ? { ...ref, card } : ref));
    }
    if (ref) found.push(ref);
  }
  const best = strongest(found);
  if (!best) return null;
  const numbers = new Map(found.filter((ref) => ref.last4).map((ref) => [ref.key, kindOf(ref)]));
  if (new Set(numbers.values()).size < numbers.size) marks?.add("several-numbers-in-line");
  // Columns that differ part the rows: the finer split is confirmed by the person.
  const name = found.find((ref) => ref.name)?.name ?? null;
  // The column names accounts, so a value of a card's shape is one too.
  return { ...best, card: false, key: found.map((ref) => ref.key).join("|"), name };
}

const isOwn = (input: AccountsInput, number: string | null | undefined): boolean =>
  !!input.chosen?.number && !!number && compact(number) === compact(input.chosen.number);

/** A column of names does not hide the number of the line above it. */
function withLine(ref: AccountRef | null, line: AccountRef | null): AccountRef | null {
  if (!ref || ref.last4 || !line?.last4 || line.card) return ref;
  return { ...line, key: `${line.key}|${ref.key}`, name: ref.name, strong: false };
}

interface Columns {
  readonly use: readonly number[];
  readonly known: Map<string, AccountRef | null>;
  /** The columns of `use` that name cards. */
  readonly cards?: ReadonlySet<number>;
  /** Every row has one and the same other number in a column that only may name accounts. */
  readonly other?: boolean;
}

/** Whether the card columns of all tables print two or more different cards (ENG-05 FR 11). */
function cardsInColumns(input: AccountsInput, tables: readonly AccountsTable[]): boolean {
  const found = new Set<string>();
  const known = new Set<string>();
  for (const table of tables) {
    const names = columnLine(table);
    const headers = names >= 0 ? input.cells[names]! : [];
    const columns = headers.flatMap((header, i) =>
      doubtfulColumn(header, headerOf(header)) === "card" ? [i] : [],
    );
    for (let index = table.firstRecord; columns.length > 0 && index <= table.lastRecord; index++) {
      // A card only in rows not read is a card of the file too.
      if (input.ledger.records[index]!.class !== "operation" && !input.waiting?.has(index)) continue;
      for (const column of columns) {
        const text = input.cells[index]![column] ?? "";
        if (known.has(text)) continue;
        known.add(text);
        const ref = accountOf(text, true);
        if (ref) found.add(ref.last4 ?? ref.key);
        if (found.size > 1) return true;
      }
    }
  }
  return false;
}

/** Which columns of a table name the account of each row. */
function accountColumns(
  input: AccountsInput,
  headers: readonly string[],
  rows: readonly Row[],
  useDoubtful: boolean,
  marks: Set<FileMark>,
  severalCards: boolean,
  fileCards: Set<string>,
): Columns {
  const names = headers.map(headerOf);
  const own = names.flatMap((name, i) => (ACCOUNT_HEADERS.has(name) ? [i] : []));
  const records = rows.map(({ record }) => record);
  const cards = new Set<number>();
  const doubtful = names.flatMap((name, i) => {
    const kind = doubtfulColumn(headers[i]!, name);
    if (kind === null) return [];
    const numbers = NUMBER_HEADER.test(name) || BARE_ACCOUNT.has(name);
    if (!numbers && holdsMoney(input.cells, records, i, DATE)) return [];
    if (kind === "card") cards.add(i);
    return [i];
  });
  const known = new Map<string, AccountRef | null>();
  const values = (columns: readonly number[]) => {
    const keys = new Set<string>();
    for (const { record } of rows) {
      const ref = rowRef(input.cells[record]!, columns, known, undefined, cards);
      if (ref) keys.add(ref.key);
      if (keys.size > MAX_ACCOUNTS) break;
    }
    return keys.size;
  };
  const found = values(own);
  if (found > MAX_ACCOUNTS) marks.add("too-many-accounts");
  if (found > 0) return { use: found > MAX_ACCOUNTS ? [] : own, known };
  const maybe = values(doubtful);
  // The cards of the file, from the columns that may name accounts.
  for (const [id, ref] of known) if (id.startsWith("\u0001") && ref) fileCards.add(ref.last4 ?? ref.key);
  const number = input.chosen?.number;
  const other = !!number && [...known.values()].some((ref) => ref !== null && isOtherNumber(ref, number));
  // One card in each table, another in the next, is two cards of the file.
  const apart = severalCards && cards.size > 0 && maybe > 0;
  if (maybe < 2 && !other && !apart) return { use: [], known };
  marks.add(maybe > MAX_ACCOUNTS ? "too-many-accounts" : "doubtful-account-column");
  const use = useDoubtful && maybe <= MAX_ACCOUNTS ? doubtful : [];
  return { use, known, cards, other: other && maybe === 1 };
}

/** Column names that carry two account numbers: their amounts may be of two accounts (ENG-05 FR 8). */
function namesAccounts(headers: readonly string[]): boolean {
  const numbers = headers.flatMap((header) => {
    const ref = /\d{6}|[A-Z]{2}\d{2} ?[A-Z0-9]{4}/.test(header) ? accountOf(header) : null;
    return ref?.strong || (ref?.number?.length ?? 0) >= 6 ? [ref!.number ?? ref!.key] : [];
  });
  return new Set(numbers).size > 1;
}

export const sortedTables = (input: AccountsInput): AccountsTable[] =>
  [...input.tables].sort((a, b) => a.firstRecord - b.firstRecord);

export interface FileParts {
  readonly parts: readonly Part[];
  readonly marks: Set<FileMark>;
  readonly skipped: SkippedSheet[];
  /** A line, a sheet name or a column names an account that is on no block. */
  readonly unplaced: boolean;
}

export function readParts(input: AccountsInput, useDoubtful: boolean): FileParts {
  const marks = new Set<FileMark>();
  const skipped: SkippedSheet[] = [];
  const parts: Part[] = [];
  const tables = sortedTables(input);
  // Once each: a table of repeated headers lists thousands of them.
  const columnLines = tables.map(columnLine);
  const severalCards = cardsInColumns(input, tables);
  const fileCards = new Set<string>();
  // Cards that lines name above rows not read alone: they are on no block (ENG-05 FR 5, FR 11).
  const unreadCards = new Set<string>();
  const cardsUnread = (refs: readonly AccountRef[]) => {
    for (const ref of refs) if (ref.card) unreadCards.add(ref.last4 ?? ref.key);
  };
  let t = 0;
  let sections = 0;
  let unplaced = false;
  input.sheets.forEach((sheet, s) => {
    const end = input.sheets[s + 1]?.start ?? input.cells.length;
    const sheetSaid = mentionOf(sheet.name, "line");
    // A sheet named by an IBAN is that account's, but its name joins nothing.
    const titled = accountOf(sheet.name);
    const sheetRef = titled?.key.startsWith("iban:") ? { ...titled, strong: false } : null;
    const rows = new Map<number, Row[]>();
    let head = emptyHead();
    let section: Section | null = null;
    let current = -1;
    const waiting = new Map<number, Row[]>();
    // Waiting rows whose section the next operation opens.
    let ahead: { readonly record: number; readonly k: number }[] = [];
    // Sections that no operation follows: their rows of money not read make a block of their own.
    const unfollowed = new Set<Section>();
    const wait = (k: number, record: number, section: Section) => {
      const list = waiting.get(k);
      if (list) list.push({ record, section });
      else waiting.set(k, [{ record, section }]);
    };
    // A numbered account named below another's operations has a block, though none of its own rows is read. Any other
    // account of rows not read has no block, and the next line still names the rows below it alone.
    const ownsBlock = () => sections > 0 && head.refs.some((ref) => !ref.card && ref.last4 !== null);
    const close = (rows: typeof ahead) => {
      const own = sectionOf(sections++, head, marks);
      unfollowed.add(own);
      for (const one of rows) wait(one.k, one.record, own);
      head = emptyHead();
    };
    let unreadLine = false;
    // A line names the account of the rows below it alone: the waiting rows above it are not the next operation's.
    const naming = (index: number, found: AccountRef) => {
      const last = head.refs.at(-1);
      const nothingNew = last && (last.key === found.key || (found.card && !last.card));
      if (!nothingNew) {
        // The line itself may wait too, and is of the account it names.
        const itself = ahead.slice(-1).filter(({ record }) => record === index);
        const unread = ahead.slice(0, ahead.length - itself.length);
        // Rows not read since the line above are of its account, and so is that line: the next one starts anew.
        if (unread.length > 0 && ownsBlock()) close(unread);
        else if (unread.length > 0) {
          // That account has no block to show, so the file still says that it holds more than one.
          if (head.refs.some((ref) => !ref.card && ref.key !== found.key)) unreadLine = true;
          cardsUnread(head.refs);
          head = { refs: [], said: head.said };
        }
        ahead = itself;
      }
      head.refs.push(found);
    };
    let unread = false;
    let blank = true;
    // A line of another currency below rows of the section: the next rows may be of another account.
    let otherCurrency = false;
    const headings = blockHeadings(input.cells, input.ledger.records, sheet.start, end, columnLines);
    const headed = new Set([...headings.values()].map((text) => text.toLowerCase())).size;
    // Too many headings are only confirmed as one, as too many values of a column are.
    const byHeading = headed > 0 && headed <= MAX_ACCOUNTS;
    if (headed > 0) marks.add(byHeading ? "headed-blocks" : "too-many-accounts");
    for (let index = sheet.start; index < end; index++) {
      const record: LedgerRecord = input.ledger.records[index]!;
      const cells = input.cells[index]!;
      while (tables[t] && tables[t]!.lastRecord < index) t++;
      const table = tables[t];
      if (blank && cells.some((cell) => cell.trim() !== "")) blank = false;
      // The person said «several»: each heading starts the block of its account.
      const heading = useDoubtful && byHeading ? headings.get(index) : undefined;
      if (heading !== undefined) naming(index, accountOf(heading)!);
      if (record.class === "unrecognised") unread = true;
      if (record.class === "operation") {
        const k = table && table.firstRecord <= index ? t : -1;
        if (!section || k !== current || head.refs.length > 0) {
          section = sectionOf(sections++, head, marks);
          head = emptyHead();
          current = k;
          for (const one of ahead) if (one.k === k) wait(k, one.record, section);
          ahead = [];
        } else if (otherCurrency) marks.add("currency-line-between-rows");
        otherCurrency = false;
        let list = rows.get(k);
        if (!list) rows.set(k, (list = []));
        list.push({ record: index, section });
        continue;
      }
      if (input.waiting?.has(index)) {
        const k = table && table.firstRecord <= index ? t : -1;
        if (section && k === current && head.refs.length === 0) wait(k, index, section);
        else ahead.push({ record: index, k });
      }
      // Column names are no line about an account, repeated ones included; wrapped text of a row is none either.
      const names = columnLines[t] ?? -1;
      if (names >= 0 && (index === names || sameCells(cells, input.cells[names]!))) continue;
      if (record.class === "continuation" && (cells[0] ?? "").trim() === "") continue;
      const found = lineAccount(cells);
      const loose = found ? undefined : unreadAccountLine(cells);
      if (found) naming(index, found);
      else if (loose && isOwn(input, loose.number)) {
        // The chosen account's number names the rows below; rows above that are not named by it still ask.
        naming(index, loose);
        if (section && !isOwn(input, section.ref?.number)) unreadLine = true;
      } else if (loose !== undefined) unreadLine = true;
      const text = cells.join(" ").slice(0, 400);
      const said = mentionOf(text, "line");
      say(head.said, said);
      if (section && !/\d/.test(text) && said.codes.some((code) => !section!.said.codes.has(code)))
        otherCurrency = true;
    }
    // A line after the last row that names another account: the rows above may be that account's.
    const late = head.refs.filter((found) => !found.card);
    if (ahead.length > 0) cardsUnread(head.refs);
    if (section && late.some((found) => found.key !== section!.ref?.key)) {
      marks.add("account-line-after-rows");
      unplaced = true;
      if (ahead.length > 0) close(ahead);
    } else if (section) {
      // No operation follows: the lines below name no other account.
      for (const one of ahead) if (one.k === current) wait(current, one.record, section);
    }
    // Several cards on one sheet may be cards of one account or not: they are asked, never split by themselves.
    const all = [...rows.values()].flat();
    const cards = new Set(all.flatMap(({ section: { ref } }) => (ref?.card ? [ref.last4 ?? ref.key] : [])));
    const plain = cards.size > 1;
    if (cards.size > MAX_ACCOUNTS) marks.add("too-many-accounts");
    const hideCards = plain && (!useDoubtful || cards.size > MAX_ACCOUNTS);
    const numbered = numberedName(sheet.name);
    // A sheet named by a bare number may be that account's.
    if (rows.size > 0 && numbered && !isOwn(input, numbered)) unreadLine = true;
    if (unreadLine && rows.size > 0) {
      marks.add("account-line-unread");
      unplaced = true;
    }
    if (rows.size === 0) {
      const reason = blank ? "sheet-empty" : unread ? "rows-unread" : "no-operations";
      skipped.push(Object.freeze({ sheet: s, name: shownText(sheet.name), reason }));
    }
    for (const k of rows.size > 0 ? new Set([...rows.keys(), ...waiting.keys()]) : []) {
      const list = rows.get(k) ?? [];
      const table = tables[k];
      const names = columnLines[k] ?? -1;
      const headers = names >= 0 ? input.cells[names]! : [];
      const columns = accountColumns(input, headers, list, useDoubtful, marks, severalCards, fileCards);
      if (columns.other) unplaced = true;
      const read = () => [
        ...list.map(({ record }) => record),
        ...(waiting.get(k) ?? []).map((row) => row.record),
      ];
      if (namesAccounts(headers) || columnPerAccount(headers, input.cells, read()))
        marks.add("columns-name-accounts");
      const titles = headers.map((header) => mentionOf(header, "header"));
      const signature = headers.map(headerOf).join("\u0000");
      const grouped = new Map<string, Part>();
      const told = new Map<Part, Section>();
      const byColumn = columns.use.length > 0;
      const placeOf = ({ record, section }: Row, noted?: Set<FileMark>) => {
        const card = !byColumn && section.ref?.card === true;
        if (card && plain && cards.size <= MAX_ACCOUNTS) noted?.add("several-cards");
        // Only a card that names the rows counts for the file: not one beside an account column.
        if (card && noted) fileCards.add(section.ref!.last4 ?? section.ref!.key);
        const hidden = card && hideCards;
        const ref = byColumn
          ? withLine(
              rowRef(input.cells[record]!, columns.use, columns.known, noted, columns.cards),
              section.ref,
            )
          : section.ref;
        const key = hidden ? "cards" : byColumn ? (ref?.key ?? "") : (ref?.key ?? `#${section.id}`);
        return { hidden, ref, key };
      };
      const partOf = (section: Section, { hidden, ref, key }: ReturnType<typeof placeOf>): Part => {
        let part = grouped.get(key);
        if (!part) {
          part = {
            sheet: s,
            table: k,
            ref: hidden ? null : (ref ?? (byColumn ? null : sheetRef)),
            name: hidden ? null : (ref?.name ?? (byColumn ? null : section.name)),
            records: [],
            waiting: [],
            order: null,
            columns: signature,
            codes: new Set(),
            signs: new Set(),
          };
          grouped.set(key, part);
          parts.push(part);
          for (const said of [sheetSaid, ...titles]) say(part, said);
        }
        // Each section once: the same account may come again with another currency.
        if (told.get(part) !== section) {
          told.set(part, section);
          for (const code of section.said.codes) part.codes.add(code);
          for (const candidates of section.said.signs) part.signs.add(candidates);
        }
        return part;
      };
      for (const { record, section } of list) {
        const part = partOf(section, placeOf({ record, section }, marks));
        part.records.push(record);
        const code = input.currencies?.get(record);
        if (code) part.codes.add(code);
      }
      for (const row of waiting.get(k) ?? []) {
        const place = placeOf(row);
        const part = unfollowed.has(row.section) ? partOf(row.section, place) : grouped.get(place.key);
        if (part) part.waiting.push(row.record);
        // An account that a column names only in rows not read has no block yet, but is an account of the file too.
        else if (byColumn && place.ref) unplaced = true;
      }
      // By the part's own dates: accounts one below another restart them. A part of one day goes by its table.
      for (const part of grouped.values()) {
        const dates = part.records.map((index) => input.ledger.records[index]!.date);
        part.order = rowOrder([[dates]]) ?? table?.order ?? null;
      }
    }
  });
  // A card on one sheet and another on the next are two cards of the file, in lines or in columns (ENG-05 FR 11).
  for (const card of unreadCards) fileCards.add(card);
  // «Several» gives a block to each card but these, so whose the others are stays asked.
  const placed = new Set(parts.map(({ ref }) => ref?.last4 ?? ref?.key));
  if (useDoubtful && fileCards.size > 1 && [...unreadCards].some((card) => !placed.has(card)))
    unplaced = true;
  if (fileCards.size > 1) marks.add(fileCards.size > MAX_ACCOUNTS ? "too-many-accounts" : "several-cards");
  return { parts, marks, skipped, unplaced };
}
