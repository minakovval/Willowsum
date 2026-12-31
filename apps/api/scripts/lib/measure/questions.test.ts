/**
 * The questions of the card on the working group and on small invented layouts, against
 * `import-corpus/questions-baseline.json` (wave-22.md №16). Worse in any file is red; better asks for the baseline to
 * be updated: `WS_QUESTIONS_BASELINE=write pnpm exec vitest run scripts/lib/measure/questions.test.ts`, which keeps the
 * plan rows (`rows`) and is refused while anything is worse. All layouts are SYNTHETIC.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { prettyJson } from "../corpus/json.ts";
import { checkCorpus, NAMED_GROUPS } from "./marks.ts";
import {
  checkQuestions,
  isPrinted,
  measureQuestions,
  pack,
  questionsOf,
  rewriteQuestions,
  textOf,
  totalsLine,
  unpack,
  walk,
  type Ask,
  type FileQuestions,
  type Question,
  type Step,
  type StoredEntry,
  type Walked,
} from "./questions.ts";
import type { ReadOperation } from "./reading.ts";

const corpus = fileURLToPath(new URL("../../../import-corpus/", import.meta.url));
const baselinePath = `${corpus}questions-baseline.json`;
const WRITE = !process.env.CI && process.env.WS_QUESTIONS_BASELINE === "write";

const openSet = (): Walked[] =>
  checkCorpus(`${corpus}files`)
    .files.filter((f) => NAMED_GROUPS.has(f.group))
    .map((truth) => {
      const { account, previousStatement, memory, uploadDate } = truth.conditions;
      const bytesOf = (name: string) => new Uint8Array(readFileSync(`${corpus}files/${name}`));
      return {
        name: truth.file,
        bytes: bytesOf(truth.file),
        ...(truth.encoding === undefined ? {} : { encoding: truth.encoding }),
        truth,
        input: {
          accountKind: account?.kind ?? null,
          previousStatement: previousStatement === null ? null : bytesOf(previousStatement),
          memory,
          uploadDate,
        },
      };
    });

/** A layout: the lines of the file, and «date amount currency» of each operation it holds. */
type Layout = readonly [name: string, lines: readonly string[], rows: readonly string[]];

const LAYOUTS: readonly Layout[] = [
  // Direction told by a word in a type column.
  [
    "uk-type-words.csv",
    ["Дата;Тип;Сума;Опис", "02.03.2026;Витрата;120,50;Кава", "04.03.2026;Дохід;900,00;Оплата"],
    ["2026-03-02 -120.50 UAH", "2026-03-04 900.00 UAH"],
  ],
  [
    "en-type-words.csv",
    [
      "Date,Type,Amount,Description",
      "2026-03-14,Payment,42.10,Grocer",
      "2026-03-16,Deposit,800.00,Salary",
      "2026-03-19,Payment,9.90,Cafe",
    ],
    ["2026-03-14 -42.10 USD", "2026-03-16 800.00 USD", "2026-03-19 -9.90 USD"],
  ],
  [
    "en-sale-return.csv",
    [
      "Date,Type,Amount,Description",
      "2026-03-14,Sale,42.10,Grocer",
      "2026-03-16,Return,8.00,Grocer",
      "2026-03-19,Sale,9.90,Cafe",
    ],
    ["2026-03-14 -42.10 USD", "2026-03-16 8.00 USD", "2026-03-19 -9.90 USD"],
  ],
  [
    "uk-type-unknown.csv",
    ["Дата;Вид;Сума;Опис", "14.03.2026;Зняття;500,00;Банкомат", "16.03.2026;Зачислення;900,00;Оплата"],
    ["2026-03-14 -500.00 UAH", "2026-03-16 900.00 UAH"],
  ],
  // Signs.
  [
    "en-plus-only-income.csv",
    [
      "Date,Description,Amount",
      "2026-03-14,Grocer,42.10",
      "2026-03-16,Salary,+800.00",
      "2026-03-19,Cafe,9.90",
    ],
    ["2026-03-14 -42.10 USD", "2026-03-16 800.00 USD", "2026-03-19 -9.90 USD"],
  ],
  [
    "uk-mixed-signs.csv",
    ["Дата;Опис;Сума", "14.03.2026;Кава;-120,50", "16.03.2026;Повернення;+40,00", "19.03.2026;Таксі;-90,00"],
    ["2026-03-14 -120.50 UAH", "2026-03-16 40.00 UAH", "2026-03-19 -90.00 UAH"],
  ],
  [
    "en-no-signs.csv",
    ["Date,Description,Amount", "2026-03-14,Grocer,42.10", "2026-03-19,Cafe,9.90"],
    ["2026-03-14 -42.10 USD", "2026-03-19 -9.90 USD"],
  ],
  // Two columns of money.
  [
    "uk-debit-credit.csv",
    ["Дата;Опис;Дебет;Кредит", "14.03.2026;Кава;120,50;", "16.03.2026;Зарплата;;900,00"],
    ["2026-03-14 -120.50 UAH", "2026-03-16 900.00 UAH"],
  ],
  [
    "en-debit-credit.csv",
    ["Date,Description,Debit,Credit", "2026-03-14,Grocer,42.10,", "2026-03-16,Salary,,800.00"],
    ["2026-03-14 -42.10 USD", "2026-03-16 800.00 USD"],
  ],
  [
    "uk-expenses-income.csv",
    ["Дата;Опис;Витрати;Надходження", "14.03.2026;Кава;120,50;", "16.03.2026;Зарплата;;900,00"],
    ["2026-03-14 -120.50 UAH", "2026-03-16 900.00 UAH"],
  ],
  // The currency printed in the file.
  [
    "uk-header-sign.csv",
    ["Дата;Опис;Сума, ₴", "14.03.2026;Кава;-120,50", "16.03.2026;Оплата;900,00"],
    ["2026-03-14 -120.50 UAH", "2026-03-16 900.00 UAH"],
  ],
  [
    "en-header-sign.csv",
    ["Date,Description,Amount (€)", "2026-03-14,Grocer,-42.10", "2026-03-16,Salary,800.00"],
    ["2026-03-14 -42.10 EUR", "2026-03-16 800.00 EUR"],
  ],
  [
    "en-header-code.csv",
    ["Date,Description,Amount GBP", "2026-03-14,Grocer,-42.10", "2026-03-16,Salary,800.00"],
    ["2026-03-14 -42.10 GBP", "2026-03-16 800.00 GBP"],
  ],
  [
    "uk-header-word.csv",
    ["Дата;Опис;Сума, грн", "14.03.2026;Кава;-120,50", "16.03.2026;Оплата;900,00"],
    ["2026-03-14 -120.50 UAH", "2026-03-16 900.00 UAH"],
  ],
  [
    "en-sign-in-cells.csv",
    ["Date,Description,Amount", "2026-03-14,Grocer,-£42.10", "2026-03-16,Salary,£800.00"],
    ["2026-03-14 -42.10 GBP", "2026-03-16 800.00 GBP"],
  ],
  [
    "uk-currency-above.csv",
    ["Валюта рахунку: UAH", "", "Дата;Опис;Сума", "14.03.2026;Кава;-120,50", "16.03.2026;Оплата;900,00"],
    ["2026-03-14 -120.50 UAH", "2026-03-16 900.00 UAH"],
  ],
  [
    "en-currency-column.csv",
    ["Date,Description,Amount,Currency", "2026-03-14,Grocer,-42.10,USD", "2026-03-16,Salary,800.00,USD"],
    ["2026-03-14 -42.10 USD", "2026-03-16 800.00 USD"],
  ],
  // Dates.
  [
    "uk-no-year.csv",
    ["Дата;Опис;Сума", "14.03;Кава;-120,50", "16.03;Оплата;900,00"],
    ["2026-03-14 -120.50 UAH", "2026-03-16 900.00 UAH"],
  ],
  [
    "en-no-year-period.csv",
    [
      "Statement period: 2025-12-20 - 2026-01-10",
      "",
      "Date,Description,Amount",
      "28 Dec,Grocer,-42.10",
      "05 Jan,Salary,800.00",
    ],
    ["2025-12-28 -42.10 USD", "2026-01-05 800.00 USD"],
  ],
  [
    "en-order-open.csv",
    ["Date,Description,Amount", "03/04/2026,Grocer,-42.10", "05/04/2026,Salary,800.00"],
    ["2026-04-03 -42.10 USD", "2026-04-05 800.00 USD"],
  ],
  [
    "uk-two-dates.csv",
    [
      "Дата операції;Дата обробки;Опис;Сума",
      "14.03.2026;15.03.2026;Кава;-120,50",
      "16.03.2026;17.03.2026;Оплата;900,00",
    ],
    ["2026-03-14 -120.50 UAH", "2026-03-16 900.00 UAH"],
  ],
  // What is hard to tell apart.
  [
    "en-two-amounts.csv",
    ["Date,Description,Value A,Value B", "2026-03-14,Grocer,-42.10,-1.00", "2026-03-16,Salary,800.00,2.00"],
    ["2026-03-14 -42.10 USD", "2026-03-16 800.00 USD"],
  ],
  [
    "uk-amount-balance.csv",
    ["Дата;Опис;Сума;Залишок", "14.03.2026;Кава;-120,50;879,50", "16.03.2026;Оплата;900,00;1779,50"],
    ["2026-03-14 -120.50 UAH", "2026-03-16 900.00 UAH"],
  ],
  [
    "en-pipe.txt",
    ["Date|Description|Amount", "2026-03-14|Grocer, Main; 2|-42.10", "2026-03-16|Salary|800.00"],
    ["2026-03-14 -42.10 USD", "2026-03-16 800.00 USD"],
  ],
];

const synthetic = (): Walked[] =>
  LAYOUTS.map(([name, lines, rows]) => ({
    name,
    bytes: new TextEncoder().encode(`${lines.join("\n")}\n`),
    truth: {
      rows: rows.map((row) => {
        const [date, amount, currency] = row.split(" ") as [string, string, string];
        return { date, amount, currency };
      }),
    },
    // Into an account that holds money, as most uploads go.
    input: { accountKind: "current", previousStatement: null, memory: null, uploadDate: "2026-04-10" },
  }));

type Sets = Readonly<Record<"open" | "synthetic", Readonly<Record<string, StoredEntry>>>>;
const stored = (): Sets => JSON.parse(readFileSync(baselinePath, "utf8")) as Sets;
const each = <A, B>(of: Readonly<Record<string, A>>, to: (a: A) => B): Record<string, B> =>
  Object.fromEntries(Object.entries(of).map(([file, a]) => [file, to(a)]));

async function against(set: keyof Sets, files: readonly Walked[]): Promise<string[]> {
  const now = await measureQuestions(files);
  console.log(totalsLine(set, now));
  const base = stored();
  const known = each(base[set], unpack);
  if (!WRITE) return checkQuestions(known, now);
  const { refused, written } = rewriteQuestions(known, now);
  if (refused.length === 0) writeFileSync(baselinePath, prettyJson({ ...base, [set]: each(written, pack) }));
  return [...refused];
}

describe("the questions of the card, as committed", () => {
  it(
    "ENG-12@engine FR 2: the working group is no worse than the baseline",
    { timeout: 120_000 },
    async () => {
      expect(await against("open", openSet())).toEqual([]);
    },
  );

  it(
    "ENG-12@engine FR 15: the invented layouts are no worse than the baseline",
    { timeout: 60_000 },
    async () => {
      expect(await against("synthetic", synthetic())).toEqual([]);
    },
  );
});

const truth = { rows: [{ date: "2026-03-02", amount: "-10.00", currency: "UAH" }] };
const op = (over: Partial<ReadOperation> = {}): ReadOperation => ({
  date: "2026-03-02",
  amount: "-10.00",
  currency: "UAH",
  account: null,
  description: "",
  declined: false,
  covers: [],
  ...over,
});
const ask = (field: string, ...codes: string[]): Question => ({
  field,
  place: "0",
  variants: codes.map((encoding) => ({ encoding })),
});
/** A fake engine: the step by the answer given, «» before any. */
const engine =
  (steps: Record<string, Partial<Step>>): Ask =>
  (answers) => ({ refused: false, open: [], operations: [op()], ...steps[answers.encoding ?? ""] });
const good: FileQuestions = {
  questions: 0,
  contradicted: [],
  currency: null,
  noAnswer: [],
  wrong: [],
  notRead: false,
};
const measured = (steps: Record<string, Partial<Step>>, text = "UAH"): FileQuestions =>
  questionsOf(truth, text, engine(steps));
const red = (steps: Record<string, Partial<Step>>, text?: string): string[] =>
  checkQuestions({ "a.csv": good }, { "a.csv": measured(steps, text) });

describe("the checker of the questions, on fake engines", () => {
  it("ENG-12@engine FR 4: one more question in a file is red", () => {
    expect(red({ "": { open: [ask("direction", "a")] } })).toEqual(["a.csv: questions 0 → 1"]);
  });

  it("ENG-12@engine FR 13: a first variant that leads to a wrong sum is red", () => {
    const steps = { "": { open: [ask("amount", "a", "b")] }, a: { operations: [op({ amount: "-11.00" })] } };
    expect(red(steps)).toContain("a.csv: first variant contradicts the truth: amount");
  });

  it("ENG-12@engine FR 13: the truth is never an answer: only the first variant is pressed", () => {
    const steps = { "": { open: [ask("amount", "a", "b")] }, a: { operations: [op({ amount: "-11.00" })] } };
    expect(walk(engine(steps)).asked).toEqual([{ field: "amount", variant: 0 }]);
  });

  it("ENG-12@engine FR 13: a printed currency that the first variant does not give is red", () => {
    const steps = { "": { open: [ask("currency", "a")] }, a: { operations: [op({ currency: "USD" })] } };
    expect(red(steps)).toContain("a.csv: printed currency offered first → not-first");
    expect(measured(steps, "no sign here").currency).toBeNull();
  });

  it("ENG-12@engine FR 13: a printed currency that is not noticed is red", () => {
    expect(red({ "": { operations: [op({ currency: null })] } }, "Сума, ₴")).toEqual([
      "a.csv: printed currency offered first → unnoticed",
    ]);
  });

  it.each([
    ["has no variant", { "": { open: [ask("delimiter")] } }],
    [
      "has only refused variants",
      { "": { open: [ask("delimiter", "a", "b")] }, a: { refused: true }, b: { refused: true } },
    ],
    ["asks the same again", { "": { open: [ask("delimiter", "a")] }, a: { open: [ask("delimiter", "a")] } }],
  ])("ENG-12@engine FR 13: a question that %s is red", (_, steps) => {
    expect(red(steps)).toEqual([
      "a.csv: questions 0 → 1",
      "a.csv: question with no working answer: delimiter",
    ]);
  });

  it("ENG-12@engine FR 13: a first variant that does not work, with a second that does, is red", () => {
    const steps = { "": { open: [ask("state", "a", "b")] }, a: { refused: true } };
    expect(red(steps)).toContain("a.csv: first variant contradicts the truth: state");
  });

  it("ENG-12@engine FR 13: a wrong value with no question about it, and a file not read, are red", () => {
    expect(red({ "": { operations: [op({ date: "2026-03-03" })] } })).toEqual([
      "a.csv: wrong value nobody asked about: date",
    ]);
    expect(red({ "": { refused: true } })).toContain("a.csv: not read true");
  });

  it("ENG-12@engine FR 4: an improvement asks for the baseline; a rewrite keeps the plan rows", () => {
    const was = { ...good, questions: 2, noAnswer: ["delimiter"], rows: "№18" };
    const now = { ...good, questions: 1, noAnswer: ["delimiter"] };
    expect(checkQuestions({ "a.csv": was }, { "a.csv": now })).toEqual([
      "a.csv: questions 2 → 1 — update the baseline",
    ]);
    expect(rewriteQuestions({ "a.csv": was }, { "a.csv": now })).toEqual({
      refused: [],
      written: { "a.csv": { ...now, rows: "№18" } },
    });
    expect(rewriteQuestions({ "a.csv": now }, { "a.csv": was }).refused).toEqual(["a.csv: questions 1 → 2"]);
  });

  it("ENG-12@engine FR 4: the baseline holds only what differs from the default", () => {
    const full = {
      questions: 2,
      contradicted: ["amount"],
      currency: "not-first" as const,
      noAnswer: ["delimiter"],
      wrong: ["date" as const],
      notRead: true,
      rows: "№18",
    };
    expect(pack(good)).toBe(0);
    expect(unpack(pack(good))).toEqual(good);
    expect(unpack(2)).toEqual({ ...good, questions: 2 });
    expect(unpack({ questions: 2 })).toEqual({ ...good, questions: 2 });
    expect(pack(full)).toEqual(full);
    expect(unpack(pack(full))).toEqual(full);
    expect(() => unpack({ questions: 0, wrnog: ["date"] } as StoredEntry)).toThrow("no key «wrnog»");
  });

  it("ENG-12@engine FR 4: a known defect names its plan row", () => {
    const entry = { ...good, currency: "unnoticed" as const };
    expect(checkQuestions({ "a.csv": entry }, { "a.csv": entry })).toEqual([
      "a.csv: a known defect with no plan row in the baseline",
    ]);
  });

  it("ENG-12@engine FR 13: a currency is printed by its code, sign or word, and by no piece of a word", () => {
    expect(["Сума, грн", "Amount (₴)", "UAH"].map((text) => isPrinted("UAH", text))).toEqual([
      true,
      true,
      true,
    ]);
    expect(isPrinted("SEK", "Description, desk")).toBe(false);
    expect(textOf(new TextEncoder().encode("a;b"))).toBe("a;b");
  });
});
