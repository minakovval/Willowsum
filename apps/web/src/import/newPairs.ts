/**
 * IMP-18@main-flows FR 3 (#1872): the new doubtful pairs the apply returned with 409 `new-pair`, for the review step to show.
 * The result step sets them when the apply is refused; the review step reads them (`peekNewPairs`) and spends them with
 * its «Застосувати» (`spendNewPairs`). Kept in memory like the apply intent: a reload clears it, and the review step then
 * shows the pairs among the usual duplicates.
 */
export interface NewPair {
  readonly fileId: string;
  readonly row: number;
}

const waiting = new Map<string, readonly NewPair[]>();

export const armNewPairs = (batchId: string, pairs: readonly NewPair[]): void => {
  if (pairs.length > 0) waiting.set(batchId, pairs);
  else waiting.delete(batchId);
};

export const peekNewPairs = (batchId: string): readonly NewPair[] => waiting.get(batchId) ?? [];

export const spendNewPairs = (batchId: string): void => {
  waiting.delete(batchId);
};

/** For tests: forget every batch. */
export const resetNewPairs = (): void => waiting.clear();
