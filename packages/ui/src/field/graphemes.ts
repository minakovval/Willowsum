/**
 * DS-03@PoC FR 13, DS-05@PoC FR 12: a name's length is counted as the servers count it — code points
 * (`[...name].length`: goals, `oneLine` of accounts), not UTF-16 units — so a name the field takes is never refused
 * on save.
 */
export function nameLength(text: string): number {
  return [...text].length;
}

/** How many code points must go before the text (outer spaces aside) fits `max`; 0 when it fits. */
export function overLimit(text: string, max: number): number {
  return Math.max(0, nameLength(text.trim()) - max);
}
