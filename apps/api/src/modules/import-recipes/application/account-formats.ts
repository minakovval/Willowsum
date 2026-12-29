import { createHash } from "node:crypto";
import { canonicalJson } from "../domain/library.ts";
import {
  ACCOUNT_FORMAT_LIMITS,
  ACCOUNT_FORMAT_FIELDS,
  accountFormatSchema,
  changeField,
  compareTables,
  describeField,
  contentOf,
  heldValues,
  nextFormat,
  recall,
  replacedFields,
  type AccountFormat,
  type AccountFormatField,
  type ColumnChange,
  type Comparison,
  type Confirmed,
  type FieldChange,
  type FileTable,
  type Held,
  type Recall,
} from "../domain/index.ts";
import { ACCOUNT_FORMAT_ENTITY, TemplateChangedError, type RecipeHandOff } from "./recipes.ts";

/**
 * Account memory of a space (ENG-09@engine FR 1, FR 2, FR 5, FR 8, FR 14). The caller decides who may see the account:
 * memory is seen and changed only by someone who sees the account itself. A version's content (column names and state
 * words come from the file) is sealed with the space's key; only ids, the ordinal and times are open.
 */
export const FORMATS_PER_ACCOUNT = 20;
export const FORMAT_VERSIONS_KEPT = 20;
/** The last sources (ids of batch files) a format remembers, so that a repeated «apply» adds nothing. */
export const FORMAT_SOURCES_KEPT = 100;

/** The sealing purpose of one version's content. */
export const formatPurpose = (formatId: string, version: number): string =>
  `account-format:${formatId}-${version}`;

export interface StoredFormat {
  readonly id: string;
  /** The ordinal within the account: the person sees it as «Формат N». */
  readonly number: number;
  /** The newest version. */
  readonly version: number;
  readonly confirmedAt: Date;
  readonly sources: readonly string[];
}

export interface StoredFormatVersion {
  readonly formatId: string;
  readonly version: number;
  readonly sealed: Buffer;
}

/**
 * Hashes of a table's structure, so that a search opens few sealed versions: `names` — the column names (without a
 * header: the number of columns), `look` — the names with how their values look. Salted with the space and the account.
 */
export interface StructureKeys {
  readonly names: string;
  readonly look: string;
}

export interface CandidateVersion {
  readonly format: StoredFormat;
  readonly version: number;
  readonly sealed: Buffer;
}

export function structureKeys(
  householdId: string,
  accountId: string,
  shape: Pick<AccountFormat, "headed" | "columns">,
): StructureKeys {
  const hash = (of: unknown) =>
    createHash("sha256")
      .update(canonicalJson([householdId, accountId, shape.headed, of]))
      .digest("hex");
  // With a header a moved column is no change, so the order does not count.
  const list = (items: readonly string[]) => (shape.headed ? [...items].sort() : items);
  return {
    names: hash(shape.headed ? list(shape.columns.map((c) => JSON.stringify(c.name))) : shape.columns.length),
    look: hash(list(shape.columns.map((c) => canonicalJson(c)))),
  };
}

export interface FormatsTx {
  /** Serialises the account's writes for the rest of the transaction. */
  lockAccount(accountId: string): Promise<void>;
  formats(accountId: string): Promise<StoredFormat[]>;
  /**
   * For each format of the account, in one statement (one state of the data): its newest version, the newest one of the
   * same look as the table and every later one of the same column names (without that look, all of these names): an
   * unknown part of a look is no change, so a later one may be the same look and hold a correction.
   */
  candidates(accountId: string, keys: StructureKeys): Promise<CandidateVersion[]>;
  /** The newest version of each format of the account, by number. */
  latest(accountId: string): Promise<CandidateVersion[]>;
  insertFormat(accountId: string, format: StoredFormat, actorId: string): Promise<void>;
  updateFormat(format: StoredFormat): Promise<void>;
  insertVersion(
    version: StoredFormatVersion & { readonly keys: StructureKeys },
    source: string,
    actorId: string,
    at: Date,
  ): Promise<void>;
  pruneVersions(formatId: string, upTo: number): Promise<void>;
  removeFormat(formatId: string): Promise<void>;
  enqueueHandOff(handOff: RecipeHandOff): Promise<void>;
}

export interface FormatsDeps {
  readonly run: <T>(householdId: string, work: (tx: FormatsTx) => Promise<T>) => Promise<T>;
  readonly keys: {
    sealBytes(householdId: string, purpose: string, plaintext: Uint8Array): Promise<Buffer>;
    openBytes(householdId: string, purpose: string, sealed: Uint8Array): Promise<Buffer>;
  };
  readonly newId: () => string;
  readonly now: () => Date;
}

interface Candidate {
  readonly format: StoredFormat;
  readonly version: number;
  readonly content: AccountFormat;
  readonly comparison: Comparison;
}

const exact = (c: Candidate) => c.comparison.similarity === 1 && c.comparison.changed.length === 0;

/** The most similar first; on a tie the fewer changes, the one confirmed later, the newer version. */
const byCloseness = (a: Candidate, b: Candidate) =>
  Number(exact(b)) - Number(exact(a)) ||
  b.comparison.similarity - a.comparison.similarity ||
  a.comparison.changed.length - b.comparison.changed.length ||
  b.format.confirmedAt.getTime() - a.format.confirmedAt.getTime() ||
  b.version - a.version;

/** Opened contents by format and version: a version's content never changes. */
type Opened = Map<string, AccountFormat>;

/** Reads the candidates of a table and opens those not opened yet. */
async function openContents(
  deps: FormatsDeps,
  householdId: string,
  versions: readonly CandidateVersion[],
  opened: Opened,
): Promise<void> {
  for (const v of versions) {
    const key = formatPurpose(v.format.id, v.version);
    if (opened.has(key)) continue;
    const plain = await deps.keys.openBytes(householdId, key, v.sealed);
    opened.set(key, accountFormatSchema.parse(JSON.parse(plain.toString("utf8"))));
  }
}

/** The closest candidate for a table; null — none is similar from 0.5. */
function closest(
  versions: readonly CandidateVersion[],
  opened: Opened,
  shape: AccountFormat,
): Candidate | null {
  const candidates = versions.map(({ format, version }): Candidate => {
    const content = opened.get(formatPurpose(format.id, version))!;
    return { format, version, content, comparison: compareTables(content, shape) };
  });
  return (
    candidates
      .filter((c) => c.comparison.similarity >= ACCOUNT_FORMAT_LIMITS.similarFrom)
      .sort(byCloseness)[0] ?? null
  );
}

export interface FoundFormat {
  readonly formatId: string;
  readonly version: number;
  readonly number: number;
  readonly similarity: number;
  readonly changed: readonly ColumnChange[];
  readonly recall: Recall;
  /** The saved values also of changed columns, to compare with what a file proves (FR 4). */
  readonly held?: Held;
}

export async function findFormat(
  deps: FormatsDeps,
  householdId: string,
  accountId: string,
  table: FileTable,
): Promise<FoundFormat | null> {
  if (table.columns.length === 0 || table.columns.length > ACCOUNT_FORMAT_LIMITS.columns) return null;
  const shape = contentOf({ table, fields: {} });
  const keys = structureKeys(householdId, accountId, shape);
  // The sealed versions are opened after the transaction: no connection is held while the keys are read.
  const versions = await deps.run(householdId, (tx) => tx.candidates(accountId, keys));
  const opened: Opened = new Map();
  await openContents(deps, householdId, versions, opened);
  const best = closest(versions, opened, shape);
  if (!best) return null;
  return {
    formatId: best.format.id,
    version: best.version,
    number: best.format.number,
    similarity: best.comparison.similarity,
    changed: best.comparison.changed,
    recall: recall(best.content, table),
    held: heldValues(best.content, table),
  };
}

export interface Remembered {
  /** «repeat» — this source was remembered before; «same» — nothing new to save. */
  readonly kind: "new" | "version" | "same" | "repeat";
  readonly formatId: string;
  readonly number: number;
  readonly version: number;
  /** FR 7: the fields whose earlier remembered value this confirmation replaced. */
  readonly corrected: readonly AccountFormatField[];
}

const groundOf = (content: AccountFormat | null, field: keyof AccountFormat["fields"]): string | null => {
  const f = content?.fields[field];
  if (!f) return null;
  return "undistinguished" in f ? "undistinguished" : f.ground;
};

function handOff(
  deps: FormatsDeps,
  formatId: string,
  actorId: string,
  action: RecipeHandOff["action"],
  accountId: string,
  changes: RecipeHandOff["changes"],
): RecipeHandOff {
  return {
    entityType: ACCOUNT_FORMAT_ENTITY,
    entityId: formatId,
    actorAccountId: actorId,
    action,
    changeId: deps.newId(),
    // The account's id (never its number), so that a view of the log can hide the entry from who cannot see it.
    changes: [
      {
        field: "accountId",
        before: action === "create" ? null : accountId,
        after: action === "delete" ? null : accountId,
      },
      ...changes,
    ],
  };
}

const removal = (
  deps: FormatsDeps,
  accountId: string,
  format: StoredFormat,
  actorId: string,
  content?: AccountFormat,
): RecipeHandOff =>
  handOff(deps, format.id, actorId, "delete", accountId, [
    { field: "format", before: String(format.number), after: null },
    { field: "version", before: String(format.version), after: null },
    ...ACCOUNT_FORMAT_FIELDS.filter((name) => content?.fields[name]).map((name) => ({
      field: name,
      before: describeField(content!.fields[name]),
      after: null,
    })),
  ]);

export async function rememberFormat(
  deps: FormatsDeps,
  input: {
    readonly householdId: string;
    readonly accountId: string;
    readonly actorId: string;
    /** The id of the batch's file: the same one again adds nothing. */
    readonly source: string;
    readonly confirmed: Confirmed;
  },
): Promise<{ readonly result: Remembered; readonly handOffs: readonly RecipeHandOff[] }> {
  const { householdId, accountId, actorId, source, confirmed } = input;
  const shape = contentOf({ table: confirmed.table, fields: {} });
  const keys = structureKeys(householdId, accountId, shape);
  // Most versions are opened before the lock; under it the candidates are read again and only new ones are opened.
  const opened: Opened = new Map();
  await openContents(
    deps,
    householdId,
    await deps.run(householdId, (tx) => tx.candidates(accountId, keys)),
    opened,
  );
  return deps.run(householdId, async (tx) => {
    await tx.lockAccount(accountId);
    const before = await tx.formats(accountId);
    const repeated = before.find((f) => f.sources.includes(source));
    if (repeated) return { result: resultOf("repeat", repeated), handOffs: [] };

    const versions = await tx.candidates(accountId, keys);
    await openContents(deps, householdId, versions, opened);
    const best = closest(versions, opened, shape);
    const now = deps.now();
    const touched = (format: StoredFormat, version: number): StoredFormat => ({
      ...format,
      version,
      confirmedAt: now,
      sources: [...format.sources, source].slice(-FORMAT_SOURCES_KEPT),
    });
    const write = async (format: StoredFormat, content: AccountFormat) =>
      writeVersion(tx, {
        formatId: format.id,
        version: format.version,
        sealed: await seal(deps, householdId, format.id, format.version, content),
        keys: structureKeys(householdId, accountId, content),
        source,
        actorId,
        at: now,
      });

    // The version `find` recalls for this table is the one the answer is compared with and built on, so that the next
    // search returns what was just confirmed and the words of that look are kept (FR 5).
    const current = best?.content ?? null;
    if (best && nextFormat(current, confirmed).kind === "same") {
      await tx.updateFormat(touched(best.format, best.format.version));
      return { result: resultOf("same", { ...best.format, version: best.version }), handOffs: [] };
    }
    const next = nextFormat(current, confirmed);
    if (next.kind === "same") throw new Error("A confirmation that says the same was handled above");
    const handOffs: RecipeHandOff[] = [];
    let format: StoredFormat;
    if (next.kind === "version") {
      format = touched(best!.format, best!.format.version + 1);
      await tx.updateFormat(format);
    } else {
      format = {
        id: deps.newId(),
        number: Math.max(0, ...before.map((f) => f.number)) + 1,
        version: 1,
        confirmedAt: now,
        sources: [source],
      };
      // Over the ceiling the format confirmed longest ago goes.
      const oldest = [...before].sort((a, b) => a.confirmedAt.getTime() - b.confirmedAt.getTime());
      for (const gone of oldest.slice(0, Math.max(0, before.length + 1 - FORMATS_PER_ACCOUNT))) {
        await tx.removeFormat(gone.id);
        handOffs.push(removal(deps, accountId, gone, actorId));
      }
      await tx.insertFormat(accountId, format, actorId);
    }
    await write(format, next.content);
    // Names of the fields and their grounds, never a value of the file (FR 14).
    handOffs.push(
      handOff(deps, format.id, actorId, next.kind === "new" ? "create" : "update", accountId, [
        { field: "format", before: null, after: String(format.number) },
        {
          field: "version",
          before: next.kind === "new" ? null : String(format.version - 1),
          after: String(format.version),
        },
        ...next.fields.map((field) => ({
          field,
          before: groundOf(current, field),
          after: groundOf(next.content, field),
        })),
      ]),
    );
    for (const h of handOffs) await tx.enqueueHandOff(h);
    const corrected =
      next.kind === "version" && current ? replacedFields(current, confirmed, next.content) : [];
    return { result: resultOf(next.kind, format, corrected), handOffs };
  });
}

const resultOf = (
  kind: Remembered["kind"],
  f: StoredFormat,
  corrected: Remembered["corrected"] = [],
): Remembered => ({
  corrected,
  kind,
  formatId: f.id,
  number: f.number,
  version: f.version,
});

/** Stores a version's content sealed and drops the versions over the ceiling. */
async function writeVersion(
  tx: FormatsTx,
  input: {
    readonly formatId: string;
    readonly version: number;
    readonly sealed: Buffer;
    readonly keys: StructureKeys;
    readonly source: string;
    readonly actorId: string;
    readonly at: Date;
  },
): Promise<void> {
  const { formatId, version, sealed, keys, source, actorId, at } = input;
  await tx.insertVersion({ formatId, version, sealed, keys }, source, actorId, at);
  await tx.pruneVersions(formatId, version - FORMAT_VERSIONS_KEPT);
}

const seal = (deps: FormatsDeps, householdId: string, formatId: string, version: number, c: AccountFormat) =>
  deps.keys.sealBytes(householdId, formatPurpose(formatId, version), Buffer.from(JSON.stringify(c), "utf8"));

interface AccountRef {
  readonly householdId: string;
  readonly accountId: string;
}

export interface ShownFormat {
  readonly format: StoredFormat;
  readonly content: AccountFormat;
}

/** FR 6, FR 13: the account's formats, each at its newest version, by number. */
export async function listFormats(deps: FormatsDeps, input: AccountRef): Promise<ShownFormat[]> {
  const versions = await deps.run(input.householdId, (tx) => tx.latest(input.accountId));
  const opened: Opened = new Map();
  await openContents(deps, input.householdId, versions, opened);
  return versions.map(({ format, version }) => ({
    format,
    content: opened.get(formatPurpose(format.id, version))!,
  }));
}

export class AccountFormatNotFoundError extends Error {
  constructor() {
    super("Account format not found");
    this.name = "AccountFormatNotFoundError";
  }
}

/**
 * FR 13, FR 14: a person sets one field — the format's next version; `expectedVersion` must be the current one. The
 * same answer writes nothing. Keys are used outside the transactions.
 */
export async function changeFormatField(
  deps: FormatsDeps,
  input: AccountRef & {
    readonly formatId: string;
    readonly actorId: string;
    readonly field: AccountFormatField;
    readonly expectedVersion: number;
    readonly change: FieldChange;
  },
): Promise<{ readonly result: ShownFormat; readonly handOffs: readonly RecipeHandOff[] }> {
  const { householdId, accountId, formatId, actorId, field, expectedVersion } = input;
  const current = (versions: readonly CandidateVersion[]): CandidateVersion => {
    const found = versions.find((v) => v.format.id === formatId);
    if (!found) throw new AccountFormatNotFoundError();
    if (found.version !== expectedVersion) throw new TemplateChangedError(found.version);
    return found;
  };
  const read = current(await deps.run(householdId, (tx) => tx.latest(accountId)));
  const opened: Opened = new Map();
  await openContents(deps, householdId, [read], opened);
  const saved = opened.get(formatPurpose(formatId, read.version))!;
  const content = changeField(saved, field, input.change);
  if (!content) return { result: { format: read.format, content: saved }, handOffs: [] };
  const version = read.version + 1;
  const sealed = await seal(deps, householdId, formatId, version, content);
  return deps.run(householdId, async (tx) => {
    await tx.lockAccount(accountId);
    const { format: before } = current(await tx.latest(accountId));
    const now = deps.now();
    const format: StoredFormat = { ...before, version, confirmedAt: now };
    await tx.updateFormat(format);
    await writeVersion(tx, {
      formatId,
      version,
      sealed,
      keys: structureKeys(householdId, accountId, content),
      source: deps.newId(),
      actorId,
      at: now,
    });
    const number = String(format.number);
    const h = handOff(deps, formatId, actorId, "update", accountId, [
      { field: "format", before: number, after: number },
      { field: "version", before: String(before.version), after: String(version) },
      { field, before: describeField(saved.fields[field]), after: describeField(content.fields[field]) },
    ]);
    await tx.enqueueHandOff(h);
    return { result: { format, content }, handOffs: [h] };
  });
}

/**
 * FR 6, FR 13: one format (`formatId`), or all of the account («Стерти все»; also FR 5), with every version. The log
 * keeps what each had remembered; a content that no longer opens does not keep it from being erased.
 */
export async function forgetFormats(
  deps: FormatsDeps,
  input: AccountRef & { readonly actorId: string; readonly formatId?: string },
): Promise<{ readonly result: number; readonly handOffs: readonly RecipeHandOff[] }> {
  const { householdId, accountId, actorId, formatId } = input;
  const opened: Opened = new Map();
  const open = async (versions: readonly CandidateVersion[]) => {
    for (const v of versions) {
      try {
        await openContents(deps, householdId, [v], opened);
      } catch {
        // The entry then names the format and its version only.
      }
    }
  };
  const wanted = (versions: readonly CandidateVersion[]) =>
    versions.filter((v) => formatId === undefined || v.format.id === formatId);
  await open(wanted(await deps.run(householdId, (tx) => tx.latest(accountId))));
  return deps.run(householdId, async (tx) => {
    await tx.lockAccount(accountId);
    const versions = wanted(await tx.latest(accountId));
    if (formatId !== undefined && versions.length === 0) throw new AccountFormatNotFoundError();
    await open(versions);
    const handOffs: RecipeHandOff[] = [];
    for (const { format, version } of versions) {
      await tx.removeFormat(format.id);
      const h = removal(deps, accountId, format, actorId, opened.get(formatPurpose(format.id, version)));
      await tx.enqueueHandOff(h);
      handOffs.push(h);
    }
    return { result: handOffs.length, handOffs };
  });
}
