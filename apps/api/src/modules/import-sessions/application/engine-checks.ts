// ENG-08@engine FR 8: what the worker says a new reading leaves to the person, checked again at the boundary. Codes,
// table and row numbers and counts only; unknown keys are dropped. A block that cannot be taken as given is never read
// as «nothing is left»: the file is then held until it is read again.
import type { EngineChecks, EngineMismatch } from "../../file-parsers/index.ts";

const ITEMS_MAX = 200;
const ROWS_MAX = 10_000;

const LOOKS = ["missing", "half", "sign", "comma"] as const;

const HELD: EngineChecks = {
  open: [{ field: "unreadable", table: null }],
  systemAnswered: 0,
  review: { reason: "unreadable", rows: [] },
};

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isCode = (v: unknown): v is string => typeof v === "string" && /^[a-z][a-zA-Z-]{0,29}$/.test(v);
const isCount = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

/** Absent — none; null — not as it can be taken. */
function maskedMismatches(given: unknown): EngineMismatch[] | null {
  if (given === undefined) return [];
  if (!Array.isArray(given)) return null;
  const out: EngineMismatch[] = [];
  for (const one of given as unknown[]) {
    if (!isObject(one)) return null;
    const { group, currency, kind, value } = one;
    if (!isCount(group) || !isCode(kind)) return null;
    if (currency !== null && !(typeof currency === "string" && /^[A-Z]{3}$/.test(currency))) return null;
    if (typeof value !== "string" || !/^-?\d{1,30}(\.\d{1,18})?$/.test(value)) return null;
    const looks = LOOKS.find((known) => known === one["looks"]);
    out.push({ group, currency, kind, value, ...(looks && { looks }) });
  }
  return out.slice(0, ITEMS_MAX);
}

export function maskedEngine(given: unknown): EngineChecks {
  if (!isObject(given)) return HELD;
  const { open, systemAnswered, review } = given;
  if (!Array.isArray(open) || !isCount(systemAnswered) || (review !== null && !isObject(review))) return HELD;
  const mismatches = maskedMismatches(given["mismatches"]);
  if (mismatches === null) return HELD;
  const off = {
    ...(mismatches.length > 0 && { mismatches }),
    ...(given["skipped"] === true && { skipped: true as const }),
  };
  const fields: EngineChecks["open"][number][] = [];
  for (const one of open as unknown[]) {
    if (!isObject(one) || !isCode(one["field"])) return HELD;
    const table = one["table"];
    if (table !== null && !isCount(table)) return HELD;
    fields.push({ field: one["field"], table });
  }
  // Anything but the known mark is no mark: a row's decision is then asked again, never moved.
  const numbering = given["numbering"] === "sheets" && { numbering: "sheets" as const };
  if (review !== null) {
    const { reason, rows } = review;
    if (!isCode(reason) || !Array.isArray(rows) || !(rows as unknown[]).every(isCount)) return HELD;
    return {
      open: fields.slice(0, ITEMS_MAX),
      systemAnswered,
      ...numbering,
      review: { reason, rows: (rows as number[]).slice(0, ROWS_MAX) },
      ...off,
    };
  }
  return { open: fields.slice(0, ITEMS_MAX), systemAnswered, ...numbering, review: null, ...off };
}
