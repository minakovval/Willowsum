import {
  categoryAllowed,
  isProtectedSource,
  RUN_FOREGROUND_MAX,
  RUN_UNDO_MS,
  UNCATEGORIZED,
  undoState,
  type CategorySource,
  type RunStatus,
} from "../domain/index.ts";
import { categoryAudit, type AuditHandOff, type RuleDeps, type RulesTx } from "./rules.ts";
import { writeCategory, type CategorizationTx, type NextCategory } from "./transaction-categories.ts";

/**
 * «Застосувати до N наявних транзакцій, що підходять» (BUD-14@PoC FR 7, AC2, AC4–AC6, AC15, EC1, EC5; wave 2 row 23
 * b2): one operation — a run of the rule over the existing transactions it matches, the first 500 at once, the rest in
 * the background with progress (job `categorization.rule-run-part`), and its «Відмінити» for 7 days, which gives back
 * only what the run changed and nobody changed since.
 *
 * A run keeps the rule as it was when it began (category and tags). Each part is one categorization transaction with
 * the run's row locked, so the route and the worker may both take parts of one run: each takes the next pending
 * records. Per record: the rule's tags first (module transactions, its own transaction), then the category «за правилом»
 * — unless it was set by hand («Пропущено: ручні зміни», FR 9) — with the user's audit entry per transaction. The run's
 * own entry (`categorization.rule-run`) is written when it ends and when it is undone.
 *
 * The tags' intent (#504): the tags of module transactions commit before the part that adds them, so a part that rolls
 * back (a crash, a version conflict, the money lock's wait) would leave them there with nothing in the run to undo. A
 * record gets its rule's tags only once its intent — the tags it had — was committed by an earlier part (each part
 * writes the intents of the records it takes next); the part that takes it again after a rollback finds the run's tags
 * by that intent and records them as the run's, also when the record is no longer the rule's to change (`unavailable`,
 * the rule deleted, a category set by hand meanwhile). «Відмінити» gives back tags that are already back as restored.
 */

/** How many records one part takes (the route takes parts until `RUN_FOREGROUND_MAX` are processed). */
export const RUN_PART_SIZE = 100;

export interface RunRow {
  readonly id: string;
  /** Null in a run of «Поставити категорії транзакціям без категорії» (BUD-14 FR 18): each record has its own. */
  readonly ruleId: string | null;
  readonly actorAccountId: string;
  readonly undoActorAccountId: string | null;
  readonly categoryId: string | null;
  readonly tags: readonly string[];
  readonly status: RunStatus;
  readonly truncated: boolean;
  readonly count: number;
  readonly createdAt: number;
  readonly endedAt: number | null;
  /**
   * BUD-21 FR 22 (row 237): the derivation whose accepted suggestions this run applies — a run of several rules, each
   * record with its own (`RunItem.rule`); null or absent — a run of the one rule `ruleId` (BUD-14 FR 7).
   */
  readonly derivationId?: string | null;
  /**
   * BUD-14 FR 18 (row 244): a run over the transactions without a category (all the enabled rules, then the sources of
   * the import), each record with its own rules or source (`RunItem.rule`); a record that has a category by the time
   * it is taken is left as it is.
   */
  readonly uncategorized?: boolean;
}

/** BUD-14 FR 18: the sources of an import that give a category where no rule does (BUD-01 FR 4). */
export const IMPORT_SOURCES = ["merchant", "bank", "dictionary"] as const;
export type ImportSource = (typeof IMPORT_SOURCES)[number];
export const isImportSource = (source: string): source is ImportSource =>
  (IMPORT_SOURCES as readonly string[]).includes(source);

/**
 * BUD-21 FR 22: the rules of one record of an acceptance's run — the first accepted rule by priority that matches the
 * transaction sets its category, the first such rule with tags its tags (BUD-14 FR 8). BUD-14 FR 18: in a run over the
 * uncategorized the category may come from a source of the import instead: `source` is set, `ruleId` null, no tags.
 */
export interface ItemRule {
  readonly ruleId: string | null;
  readonly source?: ImportSource | null;
  readonly categoryId: string;
  readonly tagRuleId: string | null;
  readonly tags: readonly string[];
}

/** The result of an item whose category stays: «вручну» is `manual`, «з файлу» is `file`, any other source `unchanged`. */
const skipResult = (source: CategorySource): ItemResult =>
  source === "manual" ? "manual" : source === "file" ? "file" : "unchanged";

export type ItemResult = "pending" | "changed" | "unchanged" | "manual" | "file" | "unavailable";

export interface RunItem {
  readonly ordinal: number;
  readonly transactionId: string;
  readonly result: ItemResult;
  readonly categoryChanged: boolean;
  readonly before: {
    readonly categoryId: string | null;
    readonly source: CategorySource;
    readonly ruleId: string | null;
  } | null;
  readonly afterVersion: number | null;
  readonly tagsChanged: boolean;
  readonly tagsBefore: readonly string[] | null;
  readonly tagsAfter: readonly string[] | null;
  readonly beforeTagRuleId: string | null;
  /** BUD-21 FR 22: the record's own rules in a run of an acceptance; null or absent — the run's rule. */
  readonly rule?: ItemRule | null;
  /** #504: the record's tags when the intent of its rule tags was committed; null or absent — no intent yet. */
  readonly tagsIntent?: readonly string[] | null;
  /** #504: the record's tags when the intent of its undo was committed; null or absent — no undo intent yet. */
  readonly undoIntent?: readonly string[] | null;
}

/** #504: the intent of one record's rule tags — the names of the tags it has now. */
export interface TagIntent {
  readonly ordinal: number;
  readonly tags: readonly string[];
}

export interface RunCounts {
  readonly processed: number;
  readonly changed: number;
  readonly manual: number;
  /** BUD-14@main-flows п. 8: «Пропущено: з файлу (N)» — the category taken from the user's table stays. */
  readonly file: number;
  readonly unchanged: number;
  readonly unavailable: number;
  readonly undoPending: number;
  readonly restored: number;
  readonly notRestored: number;
  /** #504: the records with the intent of their rule tags written (a part's progress, with `processed`). */
  readonly intents: number;
  /** #504: the records waiting for their undo with its intent written (an undo part's progress, with the results). */
  readonly undoIntents: number;
}

/** The runs part of the categorization schema, in one transaction of the module (adapters/db/runs.ts). */
export interface RunsTx {
  /**
   * A new run with its records in order; false — another run of the space is running (one at a time). `rules` (BUD-21
   * FR 22): each record's own rules, by the index of `transactionIds`.
   */
  insertRun(
    householdId: string,
    run: RunRow,
    transactionIds: readonly string[],
    rules?: readonly ItemRule[],
  ): Promise<boolean>;
  run(householdId: string, id: string): Promise<RunRow | null>;
  /** The run's row, locked until the transaction ends. */
  lockRun(householdId: string, id: string): Promise<RunRow | null>;
  /** The space's runs of rules (not the runs over the uncategorized), newest first. */
  runs(householdId: string, limit: number): Promise<RunRow[]>;
  counts(householdId: string, id: string): Promise<RunCounts>;
  pending(householdId: string, id: string, limit: number): Promise<RunItem[]>;
  undoPending(householdId: string, id: string, limit: number): Promise<RunItem[]>;
  saveItem(householdId: string, id: string, item: RunItem): Promise<void>;
  /** #504: the intents of pending records that have none yet (a record's first intent stays). */
  saveIntents(householdId: string, id: string, intents: readonly TagIntent[]): Promise<void>;
  /** #504: the undo intents of records waiting for their undo that have none yet (a record's first one stays). */
  saveUndoIntents(householdId: string, id: string, intents: readonly TagIntent[]): Promise<void>;
  /** Every pending record of the run becomes «unavailable» (the rule or its category is gone meanwhile). */
  dropPending(householdId: string, id: string): Promise<void>;
  saveUndo(householdId: string, id: string, ordinal: number, restored: boolean): Promise<void>;
  /**
   * «Відмінити» begins: the run is `undoing` and every record it changed waits for its undo; false — another run of the
   * space is running.
   */
  startUndo(householdId: string, id: string, actorAccountId: string): Promise<boolean>;
  finish(householdId: string, id: string, status: "completed" | "undone", at: number): Promise<void>;
  /** The next part's job (key: the run, its state and how far it got). */
  enqueuePart(householdId: string, id: string, status: RunStatus, step: number | string): Promise<void>;
}

export type RunDeps = Pick<RuleDeps, "inputs" | "tags" | "categories">;

export interface RunReport {
  readonly run: RunRow;
  readonly counts: RunCounts;
  readonly undo: { readonly available: boolean; readonly until: number | null };
}

export function reportOf(run: RunRow, counts: RunCounts, now: number): RunReport {
  return {
    run,
    counts,
    undo: {
      available: undoState(run, now) === "available",
      until: run.endedAt === null || run.status !== "completed" ? null : run.endedAt + RUN_UNDO_MS,
    },
  };
}

export type StartResult =
  | { readonly kind: "ok"; readonly run: RunRow }
  | { readonly kind: "not-found" }
  | { readonly kind: "running" };

/**
 * BUD-14 FR 18 (row 244): starts the run of all the enabled rules over the transactions without a category; `plan` is
 * `uncategorizedPlan`'s (each record with the rules that set its category and tags).
 */
export async function startUncategorizedRun(
  rulesTx: RulesTx,
  runsTx: RunsTx,
  input: {
    readonly householdId: string;
    readonly actorAccountId: string;
    readonly id: string;
    readonly transactionIds: readonly string[];
    readonly rules: readonly ItemRule[];
    readonly truncated: boolean;
    readonly now: number;
  },
): Promise<Exclude<StartResult, { readonly kind: "not-found" }>> {
  // The same lock as every change of the rules: the plan was made from rules that may have changed since — a record
  // whose rule is deleted by now changes nothing (the part checks), one whose category is gone too.
  await rulesTx.lockRules(input.householdId);
  const run: RunRow = {
    id: input.id,
    ruleId: null,
    actorAccountId: input.actorAccountId,
    undoActorAccountId: null,
    categoryId: null,
    tags: [],
    status: "running",
    truncated: input.truncated,
    count: input.transactionIds.length,
    createdAt: input.now,
    endedAt: null,
    uncategorized: true,
  };
  if (!(await runsTx.insertRun(input.householdId, run, input.transactionIds, input.rules)))
    return { kind: "running" };
  await runsTx.enqueuePart(input.householdId, run.id, "running", 0);
  return { kind: "ok", run };
}

/** Starts a run of the rule over `transactionIds` (the matches, newest first); `checks` ran before (attention). */
export async function startRun(
  rulesTx: RulesTx,
  runsTx: RunsTx,
  input: {
    readonly householdId: string;
    readonly actorAccountId: string;
    readonly id: string;
    readonly ruleId: string;
    readonly transactionIds: readonly string[];
    readonly truncated: boolean;
    readonly now: number;
  },
): Promise<StartResult> {
  await rulesTx.lockRules(input.householdId);
  const rule = (await rulesTx.rules(input.householdId)).find((r) => r.id === input.ruleId);
  if (!rule) return { kind: "not-found" };
  const run: RunRow = {
    id: input.id,
    ruleId: rule.id,
    actorAccountId: input.actorAccountId,
    undoActorAccountId: null,
    categoryId: rule.categoryId,
    tags: rule.tags,
    status: "running",
    truncated: input.truncated,
    count: input.transactionIds.length,
    createdAt: input.now,
    endedAt: null,
  };
  if (!(await runsTx.insertRun(input.householdId, run, input.transactionIds))) return { kind: "running" };
  // The worker's part is there from the start: if the request stops, the run still ends (ARC-04).
  await runsTx.enqueuePart(input.householdId, run.id, "running", 0);
  return { kind: "ok", run };
}

function runAudit(run: RunRow, counts: RunCounts, undo: boolean): AuditHandOff {
  return undo
    ? {
        key: `categorization.rule-run.undo:${run.id}`,
        actorAccountId: run.undoActorAccountId ?? run.actorAccountId,
        entity: "categorization.rule-run",
        entityId: run.id,
        action: "update",
        changes: [
          { field: "status", before: "completed", after: "undone", sensitive: false },
          { field: "restored", before: null, after: String(counts.restored), sensitive: false },
          { field: "notRestored", before: null, after: String(counts.notRestored), sensitive: false },
        ],
      }
    : {
        key: `categorization.rule-run:${run.id}`,
        actorAccountId: run.actorAccountId,
        entity: "categorization.rule-run",
        entityId: run.id,
        action: "create",
        changes: [
          ...(run.ruleId !== null
            ? [{ field: "ruleId", before: null, after: run.ruleId, sensitive: false }]
            : []),
          ...(run.categoryId !== null
            ? [{ field: "categoryId", before: null, after: run.categoryId, sensitive: false }]
            : []),
          ...(run.uncategorized
            ? [{ field: "scope", before: null, after: "uncategorized", sensitive: false }]
            : []),
          { field: "count", before: null, after: String(run.count), sensitive: false },
          { field: "changed", before: null, after: String(counts.changed), sensitive: false },
          { field: "skippedManual", before: null, after: String(counts.manual), sensitive: false },
          { field: "skippedFile", before: null, after: String(counts.file), sensitive: false },
          // BUD-21 FR 22, FR 26: the run of an acceptance names its derivation (its rules are the accepted ones).
          ...(run.derivationId
            ? [{ field: "derivationId", before: null, after: run.derivationId, sensitive: false }]
            : []),
        ],
      };
}

/** The rules a record takes: its own in a run of an acceptance (BUD-21 FR 22), else the run's. */
const rulesOf = (run: RunRow, item: RunItem): ItemRule =>
  item.rule ?? { ruleId: run.ruleId!, categoryId: run.categoryId!, tagRuleId: run.ruleId, tags: run.tags };

/** Whether a record takes the rule's tags (and so needs their intent first, #504). */
const needsTags = (deps: RunDeps, rule: ItemRule): boolean =>
  rule.tagRuleId !== null && rule.tags.length > 0 && deps.tags !== undefined;

type TagsChange = { readonly before: readonly string[]; readonly after: readonly string[] };

/**
 * #504: the tags of `items` the run itself added in a part that rolled back — by ordinal, the tags before and after
 * them. A tag is the run's when the record's rule adds it, the intent did not have it and the record has it now; the
 * record's tags before are those it has now without them. Records without an intent, or whose intent had every tag of
 * their rule, are not read.
 */
async function leftByRun(
  port: NonNullable<RunDeps["tags"]>,
  householdId: string,
  items: readonly { readonly item: RunItem; readonly rule: ItemRule }[],
): Promise<ReadonlyMap<number, TagsChange>> {
  const missing = new Map<number, { readonly transactionId: string; readonly keys: ReadonlySet<string> }>();
  for (const { item, rule } of items) {
    if (!item.tagsIntent || rule.tagRuleId === null) continue;
    const had = new Set(item.tagsIntent.map(port.tagKey));
    const keys = new Set(rule.tags.map(port.tagKey).filter((k) => !had.has(k)));
    if (keys.size > 0) missing.set(item.ordinal, { transactionId: item.transactionId, keys });
  }
  const left = new Map<number, TagsChange>();
  if (missing.size === 0) return left;
  const now = await port.tagsOf(
    householdId,
    [...missing.values()].map((m) => m.transactionId),
  );
  for (const [ordinal, { transactionId, keys }] of missing) {
    const tags = now.get(transactionId);
    if (!tags || !tags.some((n) => keys.has(port.tagKey(n)))) continue;
    left.set(ordinal, { before: tags.filter((n) => !keys.has(port.tagKey(n))), after: [...tags] });
  }
  return left;
}

/**
 * The record as saved with the run's tags `left` behind by a part that rolled back, so «Відмінити» takes them off. The
 * rule that set its tags stays as it is now (this part does not set it; the undo puts back the same).
 */
async function withLeft(
  tx: CategorizationTx,
  householdId: string,
  item: RunItem,
  left: TagsChange | undefined,
): Promise<RunItem> {
  if (left === undefined) return item;
  const current = await tx.lock(householdId, item.transactionId);
  return {
    ...item,
    tagsChanged: true,
    tagsBefore: left.before,
    tagsAfter: left.after,
    beforeTagRuleId: current?.tagRuleId ?? null,
  };
}

/**
 * #504: the intents of the run's next pending records that take tags and have none yet — committed with this part,
 * before any part adds their tags.
 */
async function writeIntents(
  runsTx: RunsTx,
  deps: RunDeps,
  householdId: string,
  run: RunRow,
  several: boolean,
  limit: number,
): Promise<void> {
  if (!deps.tags) return;
  const next = (await runsTx.pending(householdId, run.id, limit)).filter(
    (item) => (item.tagsIntent ?? null) === null && needsTags(deps, rulesOf(run, item)),
  );
  // A run of one rule without tags (or a run whose records have none) writes nothing; nor does one with tags off.
  if (next.length === 0 || (!several && run.tags.length === 0)) return;
  const tags = await deps.tags.tagsOf(
    householdId,
    next.map((i) => i.transactionId),
  );
  await runsTx.saveIntents(
    householdId,
    run.id,
    next.map((i) => ({ ordinal: i.ordinal, tags: tags.get(i.transactionId) ?? [] })),
  );
}

/** Whether a record's undo gives tags back (and so needs its intent first, #504). */
const undoNeedsIntent = (deps: RunDeps, item: RunItem): boolean =>
  deps.tags !== undefined && item.tagsChanged && item.tagsAfter !== null && item.tagsBefore !== null;

/** Whether `a` and `b` are the same tags, by key and order; `a` null — no. */
function sameTags(
  port: NonNullable<RunDeps["tags"]>,
  a: readonly string[] | null,
  b: readonly string[],
): boolean {
  return a !== null && a.length === b.length && a.every((n, i) => port.tagKey(n) === port.tagKey(b[i]!));
}

/**
 * #504: the undo intents of the run's next records waiting for their undo that give tags back and have none yet — the
 * tags they have now, committed with this part before any part gives them back. With it, a record whose tags are
 * already the ones to give back tells an attempt that rolled back (its intent had the run's tags) from a change by hand
 * before «Відмінити» (its intent had them already: «не відновлено»).
 */
async function writeUndoIntents(
  runsTx: RunsTx,
  deps: RunDeps,
  householdId: string,
  runId: string,
  limit: number,
): Promise<void> {
  if (!deps.tags) return;
  const next = (await runsTx.undoPending(householdId, runId, limit)).filter(
    (item) => (item.undoIntent ?? null) === null && undoNeedsIntent(deps, item),
  );
  if (next.length === 0) return;
  const tags = await deps.tags.tagsOf(
    householdId,
    next.map((i) => i.transactionId),
  );
  await runsTx.saveUndoIntents(
    householdId,
    runId,
    next.map((i) => ({ ordinal: i.ordinal, tags: tags.get(i.transactionId) ?? [] })),
  );
}

async function applyItem(
  tx: CategorizationTx,
  rulesTx: RulesTx,
  deps: RunDeps,
  householdId: string,
  run: RunRow,
  item: RunItem,
  rule: ItemRule,
): Promise<RunItem> {
  // BUD-14 FR 18: only a transaction without a category — one that got a category since the plan (by hand, by another
  // rule) is left as it is, with its tags.
  // BUD-21@main-flows FR 12: the same for the run of an acceptance — only transactions without a category.
  if (run.uncategorized || run.derivationId) {
    const seen = await tx.lock(householdId, item.transactionId);
    if (seen !== null && seen.categoryId !== null)
      return withLeft(
        tx,
        householdId,
        { ...item, result: skipResult(seen.source) },
        deps.tags ? (await leftByRun(deps.tags, householdId, [{ item, rule }])).get(item.ordinal) : undefined,
      );
  }
  let tags: Pick<RunItem, "tagsChanged" | "tagsBefore" | "tagsAfter" | "beforeTagRuleId"> = {
    tagsChanged: false,
    tagsBefore: null,
    tagsAfter: null,
    beforeTagRuleId: null,
  };
  if (rule.tagRuleId !== null && deps.tags && needsTags(deps, rule)) {
    const tagged = await deps.tags.addTags(householdId, item.transactionId, rule.tags, run.actorAccountId);
    // #504: nothing to add now — the run's own tags, when an earlier part added them and rolled back.
    const change =
      tagged.kind === "changed"
        ? tagged
        : ((await leftByRun(deps.tags, householdId, [{ item, rule }])).get(item.ordinal) ?? null);
    if (change !== null) {
      const current = await tx.lock(householdId, item.transactionId);
      tags = {
        tagsChanged: true,
        tagsBefore: change.before,
        tagsAfter: change.after,
        beforeTagRuleId: current?.tagRuleId ?? null,
      };
      await tx.setTagRule(householdId, item.transactionId, rule.tagRuleId);
    }
  }
  const next = {
    categoryId: rule.categoryId,
    source: rule.source ?? "rule",
    ruleId: rule.ruleId,
  } satisfies NextCategory;
  // A row inserted by another writer between the lock and the insert: once more, now locked.
  for (let attempt = 0; attempt < 2; attempt++) {
    const current = await tx.lock(householdId, item.transactionId);
    const seen = current ?? { ...UNCATEGORIZED, ruleId: null, version: 0 };
    // BUD-14 FR 18: also a category another writer inserted between the check above and here stays.
    if (isProtectedSource(seen.source) || (run.uncategorized && seen.categoryId !== null))
      return { ...item, ...tags, result: skipResult(seen.source) };
    if (seen.categoryId === next.categoryId && seen.source === next.source && seen.ruleId === next.ruleId)
      return { ...item, ...tags, result: "unchanged" };
    const outcome = await writeCategory(tx, householdId, item.transactionId, next);
    if (outcome.kind === "conflict") continue;
    if (outcome.kind === "unchanged") return { ...item, ...tags, result: "unchanged" };
    await rulesTx.enqueueAudit(
      householdId,
      categoryAudit(run.actorAccountId, item.transactionId, { ...outcome, before: seen }, next),
    );
    return {
      ...item,
      ...tags,
      result: "changed",
      categoryChanged: true,
      before: { categoryId: seen.categoryId, source: seen.source, ruleId: seen.ruleId },
      afterVersion: outcome.row.version,
    };
  }
  throw new Error("categorization.rule-run: version conflict");
}

async function undoItem(
  tx: CategorizationTx,
  rulesTx: RulesTx,
  deps: RunDeps,
  householdId: string,
  run: RunRow,
  item: RunItem,
): Promise<boolean> {
  const actor = run.undoActorAccountId ?? run.actorAccountId;
  let restored = true;
  if (item.categoryChanged && item.before !== null) {
    const current = await tx.lock(householdId, item.transactionId);
    if (current === null || current.version !== item.afterVersion) restored = false;
    // BUD-01 FR 9, FR 12: a category deleted or merged away since the run takes no transaction back.
    else if (
      item.before.categoryId !== null &&
      !categoryAllowed(await deps.categories.category(householdId, item.before.categoryId))
    )
      restored = false;
    else {
      const back: NextCategory = {
        categoryId: item.before.categoryId,
        source: item.before.source,
        ruleId: item.before.ruleId,
      };
      const outcome = await writeCategory(tx, householdId, item.transactionId, back, current.version);
      if (outcome.kind === "changed")
        await rulesTx.enqueueAudit(
          householdId,
          categoryAudit(actor, item.transactionId, { ...outcome, before: current }, back),
        );
      else if (outcome.kind === "conflict") restored = false;
    }
  }
  if (item.tagsChanged && item.tagsAfter !== null && item.tagsBefore !== null) {
    const back = deps.tags
      ? await deps.tags.restoreTags(
          householdId,
          item.transactionId,
          item.tagsAfter,
          item.tagsBefore,
          actor,
          sameTags(deps.tags, item.undoIntent ?? null, item.tagsAfter),
        )
      : "changed";
    if (back === "restored") await tx.setTagRule(householdId, item.transactionId, item.beforeTagRuleId);
    else restored = false;
  }
  return restored;
}

/**
 * One part of a run (or of its «Відмінити»): the next `limit` records, under the run's lock. When none is left the
 * run ends (`completed` / `undone`) with its audit entry; otherwise, with `chain`, the next part's job is enqueued.
 * Returns whether the run is done with its current step and how many records this part processed. A record that
 * takes tags and has no intent yet is left for the next part, which this one writes the intent for (#504).
 */
export async function runPart(
  tx: CategorizationTx,
  rulesTx: RulesTx,
  runsTx: RunsTx,
  deps: RunDeps,
  input: {
    readonly householdId: string;
    readonly runId: string;
    readonly limit: number;
    readonly now: number;
    readonly chain: boolean;
  },
): Promise<{ readonly done: boolean; readonly audit: AuditHandOff | null; readonly processed: number }> {
  const { householdId, runId } = input;
  const run = await runsTx.lockRun(householdId, runId);
  if (!run || (run.status !== "running" && run.status !== "undoing"))
    return { done: true, audit: null, processed: 0 };
  let processed = 0;
  if (run.status === "running") {
    // Under the rules lock: a rule deleted meanwhile changes no more transactions (FR 15), nor does a category deleted
    // or merged away since the run began (BUD-01 FR 9, FR 12).
    await rulesTx.lockRules(householdId);
    const items = await runsTx.pending(householdId, runId, input.limit);
    const ruleIds = new Set((await rulesTx.rules(householdId)).map((r) => r.id));
    const categories = new Map<string, boolean>();
    const allowed = async (categoryId: string) => {
      if (!categories.has(categoryId))
        categories.set(categoryId, categoryAllowed(await deps.categories.category(householdId, categoryId)));
      return categories.get(categoryId)!;
    };
    const several = (run.derivationId ?? null) !== null || run.uncategorized === true;
    if (!several && (!ruleIds.has(run.ruleId!) || !(await allowed(run.categoryId!)))) {
      // #504: the records with an intent (only the next ones have it) keep the tags a part that rolled back left.
      const left = deps.tags
        ? await leftByRun(
            deps.tags,
            householdId,
            items.map((item) => ({ item, rule: rulesOf(run, item) })),
          )
        : new Map<number, TagsChange>();
      for (const item of items)
        if (left.has(item.ordinal))
          await runsTx.saveItem(
            householdId,
            runId,
            await withLeft(tx, householdId, { ...item, result: "unavailable" }, left.get(item.ordinal)),
          );
      await runsTx.dropPending(householdId, runId);
    } else if (items.length > 0) {
      const inputs = await deps.inputs.inputs(
        householdId,
        items.map((i) => i.transactionId),
      );
      const skipped: { readonly item: RunItem; readonly rule: ItemRule }[] = [];
      for (const item of items) {
        const seen = inputs.get(item.transactionId);
        const own = rulesOf(run, item);
        // BUD-21 FR 22: in a run of several rules, a record whose rule was deleted or whose category is gone since the
        // acceptance changes nothing; a tag rule deleted meanwhile adds no tags.
        const rule: ItemRule =
          several && own.tagRuleId !== null && !ruleIds.has(own.tagRuleId)
            ? { ...own, tagRuleId: null }
            : own;
        // BUD-14 FR 18: a category of a source of the import has no rule to be deleted, only the category to be gone.
        const usable =
          !several ||
          ((rule.ruleId === null ? (rule.source ?? null) !== null : ruleIds.has(rule.ruleId)) &&
            (await allowed(rule.categoryId)));
        if (!(seen && seen.eligible && usable)) {
          skipped.push({ item, rule: own });
          continue;
        }
        // #504: its tags only after their intent has committed — the next part takes it.
        if (needsTags(deps, rule) && (item.tagsIntent ?? null) === null) continue;
        await runsTx.saveItem(
          householdId,
          runId,
          await applyItem(tx, rulesTx, deps, householdId, run, item, rule),
        );
        processed += 1;
      }
      // Records no longer the rule's to change: as `unavailable`, with the tags a part that rolled back left (#504).
      const left = deps.tags && skipped.length > 0 ? await leftByRun(deps.tags, householdId, skipped) : null;
      for (const { item } of skipped) {
        await runsTx.saveItem(
          householdId,
          runId,
          await withLeft(tx, householdId, { ...item, result: "unavailable" }, left?.get(item.ordinal)),
        );
        processed += 1;
      }
      await writeIntents(runsTx, deps, householdId, run, several, input.limit);
    }
  } else {
    for (const item of await runsTx.undoPending(householdId, runId, input.limit)) {
      // #504: its tags only after the intent of its undo has committed — the next part takes it.
      if (undoNeedsIntent(deps, item) && (item.undoIntent ?? null) === null) continue;
      await runsTx.saveUndo(
        householdId,
        runId,
        item.ordinal,
        await undoItem(tx, rulesTx, deps, householdId, run, item),
      );
      processed += 1;
    }
    await writeUndoIntents(runsTx, deps, householdId, runId, input.limit);
  }
  const counts = await runsTx.counts(householdId, runId);
  const left = run.status === "running" ? run.count - counts.processed : counts.undoPending;
  if (left > 0) {
    // The key of the next part moves on with each part: a part that only wrote intents (#504) has its own.
    if (input.chain)
      await runsTx.enqueuePart(
        householdId,
        runId,
        run.status,
        run.status === "running"
          ? `${counts.processed}:${counts.intents}`
          : `${counts.restored + counts.notRestored}:${counts.undoIntents}`,
      );
    return { done: false, audit: null, processed };
  }
  const undo = run.status === "undoing";
  await runsTx.finish(householdId, runId, undo ? "undone" : "completed", input.now);
  const audit = runAudit(run, counts, undo);
  await rulesTx.enqueueAudit(householdId, audit);
  return { done: true, audit, processed };
}

export type UndoResult =
  | { readonly kind: "ok" }
  | { readonly kind: "not-found" }
  | { readonly kind: "expired" | "undone" | "running" };

/** «Відмінити» (FR 7, AC6): up to 7 days after the run ended, once; then the parts give the values back. */
export async function startUndo(
  runsTx: RunsTx,
  input: {
    readonly householdId: string;
    readonly actorAccountId: string;
    readonly runId: string;
    /** The kind of the run the route is of: a run of the other kind is «not found» (a run over the uncategorized has its own resource). */
    readonly uncategorized: boolean;
    readonly now: number;
  },
): Promise<UndoResult> {
  const run = await runsTx.lockRun(input.householdId, input.runId);
  if (!run || (run.uncategorized === true) !== input.uncategorized) return { kind: "not-found" };
  const state = undoState(run, input.now);
  if (state !== "available") return { kind: state };
  if (!(await runsTx.startUndo(input.householdId, input.runId, input.actorAccountId)))
    return { kind: "running" };
  await runsTx.enqueuePart(input.householdId, input.runId, "undoing", 0);
  return { kind: "ok" };
}

export { RUN_FOREGROUND_MAX };
