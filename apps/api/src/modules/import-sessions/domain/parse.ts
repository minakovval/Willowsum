import { move, type BatchState } from "./batch.ts";

/**
 * The parse step's own rules (IMP-01@PoC FR 5, FR 6, FR 10, FR 13, FR 15; IMP-19@PoC FR 3–5): the state of each file's
 * parse, the batch's state once every file is done, and the technical ceiling of parse requests. Pure.
 */
export const PARSE_STATES = ["pending", "parsed", "failed"] as const;
export type ParseState = (typeof PARSE_STATES)[number];

/**
 * The batches a parse may start from: a new one, or one parsed again (FR 21 «повторний розбір») — a batch whose every file
 * was refused too, so a refusal that asks to parse again (`ACCOUNT_BINDING`: save the recipe again) can be followed in the
 * same batch. A failed batch with no accepted file has nothing to parse (409).
 */
const PARSES_FROM: ReadonlySet<BatchState> = new Set(["uploaded", "parsed", "needs-review", "failed"]);

export function takesParse(state: BatchState): boolean {
  return PARSES_FROM.has(state);
}

/**
 * IMP-01@main-flows FR 11: a parse that names its files reads only those, so it is also taken while the batch is «в
 * обробці» (the other files' parses go on).
 */
export function takesNamedParse(state: BatchState): boolean {
  return state === "processing" || PARSES_FROM.has(state);
}

/**
 * The batch's state once no file is pending (FR 6, FR 10, IMP-19 FR 5): every accepted file refused — «не вдалося
 * розібрати»; any file refused, or any parsed file with something to review — «потребує перегляду»; else «розібрано».
 * Null while a file is still pending.
 */
export function batchStateAfterParse(
  files: readonly { readonly state: ParseState; readonly needsReview: boolean }[],
): BatchState | null {
  if (files.length === 0 || files.some((f) => f.state === "pending")) return null;
  if (files.every((f) => f.state === "failed")) return "failed";
  return files.some((f) => f.state === "failed" || f.needsReview) ? "needs-review" : "parsed";
}

/**
 * Parse requests of a space in an hour (#624: `account.status` answers a yes/no question about the recipe's sealed
 * value for each parsed file, so its rate is bounded): four full batches. A technical ceiling, the same for every plan
 * (never 402).
 */
export const PARSE_FILES_PER_HOUR = 200;

/**
 * Why a file of the batch could not be parsed, beyond file-storage's codes (IMP-01 FR 15: the reason in plain words).
 * `ACCOUNT_BINDING`: the recipe's account value could not be opened (fails closed); `FORMAT_NOT_PARSED`: an XLS book (Excel 97–2003) —
 * its reader is a later part; `FILE_MISSING`: the original is gone.
 */
export const PARSE_REFUSALS = {
  // IMP-19@main-flows FR 2, FR 3: the background parse's own ceilings (file-parsers' `PARSE_LIMITS`, 10 min and 2 GiB),
  // not the upload inspection's 60 s / 512 MiB that file-storage's PARSE_TIMEOUT / PARSE_MEMORY name.
  BACKGROUND_PARSE_TIMEOUT: {
    status: 422,
    ceiling: { name: "parseSeconds", limit: 600 },
    message: {
      uk: "Розбір триває занадто довго (понад 10 хв). Розділіть файл, наприклад за періодом, і завантажте частини.",
      en: "Parsing takes too long (over 10 min). Split the file, for example by period, and upload the parts.",
    },
  },
  BACKGROUND_PARSE_MEMORY: {
    status: 422,
    ceiling: { name: "parseMemoryMb", limit: 2048 },
    message: {
      uk: "Розбір файлу потребує понад 2 ГБ пам'яті. Розділіть файл, наприклад за періодом, і завантажте частини.",
      en: "Parsing the file needs over 2 GB of memory. Split the file, for example by period, and upload the parts.",
    },
  },
  ACCOUNT_BINDING: {
    status: 422,
    message: {
      uk: "Не вдалося перевірити рахунок за рецептом. Збережіть рецепт ще раз і повторіть розбір.",
      en: "The recipe's account could not be checked. Save the recipe again and parse the file again.",
    },
  },
  FORMAT_NOT_PARSED: {
    status: 422,
    message: {
      uk: "Книги XLS (Excel 97–2003) поки не розбираються. Збережіть аркуш як XLSX або CSV і завантажте його.",
      en: "XLS books (Excel 97–2003) are not parsed yet. Save the sheet as XLSX or CSV and upload it.",
    },
  },
  // IMP-01@engine FR 2: a file that is not a statement, or that the engine cannot decode, is refused with its cause.
  WEB_PAGE: {
    status: 422,
    message: {
      uk: "Файл є вебсторінкою, а не таблицею. Завантажте виписку як CSV або XLSX.",
      en: "The file is a web page, not a table. Upload the statement as CSV or XLSX.",
    },
  },
  INVESTMENT_STATEMENT: {
    status: 422,
    message: {
      uk: "Виписка інвестиційного рахунку без грошових сум. Завантажте виписку з рухами грошей.",
      en: "An investment account statement with no money amounts. Upload a statement with money movements.",
    },
  },
  LOAN_SCHEDULE: {
    status: 422,
    message: {
      uk: "Графік платежів позики, операцій немає. Завантажте виписку рахунку.",
      en: "A loan payment schedule, there are no transactions. Upload an account statement.",
    },
  },
  ENCODING_UNSUPPORTED: {
    status: 422,
    message: {
      uk: "Кодування файлу не підтримується. Збережіть файл у UTF-8 і завантажте знову.",
      en: "The file's encoding is not supported. Save the file as UTF-8 and upload it again.",
    },
  },
  FILE_MISSING: {
    status: 422,
    message: {
      uk: "Оригінал файлу не знайдено. Завантажте файл ще раз.",
      en: "The file's original is not found. Upload the file again.",
    },
  },
  // BUD-21 FR 30: an internal error stopped a history file's read — at once, not after waiting.
  READ_FAILED: {
    status: 422,
    message: {
      uk: "Файл не вдалося прочитати через внутрішню помилку. Прочитайте його ще раз або видаліть файл.",
      en: "The file could not be read because of an internal error. Read it again or delete the file.",
    },
  },
  // BUD-21 FR 30: the read's progress did not change for 5 minutes in a row.
  READ_STALLED: {
    status: 422,
    message: {
      uk: "Читання файлу зупинилось: поступ не змінювався 5 хвилин. Прочитайте його ще раз або видаліть файл.",
      en: "Reading the file stopped: its progress did not change for 5 minutes. Read it again or delete the file.",
    },
  },
  // IMP-15@main-flows FR 7 (#1622): the rows of the file, as the import keeps them, are over what one import stores (a wide
  // file's every amount is a row: about 55 000 of them at most).
  ROWS_TOO_LARGE: {
    status: 422,
    message: {
      uk: "Файл завеликий для одного імпорту: його рядки не вміщаються в пакет (для широкого формату — приблизно 55 000 сум). Розділіть файл, наприклад за періодом, і завантажте частинами.",
      en: "The file is too large for one import: its rows do not fit one batch (for the wide format, about 55,000 amounts). Split the file, for example by period, and upload the parts.",
    },
  },
  // IMP-15@main-flows FR 4: a file with more accounts than the batch carries is refused, never cut to the first ones.
  TOO_MANY_ACCOUNTS: {
    status: 422,
    message: {
      uk: "У файлі понад 200 рахунків — це забагато для одного імпорту. Розділіть файл і завантажте частинами.",
      en: "The file has more than 200 accounts, too many for one import. Split the file and upload the parts.",
    },
  },
} as const;
export type ParseRefusalCode = keyof typeof PARSE_REFUSALS;

/** Accounts one file may have (IMP-15@main-flows FR 4): more is refused as `TOO_MANY_ACCOUNTS`. */
export const MAX_FILE_ACCOUNTS = 200;

/** Thrown at the worker boundary when a file reports more than {@link MAX_FILE_ACCOUNTS} accounts. */
export class TooManyFileAccounts extends Error {
  readonly code = "TOO_MANY_ACCOUNTS";
  readonly count: number;
  constructor(count: number) {
    super(`A file has ${count} accounts, at most ${MAX_FILE_ACCOUNTS}`);
    this.name = "TooManyFileAccounts";
    this.count = count;
  }
}

/**
 * BUD-21@PoC FR 2, IMP-08@PoC FR 17 (wave 2 row 243): the statements' batches a file may leave for a history batch of
 * its own («вивести правила») — before its apply and while no file of it is being parsed.
 */
const LEAVES_FROM: ReadonlySet<BatchState> = new Set(["uploaded", "parsed", "needs-review", "failed"]);

export function fileMayLeave(state: BatchState): boolean {
  return LEAVES_FROM.has(state);
}

/**
 * The statements' batch once a file has left it (row 243; Рішення ведучого (2026-11-28), BUD-21 FR 2): no accepted file
 * left — «скасовано» (it closes without writing anything; a batch still «завантажено» stays open for other files);
 * otherwise the state of the files that stay, as the last parse would leave it (`batchStateAfterParse`, given by the
 * caller; null — no parse yet), so a batch that waited only for the file that left is «розібрано».
 */
export function stateAfterFileLeft(
  state: BatchState,
  acceptedLeft: number,
  ofParses: BatchState | null,
): BatchState {
  if (state === "uploaded") return state;
  if (acceptedLeft === 0) return move(state, "cancelled");
  return ofParses ?? state;
}
