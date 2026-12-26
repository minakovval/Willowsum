/**
 * The check of the bank format descriptions (ENG-12@engine FR 8, AC4, AC21), part of the strict measure. Each enabled
 * description needs a statement made from another source than itself (`import-library/profiles`), with what it must
 * read. What the description says, given as answers, must read exactly that; the card ordered by it must lead there; and
 * the file must be able to refute each statement, else it proves nothing about it.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Decimal, DomainError } from "@willowsum/domain-kernel";

import {
  DATE_ORDERS,
  findTables,
  readingsToShow,
  readText,
  searchTable,
  splitTable,
  type SearchInput,
  type SearchResult,
  type TableAnswers,
} from "../../../src/modules/file-parsers/domain/engine/index.ts";
import {
  claimsFor,
  ENABLED,
  ENABLED_PROFILES,
  PROFILES,
  type Claims,
  type Profile,
} from "../../../src/modules/file-parsers/domain/engine/profiles/index.ts";

export const PROFILE_FILES = fileURLToPath(new URL("../../../import-library/profiles/", import.meta.url));

export interface Expected {
  /** A key of the table of SOURCES.md. */
  readonly source: string;
  readonly uploadedOn: string;
  /** In the order of the file; signed amounts as decimal text. */
  readonly operations: readonly { readonly date: string; readonly amount: string }[];
}

export type Verdict = { readonly ok: true } | { readonly ok: false; readonly reason: string };

/** Answers to the card asked field by field: one per open field, never more. */
const MAX_STEPS = 8;

const stemOf = (id: string): string => id.replace("#", ".");

const failed = (reason: string): Verdict => ({ ok: false, reason });

/** The kind of the first difference from what the file holds; null: none. */
function difference(result: SearchResult, { operations }: Expected): string | null {
  const read = result.reading?.operations ?? [];
  if (read.length !== operations.length) return "рядки";
  const pairs = read.map((own, i) => [own, operations[i]!] as const);
  if (pairs.some(([own, truth]) => own.date !== truth.date)) return "дата";
  const size = pairs.every(
    ([own, truth]) => own.amount !== null && own.amount.abs().equals(new Decimal(truth.amount).abs()),
  );
  if (!size) return "сума";
  return pairs.every(([own, truth]) => own.amount!.equals(new Decimal(truth.amount))) ? null : "знак";
}

function answersOf(table: number, claims: Claims): TableAnswers {
  const { primaryDate, amount, balance, dateOrder, number, direction } = claims;
  return {
    table,
    ...(amount === undefined ? {} : { roles: { amount, balance: balance ?? null } }),
    ...(primaryDate === undefined ? {} : { primaryDate }),
    ...(dateOrder === undefined ? {} : { dateOrder }),
    ...(number === undefined ? {} : { number }),
    ...(direction === undefined ? {} : { direction: [{ field: "table", value: direction }] }),
  };
}

/** What these answers read, against the file: the kind of the difference, or null. */
function judged(input: SearchInput, claims: Claims, expected: Expected): string | null {
  try {
    const result = searchTable({ ...input, answers: answersOf(input.table.firstRecord, claims) });
    const own = difference(result, expected);
    // A claimed balance that the operations do not add up to is wrong, whatever they read.
    return own ?? (claims.balance !== undefined && result.chain === "broken" ? "залишок" : null);
  } catch (error) {
    if (error instanceof DomainError) return "рушій відхилив";
    throw error;
  }
}

/** The statements of the claims made otherwise, by the name of what is changed. */
function otherwise(claims: Claims, columns: number): readonly (readonly [string, Claims])[] {
  const all = [...Array(columns).keys()];
  const out: [string, Claims][] = [];
  const { dateOrder, primaryDate, number, direction, amount } = claims;
  if (dateOrder !== undefined) {
    for (const other of DATE_ORDERS.filter((order) => order !== dateOrder))
      out.push(["порядок дат", { ...claims, dateOrder: other }]);
  }
  if (primaryDate !== undefined) {
    for (const other of all.filter((column) => column !== primaryDate))
      out.push(["колонку дати", { ...claims, primaryDate: other }]);
  }
  if (number !== undefined)
    out.push(["десятковий знак", { ...claims, number: number === "dot" ? "comma" : "dot" }]);
  // For a pair this is the pair swapped: with sides named by their headers the order of the columns says nothing.
  if (direction !== undefined) {
    const turned = direction === "as-marked" ? "reversed" : "as-marked";
    const name = typeof amount === "object" ? "пару колонок суми" : "напрям";
    out.push([name, { ...claims, direction: turned }]);
  }
  if (typeof amount === "number") {
    for (const other of all.filter((column) => column !== amount))
      out.push(["колонку суми", { ...claims, amount: other }]);
  } else if (amount) {
    for (const other of all.filter((column) => column !== amount.out && column !== amount.in)) {
      out.push(["колонку суми", { ...claims, amount: { out: other, in: amount.in } }]);
      out.push(["колонку суми", { ...claims, amount: { out: amount.out, in: other } }]);
    }
  }
  return out;
}

/** The card ordered by the descriptions, answered with what stands first until nothing is left to pick. */
function firstOfCard(input: SearchInput, profiles: readonly Profile[], expected: Expected): string | null {
  let asked = input;
  for (let step = 0; step < MAX_STEPS; step++) {
    const shown = readingsToShow(asked, profiles);
    if (shown.kind === "refused") return "рушій відхилив";
    if (shown.kind === "settled") return difference(shown.result, expected);
    if (shown.kind === "rows") {
      const [first] = shown.variants;
      return difference(searchTable({ ...asked, answers: first!.answers }), expected);
    }
    const next = shown.fields.find((field) => field.variants.length > 0);
    if (!next) return difference(shown.result, expected);
    asked = { ...input, answers: next.variants[0]!.answers };
  }
  return "рядки";
}

/** The table of a check file, with its header line; a text where there is none: why. */
function tableOf(bytes: Uint8Array, uploadedOn: string) {
  const text = readText(bytes);
  if (text.kind !== "text") return "файл не прочитано";
  const split = splitTable(text.text);
  if (split.kind !== "split") return "файл не прочитано";
  const cells = split.candidates[0]!.records.map((record) => record.cells);
  const [table] = findTables(cells);
  if (!table) return "у файлі немає таблиці";
  const headers = Array.from({ length: table.columns }, (_, column) =>
    table.headerRecords
      .map((record) => cells[record]![column] ?? "")
      .join(" ")
      .trim(),
  );
  const input: SearchInput = { cells, table, uploadedOn, balanceMeans: "money" };
  return { headers, input };
}

/** What the card ordered by all these descriptions leads to, against the file; null: exactly what it holds. */
export function cardDifference(
  bytes: Uint8Array,
  expected: Expected,
  profiles: readonly Profile[] = ENABLED_PROFILES,
): string | null {
  const found = tableOf(bytes, expected.uploadedOn);
  return typeof found === "string" ? found : firstOfCard(found.input, profiles, expected);
}

/** Roles the description names by a column; a repeated or empty name loses them once the columns have moved. */
const ROLES = [
  ["primaryDate", "дата"],
  ["amount", "сума"],
  ["balance", "залишок"],
] as const;

export function checkProfile(bytes: Uint8Array, expected: Expected, profile: Profile): Verdict {
  const found = tableOf(bytes, expected.uploadedOn);
  if (typeof found === "string") return failed(found);
  const { headers, input } = found;
  const { columns } = input.table;
  const claims = claimsFor(headers, [profile]);
  if (!claims) return failed("заголовки файлу не ті, що в описі");
  const lost = ROLES.filter(([role]) => profile[role] !== null && claims[role] === undefined);
  if (lost.length > 0) {
    const names = lost.map(([, name]) => name).join(", ");
    return failed(`колонку опису не визначено в такому порядку колонок: ${names}`);
  }
  const own = judged(input, claims, expected);
  if (own) return failed(`твердження опису читають не те: ${own}`);
  const card = firstOfCard(input, [profile], expected);
  if (card) return failed(`перший варіант картки читає не те: ${card}`);
  const blind = otherwise(claims, columns)
    .filter(([, other]) => judged(input, other, expected) === null)
    .map(([name]) => name);
  return blind.length === 0 ? { ok: true } : failed(`файл не перевіряє ${[...new Set(blind)].join(", ")}`);
}

/** The keys of the table of SOURCES.md: the first cell of each row under its line of dashes. */
function sourcesOf(dir: string): ReadonlySet<string> {
  const path = join(dir, "SOURCES.md");
  const rows = (existsSync(path) ? readFileSync(path, "utf8") : "")
    .split("\n")
    .filter((line) => line.startsWith("|"));
  const under = rows.findIndex((line) => /^\|[\s:|-]+$/.test(line));
  return new Set(under < 0 ? [] : rows.slice(under + 1).map((line) => line.split("|")[1]!.trim()));
}

const isExpected = (value: unknown): value is Expected => {
  const { source, uploadedOn, operations } = (value ?? {}) as Partial<Expected>;
  return (
    typeof source === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(String(uploadedOn)) &&
    Array.isArray(operations) &&
    operations.length > 0 &&
    operations.every(
      (own) =>
        /^\d{4}-\d{2}-\d{2}$/.test(String(own?.date)) &&
        typeof own.amount === "string" &&
        /^-?\d+(\.\d+)?$/.test(own.amount),
    )
  );
};

function verdictOf(dir: string, stem: string, profile: Profile | undefined): Verdict {
  if (!profile) return failed("файл без опису з таким id");
  const [csv, json] = [join(dir, `${stem}.csv`), join(dir, `${stem}.expected.json`)];
  if (!existsSync(csv) || !existsSync(json)) return failed("потрібні обидва файли: .csv і .expected.json");
  let expected: unknown;
  try {
    expected = JSON.parse(readFileSync(json, "utf8"));
  } catch {
    return failed("еталон не є JSON");
  }
  if (!isExpected(expected)) return failed("еталон не тієї форми");
  if (!sourcesOf(dir).has(expected.source)) return failed("джерела немає в SOURCES.md");
  return checkProfile(readFileSync(csv), expected, profile);
}

/** Every check file of the folder, by the id of its description (by its name where there is none). */
export function profileTable(
  dir: string = PROFILE_FILES,
  profiles: readonly Profile[] = PROFILES,
): Readonly<Record<string, Verdict>> {
  const byStem = new Map(profiles.map((profile) => [stemOf(profile.id), profile]));
  const stems = readdirSync(dir)
    .filter((file) => file !== "README.md" && file !== "SOURCES.md")
    .map((file) => file.replace(/\.(csv|expected\.json)$/, ""));
  return Object.fromEntries(
    [...new Set(stems)].sort().map((stem) => {
      const profile = byStem.get(stem);
      return [profile?.id ?? stem, verdictOf(dir, stem, profile)];
    }),
  );
}

/** `problems` make the gate red; `lines` only tell what the files of the descriptions that are off would do. */
export function checkProfiles(
  dir: string = PROFILE_FILES,
  profiles: readonly Profile[] = PROFILES,
  enabled: readonly string[] = ENABLED,
): { readonly problems: readonly string[]; readonly lines: readonly string[] } {
  const table = profileTable(dir, profiles);
  const known = new Set(profiles.map((profile) => profile.id));
  const problems = enabled.flatMap((id) => {
    if (!known.has(id)) return [`Опис ${id}: увімкнено, а такого немає`];
    return table[id] ? [] : [`Опис ${id}: увімкнений без файлу перевірки`];
  });
  const lines: string[] = [];
  for (const [id, verdict] of Object.entries(table)) {
    const said = verdict.ok ? "проходить" : `не проходить: ${verdict.reason}`;
    if (!verdict.ok && (enabled.includes(id) || !known.has(id))) problems.push(`Опис ${id}: ${said}`);
    else if (!enabled.includes(id)) lines.push(`Опис ${id} (вимкнений): ${said}`);
  }
  return { problems, lines };
}
