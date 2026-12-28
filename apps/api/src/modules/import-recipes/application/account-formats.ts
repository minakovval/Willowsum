import {
  ACCOUNT_FORMAT_LIMITS,
  accountFormatSchema,
  compareTables,
  contentOf,
  nextFormat,
  recall,
  type AccountFormat,
  type ColumnChange,
  type Comparison,
  type Confirmed,
  type FileTable,
  type Recall,
} from "../domain/index.ts";
import { ACCOUNT_FORMAT_ENTITY, type RecipeHandOff } from "./recipes.ts";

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

export interface FormatsTx {
  /** Serialises the account's writes for the rest of the transaction. */
  lockAccount(accountId: string): Promise<void>;
  formats(accountId: string): Promise<StoredFormat[]>;
  versions(accountId: string): Promise<StoredFormatVersion[]>;
  insertFormat(accountId: string, format: StoredFormat, actorId: string): Promise<void>;
  updateFormat(format: StoredFormat): Promise<void>;
  insertVersion(version: StoredFormatVersion, source: string, actorId: string, at: Date): Promise<void>;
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

/**
 * The account's closest format for a table: the current versions, and, when none of them is the same look, the older
 * ones too (FR 5: an old version stays for old files). Null — none is similar from 0.5.
 */
async function closest(
  deps: FormatsDeps,
  tx: FormatsTx,
  householdId: string,
  accountId: string,
  table: FileTable,
): Promise<{ readonly best: Candidate | null; readonly formats: StoredFormat[] }> {
  const formats = await tx.formats(accountId);
  if (formats.length === 0) return { best: null, formats };
  const shape = contentOf({ table, fields: {} });
  const versions = await tx.versions(accountId);
  const open = async (current: boolean): Promise<Candidate[]> => {
    const found: Candidate[] = [];
    for (const v of versions) {
      const format = formats.find((f) => f.id === v.formatId)!;
      if ((v.version === format.version) !== current) continue;
      const content = await openContent(deps, householdId, v);
      found.push({ format, version: v.version, content, comparison: compareTables(content, shape) });
    }
    return found;
  };
  let candidates = await open(true);
  if (!candidates.some(exact)) candidates = [...candidates, ...(await open(false))];
  const best = candidates
    .filter((c) => c.comparison.similarity >= ACCOUNT_FORMAT_LIMITS.similarFrom)
    .sort(byCloseness)[0];
  return { best: best ?? null, formats };
}

const sameLook = (a: AccountFormat, b: AccountFormat): boolean => {
  const c = compareTables(a, b);
  return c.similarity === 1 && c.changed.length === 0;
};

async function openContent(
  deps: FormatsDeps,
  householdId: string,
  v: StoredFormatVersion,
): Promise<AccountFormat> {
  const plain = await deps.keys.openBytes(householdId, formatPurpose(v.formatId, v.version), v.sealed);
  return accountFormatSchema.parse(JSON.parse(plain.toString("utf8")));
}

export interface FoundFormat {
  readonly formatId: string;
  readonly version: number;
  readonly number: number;
  readonly similarity: number;
  readonly changed: readonly ColumnChange[];
  readonly recall: Recall;
}

export async function findFormat(
  deps: FormatsDeps,
  householdId: string,
  accountId: string,
  table: FileTable,
): Promise<FoundFormat | null> {
  if (table.columns.length === 0 || table.columns.length > ACCOUNT_FORMAT_LIMITS.columns) return null;
  return deps.run(householdId, async (tx) => {
    const { best } = await closest(deps, tx, householdId, accountId, table);
    if (!best) return null;
    return {
      formatId: best.format.id,
      version: best.version,
      number: best.format.number,
      similarity: best.comparison.similarity,
      changed: best.comparison.changed,
      recall: recall(best.content, table),
    };
  });
}

export interface Remembered {
  /** «repeat» — this source was remembered before; «same» — nothing new to save. */
  readonly kind: "new" | "version" | "same" | "repeat";
  readonly formatId: string;
  readonly number: number;
  readonly version: number;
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
  changes: RecipeHandOff["changes"],
): RecipeHandOff {
  return {
    entityType: ACCOUNT_FORMAT_ENTITY,
    entityId: formatId,
    actorAccountId: actorId,
    action,
    changeId: deps.newId(),
    changes,
  };
}

const removal = (deps: FormatsDeps, format: StoredFormat, actorId: string): RecipeHandOff =>
  handOff(deps, format.id, actorId, "delete", [
    { field: "format", before: String(format.number), after: null },
    { field: "version", before: String(format.version), after: null },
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
  return deps.run(householdId, async (tx) => {
    await tx.lockAccount(accountId);
    const before = await tx.formats(accountId);
    const repeated = before.find((f) => f.sources.includes(source));
    if (repeated) return { result: resultOf("repeat", repeated), handOffs: [] };

    const { best } = await closest(deps, tx, householdId, accountId, confirmed.table);
    const now = deps.now();
    const touched = (format: StoredFormat, version: number): StoredFormat => ({
      ...format,
      version,
      confirmedAt: now,
      sources: [...format.sources, source].slice(-FORMAT_SOURCES_KEPT),
    });
    const write = async (format: StoredFormat, content: AccountFormat) => {
      const sealed = await deps.keys.sealBytes(
        householdId,
        formatPurpose(format.id, format.version),
        Buffer.from(JSON.stringify(content), "utf8"),
      );
      await tx.insertVersion({ formatId: format.id, version: format.version, sealed }, source, actorId, now);
      await tx.pruneVersions(format.id, format.version - FORMAT_VERSIONS_KEPT);
    };

    let current: AccountFormat | null = null;
    if (best) {
      const kept: { readonly version: number; readonly content: AccountFormat }[] = [];
      for (const v of await tx.versions(accountId))
        if (v.formatId === best.format.id)
          kept.push({ version: v.version, content: await openContent(deps, householdId, v) });
      current = kept.find((v) => v.version === best.format.version)!.content;
      // An old file confirmed again: a kept version of another look already says this (FR 5). For the same look as
      // the newest, going back to an older answer is a correction and makes a new version.
      const said = kept.find(
        (v) =>
          (v.version === best.format.version || !sameLook(v.content, current!)) &&
          nextFormat(v.content, confirmed).kind === "same",
      );
      if (said) {
        await tx.updateFormat(touched(best.format, best.format.version));
        return { result: resultOf("same", { ...best.format, version: said.version }), handOffs: [] };
      }
    }
    const next = nextFormat(current, confirmed);
    if (next.kind === "same") throw new Error("A version that says the same was not found above");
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
        handOffs.push(removal(deps, gone, actorId));
      }
      await tx.insertFormat(accountId, format, actorId);
    }
    await write(format, next.content);
    // Names of the fields and their grounds, never a value of the file (FR 14).
    handOffs.push(
      handOff(deps, format.id, actorId, next.kind === "new" ? "create" : "update", [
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
    return { result: resultOf(next.kind, format), handOffs };
  });
}

const resultOf = (kind: Remembered["kind"], f: StoredFormat): Remembered => ({
  kind,
  formatId: f.id,
  number: f.number,
  version: f.version,
});

/** FR 5: every format and version of the account. */
export async function forgetFormats(
  deps: FormatsDeps,
  input: { readonly householdId: string; readonly accountId: string; readonly actorId: string },
): Promise<{ readonly result: number; readonly handOffs: readonly RecipeHandOff[] }> {
  return deps.run(input.householdId, async (tx) => {
    await tx.lockAccount(input.accountId);
    const handOffs: RecipeHandOff[] = [];
    for (const format of await tx.formats(input.accountId)) {
      await tx.removeFormat(format.id);
      const h = removal(deps, format, input.actorId);
      await tx.enqueueHandOff(h);
      handOffs.push(h);
    }
    return { result: handOffs.length, handOffs };
  });
}
