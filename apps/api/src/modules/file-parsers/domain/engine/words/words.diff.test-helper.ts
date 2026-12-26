// The difference of a dictionary's words against the pinned list (ENG-12 FR 6).
type Table = object;

/** Every word of a table as «group:word»; the version, the sources and the doubts are not words. */
export function flatten(table: Table, prefix = ""): string[] {
  return Object.entries(table).flatMap(([key, value]) => {
    if (["version", "sources", "unverified"].includes(key)) return [];
    if (Array.isArray(value)) return value.map((word) => `${prefix}${key}:${String(word)}`);
    return flatten(value as Table, `${prefix}${key}.`);
  });
}

export function wordChanges(before: readonly string[], after: readonly string[]) {
  const had = new Set(before);
  const has = new Set(after);
  return { added: after.filter((w) => !had.has(w)), removed: before.filter((w) => !has.has(w)) };
}
