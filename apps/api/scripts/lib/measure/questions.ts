/**
 * The questions of the card, met as a person who presses the first variant of every blocking one (ENG-12@engine FR 13,
 * wave-22.md №16). The truth is never put into an answer: it only says afterwards what was wrong. Per file: how many
 * questions there are, which first variants contradict the truth, whether a printed currency is offered first, which
 * questions have no working answer, and which values are wrong with nothing asked about them. Each is kept in a
 * baseline with the ratchet of `gate.ts`: worse is red, better asks for a rewrite.
 */
import type { EngineAnswers } from "../../../src/modules/file-parsers/application/index.ts";
import { readWorkbook } from "../../../src/modules/file-parsers/domain/engine/index.ts";
import { zlibUnzip } from "../../../src/modules/file-parsers/adapters/excel/unzip.ts";
import { FIELD_COVERS, merged, nextSession, UNCOUNTED, type Attempt, type FieldName } from "./engine-next.ts";
import { judge, type Truth } from "./judge.ts";
import type { EngineInput, Property, ReadOperation } from "./reading.ts";

export interface Question {
  readonly field: string;
  /** Tells the question from another of the same field. */
  readonly place: string;
  /** The answers of each variant, the first one first. */
  readonly variants: readonly EngineAnswers[];
}

export interface Step {
  readonly refused: boolean;
  /** The blocking questions of the card. */
  readonly open: readonly Question[];
  readonly operations: readonly ReadOperation[];
}

export type Ask = (answers: EngineAnswers) => Step;

/** An attempt of the new engine as a step of the walk. */
export function stepOf({ reading, engine }: Attempt): Step {
  if (!reading.read || !engine) return { refused: true, open: [], operations: [] };
  return {
    refused: false,
    operations: reading.operations,
    open: engine.open
      .filter((f) => f.blocks && !UNCOUNTED.has(f.field))
      .map((f) => ({
        field: f.field,
        place: JSON.stringify([f.table, f.tables ?? null, f.block, f.example]),
        variants: f.variants.map((v) => v.answers),
      })),
  };
}

export type CurrencyMiss = "not-first" | "unnoticed";

export interface FileQuestions {
  /** Questions until the file is ready; with no working answer left, those answered and those left. */
  readonly questions: number;
  /** Fields whose first variant does not work, or leads to a reading wrong in what the field is about. */
  readonly contradicted: readonly string[];
  readonly currency: CurrencyMiss | null;
  /** Fields left with no variant, or with variants that are all refused or ask the same again. */
  readonly noAnswer: readonly string[];
  /** Properties wrong in the ready reading that no question asked was about; currency is told above. */
  readonly wrong: readonly Property[];
  readonly notRead: boolean;
}

/** More answers than any card has: what is still open then is counted as left. */
const MAX_STEPS = 12;

const same = (a: Question, b: Question): boolean =>
  a.field === b.field && a.place === b.place && JSON.stringify(a.variants) === JSON.stringify(b.variants);

interface Press {
  readonly question: Question;
  readonly variant: number;
  readonly answers: EngineAnswers;
  readonly step: Step;
}

/** The first open question that some variant settles, with the first such variant. */
function press(read: Ask, answers: EngineAnswers, open: readonly Question[]): Press | null {
  for (const question of open)
    for (const [variant, more] of question.variants.entries()) {
      const next = merged(answers, more);
      const step = read(next);
      if (!step.refused && !step.open.some((q) => same(q, question)))
        return { question, variant, answers: next, step };
    }
  return null;
}

export interface Walk {
  readonly asked: readonly { readonly field: string; readonly variant: number }[];
  readonly left: readonly string[];
  readonly last: Step;
}

export function walk(read: Ask): Walk {
  let answers: EngineAnswers = {};
  let last = read(answers);
  const asked: { field: string; variant: number }[] = [];
  while (!last.refused && last.open.length > 0 && asked.length < MAX_STEPS) {
    const pressed = press(read, answers, last.open);
    if (!pressed) break;
    asked.push({ field: pressed.question.field, variant: pressed.variant });
    ({ answers, step: last } = pressed);
  }
  return { asked, left: last.open.map((q) => q.field), last };
}

/** Signs and words a currency is printed as, besides its code and the signs of `Intl`. */
const WORDS: Readonly<Record<string, RegExp>> = {
  UAH: /₴|грн|гривн|гривен/iu,
  EUR: /€|євро|евро|\beuros?\b/iu,
  USD: /\$|долар|доллар|\bdollars?\b/iu,
  GBP: /£/u,
  PLN: /zł|злот/iu,
};

export function isPrinted(code: string, text: string): boolean {
  if (new RegExp(`(?<![A-Za-z])${code}(?![A-Za-z])`, "u").test(text) || WORDS[code]?.test(text)) return true;
  const sign = new Intl.NumberFormat("en", {
    style: "currency",
    currency: code,
    currencyDisplay: "narrowSymbol",
  })
    .formatToParts(0)
    .find((p) => p.type === "currency")!.value;
  // A sign of letters («kr», «L») is a piece of any word.
  return !/\p{L}/u.test(sign) && text.includes(sign);
}

/** Everything a person sees as text in the file: of a book, its sheet names, cells and number formats. */
export function textOf(bytes: Uint8Array, encoding = "utf-8"): string {
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b)
    return new TextDecoder(encoding.replace("-bom", "")).decode(bytes);
  const book = readWorkbook(bytes, zlibUnzip);
  if (book.kind === "refused") throw new Error(`the book does not read: ${book.reason}`);
  return JSON.stringify([
    book.sheets.map((sheet) => [sheet.name, sheet.records.map((r) => r.cells)]),
    book.styles,
  ]);
}

export type MarkedTruth = Truth & { readonly accountCurrency?: string };

export function questionsOf(truth: MarkedTruth, text: string, read: Ask): FileQuestions {
  const { asked, left, last } = walk(read);
  const ready = !last.refused && left.length === 0;
  const errors = new Set<Property>(
    last.refused
      ? []
      : judge(truth, {
          read: true,
          operations: last.operations.map((o) => ({ ...o, covers: [], unproven: [] })),
          covers: [],
          outcome: "none",
          balance: "no-balances",
          offered: null,
        }).silent,
  );
  const coversOf = (field: string): readonly Property[] => {
    if (!Object.hasOwn(FIELD_COVERS, field)) throw new Error(`the measure knows no field «${field}»`);
    return FIELD_COVERS[field as FieldName];
  };
  // An unready reading has holes where a question is left, which contradict nothing.
  const contradicted = asked
    .filter((a) => a.variant > 0 || (ready && coversOf(a.field).some((p) => errors.has(p))))
    .map((a) => a.field);
  const codes = [
    ...new Set(truth.accountCurrency ? [truth.accountCurrency] : truth.rows.map((r) => r.currency)),
  ];
  const currencyAsked = [...asked.map((a) => a.field), ...left].some((f) => coversOf(f).includes("currency"));
  const missed = errors.has("currency") && codes.some((code) => isPrinted(code, text));
  const covered = new Set(asked.flatMap((a) => coversOf(a.field)));
  return {
    questions: asked.length + left.length,
    contradicted: contradicted.sort(),
    currency: missed ? (currencyAsked ? "not-first" : "unnoticed") : null,
    noAnswer: [...left].sort(),
    wrong: ready ? [...errors].filter((p) => p !== "currency" && !covered.has(p)).sort() : [],
    notRead: last.refused,
  };
}

export interface Walked {
  readonly name: string;
  readonly bytes: Uint8Array;
  readonly encoding?: string;
  readonly truth: MarkedTruth;
  readonly input: EngineInput;
}

/** The new engine on each file, with the conditions the other measures give it. */
export async function measureQuestions(files: readonly Walked[]): Promise<Record<string, FileQuestions>> {
  const open = nextSession();
  const out: Record<string, FileQuestions> = {};
  for (const file of files) {
    const session = await open(file.bytes, file.input);
    let first: EngineAnswers | null = {};
    const read: Ask = (answers) => {
      // The walk starts with the reading the session has already made.
      const start = first !== null && Object.keys(answers).length === 0;
      first = null;
      if (session === null) return { refused: true, open: [], operations: [] };
      return stepOf(start ? session.first : session.read(answers));
    };
    out[file.name] = questionsOf(file.truth, textOf(file.bytes, file.encoding), read);
  }
  return out;
}

export interface Entry extends FileQuestions {
  /** The plan rows that fix what is wrong here: kept by hand, over a rewrite. */
  readonly rows?: string;
}

export type QuestionsBaseline = Readonly<Record<string, Entry>>;

/**
 * An entry as the baseline file holds it: the count, and only what differs from a file with nothing to tell. With
 * nothing else to hold, it is the count alone, a plain number.
 */
export type StoredEntry = number | (Pick<Entry, "questions"> & Partial<Omit<Entry, "questions">>);

const EMPTY: Omit<Entry, "questions" | "rows"> = {
  contradicted: [],
  currency: null,
  noAnswer: [],
  wrong: [],
  notRead: false,
};

export function pack(entry: Entry): StoredEntry {
  const told = Object.entries(entry).filter(
    ([key, value]) =>
      key === "questions" || JSON.stringify(value) !== JSON.stringify(EMPTY[key as keyof typeof EMPTY]),
  );
  return told.length === 1 ? entry.questions : (Object.fromEntries(told) as unknown as StoredEntry);
}

/** The defaults filled back in. A key the entry does not have throws: a typo must not read as «no defect». */
export function unpack(stored: StoredEntry): Entry {
  if (typeof stored === "number") return { ...EMPTY, questions: stored };
  for (const key of Object.keys(stored))
    if (key !== "questions" && key !== "rows" && !Object.hasOwn(EMPTY, key))
      throw new Error(`the baseline knows no key «${key}»`);
  return { ...EMPTY, ...stored };
}

/** A file not read asks nothing: it is kept in the baseline and needs no plan row here. */
export const hasDefect = (e: FileQuestions): boolean =>
  e.currency !== null || e.contradicted.length + e.noAnswer.length + e.wrong.length > 0;

const LISTS = [
  ["contradicted", "first variant contradicts the truth"],
  ["noAnswer", "question with no working answer"],
  ["wrong", "wrong value nobody asked about"],
] as const;

/** «a, a, b» minus «a» is «a, b»: each entry counts once. */
function beyond(of: readonly string[], known: readonly string[]): string[] {
  const rest = [...known];
  return of.filter((x) => {
    const at = rest.indexOf(x);
    if (at >= 0) rest.splice(at, 1);
    return at < 0;
  });
}

const CURRENCY_RANK = { "not-first": 1, unnoticed: 2 } as const;
const rank = (c: CurrencyMiss | null): number => (c === null ? 0 : CURRENCY_RANK[c]);

/** What got worse and what got better, file by file. */
export function compareQuestions(
  base: QuestionsBaseline,
  now: Readonly<Record<string, FileQuestions>>,
): { readonly worse: readonly string[]; readonly better: readonly string[] } {
  const worse: string[] = [];
  const better: string[] = [];
  for (const file of Object.keys(base)) if (!now[file]) better.push(`${file}: in the baseline, not measured`);
  for (const [file, is] of Object.entries(now)) {
    const was: Entry | undefined = base[file];
    if (!was) {
      (hasDefect(is) || is.notRead ? worse : better).push(`${file}: not in the baseline`);
      continue;
    }
    if (is.notRead !== was.notRead) (is.notRead ? worse : better).push(`${file}: not read ${is.notRead}`);
    if (is.questions !== was.questions)
      (is.questions > was.questions ? worse : better).push(
        `${file}: questions ${was.questions} → ${is.questions}`,
      );
    if (is.currency !== was.currency)
      (rank(is.currency) > rank(was.currency) ? worse : better).push(
        `${file}: printed currency ${was.currency ?? "offered first"} → ${is.currency ?? "offered first"}`,
      );
    for (const [key, label] of LISTS) {
      for (const x of beyond(is[key], was[key])) worse.push(`${file}: ${label}: ${x}`);
      for (const x of beyond(was[key], is[key])) better.push(`${file}: ${label} fixed: ${x}`);
    }
  }
  return { worse, better };
}

export function checkQuestions(
  base: QuestionsBaseline,
  now: Readonly<Record<string, FileQuestions>>,
): string[] {
  const { worse, better } = compareQuestions(base, now);
  return [
    ...worse,
    ...better.map((line) => `${line} — update the baseline`),
    ...Object.entries(base)
      .filter(([, e]) => hasDefect(e) && !e.rows)
      .map(([file]) => `${file}: a known defect with no plan row in the baseline`),
  ];
}

/** The new baseline, the plan rows kept; refused while anything of a known file is worse. */
export function rewriteQuestions(
  base: QuestionsBaseline,
  now: Readonly<Record<string, FileQuestions>>,
): { readonly refused: readonly string[]; readonly written: QuestionsBaseline } {
  const { worse } = compareQuestions(base, now);
  return {
    refused: worse.filter((line) => Object.keys(base).some((file) => line.startsWith(`${file}: `))),
    written: Object.fromEntries(
      Object.entries(now).map(([file, is]) => {
        const rows = hasDefect(is) ? base[file]?.rows : undefined;
        return [file, rows ? { ...is, rows } : is];
      }),
    ),
  };
}

export function totalsLine(name: string, now: Readonly<Record<string, FileQuestions>>): string {
  const all = Object.values(now);
  const sum = (of: (e: FileQuestions) => number): number => all.reduce((n, e) => n + of(e), 0);
  return [
    `${name}: ${all.length} files`,
    `questions ${sum((e) => e.questions)}`,
    `wrong first variants ${sum((e) => e.contradicted.length)}`,
    `printed currency not first ${sum((e) => (e.currency ? 1 : 0))}`,
    `questions with no working answer ${sum((e) => e.noAnswer.length)}`,
    `wrong and not asked ${sum((e) => e.wrong.length)}`,
    `not read ${sum((e) => (e.notRead ? 1 : 0))}`,
  ].join(" · ");
}
