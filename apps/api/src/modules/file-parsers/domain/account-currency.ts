/**
 * The currency of each account of a statement that prints two amounts per row — the card's and the operation's
 * (IMP-02@main-flows FR 1; owner, 2026-12-22: an operation in euros does not make the account a euro one). Pure.
 *
 * In this order: the card currency column, where it names a currency on every row with a card amount (those rows keep
 * their own); the code the card amount's header names; the one code that column prints on at least `MIN_EQUAL_ROWS`
 * of those rows; the currency of the operations whose amount equals the card's (at least `MIN_EQUAL_ROWS`, all in one
 * currency) — these two are marked as derived; the caller's account. Anything
 * that contradicts leaves it unknown: never the most frequent operation currency, never a guess.
 */
export const MIN_EQUAL_ROWS = 3;

export interface CurrencyRow {
  /** The row's account (`a0`…); "" — the file's one account. */
  readonly account: string;
  /** Whether the card amount's cell holds an amount. */
  readonly card: boolean;
  /** Set when the card amount and the operation amount are equal and not zero: the operation's currency. */
  readonly equalIn: string | null;
  /** The code the card currency column prints on the row; null — no code. */
  readonly printed: string | null;
}

export interface AccountCurrency {
  readonly code: string | null;
  /** Told by a partly filled column or by the equal amounts: an assumption the person sees and can change. */
  readonly derived: boolean;
  /** The card currency column is filled on every row with a card amount: each such row keeps its own code. */
  readonly printedByRow: boolean;
}

/**
 * The one currency the card currency column names on at least `MIN_EQUAL_ROWS` rows with a card amount, with no other
 * code on them and no equal amounts in another currency; null — the column does not tell it.
 */
function columnCode(card: readonly CurrencyRow[], equalCodes: ReadonlySet<string>): string | null {
  const printed = card.flatMap((r) => (r.printed === null ? [] : [r.printed]));
  const only = printed.length >= MIN_EQUAL_ROWS && new Set(printed).size === 1 ? printed[0]! : null;
  return only !== null && [...equalCodes].every((c) => c === only) ? only : null;
}

export function accountCurrencies(
  rows: readonly CurrencyRow[],
  headerCode: string | null,
  accountCode: string | null,
): ReadonlyMap<string, AccountCurrency> {
  const byAccount = new Map<string, CurrencyRow[]>();
  for (const r of rows) {
    const own = byAccount.get(r.account);
    if (own) own.push(r);
    else byAccount.set(r.account, [r]);
  }
  const out = new Map<string, AccountCurrency>();
  for (const [account, own] of byAccount) {
    const equal = own.flatMap((r) => (r.equalIn === null ? [] : [r.equalIn]));
    const equalCodes = new Set(equal);
    const printed = new Set(own.flatMap((r) => (r.printed === null ? [] : [r.printed])));
    const card = own.filter((r) => r.card);
    const printedByRow = card.length > 0 && card.every((r) => r.printed !== null);
    let code: string | null = null;
    let derived = false;
    if (printedByRow) {
      const only = printed.size === 1 ? [...printed][0]! : null;
      // One code printed, and equal amounts in another currency: the two disagree.
      if (only !== null && [...equalCodes].every((c) => c === only)) code = only;
    } else if (headerCode !== null) {
      code = headerCode;
    } else if (columnCode(card, equalCodes) !== null) {
      // An empty cell or a few in the column that prints the account's currency: an assumption, as the equal rows are.
      code = columnCode(card, equalCodes);
      derived = true;
    } else if (equalCodes.size > 0) {
      const only = equalCodes.size === 1 ? [...equalCodes][0]! : null;
      // A card currency column with one code for the account must not say otherwise; with two it says nothing.
      const against = printed.size === 1 && only !== null && !printed.has(only);
      if (only !== null && equal.length >= MIN_EQUAL_ROWS && !against) {
        code = only;
        derived = true;
      } else if (only !== null && only === accountCode && !against) {
        // Too few rows to tell it by themselves, but they agree with the caller's account.
        code = only;
      } else code = null;
    } else code = accountCode;
    out.set(account, { code, derived, printedByRow });
  }
  return out;
}
