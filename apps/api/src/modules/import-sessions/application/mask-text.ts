import { EVENT_LIMITS } from "../../file-parsers/index.ts";
import { maskCells } from "../domain/index.ts";

const JOIN = EVENT_LIMITS.descriptionJoin;

/**
 * IMP-05 business rule, ENG-05@engine FR 6: a text of the file as the books store it and a screen shows it — the parts
 * of a joined description as cells (a number split over several columns), then the whole of it (`maskCells`: any
 * separators, a number the text calls an account). Masked once more it stays the same.
 */
export function maskText(text: string): string;
export function maskText(text: string | null): string | null;
export function maskText(text: string | null): string | null {
  return text === null ? null : maskCells([maskCells(text.split(JOIN)).join(JOIN)])[0]!;
}
