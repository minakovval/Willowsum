// What the words of the dictionaries may do in the search (ENG-06 FR 2): order variants or make it more careful. A word
// never proves a role, a direction or a date. One header is read once, in time linear in its length.
import { isCompoundFee } from "./fee.ts";
import { FIGURE_ADDITIONS } from "./figures-additions.ts";
import { rolesOfHeader } from "./roles.ts";
import type { FigureAdditions, HeaderRole } from "./types.ts";

export interface WordHint {
  readonly amount: boolean;
  readonly balance: boolean;
  readonly credit: boolean;
  readonly debit: boolean;
  readonly fee: boolean;
  /** The header is known and names no money. */
  readonly other: boolean;
  /** It names a column of states. */
  readonly state: boolean;
  /** Null when no side is named, and when both are. */
  readonly side: "in" | "out" | null;
}

const MONEY_ROLES: readonly HeaderRole[] = ["amount", "credit", "debit", "balance", "fee"];
/** As `rolesOfHeader`: a longer cell is no header. */
const MAX_HEADER_LENGTH = 1_000;
/** A bracket that holds nothing but a sign. NFKC has made the fullwidth ones plain. */
const SIGN_IN_BRACKETS = /[([]\s{0,3}([-‐‑‒–−+])\s{0,3}[)\]]/gu;

export function wordHint(header: string): WordHint {
  const roles = new Set<HeaderRole>(rolesOfHeader(header).map((match) => match.role));
  const amount = roles.has("amount");
  const credit = roles.has("credit");
  const debit = roles.has("debit");
  const sides = new Set<"in" | "out">();
  if (credit) sides.add("in");
  if (debit) sides.add("out");
  if ((amount || credit || debit) && header.length <= MAX_HEADER_LENGTH) {
    for (const [, sign] of header.normalize("NFKC").matchAll(SIGN_IN_BRACKETS)) {
      sides.add(sign === "+" ? "in" : "out");
    }
  }
  const [side] = sides;
  const fee = roles.has("fee") || (roles.size === 0 && isCompoundFee(header));
  return {
    amount,
    balance: roles.has("balance"),
    credit,
    debit,
    fee,
    other: roles.size > 0 && !MONEY_ROLES.some((role) => roles.has(role)),
    state: roles.has("state"),
    side: sides.size === 1 ? side! : null,
  };
}

/** The role that orders the variants of the main date: a date or a booking date stands before the others. */
export function dateRole(header: string): { readonly role?: "operation" | "posting" } {
  const roles = new Set<HeaderRole>(rolesOfHeader(header).map((match) => match.role));
  if (roles.has("value")) return {};
  if (roles.has("date")) return { role: "operation" };
  return roles.has("booking") ? { role: "posting" } : {};
}

/**
 * Added words that are also a name or an ordinary word («Sum», «Otto», «Pano», «Σύνολο» as a set of goods): as a word of
 * a total they could take a purchase out of the operations, so they are not read.
 */
const LEFT_OUT: ReadonlySet<string> = new Set(["sum", "σύνολο", "σύνολα", "otto", "pano"]);

/** The words of one group of the additions, all languages. */
export const addedWords = (
  group: keyof Omit<FigureAdditions, "version" | "sources" | "unverified">,
): string[] =>
  Object.values(FIGURE_ADDITIONS).flatMap((added) => added[group].filter((word) => !LEFT_OUT.has(word)));
