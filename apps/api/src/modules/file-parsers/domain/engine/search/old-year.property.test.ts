// Random statements with a known truth (ENG-04 edge cases 10-13): a file whose year must be asked never passes without the
// question, another one never gets it, and the answer changes nothing else. A year of two digits is asked when the latest
// date is more than 6 years before the upload, one of four digits when it is more than 7 and at most 9. A recent line of
// 0,00 and a year the person named for dates without one change neither. PROPERTY_RUNS raises the number of files for a
// heavy run.
import { describe, expect, it } from "vitest";

import { money, search } from "./fixtures.test-helper.ts";

const RUNS = Number(process.env.PROPERTY_RUNS ?? 150);
const DAY = 86_400_000;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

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
  return {
    below,
    chance: (n: number) => below(n) === 0,
    pick: <T>(l: readonly T[]): T => l[below(l.length)]!,
  };
}

const iso = (time: number) => new Date(time).toISOString().slice(0, 10);

function file(seed: number) {
  const r = random(seed);
  const uploadedOn = iso(Date.UTC(2026, r.below(12), 1 + r.below(28)));
  const [year, month, day] = uploadedOn.split("-").map(Number) as [number, number, number];
  const [six, seven, nine] = [6, 7, 9].map((back) => Date.UTC(year - back, month - 1, day)) as [
    number,
    number,
    number,
  ];
  // Often at a bound itself, else anything from a recent file to beyond the last bound.
  const latest = r.chance(3)
    ? r.pick([six, seven, nine]) + (r.below(5) - 2) * DAY
    : Date.UTC(year, month - 1, day) - r.below(3700) * DAY;
  const count = 2 + r.below(12);
  const span = r.pick([0, 40, 400, 1500]);
  const times = Array.from({ length: count }, (_, i) => (i === count - 1 ? 0 : r.below(span + 1)))
    .sort((a, b) => b - a)
    .map((back) => latest - back * DAY);
  const style = r.pick(["full", "short", "iso", "name"] as const);
  const gaps = r.chance(4);
  // Some dates without their year, which the person then names; the latest one is printed whole.
  const named = style === "name" && r.chance(2);
  const written = times.map((time, i) => {
    if (gaps && i < count - 1 && r.chance(4)) return null;
    return iso(time);
  });
  const yearless = written.map((_, i) => named && i < count - 1 && r.chance(3));
  const text = (value: string | null, short = false) => {
    if (value === null) return "";
    const [y, m, d] = value.split("-") as [string, string, string];
    if (style === "iso") return value;
    if (style === "name") return `${d} ${MONTHS[Number(m) - 1]}${short ? "" : ` ${y}`}`;
    return `${d}.${m}.${style === "short" ? y.slice(2) : y}`;
  };
  const form = r.pick(["signed", "pair", "marks"] as const);
  const before = r.chance(5);
  const sparse = r.chance(4);
  const debt = r.chance(6);
  let balance = 100_000;
  const rows = written.map((date, i) => {
    const value = 1 + r.below(20_000);
    const coming = form === "pair" && i < 2 ? i === 0 : r.chance(4);
    const amount = coming ? value : -value;
    const previous = balance;
    balance += debt ? -amount : amount;
    const printed = sparse && r.chance(3) ? "" : money(before ? previous : balance);
    const size = money(value);
    const figures =
      form === "signed"
        ? [money(amount)]
        : form === "pair"
          ? coming
            ? ["", size]
            : [size, ""]
          : [size, coming ? "CR" : "DR"];
    return [text(date, yearless[i]), `Shop ${i}`, ...figures, printed];
  });
  // A line that moves no money, dated at the upload.
  const zero = r.chance(3);
  if (zero) {
    const nothing = form === "signed" ? ["0,00"] : form === "pair" ? ["0,00", ""] : ["0,00", "DR"];
    rows.push([text(uploadedOn), "Fee", ...nothing, money(balance)]);
  }
  const header =
    form === "signed"
      ? ["Date", "Text", "Amount", "Balance"]
      : form === "pair"
        ? ["Date", "Text", "Debit", "Credit", "Balance"]
        : ["Date", "Text", "Amount", "Type", "Balance"];
  const newest = r.chance(2);
  return {
    cells: [header, ...(newest ? rows.reverse() : rows)],
    uploadedOn,
    latest: iso(latest),
    old: style === "short" ? latest < six : latest < seven && latest >= nine,
    zero,
    year: yearless.includes(true) ? year : null,
  };
}

describe("random old and recent files", () => {
  it("ENG-04@engine, edge case 10: no old file passes silently, no other file is asked", () => {
    const failures: string[] = [];
    let asked = 0;
    let quiet = 0;
    let undated = 0;
    const seen = { zero: 0, named: 0 };
    for (let seed = 1; seed <= RUNS; seed++) {
      const made = file(seed);
      const more = { uploadedOn: made.uploadedOn, balanceMeans: null };
      let answers: NonNullable<Parameters<typeof search>[1]>["answers"] = { table: 1 };
      let result = search(made.cells, more);
      // Two digits of a year leave the order open, a date without one the year: the person answers them first.
      if (result.open.some((open) => open.field === "date-order"))
        result = search(made.cells, { ...more, answers: (answers = { ...answers, dateOrder: "dmy" }) });
      const named = made.year !== null && result.open.some((open) => open.field === "year");
      if (named)
        result = search(made.cells, { ...more, answers: (answers = { ...answers, year: made.year! }) });
      const fields = result.open.flatMap((open) => (open.field === "old-year" ? [open] : []));
      // While the order or the main date is open nothing is read, and the file is not settled anyway.
      if (!result.mainDates) {
        undated++;
        if (result.open.length === 0) failures.push(`${seed}: no dates and nothing asked`);
        continue;
      }
      if (made.old && fields.length === 1) asked++;
      else if (!made.old && fields.length === 0) quiet++;
      else failures.push(`${seed}: old ${made.old}, asked ${fields.length}, latest ${made.latest}`);
      if (made.old && made.zero) seen.zero++;
      if (made.old && named) seen.named++;
      const [field] = fields;
      if (!field) continue;
      if (field.date !== made.latest) failures.push(`${seed}: example ${field.date}, latest ${made.latest}`);
      const answered = search(made.cells, { ...more, answers: { ...answers, oldYear: field.year } });
      const others = result.open.filter((open) => open.field !== "old-year");
      if (JSON.stringify(answered) !== JSON.stringify({ ...result, open: others }))
        failures.push(`${seed}: the answer changed more than the question`);
    }
    if (process.env.PROPERTY_RUNS)
      process.stdout.write(`asked ${asked}, quiet ${quiet}, undated ${undated}\n`);
    expect(failures.slice(0, 5)).toEqual([]);
    expect(asked).toBeGreaterThan(RUNS / 10);
    expect(quiet).toBeGreaterThan(RUNS / 10);
    expect(Math.min(seen.zero, seen.named)).toBeGreaterThan(RUNS / 100);
  }, 600_000);
});
