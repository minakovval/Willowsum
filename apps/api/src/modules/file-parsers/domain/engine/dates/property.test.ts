// Random date columns with known truth (ENG-04 FR 1, FR 4, FR 5, FR 7): a column decided with a proof never gives
// another date than the one meant, and no broken cell is ever read. PROPERTY_RUNS raises the number of tables.
import { describe, expect, it } from "vitest";

import { answerDateOrder, decideDates, readDateCell, type DatesInput } from "./column.ts";
import type { DateOrder } from "./parse.ts";

const RUNS = Number(process.env.PROPERTY_RUNS ?? 600);
const UPLOADED = "2026-12-25";
const DAY = 86_400_000;

/** A small seeded generator (mulberry32), so a failure repeats. */
function random(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n: number) => Math.floor(next() * n);
  return { below, pick: <T>(list: readonly T[]): T => list[below(list.length)]! };
}
type Random = ReturnType<typeof random>;

// The test builds its dates with `Date`; the code under test never does.
const isoOf = (time: number) => new Date(time).toISOString().slice(0, 10);
const timeOf = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const two = (n: number) => String(n).padStart(2, "0");

const NAMES = [
  ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
  [
    "січня",
    "лютого",
    "березня",
    "квітня",
    "травня",
    "червня",
    "липня",
    "серпня",
    "вересня",
    "жовтня",
    "листопада",
    "грудня",
  ],
  [
    "stycznia",
    "lutego",
    "marca",
    "kwietnia",
    "maja",
    "czerwca",
    "lipca",
    "sierpnia",
    "września",
    "października",
    "listopada",
    "grudnia",
  ],
  [
    "ledna",
    "února",
    "března",
    "dubna",
    "května",
    "června",
    "července",
    "srpna",
    "září",
    "října",
    "listopadu",
    "prosince",
  ],
];

interface Style {
  readonly order: DateOrder;
  readonly separator: string;
  readonly year: 4 | 2 | 0;
  readonly names: readonly string[] | null;
  readonly padded: boolean;
  readonly time: boolean;
}

function style(r: Random): Style {
  const names = r.below(8) === 0 ? r.pick(NAMES) : null;
  const year = r.pick([4, 4, 4, 2, 2, 0] as const);
  const orders: DateOrder[] = names
    ? ["dmy", "mdy"]
    : year === 4
      ? ["dmy", "dmy", "mdy", "ymd"]
      : year === 2
        ? ["dmy", "dmy", "mdy", "ymd", "ydm"]
        : ["dmy", "mdy"];
  return {
    order: r.pick(orders),
    separator: names ? " " : r.pick([".", "/", "-"]),
    year,
    names,
    padded: r.below(4) !== 0,
    time: r.below(10) === 0,
  };
}

function write(r: Random, iso: string, s: Style, order: DateOrder = s.order): string {
  const [y, m, d] = iso.split("-") as [string, string, string];
  const pad = (v: string) => (s.padded ? v : String(Number(v)));
  const year = s.year === 0 ? "" : s.year === 2 ? y.slice(2) : y;
  const part = { d: pad(d), m: s.names ? s.names[Number(m) - 1]! : pad(m), y: year };
  // A two-digit year first needs both digits, and so does the first number of a year-last writing.
  const text = [...order]
    .map((key) => part[key as "d" | "m" | "y"])
    .filter(Boolean)
    .join(s.separator);
  return s.time ? `${text} ${two(r.below(24))}:${two(r.below(60))}` : text;
}

type Kind = "date" | "empty" | "broken" | "swapped";
interface Row {
  readonly text: string;
  readonly truth: string | null;
  readonly kind: Kind;
}

function broken(r: Random, iso: string, s: Style): string {
  const good = write(r, iso, s);
  const [y, m] = iso.split("-") as [string, string];
  const short = Number(m) === 2 ? 30 : [4, 6, 9, 11].includes(Number(m)) ? 31 : 32;
  return r.pick([
    // A day the month does not have.
    write(r, `${y}-${m}-${short}`, s),
    good.slice(0, 1) + "\u200b" + good.slice(1),
    `${good}x`,
    good.replace(/\d/, "Ｏ"),
    "Разом",
    "31.02.2026",
    "29.02.2026",
    "13.13.2026",
    good.replace(/[./ -]/, "#"),
  ]);
}

function table(r: Random) {
  const s = style(r);
  const count = r.pick([1, 2, 3, 4, 6, 10, 20]);
  const span = r.pick([6, 25, 35, 90, 400]);
  const last =
    r.below(3) === 0 ? timeOf("2026-12-20") - r.below(3000) * DAY : timeOf("2026-12-20") - r.below(200) * DAY;
  const dates = Array.from({ length: count }, () => isoOf(last - r.below(span) * DAY));
  const rows: Row[] = dates.map((iso) => {
    const noise = r.below(40);
    if (noise === 0) return { text: "", truth: null, kind: "empty" };
    if (noise <= 2) return { text: broken(r, iso, s), truth: null, kind: "broken" };
    // A cell written in the other order of day and month.
    if (noise === 3 && !s.names && s.order !== "ymd" && s.order !== "ydm") {
      return { text: write(r, iso, s, s.order === "dmy" ? "mdy" : "dmy"), truth: iso, kind: "swapped" };
    }
    return { text: write(r, iso, s), truth: iso, kind: "date" };
  });

  // The statement's own period: it holds the dates, but for a few that were posted late.
  let period: [string, string] | undefined;
  if (r.below(2) === 0) {
    const sorted = [...dates].sort();
    const from = timeOf(sorted[0]!) - r.below(10) * DAY + (r.below(8) === 0 ? r.below(8) * DAY : 0);
    const to = timeOf(sorted.at(-1)!) + r.below(10) * DAY;
    const written = (time: number) =>
      r.below(3) === 0 ? write(r, isoOf(time), { ...s, time: false }) : isoOf(time);
    period = [written(from), written(to)];
    // Or one calendar month, with the dates outside it that such a file may hold. Without years only a short table:
    // a day a year away from the period is written like one of it, and FR 5 gives it the year of the period.
    if (r.below(3) === 0 && (s.year !== 0 || span <= 90)) {
      const [y, m] = r.pick(dates).split("-").map(Number) as [number, number];
      period = [written(Date.UTC(y, m - 1, 1)), written(Date.UTC(y, m, 0))];
    }
  }

  // A second date column: the posting date in ISO or in the same writing, close or unrelated.
  let other: string[] | undefined;
  if (r.below(3) === 0) {
    const gap = r.pick([0, 2, 4, 9, 45]);
    const iso = r.below(3) !== 0;
    other = dates.map((date) => {
      const moved = isoOf(timeOf(date) + r.below(gap + 1) * DAY);
      return iso ? moved : write(r, moved, s);
    });
  }
  const columns: DatesInput["columns"] = [
    { cells: rows.map((row) => row.text) },
    ...(other ? [{ cells: other }] : []),
  ];
  return { s, rows, input: { columns, uploadedOn: UPLOADED, ...(period ? { period } : {}) } };
}

describe("random date columns", () => {
  it("ENG-04@engine FR 1: a proven date is the true one and no broken cell is read", () => {
    const tally = { proven: 0, open: 0, conflicting: 0, unread: 0, typoProof: 0, answered: 0 };
    const wrong: string[] = [];
    for (let seed = 1; seed <= RUNS; seed++) {
      const r = random(seed);
      const { s, rows, input } = table(r);
      const decision = decideDates(input);
      const column = decision.columns[0]!;
      const swapped = rows.some((row) => row.kind === "swapped");
      const check = (from: typeof column, label: string) => {
        for (const row of rows) {
          const { reading, marks } = readDateCell(from, row.text);
          if (reading.kind !== "value") {
            if (row.kind === "date") tally.unread++;
            continue;
          }
          const fail = () => {
            // Marked: a person reviews the column (FR 7) or sees the date outside the period (FR 3).
            if (marks.includes("conflicting-orders") || marks.includes("outside-period")) return;
            wrong.push(`${seed} ${label} ${row.kind} ${row.text} -> ${reading.value} meant ${row.truth}`);
          };
          if (row.kind === "broken" || row.kind === "empty") {
            // FR 7 reads a cell with one reading in a contradicting column, under a mark.
            if (marks.includes("conflicting-orders")) continue;
            wrong.push(`${seed} ${label} read a broken cell ${JSON.stringify(row.text)} -> ${reading.value}`);
          } else if (reading.value !== row.truth) {
            // A cell in the other order that fits the column, and a typo that is the only proof, cannot be told.
            if (row.kind === "swapped") continue;
            // FR 1 takes one value with one order as proof, so a typo in that place decides the column.
            if (swapped && from.rule.because === "one-reading" && from.rule.value !== s.order)
              tally.typoProof++;
            else fail();
          } else tally[label as "proven"]++;
        }
      };
      if (column.review) {
        tally.conflicting++;
        check(column, "proven");
      } else if (column.rule.basis === "open") {
        tally.open++;
        check(column, "proven");
        const answered = answerDateOrder(decision, s.order).columns[0]!;
        if (answered.rule.basis === "person") check(answered, "answered");
      } else check(column, "proven");
    }
    if (process.env.PROPERTY_RUNS) console.log(tally, wrong.length, wrong.slice(0, 40));
    expect(wrong.slice(0, 10)).toEqual([]);
    expect(tally.proven).toBeGreaterThan(RUNS);
    expect(tally.answered).toBeGreaterThan(RUNS / 10);
  }, 600_000);
});
