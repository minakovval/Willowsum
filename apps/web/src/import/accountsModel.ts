import type { AccountItem } from "./api.ts";
import type { AccountRow, FileAccountDecision } from "./accountsApi.ts";
import { readingOf } from "./accountCurrencyApi.ts";

/**
 * IMP-08@main-flows FR 6–8 (G14 part 1): the pure rules of the step «Рахунки» — which row is shown, what is chosen by
 * default, which choice is complete and how many accounts will be made. No clock, no I/O, no money arithmetic.
 */
export type Action = "create" | "existing" | "merge" | "skip";

/** The person's (or the default) choice on one row: «Це мій наявний» has an account, «Додати до іншого…» a row. */
export interface Choice {
  readonly action: Action;
  readonly accountId?: string;
  /** The id of the row it is added to. */
  readonly into?: string;
  /** FR 8: the balance for today of an account that will be made, by currency, as decimal text (never a number). */
  readonly balances?: Readonly<Record<string, string>>;
  /**
   * IMP-02@main-flows FR 3, AC3 (G14 part 2): with «Це мій наявний», the currencies of the file chosen to be added to the
   * account as wallets («+ додати ще валюту»); codes only, nothing is changed before «Застосувати».
   */
  readonly addCurrencies?: readonly string[];
  /**
   * IMP-08@main-flows FR 21: the screen's own default for a row with an offer, saved on leaving; the person did not
   * answer it. Any choice of the person is a new object without it.
   */
  readonly byDefault?: true;
}

/** The balance given or offered, as a choice's map: none — `undefined` (the key is absent, not an empty object). */
const balancesOf = (
  list: readonly { readonly currency: string; readonly amount: string }[],
): Choice["balances"] =>
  list.length === 0 ? undefined : Object.fromEntries(list.map((b) => [b.currency, b.amount]));

/** FR 8: the file's own closing balance offered for a row that will be made (with its source and date in the screen). */
export const offeredBalance = (r: AccountRow): Choice["balances"] =>
  r.suggestedBalance ? balancesOf([r.suggestedBalance]) : undefined;

/**
 * FR 7, FR 8: the choice of a row read again with another currency — the old offer that the person left as it was gives
 * way to the file's closing balance as it is read now, and so does a cleared one; a typed balance stays.
 */
export function reoffered(c: Choice, before: AccountRow, now: AccountRow): Choice {
  const old = before.suggestedBalance;
  const offer = now.suggestedBalance;
  if (c.action !== "create" || (old?.currency === offer?.currency && old?.amount === offer?.amount)) return c;
  const typed = Object.entries(c.balances ?? {}).filter(
    ([currency, amount]) => !(old && currency === old.currency && amount === old.amount),
  );
  const balances = { ...(offer ? { [offer.currency]: offer.amount } : {}), ...Object.fromEntries(typed) };
  return {
    action: "create",
    ...(c.byDefault ? { byDefault: true as const } : {}),
    ...(Object.keys(balances).length > 0 ? { balances } : {}),
  };
}

/**
 * IMP-02@main-flows FR 1 (G14): the currencies the rows of an account print, as the server lists them; a row from an
 * older answer (no list) has its one currency. Currency codes only, never an amount.
 */
export const rowCurrencies = (r: AccountRow): readonly string[] =>
  r.currencies && r.currencies.length > 0 ? r.currencies : r.currency ? [r.currency] : [];

/**
 * The currencies of a row and of the rows added to it («Додати до іншого…»): they stay the file's, also when the account
 * reads as one-currency.
 */
export const joinedCurrencies = (
  r: AccountRow,
  rows: readonly AccountRow[],
  choices: ReadonlyMap<string, Choice>,
): readonly string[] => [
  ...new Set([
    ...rowCurrencies(r),
    ...rows.filter((x) => choices.get(rowId(x))?.into === rowId(r)).flatMap(rowCurrencies),
  ]),
];

/**
 * IMP-02@main-flows FR 3, AC3 (G14): the currencies of a file's rows that a single-currency open account lacks, in the
 * file's order; none for an account with several currencies (the apply gives it the wallets, IMP-02 FR 2) or one whose
 * currency is not known. Pure: the account's own currencies come as codes.
 */
export function missingCurrencies(file: readonly string[], account: readonly string[]): readonly string[] {
  return account.length === 1 ? file.filter((c) => !account.includes(c)) : [];
}

/** The key of a file's only account (IMP-15 FR 3). */
const OWN = "own";

export const rowId = (r: AccountRow): string => `${r.parts[0]!.fileId}|${r.parts[0]!.key ?? OWN}`;

/** FR 6: the rows by the number of transactions, the most first; a row whose count is not known goes last. */
export function sortRows(rows: readonly AccountRow[]): readonly AccountRow[] {
  return rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => (b.r.rowCount ?? -1) - (a.r.rowCount ?? -1) || a.i - b.i)
    .map((x) => x.r);
}

/** What the server holds for a row, as a choice; none — `null`. */
export function savedChoice(r: AccountRow, ids: ReadonlyMap<string, string>): Choice | null {
  if (r.decision === null) return null;
  if (r.decision === "existing")
    return {
      action: "existing",
      ...(r.accountId ? { accountId: r.accountId } : {}),
      ...(r.addCurrencies && r.addCurrencies.length > 0 ? { addCurrencies: r.addCurrencies } : {}),
    };
  if (r.decision === "merge") {
    const into = r.into === null ? undefined : ids.get(`${r.parts[0]!.fileId}|${r.into}`);
    return { action: "merge", ...(into ? { into } : {}) };
  }
  if (r.decision === "create") {
    const balances = balancesOf(r.balances ?? []);
    return { action: "create", ...(balances ? { balances } : {}) };
  }
  return { action: r.decision };
}

/** The last four digits a name carries («··4417»), or null. */
const last4 = (name: string | null): string | null => /(\d{4})\s*$/.exec(name ?? "")?.[1] ?? null;

export type Proposal = NonNullable<AccountRow["proposed"]>;

/** IMP-08@main-flows FR 7, AC60: the server's offer, only while its account is among the open ones of the space. */
export function proposedOf(
  r: AccountRow,
  accounts: readonly AccountItem[],
): { readonly proposal: Proposal; readonly account: AccountItem } | null {
  const proposal = r.proposed ?? null;
  const account = proposal && accounts.find((a) => a.id === proposal.accountId);
  return proposal && account ? { proposal, account } : null;
}

/**
 * IMP-08@main-flows FR 7: what a row says of the offer — «sure»: the chosen account and why; «suggest»: an unsure one
 * that is not chosen; «check»: an unsure one that is. A sure offer the person turned away from says nothing.
 */
export function proposalLine(r: AccountRow, choice: Choice, accounts: readonly AccountItem[]) {
  const offered = proposedOf(r, accounts);
  if (!offered) return null;
  const chosen = choice.action === "existing" && choice.accountId === offered.account.id;
  if (offered.proposal.sure) return chosen ? { ...offered, state: "sure" as const } : null;
  return { ...offered, state: chosen ? ("check" as const) : ("suggest" as const) };
}

/**
 * FR 7: the default — a sure offer of the server is «Це мій наявний» (an unsure one is never chosen for the person: a
 * wrong merge is worse than a spare account); else the account the table went to before, or the one the card's digits
 * match; every other row is «Створити рахунок».
 */
export function defaultChoice(r: AccountRow, accounts: readonly AccountItem[]): Choice {
  const offered = proposedOf(r, accounts);
  if (offered?.proposal.sure) return { action: "existing", accountId: offered.account.id };
  // IMP-04@main-flows FR 3: a table imported before — its account goes where its rows went last time, while open.
  // A server that sends `proposed` has weighed this already: null means two accounts are equally likely (AC59).
  const previous = r.proposed === undefined ? (r.previousAccountId ?? null) : null;
  if (previous !== null && accounts.some((a) => a.id === previous))
    return { action: "existing", accountId: previous };
  const tail = last4(r.name);
  if (tail) {
    const hit = accounts.filter((a) => a.number?.last4 === tail);
    if (hit.length === 1) return { action: "existing", accountId: hit[0]!.id };
  }
  // A row with no name cannot be made (the account needs one): the person chooses.
  if (!r.name) return { action: "existing" };
  const balances = offeredBalance(r);
  return { action: "create", ...(balances ? { balances } : {}) };
}

/**
 * IMP-08@main-flows FR 21: a row which is one account of several files — joined by the server, or (after a reload) the
 * files which the person put into one account of the space. «Створити рахунок» makes one account for it.
 */
export const oneAccount = (r: AccountRow): boolean =>
  !!r.joined || (r.parts.length > 1 && r.parts.every((p) => p.key === null));

/** The plural category of a count, as the message keys name them. */
export const pluralForm = (locale: string, n: number): "one" | "few" | "many" | "other" => {
  const form = new Intl.PluralRules(locale === "uk" ? "uk" : "en").select(n);
  return form === "one" || form === "few" || form === "many" ? form : "other";
};

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

/**
 * A code, not a name: the file's name (without its extension) has no word of three letters or more on its own — every
 * run of letters is shorter or mixed with digits; a UUID is a code too.
 */
export const codeName = (stem: string): boolean =>
  !(stem.replace(UUID, " ").match(/[\p{L}\p{M}\p{N}]+/gu) ?? []).some(
    (word) => !/\p{N}/u.test(word) && (word.match(/\p{L}/gu)?.length ?? 0) >= 3,
  );

/** A file's name without its extension. */
export const stemOf = (fileName: string): string => fileName.replace(/\.[^.]+$/, "").trim();

// A full date (with its time when written together) or a month of a year, not glued to other digits.
const DATE =
  /(?<!\d)(?:\d{4}([-._ ])\d{2}\1\d{2}|\d{2}([-._ ])\d{2}\2\d{4}|(?:19|20)\d\d(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])(?:[ _T-]?(?:[01]\d|2[0-3])[0-5]\d[0-5]\d)?|(?:0[1-9]|[12]\d|3[01])(?:0[1-9]|1[0-2])20\d\d|(?:19|20)\d\d[-._](?:0[1-9]|1[0-2])|(?:0[1-9]|1[0-2])[-._](?:19|20)\d\d|(?:19|20)\d\d(?:0[1-9]|1[0-2]))(?!\d)/g;
// Digits in one group or several, as a number is written.
const NUMBER = /\p{Nd}(?:[^\p{L}\p{Nd}]{0,3}\p{Nd})*/gu;
const YEARS = /^(?:(?:19|20)\d\d(?!\d)[^\p{L}\p{Nd}]*)+|(?:[^\p{L}\p{Nd}]*(?<!\d)(?:19|20)\d\d)+$/gu;
const digits = (text: string): string => text.replace(/\P{Nd}/gu, "");

/**
 * A part of a run without the years around it. A card's groups can read as years: they are years only beside one
 * unbroken number, or in a run too short to be more than a number and a year.
 */
function withoutYears(part: string): string {
  const rest = part.replace(YEARS, "");
  const single = /^\p{Nd}+$/u.test(rest) && (rest.length > 4 || digits(part).length <= 8);
  return rest === "" || single ? rest : part;
}

/** Of one run of digits: dates and the years around stay; 8 digits or more of the rest keep their last 4. */
function shortNumber(run: string): string {
  const rest = run
    .split(new RegExp(DATE.source))
    .filter((_, i, all) => i % (all.length > 1 ? 3 : 1) === 0)
    .map((part) => withoutYears(part.replace(/^[^\p{L}\p{Nd}]+|[^\p{L}\p{Nd}]+$/gu, "")))
    .filter((part) => part !== "");
  if (digits(rest.join("")).length < 8) return run;
  // Dates or years between parts of a number: nothing of the run but its end is kept.
  return rest.length === 1
    ? run.replace(rest[0]!, `…${digits(rest[0]!).slice(-4)}`)
    : `…${digits(run).slice(-4)}`;
}

/** ENG-05 AC 15: a name taken from a file's name holds an account or card number by its last 4 digits only. */
export const nameFromStem = (stem: string): string =>
  stem
    .split(new RegExp(`(${UUID.source})`, "i"))
    .map((part, i) => (i % 2 === 1 ? part : part.replace(NUMBER, shortNumber)))
    .join("");

/**
 * IMP-08@main-flows FR 7, FR 8, AC30 (scenario 1 «Новий користувач, таблиця з розбором»): the file's only account
 * (key «own») of a file that names no card or IBAN still gets a name from the file — the bank the file names, else the
 * file's name without its extension — so its default is «Створити рахунок», never a question. A row with a name keeps it.
 * A row of several files (FR 21) takes the suggested name, else the neutral one of `several`, never a file's name. A
 * file's name that is only a code ({@link codeName}) gives the neutral name of `neutral` (with the row's currency).
 */
export function namedFromFile(
  rows: readonly AccountRow[],
  fileNames: ReadonlyMap<string, string>,
  banks: ReadonlyMap<string, string>,
  several: (files: number) => string = () => "",
  neutral: (currency: string | null) => string = () => "",
): readonly AccountRow[] {
  return rows.map((r) => {
    const part = r.parts[0]!;
    if (oneAccount(r)) return { ...r, name: r.name ?? r.suggestedName ?? (several(r.parts.length) || null) };
    if (r.name || part.key !== null) return r;
    const stem = stemOf(fileNames.get(part.fileId) ?? "");
    const fromFile = stem !== "" && codeName(stem) ? neutral(r.currency) : nameFromStem(stem);
    const name = banks.get(part.fileId) ?? fromFile;
    return name === "" ? r : { ...r, name };
  });
}

/**
 * FR 7: the operations print a currency but the file names none for the account: it is not guessed from them
 * (owner, 2026-12-22), so «Створити рахунок» cannot be sent for such a row.
 */
export const currencyUnknown = (r: AccountRow): boolean => {
  const reading = readingOf(r);
  return reading ? !reading.multiCurrency && !reading.currency : !r.currency && rowCurrencies(r).length > 0;
};

/** FR 7: the one currency of an account the server read as such; null — several, none, or the server does not say. */
const onlyCurrency = (r: AccountRow): string | null => {
  const reading = readingOf(r);
  return reading && !reading.multiCurrency ? reading.currency : null;
};

/** The balances of an account in one currency are of that currency only (FR 8). */
const balancesFor = (r: AccountRow, balances: Choice["balances"]): [string, string][] => {
  const one = onlyCurrency(r);
  return Object.entries(balances ?? {}).filter(([currency]) => one === null || currency === one);
};

/** A choice is complete when «Створити рахунок» can be made, «Це мій наявний» has its account, «Додати до іншого…» its row. */
export const complete = (c: Choice | undefined, r: AccountRow): boolean =>
  c !== undefined &&
  (c.action === "create"
    ? !currencyUnknown(r)
    : c.action === "skip" || (c.action === "existing" ? !!c.accountId : !!c.into));

/** The rows that can be a target of `source`: in every file of it (the server joins within one file), not itself, itself made or existing. */
export function targetsOf(
  source: AccountRow,
  rows: readonly AccountRow[],
  choices: ReadonlyMap<string, Choice>,
): readonly AccountRow[] {
  return rows.filter(isTargetOf(source, choices));
}

/** Whether `source` has any target: stops at the first, so a long list is not walked for every row. */
export function hasTarget(
  source: AccountRow,
  rows: readonly AccountRow[],
  choices: ReadonlyMap<string, Choice>,
): boolean {
  return rows.some(isTargetOf(source, choices));
}

function isTargetOf(source: AccountRow, choices: ReadonlyMap<string, Choice>): (r: AccountRow) => boolean {
  const sid = rowId(source);
  return (r) => {
    if (rowId(r) === sid) return false;
    if (!source.parts.every((q) => r.parts.some((p) => p.fileId === q.fileId))) return false;
    const a = choices.get(rowId(r))?.action;
    return (a === "create" && !currencyUnknown(r)) || a === "existing";
  };
}

/** What «Додати до іншого…» leaves: the rows still shown, the target with the count and period of all it took in. */
export interface Shown {
  readonly row: AccountRow;
  readonly id: string;
  readonly choice: Choice;
  /** The names of the rows added to this one («також …»). */
  readonly also: readonly string[];
  readonly rowCount: number | null;
  readonly period: AccountRow["period"];
  /** FR 8: the currencies of the account that will be made — its own and those of the rows added to it. */
  readonly currencies: readonly string[];
}

/** The currencies of a row, or the fallback alone when the file names none. */
const withFallback = (list: readonly string[], fallback: string | null): readonly string[] =>
  list.length === 0 && fallback ? [fallback] : list;

/**
 * `fallback` — the space's currency: an account that will be made from a file that names no currency (IMP-15: a sheet or a
 * column of a table without a currency column) is made in it, so the row shows it and its balance field.
 */
export function shownRows(
  rows: readonly AccountRow[],
  choices: ReadonlyMap<string, Choice>,
  fallback: string | null = null,
): readonly Shown[] {
  const merged = new Map<string, AccountRow[]>();
  for (const r of rows) {
    const c = choices.get(rowId(r));
    if (c?.action === "merge" && c.into) merged.set(c.into, [...(merged.get(c.into) ?? []), r]);
  }
  const out: Shown[] = [];
  for (const r of rows) {
    const id = rowId(r);
    const c = choices.get(id);
    if (c?.action === "merge" && c.into) continue;
    const taken = merged.get(id) ?? [];
    let rowCount = r.rowCount;
    let period = r.period;
    for (const t of taken) {
      rowCount = rowCount === null || t.rowCount === null ? null : rowCount + t.rowCount;
      period =
        period && t.period
          ? {
              from: period.from < t.period.from ? period.from : t.period.from,
              to: period.to > t.period.to ? period.to : t.period.to,
            }
          : (period ?? t.period);
    }
    const one = onlyCurrency(r);
    const chosen: Choice = c ?? { action: "create" };
    const kept = balancesFor(r, chosen.balances);
    const { balances: typed, ...rest } = chosen;
    const choice: Choice = typed && kept.length > 0 ? { ...rest, balances: Object.fromEntries(kept) } : rest;
    out.push({
      row: r,
      id,
      choice,
      also: taken.map((t) => t.name ?? ""),
      rowCount,
      period,
      currencies: one
        ? [one]
        : withFallback(
            [
              ...new Set([
                ...rowCurrencies(r),
                ...taken.flatMap((t) => rowCurrencies(t)),
                ...Object.keys(choice.balances ?? {}),
              ]),
            ],
            choice.action === "create" ? fallback : null,
          ),
    });
  }
  return out;
}

const made = (s: Shown): boolean => s.choice.action === "create" && !currencyUnknown(s.row);

/** FR 8: the accounts that will be made — the rows shown with «Створити рахунок» that can be made. */
export const createdCount = (shown: readonly Shown[]): number => shown.filter(made).length;

/** FR 8: the accounts that will be made with no balance for today in any currency (the balance is then incomplete). */
export const lackingCount = (shown: readonly Shown[]): number =>
  shown.filter((s) => made(s) && Object.keys(s.choice.balances ?? {}).length === 0).length;

/** FR 6 (AC30): the bank and the card the file names for its one account, as row data. */
export interface Facts {
  readonly bank: string | null;
  readonly card: string | null;
}

/** The last four letters or digits of a mask («…5678» gives «5678»), or null. */
export const maskTail = (mask: string | undefined): string | null => {
  const tail = (mask ?? "").replace(/[^\p{L}\p{N}]/gu, "").slice(-4);
  return tail === "" ? null : tail;
};

/** The decisions of one row, one per part (the same space account from several files is one row). */
export function decisionsOf(
  r: AccountRow,
  c: Choice,
  rows: readonly AccountRow[],
  fallback: string | null = null,
): readonly FileAccountDecision[] {
  const into = c.into ? rows.find((x) => rowId(x) === c.into) : undefined;
  return r.parts.map((p, i) => {
    const base = { kind: "file-account" as const, fileId: p.fileId, account: p.key ?? OWN, action: c.action };
    // IMP-08@main-flows FR 21: a joined row is one new account — its first file makes it, the rest go into that file.
    if (c.action === "create" && i > 0 && oneAccount(r))
      return { ...base, action: "merge", intoFile: r.parts[0]!.fileId };
    if (c.action === "existing" && c.accountId)
      return {
        ...base,
        accountId: c.accountId,
        ...(c.addCurrencies && c.addCurrencies.length > 0 ? { addCurrencies: [...c.addCurrencies] } : {}),
      };
    if (c.action === "merge" && into) {
      const part = into.parts.find((q) => q.fileId === p.fileId) ?? into.parts[0]!;
      return { ...base, into: part.key ?? OWN };
    }
    if (c.action === "create") {
      const balances = balancesFor(r, c.balances).map(([currency, amount]) => ({ currency, amount }));
      // IMP-08@main-flows FR 7: a file that names no currency (sheets, columns) makes its account in the space's currency.
      const currency = r.currency ?? (rowCurrencies(r).length === 0 ? fallback : null);
      return {
        ...base,
        ...(r.name ? { name: r.name } : {}),
        ...(currency ? { currency } : {}),
        ...(balances.length > 0 ? { balances } : {}),
        ...(c.byDefault && p.key === null ? { byDefault: true as const } : {}),
      };
    }
    return base;
  });
}

/** What a file of a split row is made with. */
export interface OwnFile {
  readonly fileId: string;
  readonly name: string;
  readonly currency: string | null;
}

/** IMP-08@main-flows FR 21: «Розділити» — every file makes its own account, so no two are grouped again. */
export const splitDecisions = (files: readonly OwnFile[]): readonly FileAccountDecision[] =>
  files.map((f) => ({
    kind: "file-account",
    fileId: f.fileId,
    account: OWN,
    action: "create",
    name: f.name,
    ...(f.currency ? { currency: f.currency } : {}),
  }));

/**
 * IMP-08@main-flows FR 21: «Об’єднати» — the offered rows as one row, `head` (a row whose currency is known) first; the
 * account takes the chosen account of the head, else it is made with the balance the person typed on one of the rows.
 */
export function joinedOffer(
  head: AccountRow,
  members: readonly AccountRow[],
  name: string,
  choices: ReadonlyMap<string, Choice>,
): { readonly row: AccountRow; readonly choice: Choice } {
  const own = choices.get(rowId(head));
  const typed = members
    .map((r) => ({ given: choices.get(rowId(r))?.balances, offered: offeredBalance(r) }))
    .find((x) => x.given && JSON.stringify(x.given) !== JSON.stringify(x.offered))?.given;
  return {
    row: {
      ...head,
      parts: [head, ...members.filter((r) => r !== head)].flatMap((r) => r.parts),
      name,
      joined: { status: "offered", reasons: head.offer?.reasons ?? [], gaps: [] },
    },
    choice:
      own?.action === "existing" && own.accountId
        ? own
        : { action: "create", ...(typed ? { balances: typed } : {}) },
  };
}
