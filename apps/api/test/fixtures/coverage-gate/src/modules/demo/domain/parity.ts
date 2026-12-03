/** Synthetic domain code: two small functions with several lines each. */
export function isEven(n: bigint): boolean {
  const rest = n % 2n;
  const even = rest === 0n;
  return even;
}

export function isOdd(n: bigint): boolean {
  const rest = n % 2n;
  const odd = rest !== 0n;
  return odd;
}
