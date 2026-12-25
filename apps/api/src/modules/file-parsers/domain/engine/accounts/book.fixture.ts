// Synthetic books for the account tests: each record is a row of cells, as the splitter and the ledger give them. A row
// with a date in the first cell is an operation, a row starting with «Date» names the columns, any other is a line.
import { Decimal } from "@willowsum/domain-kernel";

import type { LedgerRecord } from "../ledger.ts";
import { rowOrder } from "../direction/chain.ts";
import type { AccountsInput, AccountsTable } from "./decide.ts";

export interface Sheet {
  readonly name?: string;
  readonly rows: readonly (readonly string[])[];
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export function book(sheets: readonly Sheet[], extra: Partial<AccountsInput> = {}): AccountsInput {
  const cells: (readonly string[])[] = [];
  const records: LedgerRecord[] = [];
  const tables: AccountsTable[] = [];
  const starts: { name: string; start: number }[] = [];
  for (const sheet of sheets) {
    starts.push({ name: sheet.name ?? "", start: cells.length });
    let header: readonly string[] | null = null;
    let open: { header: number; first: number; last: number; dates: string[] } | null = null;
    const close = () => {
      if (open)
        tables.push({
          headerRecords: [open.header],
          firstRecord: open.first,
          lastRecord: open.last,
          order: rowOrder([[open.dates]]),
        });
      open = null;
    };
    for (const row of sheet.rows) {
      const index = cells.length;
      cells.push(row);
      const names = row[0] === "Date";
      const date = DATE.test(row[0] ?? "") ? row[0]! : null;
      if (names) {
        close();
        header = row;
        open = { header: index, first: index + 1, last: index, dates: [] };
      }
      const figure = (name: string) => {
        const text = date && header ? (row[header.findIndex((title) => title.startsWith(name))] ?? "") : "";
        return text === "" ? null : new Decimal(text);
      };
      if (date && open) {
        open.last = index;
        open.dates.push(date);
      }
      records.push({
        index,
        class: date ? "operation" : names ? "header" : "intro",
        reason: date ? "date-and-amount" : names ? "header-line" : "before-table",
        marks: [],
        date,
        continuationOf: null,
        amount: figure("Amount"),
        balance: figure("Balance"),
      });
    }
    close();
  }
  return { cells, ledger: { records }, sheets: starts, tables, ...extra };
}

const day = (from: number, i: number) => new Date(Date.UTC(2026, 0, from + i)).toISOString().slice(0, 10);

export const SPENT = ["-18.4", "-5", "-7.25", "-31", "-2.5", "-11", "-9", "-40"];

/** Rows «Date, Description, Amount, Balance», oldest first, a day apart from `from`; and the closing balance. */
export function statement(opening: string, amounts: readonly string[], from = 1) {
  let balance = new Decimal(opening);
  const rows = amounts.map((amount, i) => {
    balance = balance.plus(new Decimal(amount));
    return [day(from, i), `Shop ${i}`, amount, balance.toFixed()];
  });
  return { rows, closing: balance.toFixed() };
}

export const HEADER = ["Date", "Description", "Amount", "Balance"];
