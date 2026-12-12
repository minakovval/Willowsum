import {
  detectSheetAccounts,
  planSheets,
  type SheetAccounts,
  type SheetPlan,
} from "../domain/multi-account.ts";
import { excelRows, excelSheetNames } from "./xlsx.ts";

/**
 * The accounts of a workbook (IMP-15@main-flows FR 1, FR 8): the plan of its sheets, and for each table the accounts
 * found inside it. Runs only in the isolated parse worker, like the rest of the reading: the bytes are untrusted.
 */
export interface WorkbookAccounts {
  readonly sheets: SheetPlan;
  /** Per table of the plan (same order): the accounts inside the table's first sheet. */
  readonly tables: readonly { readonly sheets: readonly string[]; readonly accounts: SheetAccounts }[];
}

export function workbookAccounts(bytes: Uint8Array): WorkbookAccounts {
  const names = excelSheetNames(bytes);
  const inputs = names.map((name) => ({ name, rows: excelRows(bytes, name) }));
  const plan = planSheets(inputs);
  const rowsOf = new Map(inputs.map((s) => [s.name, s.rows]));
  return {
    sheets: plan,
    tables: plan.tables.map((t) => ({
      sheets: t.sheets,
      accounts: detectSheetAccounts(rowsOf.get(t.sheets[0]!) ?? []),
    })),
  };
}
