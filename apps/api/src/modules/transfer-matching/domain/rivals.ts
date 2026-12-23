/**
 * FR 7: the candidates sharing a side with a pair, in the order of `ranked`. Indexed once by side, so that choosing among
 * n candidates does not compare each with every other (a total looks at them all, IMP-03 FR 34).
 */
export function rivalsOf<T>(
  ranked: readonly T[],
  sides: (candidate: T) => readonly [string, string],
): (pair: T) => readonly T[] {
  const bySide = new Map<string, number[]>();
  ranked.forEach((candidate, at) => {
    for (const id of sides(candidate)) {
      const known = bySide.get(id);
      if (known) known.push(at);
      else bySide.set(id, [at]);
    }
  });
  return (pair) => {
    const [first, second] = sides(pair);
    const at = new Set([...(bySide.get(first) ?? []), ...(bySide.get(second) ?? [])]);
    return [...at].sort((a, b) => a - b).map((i) => ranked[i]!);
  };
}
