/**
 * What «Регулярні платежі» says when the person comes back from «Змінити платіж» (BUD-07@PoC FR 23): the decisions of
 * the list are said at its top, and the page of the change says its own there too. Kept in memory, taken once.
 */
let left: string | null = null;

export function leaveNotice(message: string): void {
  left = message;
}

export function takeNotice(): string | null {
  const message = left;
  left = null;
  return message;
}
