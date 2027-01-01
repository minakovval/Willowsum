import { Fragment, useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { formatDate, formatNumber, useI18n, type Locale, type MessageKey } from "@willowsum/i18n";
import {
  AmountField,
  Badge,
  Banner,
  Button,
  Disclosure,
  ErrorState,
  IconButton,
  Skeleton,
} from "@willowsum/ui";
import { useAuthApi } from "../../auth/api.ts";
import { rowsText } from "../model.ts";
import { sumText } from "./cardModel.ts";
import type { CardFailure } from "./ConfirmCard.tsx";
import { loadOriginal, ORIGINAL_PAGE_ROWS } from "../originalApi.ts";
import {
  loadReading,
  loadRows,
  type Answers,
  type Cleared,
  type EngineRow,
  type Reading,
} from "./readingApi.ts";
import "./card.css";
import { loadParse } from "../api.ts";
import { isReadAgain, tellReadAgain } from "../readAgain.ts";

/** By the words a person reads, the reasons a row is no operation (ENG-08@engine FR 11). */
const WORDS: Readonly<Record<string, string>> = {
  balance: "known-balance balance-word",
  twoBalances: "balance-two-values",
  balanceOrOperation: "balance-or-operation",
  total: "known-total",
  sumAbove: "sum-of-records",
  totalByBalance: "sum-proven-by-balance",
  totalOff: "total-does-not-match",
  totalOrOperation: "total-or-operation",
  notHappened: "state-not-passing",
  date: "date-unreadable",
  amount: "amount-unreadable",
  noAmount: "no-amount",
  balanceUnread: "balance-unreadable",
  odd: "maybe-thousands-comma stray-quote cell-count-differs",
  pending: "pending-without-date",
  noDate: "no-date-above too-few-undated-records",
  outside: "before-table after-table outside-table header-line",
  blank: "blank",
  continuation: "date-of-row-above text-of-operation-above",
  noAccountAmount: "no-account-amount",
  securities: "securities-quantity securities-fee",
  notRead: "not-read",
  unplaced: "unplaced",
};
const REASONS = new Map(
  Object.entries(WORDS).flatMap(([words, codes]) => codes.split(" ").map((code) => [code, words])),
);
/** The reasons that only say the name of the group the row stands in again. */
const OUTSIDE = ["outside"];
const SAID_BY_GROUP: Readonly<Record<string, readonly string[]>> = {
  total: ["total"],
  balance: ["balance"],
  empty: ["blank"],
  continuation: ["continuation"],
  intro: OUTSIDE,
  header: OUTSIDE,
  footer: OUTSIDE,
  unplaced: ["unplaced"],
};
/** The words under a row, or none. «Не стала операцією» is the last resort of a row nothing else is known of. */
function reasonOf(row: EngineRow): string | null {
  const known = REASONS.get(row.reason!);
  if (known) return SAID_BY_GROUP[row.class]?.includes(known) ? null : known;
  return row.class === "operation" || row.class === "unrecognised" ? "other" : null;
}
/** ENG-08@engine FR 11: why a read row is to be looked at, by the marks of the server; `pending` asks no look. */
const MARK_WORDS: Readonly<Record<string, string>> = {
  noCurrency: "no-code-in-row currency-open",
  otherCurrency: "row-code-differs",
  originalCurrency: "original-currency-unknown",
  decimals: "beyond-currency-digits",
  rate: "rate-mismatch",
  noAmount: "no-amount amount-column-open",
  fee: "fee-unchecked",
  state: "state-unplaced",
  quote: "doubtful-quote",
  header: "possible-header",
  total: "possible-total",
  balance: "possible-balance",
  dateAbove: "date-from-row-above",
  outsidePeriod: "outside-period",
  before1970: "before-1970",
  // `not-yet-posted` always comes with `after-upload`, so it has no words of its own.
  afterUpload: "after-upload",
  monthDoubtful: "month-doubtful",
  yearPlace: "year-place-doubtful",
  yearDoubt: "year-doubtful",
  calendar: "calendar-inferred",
  dateOrder: "conflicting-orders",
};
export function Marks({ row }: { row: EngineRow }) {
  const { t } = useI18n();
  const said = Object.entries(MARK_WORDS)
    .filter(([, codes]) => codes.split(" ").some((code) => row.marks.includes(code)))
    .map(([words]) => t(`importRead.mark.${words}` as MessageKey));
  return said.length > 0 ? <span className="imp-note">{said.join("; ")}</span> : null;
}

/** The reading of one file, read again whenever the step is. */
export function useReading(batchId: string, fileId: string, round: number) {
  const api = useAuthApi();
  const [reading, setReading] = useState<FileReading>("loading");
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let live = true;
    void loadReading(api, batchId, fileId).then((o) => {
      if (!live) return;
      setReading(o.ok ? (o.data.reading ?? null) : "error");
      if (!o.ok || o.data.reading) return;
      // ENG-08@engine FR 16: no reading because the space left the engine — the step is read again and says so.
      void loadParse(api, batchId).then((p) => {
        if (!live || !p.ok || !p.data.files.some((f) => f.fileId === fileId && f.readAgain)) return;
        setReading("loading");
        tellReadAgain(batchId);
      });
    });
    return () => {
      live = false;
    };
  }, [api, batchId, fileId, round, tries]);
  const retry = useCallback(() => setTries((n) => n + 1), []);
  return { reading, retry };
}

const SHEET_REASONS = ["sheet-empty", "no-operations", "rows-unread"];

/** Sums typed and not saved, by record, kept above the lists; `of` says which row each was typed for. */
type Drafts = Map<number, { of: string; sum: string | null }>;
const rowId = (r: EngineRow) => JSON.stringify([r.record, r.row, r.text, r.currency]);
const sumsOf = (set: Answers) => Object.values(set.tables ?? {}).flatMap((x) => x.debited ?? []);

/** Sends one answer to the reading it was made for; resolves to whether it was saved. */
type Send = (set: Answers, clear?: Cleared) => Promise<boolean>;

/**
 * The answers of one card's lists of rows. A typed sum stays in `drafts` until it is saved. ENG-08@engine edge case 10:
 * the answer that failed can be sent again, to the reading it was given for (else 409).
 */
export function useAnswers(drafts: Drafts) {
  const [sent, setSent] = useState<[Answers, Cleared | undefined, Send] | null>(null);
  const answer = async (set: Answers, clear: Cleared | undefined, send: Send) => {
    setSent([set, clear, send]);
    const saved = await send(set, clear);
    // A saved sum is no draft, unless typed over meanwhile.
    for (const x of saved ? sumsOf(set) : [])
      if (drafts.get(x.record)?.sum === x.value.replace("-", "")) drafts.delete(x.record);
    return saved;
  };
  const keep: Keep = (record, of, sum) => {
    drafts.set(record, { of, sum });
    setSent((was) => (was && sumsOf(was[0]).some((x) => x.record === record) ? null : was));
  };
  const retry = sent && (() => void answer(...sent));
  /** Another action of the card was taken: there is no answer of the lists to repeat. */
  const forget = () => setSent(null);
  return { answer, keep, retry, forget };
}

export interface ReadRowsProps {
  readonly batchId: string;
  readonly fileId: string;
  readonly file: string;
  readonly reading: Reading;
  /** The rows the review takes typed figures for, and how many were typed by hand. */
  readonly typable: ReadonlySet<number>;
  readonly typed: number;
  readonly posting: boolean;
  readonly drafts: Drafts;
  readonly onType: (row: number) => void;
  /** Resolves to whether the answer was saved. */
  readonly onAnswer: (set: Answers, clear?: Cleared) => Promise<boolean>;
}

export type FileRowsProps = Omit<ReadRowsProps, "reading" | "onAnswer" | "drafts"> & {
  /** The person has just answered about the file: its rows are shown at once. */
  readonly answered: boolean;
  /** The batch has several files: the card says which it is of. */
  readonly named: boolean;
  /** Another card of the file already says its status. */
  readonly statusSaid: boolean;
  /** The step was read again: so is the file's reading. */
  readonly round: number;
  /** What the step's heading may say of the file depends on its reading. */
  readonly onReading: (fileId: string, reading: FileReading) => void;
  /** The person asked for the rows (IMP-08@main-flows FR 6): no tap on the card is waited for. */
  readonly open?: boolean;
  /** The answer that failed, when no other card of the file says so. */
  readonly failed: CardFailure | null;
  readonly onAnswer: (parseId: string, set: Answers, clear?: Cleared) => Promise<boolean>;
};

export type FileReading = Reading | null | "loading" | "error";

/** The skipped rows a person may want to see: every table has a heading, and it and an empty line ask no look. */
const toLookAt = ({ counts }: Reading) =>
  counts.skipped.reduce((n, x) => n + (["header", "empty"].includes(x.class) ? 0 : x.count), 0);

/** The answers in force that can be changed: a typed sum is changed at its row. */
const answeredOf = ({ answers }: Reading) =>
  Object.entries(answers.tables ?? {}).flatMap(([table, own]) =>
    Object.keys(own)
      .filter((field) => field !== "debited")
      .map((field) => ({ table: Number(table), field })),
  );
const skippedSheetsOf = ({ skippedSheets }: Reading) => skippedSheets.filter((s) => s.name);

/**
 * A file with nothing left to confirm: the card of its rows. It is in sight at once when anything of the file needs a
 * look; otherwise it waits for a tap. The rows themselves are always asked for on a tap.
 */
export function FileRows(props: FileRowsProps) {
  const { t } = useI18n();
  const { fileId, onReading } = props;
  const { reading, retry } = useReading(props.batchId, fileId, props.round);
  const [drafts] = useState<Drafts>(() => new Map());
  useEffect(() => onReading(fileId, reading), [fileId, onReading, reading]);
  if (typeof reading === "string" || !reading)
    return (
      <section className="ws-card imp-q">
        {props.named ? (
          <p className="imp-note">
            <bdi>{props.file}</bdi>
          </p>
        ) : null}
        {reading === "error" ? (
          <ErrorState role="alert" text={t("importRead.error")} onRetry={retry} />
        ) : reading === "loading" ? (
          <Skeleton variant="row" />
        ) : (
          <p>{t("importRead.empty")}</p>
        )}
      </section>
    );
  // Nothing skipped and another card of the file already shows its rows: this one would only repeat them.
  if (
    props.statusSaid &&
    !props.failed &&
    toLookAt(reading) === 0 &&
    answeredOf(reading).length === 0 &&
    skippedSheetsOf(reading).length === 0
  )
    return null;
  const card = (
    <ReadRows
      {...props}
      reading={reading}
      drafts={drafts}
      onAnswer={(set, clear) => props.onAnswer(reading.parseId, set, clear)}
    />
  );
  if (
    props.open ||
    toLookAt(reading) > props.typed ||
    props.answered ||
    !reading.status.status.startsWith("verified")
  )
    return card;
  return (
    <Disclosure variant="row" panel={card}>
      {t("importRead.open")} <bdi>{props.file}</bdi>
    </Disclosure>
  );
}

/** «Пропущені рядки»: what every row of the file became, the rows on a tap, the sheets and the answers in force. */
function ReadRows(
  props: ReadRowsProps & { named: boolean; statusSaid: boolean; failed: CardFailure | null },
) {
  const { reading, typed, failed } = props;
  const { t, locale } = useI18n();
  const num = (n: number) => formatNumber(locale, String(n));
  const { counts } = reading;
  const skipped = counts.skipped.reduce((n, x) => n + x.count, 0);
  const answered = answeredOf(reading);
  // A delimited file is one sheet with no name: it has no list of sheets.
  const sheets = [...new Set(reading.blocks.flatMap((b) => b.sheets))].filter(Boolean);
  const skippedSheets = skippedSheetsOf(reading);
  const { answer, keep, retry } = useAnswers(props.drafts);
  const onAnswer: Send = (set, clear) => answer(set, clear, props.onAnswer);
  const listProps = { ...props, onAnswer, keep };
  const id = useId();
  const title = t("importRead.title", { rows: rowsText(t, locale, counts.operations + skipped) });
  return (
    <section className="ws-card imp-q" aria-labelledby={id}>
      <span className="ws-with-info">
        <h3 id={id}>{title}</h3>
        <IconButton icon="info" label={t("info.about", { name: title })} tooltip={t("importRead.text")} />
      </span>
      {props.named ? (
        <p className="imp-note">
          <bdi>{props.file}</bdi>
        </p>
      ) : null}
      {props.statusSaid ? null : <FileStatus reading={reading} />}
      <ul className="imp-read-facts">
        <li>{t("importRead.operations", { n: num(counts.operations) })}</li>
        <li>{t("importRead.skipped", { n: num(skipped) })}</li>
        {/* Which group a row typed by hand is of is not known here: the groups keep it, and this line says so. */}
        {typed > 0 ? <li>{t("importRead.typed", { n: num(typed) })}</li> : null}
      </ul>
      {counts.skipped.map((group) => (
        <Group
          key={group.class}
          label={t(`importRead.group.${group.class}` as MessageKey, { n: num(group.count) })}
        >
          <Rows key={reading.parseId} {...listProps} view="skipped" kind={group.class} />
        </Group>
      ))}
      <Group label={t("importRead.group.read", { n: num(counts.operations) })}>
        <Rows key={reading.parseId} {...listProps} view="operations" kind={null} />
        {answered.map(({ table, field }) => (
          <Button
            key={`${table}:${field}`}
            loading={props.posting}
            label={t("importRead.answer.change", { field: t(headingOf(field)) })}
            onClick={() => void onAnswer({}, [{ table, field }])}
          />
        ))}
      </Group>
      {sheets.length + skippedSheets.length > 0 ? (
        <>
          <h4>{t("importRead.sheets")}</h4>
          <ul className="imp-read-list">
            {sheets.map((name) => (
              <li key={name}>
                <bdi>{name}</bdi> — {t("importRead.sheet.read")}
              </li>
            ))}
            {skippedSheets.map((s) => (
              <li key={s.name}>
                <bdi>{s.name}</bdi> —{" "}
                {t("importRead.sheet.skipped", {
                  reason: t(
                    `importRead.sheet.${SHEET_REASONS.includes(s.reason) ? s.reason : "no-operations"}` as MessageKey,
                  ),
                })}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {failed ? (
        <Banner
          tone={failed.conflict ? "warning" : "error"}
          title={t(
            failed.conflict
              ? "importCard.conflict"
              : `importCard.failed.${failed.failure.network ? "network" : "server"}`,
          )}
          {...(!failed.conflict &&
            failed.failure.supportId && {
              text: t("importCard.failed.code", { code: failed.failure.supportId }),
            })}
          {...(!failed.conflict && retry && { action: { label: t("importCard.retry"), onAction: retry } })}
        />
      ) : null}
    </section>
  );
}

type Keep = (record: number, of: string, sum: string | null) => void;
/** The checks of a balance: only they break «the balance» at a row. */
const BALANCE_KINDS: readonly string[] = [
  "closing-balance",
  "balance-chain",
  "previous-closing-balance",
  "opening-balance",
];
export const ofBalance = (difference: Difference) => !difference || BALANCE_KINDS.includes(difference.kind);
type Difference = Reading["status"]["groups"][number]["difference"];

/** A count check is out by a number of operations: said in words, never as money. Null for every other check. */
export function countOut(t: ReturnType<typeof useI18n>["t"], locale: Locale, difference: Difference) {
  if (!difference?.kind.startsWith("count-")) return null;
  const count = difference.value.replace(/^-|\.0+$/g, "");
  const rule = new Intl.PluralRules(locale === "uk" ? "uk-UA" : "en-GB").select(Number(count));
  const form = rule === "one" || rule === "few" || rule === "many" ? rule : "other";
  return t(`importCheck.count.${form}` as MessageKey, { count: formatNumber(locale, count) });
}
/** Why a status is «Не перевірено», where there are words for it (IMP-05@engine AC 3). */
const UNVERIFIED: readonly string[] = ["no-printed-figure", "not-covered", "check-failed", "periods-overlap"];

/** The status of each account of the file, with its currency (IMP-08@engine AC 3), and what the system chose. */
export function FileStatus({ reading, short }: { reading: Reading; short?: boolean }) {
  const { t, locale } = useI18n();
  return (
    <>
      {reading.status.groups.map((g) => {
        const last4 = reading.blocks.find((b) => String(b.id) === g.account)?.last4;
        const sum = g.difference ? sumText(locale, g.difference.value, g.currency) : "";
        const words =
          g.status === "mismatch"
            ? // The card's heading says the difference: with one account out it is not said twice.
              short && reading.status.groups.length === 1
              ? t("importRead.status.mismatch.short")
              : (countOut(t, locale, g.difference) ?? t("importRead.status.mismatch", { difference: sum }))
            : g.status.startsWith("verified")
              ? t("importRead.status.verified")
              : t("importRead.status.unverified");
        return (
          <p key={`${g.account}:${g.currency}`}>
            {last4 ? `•• ${last4} · ` : null}
            {g.currency ? `${g.currency} · ` : null}
            <b>{words}</b>
            {!g.status.startsWith("verified") && g.status !== "mismatch" && UNVERIFIED.includes(g.reason)
              ? `: ${t(`importRead.status.${g.reason}` as MessageKey)}`
              : null}
          </p>
        );
      })}
      {reading.open.some((f) => f.field === "encoding" && !f.blocks) ? (
        <Badge tone="info" label={t("importRead.status.systemText")} />
      ) : null}
    </>
  );
}

/** The card's heading of an answered field is its name here too. */
const HEADING_OF: Readonly<Record<string, string>> = {
  dateOrder: "date-order",
  year: "year",
  primaryDate: "primary-date",
  number: "number",
  roles: "amount",
  direction: "direction",
  currency: "currency",
  moneyOrDebt: "money-or-debt",
  feeIncluded: "fee",
  states: "state",
  recordClasses: "record-class",
};
const headingOf = (field: string) => `importCard.heading.${HEADING_OF[field] ?? "unknown"}` as MessageKey;

/** A group of rows: its rows are asked for on the first tap. */
function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Disclosure variant="row" panel={<OnceOpen>{children}</OnceOpen>}>
      {label}
    </Disclosure>
  );
}
const OnceOpen = ({ children }: { children: ReactNode }) => <div className="imp-card-field">{children}</div>;

export function Rows(
  props: ReadRowsProps & { keep: Keep; view: "operations" | "skipped"; kind: string | null },
) {
  const { batchId, fileId, view, kind } = props;
  const { t } = useI18n();
  const api = useAuthApi();
  const [items, setItems] = useState<readonly EngineRow[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const last = useRef<string | null>(null);
  // Rows without words share one request for a page of the file.
  const pages = useRef(new Map<number, ReturnType<typeof loadOriginal>>());
  const originalPage = useCallback(
    (page: number) => {
      const asked = pages.current.get(page) ?? loadOriginal(api, batchId, fileId, page);
      pages.current.set(page, asked);
      void asked.then((o) => o.ok || pages.current.delete(page));
      return asked;
    },
    [api, batchId, fileId],
  );
  const fetchPage = useCallback(
    async (cursor: string | null) => {
      const o = await loadRows(api, batchId, fileId, view, kind, cursor);
      // The reading changed meanwhile: the list starts again, without a word about it.
      if (isReadAgain(o) || o.ok || o.kind !== "problem" || o.problem.code !== "BATCH_STATE_CONFLICT")
        return { from: cursor, o };
      return { from: null, o: await loadRows(api, batchId, fileId, view, kind, null) };
    },
    [api, batchId, fileId, view, kind],
  );
  const show = useCallback(({ from, o }: Awaited<ReturnType<typeof fetchPage>>) => {
    last.current = from;
    if (!o.ok) return setState("error");
    const { items: page, nextCursor } = o.data;
    setItems((before) => (from ? [...before, ...page] : page));
    setNext(nextCursor);
    setState("ready");
  }, []);
  useEffect(() => {
    let live = true;
    void fetchPage(null).then((r) => {
      if (live) show(r);
    });
    return () => {
      live = false;
    };
  }, [fetchPage, show]);
  const again = (cursor: string | null) => {
    setState("loading");
    void fetchPage(cursor).then(show);
  };
  return (
    <>
      <ul className="imp-read-list">
        {items.map((r) => (
          <li key={rowId(r)}>
            <Row {...props} row={r} originalPage={originalPage} />
          </li>
        ))}
      </ul>
      {state === "loading" ? <Skeleton variant="row" /> : null}
      {state === "ready" && items.length === 0 ? <p>{t("importRead.empty")}</p> : null}
      {state === "error" ? (
        <ErrorState role="alert" text={t("importRead.error")} onRetry={() => again(last.current)} />
      ) : null}
      {state === "ready" && next ? <Button label={t("importRead.more")} onClick={() => again(next)} /> : null}
    </>
  );
}

/** One row: its date and words, the amount of an operation or the reason it is none. */
function Row(
  props: ReadRowsProps & {
    keep: Keep;
    row: EngineRow;
    originalPage: (page: number) => ReturnType<typeof loadOriginal>;
  },
) {
  const { row, reading, typable, originalPage } = props;
  const { t, locale } = useI18n();
  const [cells, setCells] = useState<readonly string[]>([]);
  const of = rowId(row);
  const [draft] = useState(() => props.drafts.get(row.record));
  const [editing, setEditing] = useState(draft?.of === of);
  const [sum, setSum] = useState(draft?.of === of ? draft.sum : null);
  const wordless = row.text === null && row.row !== null;
  useEffect(() => {
    if (!wordless) return;
    let live = true;
    const at = row.row!;
    void originalPage(Math.ceil(at / ORIGINAL_PAGE_ROWS)).then((o) => {
      const found = o.ok ? o.data.rows.find((x) => x.row === at) : undefined;
      if (live && found) setCells(found.cells.filter((c) => c.trim() !== ""));
    });
    return () => {
      live = false;
    };
  }, [originalPage, row.row, wordless]);
  // The table of a record is the last one that starts at or before it.
  const table =
    reading.tables
      .map((x) => x.firstRecord)
      .filter((n) => n <= row.record)
      .pop() ?? 0;
  const yours = reading.answers.tables?.[String(table)]?.debited?.some((x) => x.record === row.record);
  const read = row.reason === null;
  const words = (row.text ? [row.text] : cells).map((word, i) => (
    <Fragment key={i}>
      {i > 0 ? " · " : null}
      <bdi>{word}</bdi>
    </Fragment>
  ));
  const why = read ? null : reasonOf(row);
  const save = () => {
    // The typed sum keeps the direction the row was read with.
    const value = row.amount?.startsWith("-") ? `-${sum}` : sum!;
    // A sum that was not saved stays in its field.
    void props
      .onAnswer({ tables: { [String(table)]: { debited: [{ record: row.record, value }] } } })
      .then((saved) => saved && setEditing(false));
  };
  return (
    <>
      <p>
        {row.date ? `${formatDate(locale, row.date)} · ` : null}
        {words.length > 0
          ? words
          : row.row !== null
            ? t("importRead.row", { row: formatNumber(locale, String(row.row)) })
            : null}
        {row.amount ? (
          <>
            {" "}
            <b>{sumText(locale, row.amount, row.currency)}</b>
          </>
        ) : null}
      </p>
      {why ? <p className="imp-note">{t(`importRead.reason.${why}` as MessageKey)}</p> : null}
      <Marks row={row} />
      {yours ? <Badge tone="neutral" label={t("importRead.yours")} /> : null}
      {!yours && row.rateDate ? (
        <Badge tone="attention" label={t("importRead.rate", { date: formatDate(locale, row.rateDate) })} />
      ) : null}
      {read && row.currency && (yours || row.rateDate) ? (
        editing ? (
          <>
            <AmountField
              label={t("importRead.amount")}
              currency={row.currency}
              value={sum}
              onChange={(next) => {
                props.keep(row.record, of, next);
                setSum(next);
              }}
            />
            <Button
              label={t("importRead.save")}
              disabled={sum === null || /^0+(\.0+)?$/.test(sum)}
              loading={props.posting}
              onClick={save}
            />
          </>
        ) : (
          <Button
            label={t("importRead.change")}
            {...(row.row !== null && {
              ariaLabel: t("importRead.change.of", {
                row: formatNumber(locale, String(row.row)),
              }),
            })}
            onClick={() => setEditing(true)}
          />
        )
      ) : null}
      {!read && row.row !== null && typable.has(row.row) ? (
        <Button
          label={t("importRead.type")}
          ariaLabel={t("importRead.type.of", { row: formatNumber(locale, String(row.row)) })}
          onClick={() => props.onType(row.row!)}
        />
      ) : null}
    </>
  );
}
