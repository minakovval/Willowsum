/**
 * SYNTHETIC tables with the outflows and the inflows in two columns (invented shops and amounts; no value of any real
 * file): `rows` operations, every twentieth an inflow, with a running balance when asked. Amounts are whole units, so
 * the balance adds up exactly.
 */
export interface PairTable {
  readonly headers: readonly [string, string, string, string, string?];
  readonly rows?: number;
  readonly newestFirst?: boolean;
}

export function debitCreditBytes({ headers, rows = 100, newestFirst = false }: PairTable): Uint8Array {
  let balance = 100000;
  const lines = Array.from({ length: rows }, (_, i) => {
    const inflow = i % 20 === 19;
    const amount = inflow ? 500 + i : 10 + i;
    balance += inflow ? amount : -amount;
    const date = `${String((i % 28) + 1).padStart(2, "0")}.${String((Math.floor(i / 28) % 12) + 1).padStart(2, "0")}.2026`;
    const cells = [
      date,
      `Demo shop ${i}`,
      inflow ? "" : `${amount}.00`,
      inflow ? `${amount}.00` : "",
      ...(headers[4] === undefined ? [] : [`${balance}.00`]),
    ];
    return cells.join(";");
  });
  if (newestFirst) lines.reverse();
  return new TextEncoder().encode([headers.filter((h) => h !== undefined).join(";"), ...lines].join("\n"));
}
