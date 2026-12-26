// An account number as a cell holds it (ENG-13 FR 3): a number of more than 15 digits has lost some of them.
import { CELL_KINDS, type CellKind } from "./values.ts";

export type AccountCell =
  /** `number` is what may choose an account. */
  | { readonly number: string; readonly mark: null }
  | { readonly number: null; readonly mark: "digits-may-be-lost" | null };

const MOST_DIGITS = 15;

export function accountCell(text: string, kind: CellKind): AccountCell {
  const none: AccountCell = { number: null, mark: null };
  if (kind === CELL_KINDS.text) return text.trim() === "" ? none : { number: text.trim(), mark: null };
  if (kind !== CELL_KINDS.number || !/^\d+$/.test(text)) return none;
  return text.length > MOST_DIGITS
    ? { number: null, mark: "digits-may-be-lost" }
    : { number: text, mark: null };
}
