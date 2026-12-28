// Public interface of the import-recipes module (ARC-01 FR 2). Other modules import only this file.
import type { ModuleDatabase } from "../../platform/db/module-db.ts";
import { defineModule } from "../../platform/modules/define.ts";
import type { WorkerQueue } from "../../platform/queue/index.ts";
import type { AuditLog } from "../audit/index.ts";
import { fingerprintOf, signatureSimilarity, type FormatSignature } from "../file-parsers/index.ts";
import {
  eraseHouseholdRecipes,
  formatsTx,
  handOffNow,
  importRecipesRoutes,
  libraryForFormat,
  libraryStore,
  libraryUsed,
  recipesAudit,
  recipesWorkerQueue,
  requeueDeadHandOffs,
  spaceTx,
} from "./adapters/index.ts";
import {
  findFormat,
  forgetFormats,
  loadLibrary,
  rememberFormat,
  type FormatsDeps,
  type FoundFormat,
  type LibraryLoadResult,
  type LibrarySource,
  type Remembered,
  SIMILAR_FORMAT_FROM,
  templatesForOrdering,
  type OrderingTemplate,
} from "./application/index.ts";
import { isStaleSchema, type Confirmed, type FileTable, type Recipe } from "./domain/index.ts";

export const importRecipesModule = defineModule({
  name: "import-recipes",
  publishes: [],
  consumes: [],
  routes: importRecipesRoutes,
});

export {
  ACCOUNT_VALUE_FIELD,
  readOptionsOf,
  recipeFromAnalysis,
  rulesOf,
  RECIPES_PER_SPACE,
  TEMPLATE_VERSIONS_KEPT,
  validateRecipe,
} from "./application/index.ts";
export { createImportRecipesServices, HAND_OFF_JOB, type ImportRecipesServices } from "./adapters/index.ts";
export {
  COLUMN_ROLES,
  RECIPE_DELIMITERS,
  RECIPE_ENCODINGS,
  RECIPE_LIMITS,
  RECIPE_SCHEMA_VERSION,
  recipeSchema,
} from "./domain/index.ts";
export type { Recipe, RecipeCheck, RecipeError, RecipeErrorCode } from "./domain/index.ts";

/** The worker's import-recipes queue (ARC-04 FR 2, FR 3; src/wiring.ts): the audit hand-off jobs. */
export function createImportRecipesWorkerQueue(
  db: ModuleDatabase,
  audit: Pick<AuditLog, "record">,
): WorkerQueue {
  return recipesWorkerQueue(db, recipesAudit(audit));
}

/** The scheduler's daily recovery of the hand-off (ARC-04 FR 4, #249): dead hand-off jobs go back to the queue. */
export function createImportRecipesHandOffRecovery(
  db: ModuleDatabase,
  households: () => Promise<readonly string[]>,
): { run(): Promise<number> } {
  return {
    async run() {
      let requeued = 0;
      for (const householdId of await households()) requeued += await requeueDeadHandOffs(db, householdId);
      return requeued;
    },
  };
}

/** Erasure of a space's recipes (NFR-12@PoC FR 3): the owner's erasure script only (module data-erasure). */
export interface ImportRecipesErasure {
  eraseHousehold(householdId: string): Promise<{ readonly recipes: number; readonly jobs: number }>;
}

/** `db` is the import-recipes module's own database (`ModuleDatabases.for("import-recipes")`). */
export function createImportRecipesErasure(db: ModuleDatabase): ImportRecipesErasure {
  return { eraseHousehold: (householdId) => eraseHouseholdRecipes(db, householdId) };
}

/**
 * A space's recipe to parse a statement with (IMP-06@PoC FR 1; wave 2 row 41 part 3). The account binding's value
 * stays sealed: the caller gets an opener of `ACCOUNT_VALUE_FIELD` from household's `SpaceKeys.fieldOpener` for the
 * same space and hands both to the parse worker, the only place it is opened (#618, its second item).
 */
export interface RecipeForParse {
  readonly id: string;
  /** The recipe's version at the read (grows with every save; IMP-01 FR 9). */
  readonly version: number;
  /** The recipe without `account.value`. */
  readonly recipe: Recipe;
  /** `account.value` sealed with the space's key for `ACCOUNT_VALUE_FIELD`, or null without one. */
  readonly accountValueSealed: string | null;
  /** The format fingerprint the recipe was made for (`fp1:…`), or null (IMP-06 FR 6: «збіг» / «змінився» / «невідомо»). */
  readonly fingerprint: string | null;
  /** IMP-07 FR 5: saved with an older schema version — not applied until saved again from the editor. */
  readonly stale: boolean;
}

export interface ImportRecipesReader {
  /** The space's recipe; another space's recipe, or none, is null (read in the space's transaction and row policy). */
  forParse(householdId: string, recipeId: string): Promise<RecipeForParse | null>;
  /**
   * The template to apply automatically to a file of this format (`fp1:` + SHA-256; IMP-06 FR 7, IMP-07 FR 6):
   * of scope «рахунок» for the file's account (`accountId`) first, then of scope «простір», the most recently updated;
   * never another account's or a stale one (FR 5); a template without a fingerprint never (FR 4). Null — none; read
   * like `forParse`.
   */
  forFormat(
    householdId: string,
    fingerprint: string,
    accountId?: string | null,
  ): Promise<RecipeForParse | null>;
  /**
   * The recipe a parse used, for reading its original again (IMP-10@PoC FR 5): the space's template, else the library's
   * version with this id (published, replaced or withdrawn — never a draft). Not for an id a user gave: `forParse`
   * never returns a library template.
   */
  forUsed(householdId: string, recipeId: string): Promise<RecipeForParse | null>;
  /**
   * IMP-07 FR 7, AC2: the template of a similar but different format — the file's account's or the space's whose
   * signature's header similarity to `signature` is the highest and at least `SIMILAR_FORMAT_FROM` (0.5); the most
   * recently updated on a tie. It is only reported, never applied automatically. Null — none; never another account's
   * or a stale template.
   */
  similarFormat(
    householdId: string,
    signature: FormatSignature,
    accountId?: string | null,
  ): Promise<{ readonly recipeId: string; readonly similarity: number } | null>;
  /**
   * IMP-07 FR 12: the template was used by this parse — its counter and last use. The same parse again (a retried job)
   * counts once; another space's or an unknown template is left alone.
   */
  recordUse(householdId: string, recipeId: string, parseId: string, at: Date): Promise<void>;
  /**
   * IMP-15@main-flows FR 4 (owner decision 2026-12-18, «5. в»): the last 4 characters of the IBAN pinned to the saved import
   * setting of this account of the space (a template of scope «рахунок» bound by `iban`); null — none. Never the whole value.
   */
  pinnedIbanTail(householdId: string, accountId: string): Promise<string | null>;
  /**
   * IMP-07@engine FR 1, FR 2: the templates that order the variants of a file's open fields, best first — the space's
   * (`templatesForOrdering`), then the library's published one for this exact format. `accountId` — the account the
   * file itself names; null — none. They are never applied.
   */
  orderingTemplates(
    householdId: string,
    signature: FormatSignature,
    accountId: string | null,
  ): Promise<readonly OrderingTemplate[]>;
}

/** Above the space's limit of templates, so that none is left out. */
const ORDERING_LISTED = 500;

const FINGERPRINT = /^fp1:[0-9a-f]{64}$/;

const forParseOf = (found: {
  readonly id: string;
  readonly version: number;
  readonly recipe: Recipe;
  readonly accountValueSealed: string | null;
  readonly fingerprint: string | null;
  readonly schemaVersion: number;
}): RecipeForParse => ({
  id: found.id,
  version: found.version,
  recipe: found.recipe,
  accountValueSealed: found.accountValueSealed,
  fingerprint: found.fingerprint,
  stale: isStaleSchema(found.schemaVersion),
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const libraryOf = (found: {
  readonly id: string;
  readonly version: number;
  readonly recipe: Recipe;
  readonly fingerprint: string;
}): RecipeForParse => ({
  id: found.id,
  version: found.version,
  recipe: found.recipe,
  accountValueSealed: null,
  fingerprint: found.fingerprint,
  stale: false,
});

/** The day (Kyiv) the library's date ranges are judged by (IMP-10@PoC FR 7). */
const kyivToday = (now: Date): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Kyiv" }).format(now);

/**
 * `db` is the import-recipes module's own database. `now` — the clock for the library's date ranges (IMP-10 FR 7); none —
 * the system's.
 */
export function createImportRecipesReader(
  db: ModuleDatabase,
  clock?: { now(): number },
): ImportRecipesReader {
  const today = () => kyivToday(new Date(clock ? clock.now() : Date.now()));
  return {
    async forUsed(householdId, recipeId) {
      if (!UUID.test(recipeId) || !UUID.test(householdId)) return null;
      const own = await spaceTx(db, householdId)((tx) => tx.find(recipeId));
      if (own && own.householdId === householdId) return forParseOf(own);
      const library = await libraryUsed(db, recipeId);
      return library ? libraryOf(library) : null;
    },
    async forParse(householdId, recipeId) {
      if (!UUID.test(recipeId) || !UUID.test(householdId)) return null;
      const found = await spaceTx(db, householdId)((tx) => tx.find(recipeId));
      if (!found || found.householdId !== householdId) return null;
      return forParseOf(found);
    },
    async forFormat(householdId, fingerprint, accountId = null) {
      if (!FINGERPRINT.test(fingerprint) || !UUID.test(householdId)) return null;
      if (accountId !== null && !UUID.test(accountId)) return null;
      const found = await spaceTx(db, householdId)((tx) => tx.forFormat(fingerprint, accountId));
      if (found && found.householdId === householdId) return forParseOf(found);
      // IMP-10 FR 7: a user's template always comes first; only without one, the library's published template.
      const library = await libraryForFormat(db, fingerprint, today());
      return library ? libraryOf(library) : null;
    },
    async orderingTemplates(householdId, signature, accountId) {
      if (!UUID.test(householdId) || (accountId !== null && !UUID.test(accountId))) return [];
      const found = await spaceTx(db, householdId)((tx) => tx.list(ORDERING_LISTED));
      const own = found.filter((t) => t.householdId === householdId);
      const ordered = templatesForOrdering(own, signature, accountId);
      const library = await libraryForFormat(db, fingerprintOf(signature), today());
      if (!library) return ordered;
      const { recipe } = library;
      return [...ordered, { from: { kind: "library" }, recipe, header: null, sameFormat: true }];
    },
    async similarFormat(householdId, signature, accountId = null) {
      if (!UUID.test(householdId) || (accountId !== null && !UUID.test(accountId))) return null;
      const found = await spaceTx(db, householdId)((tx) => tx.withSignature(accountId));
      let best: { recipeId: string; similarity: number } | null = null;
      for (const t of found) {
        if (t.householdId !== householdId || !t.signature) continue;
        const similarity = signatureSimilarity(t.signature, signature);
        if (similarity >= SIMILAR_FORMAT_FROM && (!best || similarity > best.similarity))
          best = { recipeId: t.id, similarity };
      }
      return best;
    },
    async pinnedIbanTail(householdId, accountId) {
      if (!UUID.test(householdId) || !UUID.test(accountId)) return null;
      return spaceTx(db, householdId)((tx) => tx.pinnedIbanTail(accountId));
    },
    async recordUse(householdId, recipeId, parseId, at) {
      if (!UUID.test(recipeId) || !UUID.test(householdId) || !UUID.test(parseId)) return;
      await spaceTx(db, householdId)((tx) => tx.recordUse(recipeId, parseId, at));
    },
  };
}

/**
 * The library of the product team's bank templates (IMP-10@PoC FR 3, FR 10): `load` is the deploy script's one entry —
 * all the files or none (see application/library.ts). Nothing else writes the library; no route does.
 */
export interface ImportRecipesLibrary {
  load(sources: readonly LibrarySource[]): Promise<LibraryLoadResult>;
}

/** `db` is the import-recipes module's own database; `audit` — the platform log. */
export function createImportRecipesLibrary(
  db: ModuleDatabase,
  audit: Pick<AuditLog, "recordPlatform">,
): ImportRecipesLibrary {
  return { load: (sources) => loadLibrary({ store: libraryStore(db), audit }, sources) };
}
export {
  checkLibrarySource,
  describeProblem,
  LibraryLoadError,
  type CheckedLibraryFile,
  type LibraryLoadResult,
  type LibraryProblem,
  type LibrarySource,
} from "./application/index.ts";
export {
  judgeQuality,
  qualityRunOfCorpus,
  readSample,
  regressSample,
  SAMPLE_PREVIEW_ROWS,
  type ExpectedSample,
  type RegressionProblem,
  type RegressionResult,
  type SampleParser,
  type SampleReport,
} from "./application/index.ts";
export type { OrderingTemplate } from "./application/index.ts";
export { LIBRARY_FIELD_LABELS, LIBRARY_STATUSES } from "./domain/index.ts";

// NFR-01@PoC FR 3: the sealed values of a space, for the data-key rotation (scripts/kms-rotate-data-keys.ts).
export { importRecipesResealPart } from "./adapters/db/reseal.ts";

/**
 * Account memory (ENG-09@engine): what was confirmed about the statements of an account. The caller has checked that the
 * person sees the account; every call reads and writes in the space's own transaction and row policy.
 */
export interface ImportRecipesAccountMemory {
  /** The closest remembered format of the account for this table, with what it may fill; null — none from 0.5. */
  find(householdId: string, accountId: string, table: FileTable): Promise<FoundFormat | null>;
  /** After «apply»: `source` is the batch's file id, the same one again adds nothing. */
  remember(
    householdId: string,
    accountId: string,
    actorId: string,
    source: string,
    confirmed: Confirmed,
  ): Promise<Remembered>;
  /** Whether the account has this format (FR 13: the imports a change may have affected are asked by it). */
  has(householdId: string, accountId: string, formatId: string): Promise<boolean>;
  /** Every format and version of the account; returns how many formats went. */
  forget(householdId: string, accountId: string, actorId: string): Promise<number>;
}

/** `db` is the import-recipes module's own database; `keys` — the space keys (household's `createSpaceKeys`). */
export function createImportRecipesAccountMemory(options: {
  readonly db: ModuleDatabase;
  readonly keys: FormatsDeps["keys"];
  readonly audit: Pick<AuditLog, "record">;
  readonly clock: { now(): number };
  readonly newId: () => string;
}): ImportRecipesAccountMemory {
  const audit = recipesAudit(options.audit);
  const deps: FormatsDeps = {
    run: (householdId, work) => options.db.inHousehold(householdId, (q) => work(formatsTx(q))),
    keys: options.keys,
    newId: options.newId,
    now: () => new Date(options.clock.now()),
  };
  return {
    find: (householdId, accountId, table) => findFormat(deps, householdId, accountId, table),
    async has(householdId, accountId, formatId) {
      const formats = await deps.run(householdId, (tx) => tx.formats(accountId));
      return formats.some((f) => f.id === formatId);
    },
    async remember(householdId, accountId, actorId, source, confirmed) {
      const done = await rememberFormat(deps, { householdId, accountId, actorId, source, confirmed });
      await handOffNow(audit, householdId, done.handOffs);
      return done.result;
    },
    async forget(householdId, accountId, actorId) {
      const done = await forgetFormats(deps, { householdId, accountId, actorId });
      await handOffNow(audit, householdId, done.handOffs);
      return done.result;
    },
  };
}

export { ACCOUNT_FORMAT_FIELDS, AccountFormatError, alignName, isAccountFormatWord } from "./domain/index.ts";
export type {
  AccountFormatField,
  ColumnChange,
  ColumnLook,
  Confirmed,
  EmptyReason,
  FileTable,
  Held,
  Recall,
  Recalled,
  TableColumn,
} from "./domain/index.ts";
export { FORMAT_VERSIONS_KEPT, FORMATS_PER_ACCOUNT } from "./application/index.ts";
export type { FoundFormat, Remembered } from "./application/index.ts";
