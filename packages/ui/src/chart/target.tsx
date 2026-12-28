import { compareDecimal, subDecimal, toNumber } from "./math.ts";

/**
 * A target per column of a one-series chart (the plan of a month): a solid mark over the column, the part of the column
 * above it in `loss`, the amount inside the column, the target's label beside its mark (BUD-06@poc FR 7).
 */
export interface ColumnTarget {
  /** «План»: the legend, the tooltip and the alternative table. */
  name: string;
  /** «Понад план»: the part of a column above its target. */
  overName: string;
  /** A decimal amount per category; null — no target. */
  values: readonly (string | null)[];
  /** «план 1 700 €». */
  label: (amount: string) => string;
  /** «понад план 114 €». */
  overLabel: (amount: string) => string;
}

/** How far the fact is above the target, as a decimal; null when it is not above (or one of them is missing). */
export const overOf = (value: string | null, target: string | null): string | null =>
  value === null || target === null || toNumber(value) <= 0 || compareDecimal(value, target) <= 0
    ? null
    : subDecimal(value, target);

export const TARGET_MAX_BAR = 64;
/** The mark reaches this far past the column on each side, when the band allows. */
const OVERHANG = 18;
const SIDE_GAP = 6;
const CLEAR = 4;
const LINE = 14;

export const markHalf = (barW: number, band: number): number =>
  Math.max(barW / 2 + 2, Math.min(barW / 2 + OVERHANG, band / 2 - 2));

export interface LabelBox {
  x0: number;
  x1: number;
  /** The baseline. */
  y: number;
}

/** Whether two one-line labels would cover each other. */
export const covers = (a: LabelBox, b: LabelBox): boolean =>
  a.x0 < b.x1 + CLEAR && b.x0 < a.x1 + CLEAR && Math.abs(a.y - b.y) < LINE;

export type TargetPlacement = "beside" | "above" | "none";

/**
 * Where the labels of the targets stand, one rule for every column so that they read alike: beside the mark, else
 * above the column (shorter forms when the long one does not fit, down to the number alone), else nowhere (the names of the columns, the tooltip and the table keep every amount). `plan` and
 * `over` are the label widths per column, 0 without a label.
 */
export function placeTargets(
  plan: readonly number[],
  over: readonly number[],
  geometry: { band: number; half: number; left: number; right: number },
): { plan: TargetPlacement; over: boolean } {
  const { band, half, left, right } = geometry;
  const centre = (i: number) => left + band * i + band / 2;
  const beside = plan.every((w, i) => {
    if (w === 0) return true;
    const end = centre(i) + half + SIDE_GAP + w;
    const next = i + 1 < plan.length ? centre(i + 1) - Math.max(half, (over[i + 1] ?? 0) / 2) - CLEAR : right;
    return end <= next;
  });
  const apart = (widths: readonly number[]): boolean =>
    widths.every((w, i) => {
      if (w === 0) return true;
      const next = widths[i + 1] ?? 0;
      return (
        centre(i) - w / 2 >= 0 &&
        centre(i) + w / 2 <= right &&
        (next === 0 || w / 2 + next / 2 + CLEAR <= band)
      );
    });
  if (beside) return { plan: "beside", over: apart(over) };
  // Above, the plan comes first: a label of the part above the plan is then drawn only where it has room.
  return { plan: apart(plan) ? "above" : "none", over: apart(over) };
}
