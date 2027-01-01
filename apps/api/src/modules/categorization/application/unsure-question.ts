import {
  categoryAllowed,
  conditionKey,
  deriveSuggestions,
  MAIN_FLOWS_UNCERTAIN_FROM_PERCENT,
  refusal,
  rowMerchants,
  type DerivationRow,
  type RuleCondition,
} from "../domain/index.ts";
import {
  cleanedTextsOf,
  descriptionOf,
  type DerivationMerchants,
  type HistorySourceRow,
} from "./derivations.ts";
import {
  createRule,
  type AuditHandOff,
  type RuleDeps,
  type RuleFields,
  type RuleInputRow,
  type RulesTx,
} from "./rules.ts";
import { isMerchantRule } from "./auto-rule.ts";
import type { TransactionFactsPort } from "./transaction-categories.ts";

/**
 * BUD-21@main-flows FR 13, FR 14 (G7 part 4, server): an «unsure» rule the person did not accept does not become a
 * rule. A new transaction of its merchant waits in «До розбору» with the rule's most frequent category as the
 * proposal, and the queue asks under the row «чи ставити цю категорію для мерчанта завжди» with the ground «в N з M
 * минулих покупок» (N — the purchases of the merchant with that category, M — all of them in the learning set). The
 * question is derived on request from the space's learning set (FR 5) with the same engine and the same 40 % bound as
 * the derivation (FR 4); nothing is stored for it, so it is no pending hint (FR 14) and has no counter of its own.
 * «Створити правило» is `answerUnsureQuestion`: the rule «Мерчант дорівнює <назва>» → the category, once — a second
 * answer, or two at the same time, find the rule and make none.
 *
 * AC18: the question asks about the category the person put in the row (`chosen`) when it differs from the most
 * frequent one — N is then the merchant's past purchases with that category among the same M. A chosen category the
 * merchant never had (N = 0), or one the space cannot use, has no question; none chosen — the most frequent one.
 */
export interface UnsureQuestion {
  readonly transactionId: string;
  /** The merchant's shown name. */
  readonly merchant: string;
  /** The most frequent category of the merchant's past purchases — the proposal. */
  readonly categoryId: string;
  /** N of «в N з M»: the past purchases with that category. */
  readonly agreeing: number;
  /** M of «в N з M»: all the merchant's past purchases the rule would have been scored on. */
  readonly matched: number;
}

/** Module transactions' review queue, read only: is the transaction waiting in «До розбору». */
export interface ReviewQueueState {
  isQueued(householdId: string, transactionId: string): Promise<boolean>;
}

/** What the question reads of the space's learning set (FR 5) and keeps for a while: the rows and their cleaned texts. */
interface LearningEntry {
  readonly at: number;
  readonly version: string;
  readonly rows: readonly HistorySourceRow[];
  readonly cleaned: readonly (readonly (string | null)[])[];
}

/** The question's cache stays this long (ms) when nothing in the categories of the space changed. */
export const LEARNING_MEMO_TTL_MS = 30_000;
/** At most this many spaces are kept; the oldest goes first. */
export const LEARNING_MEMO_SPACES = 64;
/** A learning set with more rows than this is never kept (its raw texts would sit in memory); each request reads it. */
export const LEARNING_MEMO_ROWS = 10_000;

/**
 * Per-space memory of the learning set for `GET` of the question (G18 shows the question under every row of
 * «До розбору», so a request must not read the whole set each time). An entry is used while the space's
 * `version` (the count and the last change of its «з файлу» categories, one aggregate query) is the same and it is
 * younger than `LEARNING_MEMO_TTL_MS` (the transactions' own texts and the merchants' names change without a
 * category row). The answer never reads it: «Створити правило» derives the question from the fresh set.
 */
export interface LearningMemo {
  readonly entries: Map<string, LearningEntry>;
}

export const createLearningMemo = (): LearningMemo => ({ entries: new Map() });

export interface UnsureQuestionPorts {
  /** The memory of the learning set for the question; absent — every request reads the set (the answer always does). */
  readonly memo?: {
    readonly cache: LearningMemo;
    /** The space's change token of its learning categories. */
    readonly version: (householdId: string) => Promise<string>;
    readonly now: () => number;
  };
  readonly queue: ReviewQueueState;
  readonly facts: TransactionFactsPort;
  readonly deps: Pick<RuleDeps, "categories" | "accounts" | "inputs">;
  readonly merchants: DerivationMerchants;
  /** The space's learning set (FR 5): date order, every row a transaction «з файлу». */
  readonly learning: (householdId: string) => Promise<readonly HistorySourceRow[]>;
  /** The space's categorization transaction (the HTTP context's `inHousehold`). */
  readonly inTx: <T>(run: (tx: RulesTx) => Promise<T>) => Promise<T>;
  readonly newId: () => string;
}

const fold = (text: string): string => text.trim().toLowerCase();

/** The rule «Мерчант дорівнює <назва>» → the category. */
const fieldsOf = (merchant: string, categoryId: string): RuleFields => ({
  conditions: [{ field: "merchant", operator: "equals", value: merchant } satisfies RuleCondition],
  accountIds: [],
  categoryId,
  enabled: true,
  tags: [],
});

/** The transaction as a row of the learning set's shape (its category is not known to the engine here). */
function targetRow(input: RuleInputRow, row: number): HistorySourceRow {
  return {
    row,
    date: input.date,
    amount: input.amount,
    currency: input.currency,
    counterparty: input.counterparty,
    description: input.bankDescription ?? null,
    shown: null,
    accountId: input.accountId,
    categoryId: null,
    transfer: false,
    tags: [],
    mcc: input.mcc ?? null,
    texts: [input.counterparty ?? "", input.bankDescription ?? ""],
  };
}

/**
 * FR 13: the question of a queued transaction, or null — none (not queued, no merchant, a transfer side or a split or
 * merged transaction, the merchant's candidate is not «невпевнене» or has no category in use, or the space has a rule
 * for the merchant already: it was accepted or made by hand, and no question is left).
 */
export async function unsureQuestion(
  ports: UnsureQuestionPorts,
  householdId: string,
  transactionId: string,
  chosen: string | null = null,
): Promise<UnsureQuestion | null> {
  const found = await candidateOf(ports, householdId, transactionId, chosen, true);
  return found !== null && found.covering === null ? found.question : null;
}

/** The question the transaction would have and the enabled rule of the merchant that already answers it, if any. */
async function candidateOf(
  ports: UnsureQuestionPorts,
  householdId: string,
  transactionId: string,
  chosen: string | null,
  cached = false,
  requireQueued = true,
): Promise<{ readonly question: UnsureQuestion; readonly covering: string | null } | null> {
  const input = (await ports.deps.inputs.inputs(householdId, [transactionId])).get(transactionId);
  if (!input?.eligible) return null;
  const fact = (await ports.facts.facts(householdId, [transactionId])).get(transactionId);
  if (!fact || refusal(fact) !== null) return null;
  if (requireQueued && !(await ports.queue.isQueued(householdId, transactionId))) return null;
  const { rows: learning, cleaned } = await learningOf(ports, householdId, cached);
  if (learning.length === 0) return null;
  // The merchant is read over the learning set and the transaction together (a bank's general phrase is known only
  // once every row is read, FR 9); the transaction is the last row.
  const merchants = rowMerchants([
    ...cleaned,
    ...(await cleanedTextsOf(ports.merchants, householdId, [targetRow(input, learning.length + 1)])),
  ]);
  const merchant = merchants[learning.length] ?? null;
  if (merchant === null || fold(merchant) === "") return null;
  const rows: DerivationRow[] = [];
  learning.forEach((r, i) => {
    const m = merchants[i];
    if (m === null || m === undefined || fold(m) !== fold(merchant) || r.categoryId === null) return;
    rows.push({
      row: r.row,
      date: r.date,
      amount: r.amount,
      currency: r.currency,
      merchant: m,
      description: descriptionOf(r),
      accountId: r.accountId,
      categoryId: r.categoryId,
      tags: r.tags,
      mcc: r.mcc ?? null,
    });
  });
  const unsure = deriveSuggestions(rows, null, MAIN_FLOWS_UNCERTAIN_FROM_PERCENT).find(
    (s) =>
      s.kind === "conflicting" &&
      s.conditions.length === 1 &&
      s.conditions[0]!.field === "merchant" &&
      s.conditions[0]!.operator === "equals" &&
      fold(s.conditions[0]!.value) === fold(merchant),
  );
  if (!unsure) return null;
  const categoryId = chosen ?? unsure.categoryId;
  // AC18: N of the chosen category over the same M rows the unsure rule was scored on (its agreeing rows and exceptions).
  const window = new Set([...unsure.rows, ...unsure.exceptions]);
  const agreeing =
    categoryId === unsure.categoryId
      ? unsure.agreeing
      : rows.filter((r) => window.has(r.row) && r.categoryId === categoryId).length;
  if (agreeing === 0) return null;
  if (!categoryAllowed(await ports.deps.categories.category(householdId, categoryId))) return null;
  const key = conditionKey(fieldsOf(merchant, categoryId));
  const covering = await ports.inTx(
    async (rules) =>
      (await rules.rules(householdId)).find(
        (r) => r.enabled && (conditionKey(r) === key || isMerchantRule(r, merchant)),
      )?.id ?? null,
  );
  return {
    question: {
      transactionId,
      merchant,
      categoryId,
      agreeing,
      matched: unsure.matched,
    },
    covering,
  };
}

async function learningOf(
  ports: UnsureQuestionPorts,
  householdId: string,
  cached: boolean,
): Promise<Pick<LearningEntry, "rows" | "cleaned">> {
  const memo = cached ? ports.memo : undefined;
  const now = memo?.now() ?? 0;
  const version = memo ? await memo.version(householdId) : "";
  const kept = memo?.cache.entries.get(householdId);
  if (memo && kept && kept.version === version && now - kept.at >= 0 && now - kept.at < LEARNING_MEMO_TTL_MS)
    return kept;
  const rows = await ports.learning(householdId);
  const cleaned = await cleanedTextsOf(ports.merchants, householdId, rows);
  if (memo) memo.cache.entries.delete(householdId);
  if (memo && rows.length <= LEARNING_MEMO_ROWS) {
    memo.cache.entries.set(householdId, { at: now, version, rows, cleaned });
    for (const oldest of memo.cache.entries.keys()) {
      if (memo.cache.entries.size <= LEARNING_MEMO_SPACES) break;
      memo.cache.entries.delete(oldest);
    }
  }
  return { rows, cleaned };
}

export type AnswerResult =
  | {
      readonly kind: "ok";
      readonly ruleId: string;
      /** False — the space had the rule already (a second answer, or one at the same time). */
      readonly created: boolean;
      readonly audit: AuditHandOff | null;
    }
  | { readonly kind: "no-question" }
  | { readonly kind: "limit" };

/**
 * FR 13: «Створити правило». The question is derived again — a transaction that no longer has one (its merchant is no longer unsure, or it is hidden,
 * a transfer side, split, merged) is `no-question`; the queue is not checked — the answer follows «Підтвердити»; one whose rule exists already (answered before) gets that rule, `created: false`. The rule is made under the space's rules lock: two answers at once make one
 * rule, the second finds it and reports `created: false`.
 */
export async function answerUnsureQuestion(
  ports: UnsureQuestionPorts,
  input: {
    readonly householdId: string;
    readonly actorAccountId: string;
    readonly transactionId: string;
    /** AC18: the category the question asked about (the person's choice in the row); null — the most frequent one. */
    readonly categoryId?: string | null;
  },
): Promise<AnswerResult> {
  const { householdId } = input;
  // The question is read while the transaction is queued, but the answer follows «Підтвердити» (FR 13, AC18).
  const found = await candidateOf(
    ports,
    householdId,
    input.transactionId,
    input.categoryId ?? null,
    false,
    false,
  );
  if (found === null) return { kind: "no-question" };
  if (found.covering !== null) return { kind: "ok", ruleId: found.covering, created: false, audit: null };
  const { question } = found;
  const fields = fieldsOf(question.merchant, question.categoryId);
  return ports.inTx(async (rules) => {
    await rules.lockRules(householdId);
    const key = conditionKey(fields);
    const existing = (await rules.rules(householdId)).find((r) => r.enabled && conditionKey(r) === key);
    if (existing) return { kind: "ok" as const, ruleId: existing.id, created: false, audit: null };
    const made = await createRule(rules, {
      householdId,
      actorAccountId: input.actorAccountId,
      id: ports.newId(),
      fields,
    });
    if (made.kind === "limit") return { kind: "limit" as const };
    if (made.kind !== "ok") throw new Error("rule not created");
    return { kind: "ok" as const, ruleId: made.rule.id, created: true, audit: made.audit };
  });
}
