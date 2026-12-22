import {
  counterpartyCode,
  identifierCell,
  identifierTail,
  shownIdentifier,
  type CounterpartyIdentifiersInput,
} from "../../transactions/index.ts";
import { maskNumbers } from "../domain/index.ts";
import type { FileReview } from "./review.ts";

/**
 * IMP-01@import FR 24: a counterparty cell that is an IBAN or a code and nothing else (some banks print it when they know
 * no name). The columns of their own for either come with the engine's roles (IMP-06@import FR 18); a code inside a
 * longer text is not guessed at.
 */

/** FR 24: only a file of a Ukrainian bank makes 8 digits a ЄДРПОУ; the directory of banks is the National Bank's. */
export const ofUkrainianBank = (review: Pick<FileReview, "checks">): boolean =>
  review.checks.detected?.bankInDirectory === true;

/** The identifiers of a row by its counterparty cell; null — the cell is a name, or empty. */
export function cellIdentifiers(
  cell: string | null,
  ukrainianBank: boolean,
): CounterpartyIdentifiersInput | null {
  const found = identifierCell(cell);
  if (found === null) return null;
  return "iban" in found ? found : { code: { value: found.code, edrpou: ukrainianBank } };
}

/** The counterparty cell as shown and as the books keep it: a personal code masked, as an IBAN is; a ЄДРПОУ in full. */
export function maskCounterparty(cell: string | null, ukrainianBank = false): string | null {
  const code = counterpartyCode(cellIdentifiers(cell, ukrainianBank)?.code);
  if (code === null) return maskNumbers(cell);
  return code.public ? code.value : shownIdentifier(identifierTail(code.value));
}
