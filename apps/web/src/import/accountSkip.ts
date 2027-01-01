import type { ApiClient } from "@willowsum/api-contract";
import {
  loadActiveAccounts,
  shared,
  sharedBatch,
  sharedParse,
  type AccountItem,
  type BatchDetail,
  type ParseView,
} from "./api.ts";
import {
  loadAccountRows,
  loadCanCreateAccounts,
  saveAccountDecisions,
  type AccountRow,
} from "./accountsApi.ts";
import {
  balancesFor,
  currencyUnknown,
  decisionsOf,
  namedFromFile,
  offeredBalance,
  proposedOf,
  reoffered,
  savedChoice,
} from "./accountsModel.ts";
import { asksCurrency } from "./engine/currencyChoices.ts";
import { questionsHere } from "./engine/accountQuestions.ts";
import type { EngineFile } from "./engine/accountFiles.ts";
import { loadReading } from "./engine/readingApi.ts";
import { bounded } from "./useReviewStep.ts";

/**
 * IMP-08@main-flows FR 6, FR 8 (owner, 2026-12-30): when the step «Рахунки» has nothing to ask — the files hold one
 * account, its currency is known and the space has no similar account. What the server cannot say keeps the step.
 */
export interface SkipFacts {
  readonly rows: readonly AccountRow[];
  readonly accounts: readonly AccountItem[];
  /** The engine proved every file by its balances. */
  readonly proven: boolean;
}

export type AccountsNeed =
  | { readonly kind: "skip"; readonly row: AccountRow; readonly facts: SkipFacts }
  | { readonly kind: "needed" }
  /** Still being read, or a read failed: the step stays. */
  | { readonly kind: "unknown" }
  /** The import is applied or cancelled: nothing is asked of it anymore. */
  | { readonly kind: "closed" };

const tail = (text: string | null | undefined): string | null => /(\d{4})\s*$/.exec(text ?? "")?.[1] ?? null;
const sameName = (a: string, b: string) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

const GENERIC: ReadonlySet<string> = new Set(["bank", "банк", "україна", "ukraine"]);

const words = (text: string): string[] =>
  (text.toLocaleLowerCase().match(/\p{L}+/gu) ?? []).filter((w) => w.length >= 3 && !GENERIC.has(w));

function sameBank(row: AccountRow, account: AccountItem, named: ReadonlySet<string>): boolean {
  if (!account.currencies.some((c) => c.currency === row.currency)) return false;
  return words(account.institution?.name ?? "").some((w) => named.has(w));
}

/**
 * An account of the space that may be this one: the server's offer, the earlier import, the digits, the name, or the
 * same bank and currency. `source` — what names the file: its name and the bank read from it.
 */
function similar(row: AccountRow, accounts: readonly AccountItem[], source: readonly string[]): boolean {
  if (row.proposed || proposedOf(row, accounts) || (row.reissuedOf?.length ?? 0) > 0) return true;
  const last4 = tail(row.name);
  const named = new Set(source.flatMap(words));
  return accounts.some(
    (a) =>
      a.id === row.previousAccountId ||
      (last4 !== null && tail(a.number?.masked) === last4) ||
      (!!row.name && sameName(a.name, row.name)) ||
      sameBank(row, a, named),
  );
}

export function skippableRow(
  rows: readonly AccountRow[],
  accounts: readonly AccountItem[],
  mayCreate: boolean,
  engine: ReadonlyMap<string, Pick<EngineFile, "asked" | "reading">>,
  source: readonly string[] = [],
): AccountRow | null {
  const [row, ...others] = rows;
  if (!row || others.length > 0 || !mayCreate) return null;
  if (row.parts.length !== 1 || row.joined || row.offer || row.awaitsConfirmation) return null;
  if ((row.decision !== null && row.decision !== "create") || row.accountId) return null;
  // A currency only offered (a column header) is not known: the person confirms it on the step.
  if (!row.name || !row.currency || currencyUnknown(row) || asksCurrency(row)) return null;
  if (row.multiCurrency || (row.currencies?.length ?? 0) > 1 || similar(row, accounts, source)) return null;
  // Money or a debt, a split of the file: asked, or already answered, on the step only.
  const file = engine.get(row.parts[0]!.fileId);
  if (!file) return row;
  const asked = questionsHere(row.parts[0]!.fileId, { ...file, rows: new Map(), unread: null });
  // In a space without accounts the step itself records «Створити рахунок», which says «money», and asks nothing.
  const alone = accounts.length === 0 && row.decision === null;
  return asked.every((q) => alone && !q.answered && q.key.endsWith(":money-or-debt")) ? row : null;
}

/** `neutral` names an account of a file whose name is only a code, as the step does. */
export const accountsNeedOf = (...args: Parameters<typeof askNeed>): Promise<AccountsNeed> =>
  // An answer that cannot be understood says nothing either: the step stays, and «Перевірка» still loads.
  askNeed(...args).catch(() => ({ kind: "unknown" }));

async function askNeed(
  api: ApiClient,
  batchId: string,
  batch: BatchDetail,
  parse: ParseView,
  neutral: (currency: string | null) => string,
): Promise<AccountsNeed> {
  if (["applied", "rolled-back", "cancelled"].includes(batch.state)) return { kind: "closed" };
  if ((parse.progress?.pending ?? 0) > 0 || parse.files.some((f) => f.readAgain)) return { kind: "unknown" };
  // Each read is asked only while the answer can still be «skip»: a session has a request limit (NFR-14 FR 6).
  const listed = await bounded(shared(api, `accounts/${batchId}`, () => loadAccountRows(api, batchId)));
  if (!listed.ok || listed.data.accounts.length === 0) return { kind: "unknown" };
  const names = new Map(batch.fileList.map((f) => [f.id, f.fileName]));
  const banks = new Map<string, string>();
  for (const f of parse.files) {
    if (f.detected?.bank) banks.set(f.fileId, f.detected.bank);
  }
  const rows = namedFromFile(listed.data.accounts, names, banks, () => "", neutral);
  if (!skippableRow(rows, [], true, new Map())) return { kind: "needed" };
  const accounts = await bounded(loadActiveAccounts(api));
  if (!accounts.ok) return { kind: "unknown" };
  const source = [...names.values(), ...banks.values()];
  if (!skippableRow(rows, accounts.data, true, new Map(), source)) return { kind: "needed" };
  const engine = new Map<string, Pick<EngineFile, "asked" | "reading">>();
  for (const f of parse.files) {
    const checks = f.checks as { engine?: { open?: EngineFile["asked"] } } | null;
    if (!checks?.engine) continue;
    const reading = await bounded(loadReading(api, batchId, f.fileId));
    if (!reading.ok || !reading.data.reading) return { kind: "unknown" };
    engine.set(f.fileId, { asked: checks.engine.open ?? [], reading: reading.data.reading });
  }
  const mayCreate = await loadCanCreateAccounts(api);
  const row = skippableRow(rows, accounts.data, mayCreate, engine, source);
  if (!row) return { kind: "needed" };
  const files = [...engine.values()];
  const proven = files.length > 0 && files.every((f) => f.reading?.status.status === "verified");
  const facts = { rows, accounts: accounts.data, proven: proven && !row.balanceAbsent };
  return { kind: "skip", row, facts };
}

export async function loadAccountsNeed(
  api: ApiClient,
  batchId: string,
  neutral: (currency: string | null) => string = () => "-",
): Promise<AccountsNeed> {
  const [batch, parse] = await Promise.all([
    bounded(sharedBatch(api, batchId)),
    bounded(sharedParse(api, batchId)),
  ]);
  if (!batch.ok) return { kind: "unknown" };
  if (["applied", "rolled-back", "cancelled"].includes(batch.data.state)) return { kind: "closed" };
  if (!parse.ok) return { kind: "unknown" };
  return accountsNeedOf(api, batchId, batch.data, parse.data, neutral);
}

export interface AccountSummary {
  readonly name: string;
  readonly currency: string;
  readonly accountsExist: boolean;
  /** The file's own balance, which the new account is made with; null — it is computed from the operations. */
  readonly figure: NonNullable<AccountRow["suggestedBalance"]> | null;
  readonly balanceAbsent: boolean;
  readonly rowCount: number | null;
  readonly period: AccountRow["period"];
  /** The server's own checks say that the balances of the file agree with its operations. */
  readonly balancesAgree: boolean;
}

interface Checks {
  readonly controls?: readonly { readonly kind: string; readonly status: string }[];
  readonly flags?: readonly { readonly code: string }[];
}

const AGREEMENT: ReadonlySet<string> = new Set(["balance-chain", "balance-equation"]);

export const balancesAgree = (parse: ParseView): boolean => {
  const checks = parse.files.filter((f) => f.state === "parsed").map((f) => (f.checks ?? {}) as Checks);
  return (
    checks.length > 0 &&
    checks.every(
      ({ controls = [], flags = [] }) =>
        controls.some((c) => AGREEMENT.has(c.kind) && c.status === "verified") &&
        !controls.some((c) => c.status === "mismatch") &&
        !flags.some((f) => f.code === "checksum-mismatch"),
    )
  );
};

/** The decision was recorded and the server reads the file again with it: load the batch anew. */
export const REREAD = "reread";

/**
 * FR 8: the account of a skipped step is recorded as the step would record it («Створити рахунок»); nothing is made
 * before «Застосувати». Null: the step is needed, or the server did not take the decision — the step then stays.
 */
export async function takeSkippedAccount(
  api: ApiClient,
  batchId: string,
  batch: BatchDetail,
  parse: ParseView,
  neutral: (currency: string | null) => string,
): Promise<AccountSummary | typeof REREAD | null> {
  const need = await accountsNeedOf(api, batchId, batch, parse, neutral);
  if (need.kind !== "skip") return null;
  const { row, facts } = need;
  const offered = offeredBalance(row);
  // FR 8: the file's balance is the only one, so a saved decision with another figure is recorded again.
  const saved = savedChoice(row, new Map());
  const choice = saved
    ? reoffered(saved, row)
    : // Not `byDefault`: the server takes a new account for money only for the choice itself, as on the step.
      ({ action: "create", ...(offered && { balances: offered }) } as const);
  if (choice !== saved) {
    const out = await bounded(saveAccountDecisions(api, batchId, decisionsOf(row, choice, facts.rows)));
    if (!out.ok) return null;
    const file = parse.files.find((f) => f.fileId === row.parts[0]!.fileId);
    if (!saved && (file?.checks as { engine?: unknown } | null)?.engine) return REREAD;
  }
  // As on the step: only what is sent with «Створити рахунок» is said.
  const own = row.suggestedBalance;
  const sends = balancesFor(row, choice.balances);
  return {
    name: row.name!,
    currency: row.currency!,
    accountsExist: facts.accounts.length > 0,
    figure: own && sends.some(([c, a]) => c === own.currency && a === own.amount) ? own : null,
    balanceAbsent: row.balanceAbsent === true,
    rowCount: row.rowCount,
    period: row.period,
    balancesAgree: facts.proven || balancesAgree(parse),
  };
}
