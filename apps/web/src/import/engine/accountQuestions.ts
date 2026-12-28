import type { MessageKey } from "@willowsum/i18n";
import type { AccountItem, Readiness } from "../api.ts";
import type { AccountRow } from "../accountsApi.ts";
import { proposedOf } from "../accountsModel.ts";
import type { EngineFile } from "./accountFiles.ts";
import type { Answers, OpenField, Reading } from "./readingApi.ts";

/** ENG-08@engine FR 4, FR 6: what «Рахунки» asks of a file — its pure rules. Such a question is asked here only. */
const HERE: ReadonlySet<string> = new Set(["money-or-debt", "accounts-split"]);

/** The open fields of a reading that «Рахунки» asks: those with a variant to tap. */
export const openHere = (reading: Reading, asked: EngineFile["asked"]): readonly OpenField[] =>
  reading.open.filter(
    (f) =>
      HERE.has(f.field) &&
      f.blocks &&
      f.variants.length > 0 &&
      asked.some((a) => a.field === f.field && a.table === f.table),
  );

/** The accounts of the file are not chosen yet, as the server says: its card waits (ENG-08@engine AC 12). */
export const awaitsAccounts = (fileId: string, refusals: Readiness["refusals"]): boolean =>
  refusals.some(
    (r) =>
      (r.code === "file-accounts" && r.files.some((f) => f.fileId === fileId)) ||
      (r.code === "confirm-account" && r.files.some((f) => f.fileId === fileId && f.missing)),
  );

export interface Question {
  readonly key: string;
  readonly fileId: string;
  readonly parseId: string;
  readonly heading: MessageKey;
  /** The record of the example row; null — answered, or the field names none. */
  readonly record: number | null;
  readonly options: readonly { readonly label: MessageKey; readonly answers: Answers }[];
  /** The person's answer; null — open. */
  readonly answered: MessageKey | null;
}

const MONEY = {
  money: "importAccounts.engine.money",
  debt: "importAccounts.engine.debt",
} as const satisfies Record<string, MessageKey>;
const SPLIT: Readonly<Record<string, MessageKey>> & Record<"one" | "several", MessageKey> = {
  one: "importAccounts.engine.split.one",
  several: "importAccounts.engine.split.several",
};
const MONEY_HEADING = "importAccounts.engine.moneyOrDebt";
const SPLIT_HEADING = "importAccounts.engine.split";

/** The open questions of a file and those the person has answered, which «Змінити» opens again (ENG-08@engine FR 10). */
export function questionsHere(fileId: string, file: EngineFile): readonly Question[] {
  const { reading } = file;
  if (!reading) return [];
  const base = { fileId, parseId: reading.parseId };
  const open = openHere(reading, file.asked);
  const out: Question[] = open.map((f) => {
    const split = f.field === "accounts-split";
    return {
      ...base,
      key: `${fileId}:${f.table ?? ""}:${f.field}`,
      heading: split ? SPLIT_HEADING : MONEY_HEADING,
      record: f.example,
      answered: null,
      options: f.variants.map(({ answers }) => ({
        answers,
        label: split
          ? SPLIT[answers.accounts!.split!]!
          : MONEY[answers.tables![String(f.table)]!.moneyOrDebt as keyof typeof MONEY],
      })),
    };
  });
  const answered = (key: string, heading: MessageKey, label: MessageKey, options: Question["options"]) => {
    if (!out.some((q) => q.key === key))
      out.push({ ...base, key, heading, record: null, answered: label, options });
  };
  const split = reading.answers.accounts?.split;
  if (split)
    answered(
      `${fileId}::accounts-split`,
      SPLIT_HEADING,
      SPLIT[split]!,
      (["one", "several"] as const).map((v) => ({ label: SPLIT[v], answers: { accounts: { split: v } } })),
    );
  for (const [table, a] of Object.entries(reading.answers.tables ?? {})) {
    const value = a.moneyOrDebt;
    if (value !== "money" && value !== "debt") continue;
    answered(
      `${fileId}:${table}:money-or-debt`,
      MONEY_HEADING,
      MONEY[value],
      (["money", "debt"] as const).map((v) => ({
        label: MONEY[v],
        answers: { tables: { [table]: { moneyOrDebt: v } } },
      })),
    );
  }
  return out;
}

export interface Variant {
  readonly action: "create" | "existing";
  readonly account?: AccountItem;
  readonly why?: MessageKey;
}

const last4 = (text: string | null | undefined): string | null => /(\d{4})\s*$/.exec(text ?? "")?.[1] ?? null;

/** One-tap variants from facts only: the offer, the one account with the same last 4 digits, else in the same currency. */
export function variantsOf(row: AccountRow, accounts: readonly AccountItem[], mayCreate: boolean): Variant[] {
  const fit = accounts.filter((a) => !row.currency || a.currencies.some((c) => c.currency === row.currency));
  const out: Variant[] = [];
  const add = (account: AccountItem, why: MessageKey) => {
    if (!out.some((v) => v.account?.id === account.id)) out.push({ action: "existing", account, why });
  };
  const offered = proposedOf(row, accounts);
  if (offered) add(offered.account, "importAccounts.engine.why.offered");
  const tail = last4(row.name);
  const same = tail === null ? [] : fit.filter((a) => last4(a.number?.masked) === tail);
  if (same.length === 1) add(same[0]!, "importAccounts.engine.why.number");
  // Never an account whose number differs from the one the file names.
  else if (out.length === 0 && row.currency && fit.length === 1 && !(tail && last4(fit[0]!.number?.masked)))
    add(fit[0]!, "importAccounts.engine.why.currency");
  if (mayCreate) out.push({ action: "create" });
  return out;
}
