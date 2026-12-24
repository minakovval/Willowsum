/** The marks the generator writes into every truth file (ENG-12@engine FR 1, FR 7, FR 9); see import-corpus/README.md. */
import type { Conditions, Group, Origin } from "../measure/marks.ts";
import type { Expected } from "./model.ts";

/** Card files: a chosen account of one of them is a credit card. */
const CARDS: ReadonlySet<string> = new Set(["br-card-sign", "ca-card-pending"]);
/** Days from the file's last operation to its upload. */
const UPLOAD_AFTER_DAYS = 5;

/** An account is chosen when the sum of the key's character codes is even: stable when files are added. */
const chosen = (key: string): boolean => [...key].reduce((n, c) => n + c.codePointAt(0)!, 0) % 2 === 0;

export function marksOf(
  key: string,
  expected: Expected,
  card: boolean,
): { origin: Origin; group: Group; conditions: Conditions } {
  const last = expected.rows.map((r) => r.date).reduce((a, b) => (b > a ? b : a));
  const upload = new Date(`${last}T00:00:00Z`);
  upload.setUTCDate(upload.getUTCDate() + UPLOAD_AFTER_DAYS);
  return {
    origin: { kind: "invented" },
    group: expected.heldOut ? "old-held-out" : "working",
    conditions: {
      account: chosen(key) ? { kind: card || CARDS.has(key) ? "credit-card" : "current" } : null,
      previousStatement: null,
      memory: null,
      uploadDate: upload.toISOString().slice(0, 10),
    },
  };
}
