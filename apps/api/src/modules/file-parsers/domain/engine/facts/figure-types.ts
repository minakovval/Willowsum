// The types of a printed figure, apart from the code that checks and reads them: the ledger reads balance lines
// with that code, so it must not be reached back through these types (ARC-01).
import type { Decimal } from "@willowsum/domain-kernel";

export type Unavailable =
  | "no-printed-figure"
  | "figure-unreadable"
  | "figure-out-of-range"
  | "rows-unread"
  | "periods-overlap"
  /** A later file whose own opening is not where the previous statement ended: history is missing between. */
  | "periods-gap"
  /** Whether the balance counts money or a debt, or where it stands in its row, is not known. */
  | "meaning-unknown";

/** What the printed balance counts: money held, or a debt, which grows with an expense. */
export type BalanceMeaning = "money" | "debt";

export type PrintedFigure =
  | { readonly record: number; readonly column?: number; readonly value: Decimal }
  | { readonly unavailable: Unavailable };

export interface PrintedFigures {
  readonly opening?: PrintedFigure | null;
  readonly closing?: PrintedFigure | null;
  /** By direction, as money: «in» is what comes in, on a card too. */
  readonly turnoverIn?: PrintedFigure | null;
  readonly turnoverOut?: PrintedFigure | null;
  readonly countIn?: PrintedFigure | null;
  readonly countOut?: PrintedFigure | null;
  /** All operations, zeros too. */
  readonly countAll?: PrintedFigure | null;
}
