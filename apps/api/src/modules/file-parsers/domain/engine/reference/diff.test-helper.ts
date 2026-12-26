// The difference of a table's contents against the pinned one (ENG-12 FR 6).
import { wordChanges } from "../words/words.diff.test-helper.ts";

export type Rows = Readonly<Record<string, string>>;

export interface Snapshot {
  readonly version: string;
  readonly rows: Rows;
}

/** One line per added, removed or changed key. */
export function rowChanges(before: Rows, after: Rows): string[] {
  const { added, removed } = wordChanges(Object.keys(before), Object.keys(after));
  return [
    ...added.map((key) => `added ${key}: ${after[key]}`),
    ...removed.map((key) => `removed ${key}: ${before[key]}`),
    ...Object.keys(before)
      .filter((key) => key in after && after[key] !== before[key])
      .map((key) => `${key}: ${before[key]} → ${after[key]}`),
  ];
}

/** What is wrong with a table against its pinned copy; null when nothing is. */
export function tableProblem(name: string, pinned: Snapshot, table: Snapshot): string | null {
  const changes = rowChanges(pinned.rows, table.rows);
  const list = changes.join("; ") || "no change of contents";
  if (pinned.version !== table.version) return `${name}: new version ${table.version}, pin it; ${list}`;
  return changes.length === 0 ? null : `${name}: changed without a new version; ${list}`;
}
