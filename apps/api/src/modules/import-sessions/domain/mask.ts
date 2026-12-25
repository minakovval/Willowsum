/** IMP-05 business rule: an IBAN or a card or account number in a bank's text shows only its last 4 characters. */
export function maskNumbers(text: string | null): string | null {
  if (text === null) return null;
  const last4 = (run: string) => `…${run.replace(/[\s.-]/g, "").slice(-4)}`;
  // Groups are printed with a space of any kind (a no-break one too), a hyphen or (an IBAN) a dot, one or two of them; a number
  // glued to a label («IBANUA…», «N4111…», «PAY_UA…») is a number all the same; full-width forms count as their ASCII.
  return text
    .replace(
      /[A-Zａ-ｚＡ-Ｚ]{2}[\d０-９]{2}(?:[\s.-]{0,2}[A-Z0-9ａ-ｚＡ-Ｚ０-９]){11,30}(?![A-Z0-9])/gi,
      last4,
    )
    .replace(/(?<![\d０-９])[\d０-９](?:[\s-]{0,2}[\d０-９*Xx•]){11,22}(?![\d０-９])/g, last4);
}

// A cell that is one group of a card number or an IBAN written over several cells.
const GROUP = /^\s*\d{4}\s*$/;
const IBAN_HEAD = /^\s*[A-Z]{2}\d{2}\s*$/i;

/**
 * ENG-07@engine FR 6: a row's source cells, each masked (`maskNumbers`). Besides: a number written over several cells
 * (three or more adjacent groups of 4 digits, an IBAN's head before them, a shorter tail after) shows its last 4
 * digits only, and so does a number of 5 digits or more in the column the reading took for the account
 * (`accountColumn`, from 0).
 */
export function maskCells(cells: readonly string[], accountColumn?: number): string[] {
  const out = cells.map((cell, i) => {
    const masked = maskNumbers(cell) ?? cell;
    return i === accountColumn ? masked.replace(/\d{5,}/g, (run) => `…${run.slice(-4)}`) : masked;
  });
  for (let from = 0; from < cells.length; from++) {
    const head = IBAN_HEAD.test(cells[from]!) ? 1 : 0;
    let to = from + head;
    while (to < cells.length && GROUP.test(cells[to]!)) to++;
    if (to - from - head < 3) continue;
    if (to < cells.length && /^\s*\d{1,3}\s*$/.test(cells[to]!)) to++;
    let kept = 0;
    for (let i = to - 1; i >= from; i--) {
      const digits = cells[i]!.trim();
      if (kept >= 4) out[i] = "…";
      else if (kept + digits.length > 4) out[i] = `…${digits.slice(kept - 4)}`;
      kept += digits.length;
    }
    from = to - 1;
  }
  return out;
}
