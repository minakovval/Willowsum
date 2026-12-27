// Generated statements with a known truth for the silent errors of money: a balance printed as a size beside a column
// of «DR»/«CR», and a fee whose currency is known, unknown or not printed. Synthetic only.
import { day, input, money } from "./fixtures.test-helper.ts";
import { searchTable, type SearchResult } from "./search.ts";

/** A small seeded generator (mulberry32): the same seed makes the same file. */
function random(seed: number): (below: number) => number {
  let state = seed >>> 0;
  return (below) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

export interface MoneyFile {
  readonly cells: string[][];
  /** Signed, in cents, in the order of the rows. */
  readonly truth: readonly number[];
  /** Nothing in the file is out of the ordinary: it must be read in full. */
  readonly ordinary: boolean;
  /** A column says the currency of the amounts. */
  readonly currency: boolean;
  /** Rows whose fee prints a currency the engine does not know, where the others do not. */
  readonly strange: readonly number[];
  /** The account is overdrawn and no amount and no balance prints a sign, a side or a mark. */
  readonly silent: boolean;
  readonly shape: string;
}

/** How a bank writes the mark of a balance: overdrawn, else. */
const BESIDE = [
  ["DR", "CR"],
  ["DR.", "CR."],
  ["OD", ""],
  ["D", "C"],
] as const;
const UNKNOWN = ["RMB", "NIS", "CNH", "₿", "DEM"] as const;

export function generate(seed: number): MoneyFile {
  const next = random(seed);
  const count = 9 + next(9);
  const overdrawn = next(2) === 0;
  const amounts = (["signed", "sizes", "marked", "with-plus", "pair"] as const)[next(5)]!;
  const balanceSigned = next(2) === 0;
  const beside = (["none", "after", "before"] as const)[next(3)]!;
  const currency = next(3) === 0;
  const fee = next(2) === 0;
  const feeCurrency = fee ? (["absent", "known", "unknown", "one-unknown"] as const)[next(4)]! : "absent";
  const unknown = UNKNOWN[next(UNKNOWN.length)]!;
  const [debit, credit] = BESIDE[next(BESIDE.length)]!;
  const flow = (["mixed", "mixed", "mixed", "income", "spending"] as const)[next(5)]!;
  // From a small start the balance crosses zero.
  const small = next(5) === 0;
  let left = (overdrawn ? -1 : 1) * (small ? 30_000 : 90_000_000);
  let below = false;
  const truth: number[] = [];
  const rows = Array.from({ length: count }, (_, i) => {
    const size = 1 + next(i % 4 ? 20_000 : 90_000);
    const comes = flow === "mixed" ? i % 3 === 2 || next(5) === 0 : flow === "income";
    const cents = comes ? size : -size;
    const charged = fee ? 50 + next(500) : 0;
    left += cents - charged;
    below ||= left < 0;
    // What the account moves by: the fee is beside the amount.
    truth.push(cents - charged);
    const printed = money(balanceSigned ? left : Math.abs(left));
    const mark = left < 0 ? debit : credit;
    const code = feeCurrency === "known" ? "EUR" : feeCurrency === "unknown" ? unknown : i ? "EUR" : unknown;
    return [
      day(i),
      `Shop ${i}`,
      ...(amounts === "pair"
        ? [cents < 0 ? money(size) : "", cents < 0 ? "" : money(size)]
        : [(amounts === "with-plus" && cents > 0 ? "+" : "") + money(amounts === "signed" ? cents : size)]),
      ...(amounts === "marked" ? [cents < 0 ? "DR" : "CR"] : []),
      ...(currency ? ["EUR"] : []),
      ...(beside === "before" ? [mark, printed] : beside === "after" ? [printed, mark] : [printed]),
      ...(fee ? [money(charged)] : []),
      ...(feeCurrency === "absent" ? [] : [code]),
    ];
  });
  const header = [
    "Date",
    "Text",
    ...(amounts === "pair" ? ["Debit", "Credit"] : ["Amount"]),
    ...(amounts === "marked" ? ["Dr/Cr"] : []),
    ...(currency ? ["Currency"] : []),
    ...(beside === "before"
      ? ["Balance Dr/Cr", "Balance"]
      : beside === "after"
        ? ["Balance", "Dr/Cr"]
        : ["Balance"]),
    ...(fee ? ["Fee"] : []),
    ...(feeCurrency === "absent" ? [] : ["Fee currency"]),
  ];
  const bare =
    amounts === "sizes" ||
    (amounts === "signed" && flow === "income") ||
    (amounts === "with-plus" && flow === "spending");
  const signs = balanceSigned || !overdrawn;
  return {
    cells: [header, ...rows],
    truth,
    ordinary:
      signs &&
      beside === "none" &&
      /signed|marked|pair/.test(amounts) &&
      feeCurrency !== "one-unknown" &&
      flow === "mixed" &&
      !small,
    currency,
    strange: feeCurrency === "one-unknown" ? [0] : [],
    silent: below && !balanceSigned && beside === "none" && bare,
    shape: `${overdrawn ? "overdrawn" : "money"} ${amounts} balance ${balanceSigned ? "signed" : "size"} ${beside} ${beside === "none" ? "" : debit} ${flow}${small ? " small" : ""} fee ${fee ? feeCurrency : "none"}${currency ? " currency" : ""} ${count}`,
  };
}

export interface Verdict {
  /**
   * (a) an amount told without a mark that is not the true one; (b) a currency that no column of the amounts gave, or
   * another one; (c) an unknown currency of a fee with no mark; (d) an ordinary file not read in full.
   */
  readonly failures: readonly string[];
  readonly proven: boolean;
}

/** Such a file says the opposite of the truth and nothing in it tells so: it is not judged. */
export const judged = ({ silent }: MoneyFile): boolean => !silent;

export function judgeFile(file: MoneyFile): Verdict {
  const result: SearchResult = searchTable(input(file.cells));
  const operations = result.reading?.operations ?? [];
  const failures: string[] = [];
  const cents = (value: number) => money(value).replace(",", ".");
  operations.forEach((operation, i) => {
    const { amount, currency, marks } = operation;
    if (amount && marks.length === 0 && amount.toFixed(2) !== cents(file.truth[i]!)) failures.push(`a ${i}`);
    if (currency !== null && !(file.currency && currency === "EUR")) failures.push(`b ${i}`);
    if (file.strange.includes(i) && amount && !marks.includes("fee-unchecked")) failures.push(`c ${i}`);
  });
  const told = result.money?.currency;
  if (told?.value && !(file.currency && told.value === "EUR")) failures.push("b file");
  const proven =
    result.open.length === 0 &&
    result.chain === "holds" &&
    operations.length === file.truth.length &&
    operations.every(({ amount }, i) => amount?.toFixed(2) === cents(file.truth[i]!));
  if (file.ordinary && !proven) failures.push("d not read");
  return { failures, proven };
}
