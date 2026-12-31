import { AMOUNT_MAX_INTEGER_DIGITS } from "@willowsum/domain-kernel";
import type { operations } from "@willowsum/api-contract";
import type { Outcome } from "../auth/api.ts";
import type { ErrorReason } from "./questionsModel.ts";
import type { FileRow } from "./reviewApi.ts";

/**
 * IMP-05@main-flows FR 7: the pure part of typing a row by hand — what the form shows, which fields are sent and where
 * a refusal of the server stands. Amounts are decimal strings handled as text: the screen does no money arithmetic.
 */
type Summary = operations["getImportErrorRows"]["responses"][200]["content"]["application/json"];
export type TypedRow = NonNullable<Summary["files"][number]["typed"]>[number];
export type TypedView = TypedRow["fields"][number];
export type TypedName = TypedView["field"];
export type Fields = Partial<Record<TypedName, string>>;
export type Sign = "expense" | "income";

export interface Form {
  readonly date: string;
  readonly sign: Sign;
  /** Without the sign. */
  readonly amount: string;
  readonly currency: string;
  readonly description: string;
  readonly counterparty: string;
  readonly fee: string;
}

export const typedFieldsOf = (row: TypedRow | undefined): Fields =>
  Object.fromEntries((row?.fields ?? []).map((f) => [f.field, f.value]));

/** The read values with the typed ones over them: what the form opens with. */
export function formOf(read: FileRow | undefined, typed: Fields): Form {
  const amount = typed.amount ?? (read?.legs.length === 1 ? read.legs[0]!.amount : "");
  return {
    date: typed.date ?? read?.date ?? "",
    sign: amount === "" || amount.startsWith("-") ? "expense" : "income",
    amount: amount.replace(/^[-+]/, ""),
    currency: typed.currency ?? read?.legs[0]?.currency ?? read?.currency ?? "",
    description: typed.description ?? read?.description ?? "",
    counterparty: typed.counterparty ?? read?.counterparty ?? "",
    fee: typed.fee ?? read?.fee?.amount ?? "",
  };
}

/** «12.50» and «12.5» are one value. */
const plain = (v: string) => (v.includes(".") ? v.replace(/0+$/, "").replace(/\.$/, "") : v);
const signed = (f: Form) => (f.amount === "" ? "" : `${f.sign === "expense" ? "-" : ""}${plain(f.amount)}`);

/**
 * What the save sends: the fields typed before (the server replaces them as a whole) with the changed ones over them. A
 * typed field that was emptied goes back to the read value. `null` — no typed field is left; `undefined` — nothing
 * changed.
 */
export function fieldsToSend(before: Form, now: Form, typed: Fields): Fields | null | undefined {
  const values = (f: Form): Record<TypedName, string> => ({
    date: f.date,
    amount: signed(f),
    currency: f.currency,
    description: f.description.trim(),
    counterparty: f.counterparty.trim(),
    fee: plain(f.fee),
  });
  const was = values(before);
  const is = values(now);
  const out: Fields = { ...typed };
  let changed = false;
  for (const name of Object.keys(is) as TypedName[]) {
    if (is[name] === was[name]) continue;
    if (is[name] !== "") out[name] = is[name];
    else if (typed[name] !== undefined) delete out[name];
    else continue;
    changed = true;
  }
  if (!changed) return undefined;
  return Object.keys(out).length === 0 ? null : out;
}

/** The fields the reason of a row's error is about: the reason is said beside them. */
export const FIELDS_OF_REASON: Partial<Record<ErrorReason, readonly TypedName[]>> = {
  "no-date": ["date"],
  "no-amount": ["amount"],
  "no-date-amount": ["date", "amount"],
  currency: ["currency"],
  "currency-unfit": ["currency"],
  "currency-conflict": ["currency"],
  fee: ["fee"],
  "fee-basis": ["fee"],
  "fee-other": ["fee"],
  "too-precise": ["amount"],
  text: ["description"],
};

/** More digits before the point than an amount is stored with: said at the field, nothing is sent. */
export const tooLong = (amount: string): boolean =>
  amount.split(".")[0]!.replace(/^0+/, "").length > AMOUNT_MAX_INTEGER_DIGITS;

export type Refusal =
  | { readonly at: TypedName; readonly issue: "currency" | "precision" | "invalid" }
  | { readonly at: null; readonly issue: "invalid" | "failed" | "network" };

/**
 * The server names the reason, not the field: a currency refusal stands at the currency, too many decimals at the amount
 * or the fee that was sent, any other at the field when only one was changed.
 */
export function refusalOf(o: Outcome<unknown>, sent: Fields, changed: readonly TypedName[]): Refusal | null {
  if (o.ok) return null;
  if (o.kind === "network") return { at: null, issue: "network" };
  const issues = (o.problem.errors ?? []).map((e) => e.issue);
  if (issues.includes("FIELD_CURRENCY_INVALID")) return { at: "currency", issue: "currency" };
  if (o.problem.code === "READING_TOO_PRECISE" || issues.includes("READING_TOO_PRECISE"))
    return { at: sent.amount === undefined ? "fee" : "amount", issue: "precision" };
  if (!issues.includes("FIELD_INVALID")) return { at: null, issue: "failed" };
  return changed.length === 1 ? { at: changed[0]!, issue: "invalid" } : { at: null, issue: "invalid" };
}

/** The fields whose value differs from the typed ones before: what this save asked the server to take. */
export const changedNames = (typed: Fields, sent: Fields): TypedName[] =>
  (Object.keys(sent) as TypedName[]).filter((n) => sent[n] !== typed[n]);

/** The day after `iso` (`YYYY-MM-DD`): the last date a row may be given. */
export const dayAfter = (iso: string): string =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
