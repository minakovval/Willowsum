import { createHash } from "node:crypto";
import type { AuditLog } from "../../audit/index.ts";
import {
  canonicalJson,
  checkLibraryFileShape,
  LIBRARY_FIELD_LABELS,
  RECIPE_SCHEMA_VERSION,
  type LibraryFile,
  type LibraryStatus,
} from "../domain/index.ts";
import { validateRecipe } from "./validate.ts";

/**
 * The library of the product team's bank templates (IMP-10@PoC FR 1–6, FR 10; wave 2 row 54). The templates are files in
 * the repository; this loads them, at deploy, into the platform's table. It is the only writer of that table, and no
 * route reaches it: users' templates never get in and a library template is never changed by a user (FR 1).
 *
 * The rules, in one transaction (all the files or none, so a deploy never runs on half a library):
 * - every file is checked first, all problems together, each with the file, the code and the path of the field (FR 6);
 * - a key is in one file only (`KEY_TAKEN`);
 * - a key not loaded yet starts at version 1; the next version is the loaded one plus one (`VERSION_GAP`);
 * - a version already loaded is never changed: the same content is skipped (FR 3, AC7), other content under the same
 *   version is refused (`VERSION_CONTENT_CHANGED`), and an older version than the loaded one too (`VERSION_DOWNGRADE`);
 * - a published version makes the previous published one «замінено» (FR 5, AC4); a draft changes nothing else;
 * - every created version and every replacement is an entry of the platform audit log (FR 10): key, version and state,
 *   never the file's content. Entries are written before the commit, so a failed audit rolls the load back.
 */
export const LIBRARY_ENTITY = "import-recipes.library-template" as const;

export interface LibrarySource {
  /** The file's name for the messages (a path inside the library folder). */
  readonly file: string;
  readonly text: string;
}

export interface LibraryProblem {
  readonly file: string;
  readonly code: string;
  readonly path: string;
}

export class LibraryLoadError extends Error {
  readonly problems: readonly LibraryProblem[];
  constructor(problems: readonly LibraryProblem[]) {
    super(problems.map(describeProblem).join("\n"));
    this.name = "LibraryLoadError";
    this.problems = problems;
  }
}

/** «file: CODE at path (Label)» — the file, the code and the field; never a value. */
export function describeProblem(p: LibraryProblem): string {
  const root = p.path.split(/[.[]/)[0] ?? "";
  const label = LIBRARY_FIELD_LABELS[root];
  return `${p.file}: ${p.code}${p.path ? ` at ${p.path}` : ""}${label ? ` («${label}»)` : ""}`;
}

export interface CheckedLibraryFile {
  readonly source: LibrarySource;
  readonly file: LibraryFile;
  readonly schemaVersion: number;
  /** SHA-256 of the canonical content. */
  readonly contentHash: string;
}

/** One file checked whole: JSON, its shape, its recipe (the module's own check) — problems with paths. */
export function checkLibrarySource(
  source: LibrarySource,
):
  | { readonly ok: true; readonly checked: CheckedLibraryFile }
  | { readonly ok: false; readonly problems: LibraryProblem[] } {
  let input: unknown;
  try {
    input = JSON.parse(source.text);
  } catch {
    return { ok: false, problems: [{ file: source.file, code: "NOT_JSON", path: "" }] };
  }
  const shape = checkLibraryFileShape(input);
  const problems: LibraryProblem[] = shape.ok
    ? []
    : shape.errors.map((e) => ({ file: source.file, code: e.code, path: e.path }));
  const recipeInput = (input as { recipe?: unknown } | null)?.recipe;
  if (recipeInput !== undefined && recipeInput !== null && typeof recipeInput === "object") {
    const recipe = validateRecipe(recipeInput);
    if (!recipe.ok)
      for (const e of recipe.errors)
        problems.push({ file: source.file, code: e.code, path: e.path ? `recipe.${e.path}` : "recipe" });
    else if (shape.ok && recipe.recipe.schemaVersion !== RECIPE_SCHEMA_VERSION)
      problems.push({ file: source.file, code: "STALE_SCHEMA", path: "recipe.schemaVersion" });
  }
  if (problems.length > 0 || !shape.ok) return { ok: false, problems };
  return {
    ok: true,
    checked: {
      source,
      file: shape.file,
      schemaVersion: RECIPE_SCHEMA_VERSION,
      contentHash: createHash("sha256").update(canonicalJson(shape.file), "utf8").digest("hex"),
    },
  };
}

export type LibraryRowState = LibraryStatus | "replaced";

export interface LibraryLatest {
  readonly id: string;
  readonly version: number;
  readonly state: LibraryRowState;
  readonly contentHash: string;
}

export interface NewLibraryVersion {
  readonly file: LibraryFile;
  readonly schemaVersion: number;
  readonly contentHash: string;
}

/** The library's own table, in one transaction under the library lock. */
export interface LibraryTx {
  /** Serialises loads: two deploys never interleave. */
  lock(): Promise<void>;
  latest(key: string): Promise<LibraryLatest | null>;
  insert(version: NewLibraryVersion): Promise<string>;
  /** The key's published version becomes «замінено»; its id and version, or null when there is none. */
  replacePublished(key: string): Promise<{ readonly id: string; readonly version: number } | null>;
}

export interface LibraryStore {
  transaction<T>(work: (tx: LibraryTx) => Promise<T>): Promise<T>;
}

export interface LibraryLoadResult {
  readonly created: readonly {
    readonly key: string;
    readonly version: number;
    readonly state: LibraryStatus;
    readonly withdrawn: boolean;
  }[];
  readonly replaced: readonly { readonly key: string; readonly version: number }[];
  readonly unchanged: number;
}

export async function loadLibrary(
  deps: { readonly store: LibraryStore; readonly audit: Pick<AuditLog, "recordPlatform"> },
  sources: readonly LibrarySource[],
): Promise<LibraryLoadResult> {
  const problems: LibraryProblem[] = [];
  const checked: CheckedLibraryFile[] = [];
  for (const source of sources) {
    const result = checkLibrarySource(source);
    if (result.ok) checked.push(result.checked);
    else problems.push(...result.problems);
  }
  const seen = new Map<string, string>();
  for (const c of checked) {
    if (seen.has(c.file.key)) problems.push({ file: c.source.file, code: "KEY_TAKEN", path: "key" });
    else seen.set(c.file.key, c.source.file);
  }
  if (problems.length > 0) throw new LibraryLoadError(problems);

  const ordered = [...checked].sort((a, b) => (a.file.key < b.file.key ? -1 : 1));
  return deps.store.transaction(async (tx) => {
    await tx.lock();
    const plan: { c: CheckedLibraryFile; latest: LibraryLatest | null }[] = [];
    let unchanged = 0;
    for (const c of ordered) {
      const latest = await tx.latest(c.file.key);
      const v = c.file.version;
      if (!latest) {
        if (v !== 1) problems.push({ file: c.source.file, code: "VERSION_GAP", path: "version" });
        else plan.push({ c, latest });
      } else if (v === latest.version) {
        if (latest.contentHash === c.contentHash) unchanged++;
        else problems.push({ file: c.source.file, code: "VERSION_CONTENT_CHANGED", path: "version" });
      } else if (v < latest.version) {
        problems.push({ file: c.source.file, code: "VERSION_DOWNGRADE", path: "version" });
      } else if (v !== latest.version + 1) {
        problems.push({ file: c.source.file, code: "VERSION_GAP", path: "version" });
      } else plan.push({ c, latest });
    }
    if (problems.length > 0) throw new LibraryLoadError(problems);

    const created: LibraryLoadResult["created"][number][] = [];
    const replaced: { key: string; version: number }[] = [];
    for (const { c } of plan) {
      const { file } = c;
      const previous = file.status === "published" ? await tx.replacePublished(file.key) : null;
      const id = await tx.insert({ file, schemaVersion: c.schemaVersion, contentHash: c.contentHash });
      created.push({ key: file.key, version: file.version, state: file.status, withdrawn: file.withdrawn });
      await deps.audit.recordPlatform({
        actor: { kind: "system" },
        channel: "system",
        entity: { type: LIBRARY_ENTITY, id },
        action: "create",
        changes: [
          { field: "key", before: null, after: file.key, sensitive: false },
          { field: "version", before: null, after: String(file.version), sensitive: false },
          { field: "state", before: null, after: file.status, sensitive: false },
          { field: "withdrawn", before: null, after: String(file.withdrawn), sensitive: false },
        ],
      });
      if (previous) {
        replaced.push({ key: file.key, version: previous.version });
        await deps.audit.recordPlatform({
          actor: { kind: "system" },
          channel: "system",
          entity: { type: LIBRARY_ENTITY, id: previous.id },
          action: "update",
          changes: [
            { field: "key", before: file.key, after: file.key, sensitive: false },
            {
              field: "version",
              before: String(previous.version),
              after: String(previous.version),
              sensitive: false,
            },
            { field: "state", before: "published", after: "replaced", sensitive: false },
          ],
        });
      }
    }
    return { created, replaced, unchanged };
  });
}
