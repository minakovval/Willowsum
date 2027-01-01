import { formatNumber, type Locale, type MessageKey, type Translate } from "@willowsum/i18n";
import type { AccountItem, BatchDetail, FileParse } from "./api.ts";

/**
 * IMP-08@main-flows FR 3: the rows of the step «Файли». A row is a file as the user sees it: still uploading, refused
 * before or after it reached the server (with the API's code), parsing, or parsed. A parsed file is ready: its accounts —
 * the file's only one too — are decided on «Рахунки» (FR 6–8), so «Файли» asks for no account. Pure: no request here,
 * no money (a file is a name, a size, a row count and the account it was found for).
 */
export type Phase = "uploading" | "parsing" | "ready" | "needs-rules" | "rejected" | "failed" | "network";

export interface FileRow {
  /** The batch file's id, or a local key while the file has none. */
  readonly key: string;
  readonly fileId: string | null;
  readonly name: string;
  readonly sizeBytes: number | null;
  readonly rowCount: number | null;
  readonly phase: Phase;
  readonly accountId: string | null;
  readonly recipeFormat: "match" | "changed" | "unknown" | null;
  /** The code of a refusal (upload or parse), or `null`. */
  readonly code: string | null;
  /** The API's own text of a refusal, `{uk, en}`, used for a code the catalogue does not know. */
  readonly message: { readonly uk: string; readonly en: string } | null;
  /** What the statement says about its own account (bank, currency, «…» and 4 characters): `null` before the parse. */
  readonly detected: Detected | null;
  /**
   * IMP-01@main-flows FR 3: the type of data the card states as a fact — a bank statement (the file names its bank or
   * its card) or the user's own table with a breakdown (a history file); `null` when the parse does not say.
   */
  readonly kind: "statement" | "table" | null;
  /**
   * FLW-10@main-flows AC1, IMP-08@main-flows FR 4, AC27: the facts of the card (encoding, period, the share parsed, the
   * sheets, the one question about categories); `null` until the parse says them, and for a parse kept before they were.
   */
  readonly card: FileCard | null;
  /**
   * ENG-08@engine FR 4: the new engine still has a field open (`checks.engine.open`), so the rows are not read yet and
   * the card says no share of them.
   */
  readonly unsettled: boolean;
}

/** `files[].card` of the parse (main-flows PR 7). */
export type FileCard = NonNullable<FileParse["card"]>;

/** `files[].detected` of the parse: the facts only when the file names them; the mask is already cut to 4 characters. */
export type Detected = NonNullable<FileParse["detected"]>;

/** A file that has no row on the server (yet or at all): being uploaded, refused by the picker or lost on the way. */
export interface Local {
  readonly key: string;
  readonly name: string;
  readonly size: number | null;
  /** The file to send again; `null` for a name the server refused without a row (a batch with no place left). */
  readonly file: File | null;
  readonly phase: "uploading" | "rejected" | "network";
  readonly code: string | null;
  readonly message: { readonly uk: string; readonly en: string } | null;
  /** Refused by the server as a whole, whose rows could not be read: the server may hold this file. */
  readonly unread?: boolean;
}

export interface Snapshot {
  readonly files: BatchDetail["fileList"];
  readonly parse: ReadonlyMap<string, FileParse>;
  readonly locals: readonly Local[];
}

export function rowsOf(s: Snapshot): FileRow[] {
  const local: FileRow[] = s.locals.map((l) => ({
    key: l.key,
    fileId: null,
    name: l.name,
    sizeBytes: l.size,
    rowCount: null,
    phase: l.phase,
    accountId: null,
    recipeFormat: null,
    code: l.code,
    message: l.message,
    detected: null,
    kind: null,
    card: null,
    unsettled: false,
  }));
  const server: FileRow[] = s.files.map((f) => {
    const base = {
      key: f.id,
      fileId: f.id,
      name: f.fileName,
      sizeBytes: f.sizeBytes,
      rowCount: null,
      accountId: null,
      recipeFormat: null,
      code: null,
      message: null,
      detected: null,
      kind: null,
      card: null,
      unsettled: false,
    };
    if (f.status === "rejected") return { ...base, phase: "rejected" as const, code: f.rejectionCode };
    const p = s.parse.get(f.id);
    if (!p || p.state === "pending") return { ...base, phase: "parsing" as const };
    if (p.state === "failed")
      return {
        ...base,
        phase: "failed" as const,
        code: p.refusal?.code ?? null,
        message: p.refusal?.message ?? null,
      };
    // IMP-01@main-flows FR 3, BUD-21@main-flows AC1: the type is a fact of the parse, never a question; a parse kept
    // before the card was has only `historyFile` and `detected` to say it.
    const kind =
      p.card?.kind ??
      (p.historyFile?.looksLikeHistory === true
        ? ("table" as const)
        : p.detected
          ? ("statement" as const)
          : null);
    // `checks` is open in the contract: `engine` is there only for a file the new engine read.
    const engine = p.checks?.engine as { open?: readonly unknown[] } | undefined;
    return {
      ...base,
      unsettled: !!engine?.open?.length,
      rowCount: p.rowCount,
      accountId: p.accountId,
      recipeFormat: p.recipe?.format ?? null,
      detected: p.detected ?? null,
      kind,
      card: p.card ?? null,
      // IMP-08@main-flows FR 3, FR 8, AC29, AC30: no account is asked here — a file with none found yet (its only
      // account, key «own», or a list of them) goes to «Рахунки», which matches or creates it; a found account that
      // does not fit is the «Перевірка» question (FR 12).
      // ENG-08@engine FR 4, FR 14: the share holds no file of the new engine — what is open is asked on «Рахунки»
      // and «Перевірка», after this step.
      phase: !engine && readTooLittle(p.card) ? ("needs-rules" as const) : ("ready" as const),
    };
  });
  return [...server, ...local];
}

/**
 * IMP-08@main-flows FR 3 (the card shows the share of the rows read), IMP-09@main-flows FR 1: a file of which fewer than
 * nine rows in ten are read with a date and an amount is not «готовий»; it waits for an answer in «Правила розбору».
 */
export const MIN_READ_SHARE = 0.9;
/**
 * FLW-10@poc AC2: a short file whose few rows with errors are questions of «Перевірка» is no wrong reading of its
 * columns; the share holds «Далі» only from this many rows of the table.
 */
export const MIN_SHARE_ROWS = 20;
export function readTooLittle(card: FileParse["card"] | null | undefined): boolean {
  const rows = card?.rows;
  return !!rows && rows.inTable >= MIN_SHARE_ROWS && rows.parsed < rows.inTable * MIN_READ_SHARE;
}

export interface Counts {
  readonly ready: number;
  readonly parsing: number;
  readonly action: number;
  readonly failed: number;
}

export function countsOf(rows: readonly FileRow[]): Counts {
  const n = (...p: Phase[]) => rows.filter((r) => p.includes(r.phase)).length;
  return {
    ready: n("ready"),
    parsing: n("uploading", "parsing"),
    // FR 5: «потребує відповіді» — the only file that waits for an answer on «Файли» is one read too little (the
    // category question has its default).
    action: n("needs-rules"),
    failed: n("rejected", "failed", "network"),
  };
}

/** Why «Далі» is not available yet, or `null` when it is (IMP-01 FR 6: a refused file does not stop the others). */
export function nextBlock(all: readonly FileRow[]): "none" | "busy" | "rules" | "failed" | null {
  const rows = all;
  const c = countsOf(rows);
  if (rows.length === 0) return "none";
  if (c.parsing > 0) return "busy";
  if (c.action > 0) return "rules";
  if (c.ready === 0) return "failed";
  return null;
}

/** The account a file was found for (or put in by an account card), named with its marks (FR 3, FLW-17 FR 2). */
export interface Choice {
  readonly id: string;
  /** «Поточний ··4417» (DS-04 FR 13: the last four characters). */
  readonly label: string;
  readonly mark: "creditCard" | "loan" | null;
}

export function choicesOf(accounts: readonly AccountItem[]): Choice[] {
  return accounts.map((a) => ({
    id: a.id,
    label: a.number ? `${a.name} ··${a.number.last4}` : a.name,
    mark: a.kind === "credit-card" ? "creditCard" : a.kind === "loan" ? "loan" : null,
  }));
}

export function choiceLabel(t: Translate, c: Choice): string {
  return c.mark === null
    ? c.label
    : t("import.account.option", { account: c.label, mark: t(`import.account.mark.${c.mark}`) });
}

/** A size in bytes as «214 КБ» or «1,2 МБ» (binary steps, one decimal place at most; no money). */
export function sizeText(t: Translate, locale: Locale, bytes: number): string {
  const unit = bytes >= 1024 * 1024 ? "mb" : bytes >= 1024 ? "kb" : "b";
  const divisor = unit === "mb" ? 1024 * 1024 : unit === "kb" ? 1024 : 1;
  const tenths = Math.round((bytes * 10) / divisor);
  const value =
    tenths % 10 === 0 || unit === "b"
      ? String(Math.round(bytes / divisor))
      : `${Math.floor(tenths / 10)}.${tenths % 10}`;
  return t(`import.size.${unit}` as MessageKey, { value: formatNumber(locale, value) });
}

/** «186 рядків»: the plural form of the row count in the user's language (uk: one, few, many, other). */
export const rowsText = (t: Translate, locale: string, count: number): string => {
  const rule = new Intl.PluralRules(locale === "uk" ? "uk-UA" : "en-GB").select(count);
  const form = rule === "one" || rule === "few" || rule === "many" ? rule : "other";
  return t(`import.rows.${form}` as MessageKey, { count });
};

/** «186 транзакцій»: the plural form of the number of transactions a file holds (IMP-08@main-flows FR 3). */
export const transactionsText = (t: Translate, locale: string, count: number): string => {
  const rule = new Intl.PluralRules(locale === "uk" ? "uk-UA" : "en-GB").select(count);
  const form = rule === "one" || rule === "few" || rule === "many" ? rule : "other";
  return t(`import.card.tx.${form}` as MessageKey, { count });
};

/** IMP-08@main-flows FR 6: «Буде записано 7 транзакцій у 2 рахунках…», before «Застосувати». */
export const willAddText = (
  t: Translate,
  locale: string,
  add: { readonly rows: number; readonly accounts: number },
): string => {
  const form = (count: number) => {
    const rule = new Intl.PluralRules(locale === "uk" ? "uk-UA" : "en-GB").select(count);
    return rule === "one" || rule === "few" || rule === "many" ? rule : "other";
  };
  return t("importQ.willAdd", {
    rows: t(`importQ.willAdd.rows.${form(add.rows)}` as MessageKey, { count: add.rows }),
    accounts: t(`importQ.willAdd.accounts.${form(add.accounts)}` as MessageKey, { count: add.accounts }),
  });
};
