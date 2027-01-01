import type { Gazetteer } from "../domain/index.ts";

/**
 * BUD-14@main-flows FR 11: the base of places on this computer (tools/places), as module categorization asks it.
 * The names asked for go nowhere: the answer is read from files on disk.
 */
export interface PlacesPort {
  /**
   * The category keys of every place of exactly this name in the countries — `cells`: only in these 0.1° cells — one per
   * record (`other`: not named), none when there is no such place; null — the base cannot answer (no file of a country,
   * broken or partly downloaded). Never throws.
   */
  find(
    name: string,
    countries: readonly string[],
    cells?: ReadonlySet<number>,
  ): Promise<readonly string[] | null>;
  /** The cities built into the product, by their folded names. */
  cities(): Promise<Gazetteer>;
}
