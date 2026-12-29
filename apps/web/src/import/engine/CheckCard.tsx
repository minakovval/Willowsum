import { useEffect, useId, useState } from "react";
import { formatDate, formatNumber, useI18n, type MessageKey } from "@willowsum/i18n";
import {
  Banner,
  Button,
  ChoiceCard,
  ChoiceGroup,
  Disclosure,
  ErrorState,
  Link,
  Skeleton,
  Table,
} from "@willowsum/ui";
import { useAuthApi } from "../../auth/api.ts";
import type { BalanceChoice, ChecksumQuestion } from "../questionsModel.ts";
import type { CardFailure } from "./ConfirmCard.tsx";
import { sumText } from "./cardModel.ts";
import { gapsOf, type Break } from "./gap.ts";
import {
  countOut,
  FileStatus,
  Marks,
  ofBalance,
  Rows,
  useAnswers,
  useReading,
  type FileReading,
  type ReadRowsProps,
} from "./ReadRows.tsx";
import { loadRows, type EngineRow, type Reading } from "./readingApi.ts";
import "./card.css";

/** The most pages of operations read to find the rows to look at, and the most of those rows shown. */
const PAGES = 20;
const SHOWN = 12;

type Page = Awaited<ReturnType<typeof loadRows>>;

export interface CheckCardProps {
  readonly id: string;
  readonly batchId: string;
  readonly fileId: string;
  readonly file: string;
  readonly named: boolean;
  readonly round: number;
  readonly checksum: ChecksumQuestion | null;
  /** The review's row numbers the server asks to look at; null — no look is asked. */
  readonly looked: readonly number[] | null;
  /** How many rows the server asks to look at: `looked` lists at most the first 100 of them. */
  readonly lookedCount: number;
  readonly posting: boolean;
  readonly failed: CardFailure | null;
  readonly rulesHref: string;
  readonly filesHref: string;
  readonly ownLook: boolean;
  readonly onReading: (fileId: string, reading: FileReading) => void;
  /** What the card shows of the rows: the parse they are of, "error", or null while they are read. */
  readonly seen: string | null | undefined;
  readonly onShown: (fileId: string, seen: string | null) => void;
  readonly onBalance: (choice: BalanceChoice, parseId: string) => void;
  readonly onLooked: (parseId: string) => void;
  readonly onAnswer: (parseId: string, ...answer: Parameters<ReadRowsProps["onAnswer"]>) => Promise<boolean>;
}

/** «Не сходиться» and «Перегляньте рядки» (ENG-07@engine FR 8, FR 14); the app never adds the missing operation. */
export function CheckCard(props: CheckCardProps) {
  const { id, checksum, looked, file } = props;
  const { t, locale } = useI18n();
  const { reading, retry } = useReading(props.batchId, props.fileId, props.round);
  const reasonId = useId();
  const { fileId, onReading } = props;
  useEffect(() => onReading(fileId, reading), [fileId, onReading, reading]);
  // Kept here: the list of rows is drawn anew with every new reading of the file.
  const [drafts] = useState<ReadRowsProps["drafts"]>(() => new Map());
  const [listOpen, setListOpen] = useState(false);
  const answers = useAnswers(drafts);
  const shown = reading !== null && typeof reading === "object" ? reading : null;
  const bad = shown?.status.groups.find((g) => g.status === "mismatch");
  // Of the reading shown alone: the choice goes with its `parseId`, the step may still hold an older difference.
  const difference = bad?.difference?.value ?? null;
  const currency = bad?.currency ?? shown?.status.groups[0]?.currency ?? null;
  const sum = difference && currency ? sumText(locale, difference, currency) : (difference ?? "");
  const mismatch = checksum !== null || bad !== undefined;
  const atBalance = shown?.status.groups.every((g) => g.status !== "mismatch" || ofBalance(g.difference));
  // Until the reading says what kind of check failed, the figure is not shown: it may be a count.
  const heading = bad?.difference
    ? (countOut(t, locale, bad.difference) ?? t("importCheck.title", { difference: sum }))
    : t("importRead.status.mismatch.short");
  // Only counts are off: no check of a balance failed, so the choice about it needs a reason said.
  const failedGroups = shown?.status.groups.filter((g) => g.status === "mismatch") ?? [];
  const countOnly =
    failedGroups.length > 0 && failedGroups.every((g) => g.difference?.kind.startsWith("count-"));
  const waits = checksum !== null && checksum.selected === null;
  // Nobody confirms rows they have not seen: only the parse whose rows are on screen is sent.
  const unseen = shown !== null && props.seen !== shown.parseId;
  const why = waits
    ? "importCheck.choose"
    : props.seen === "error"
      ? "importRead.error"
      : "importQ.engine.loading";
  return (
    <section
      className="ws-card imp-q"
      aria-labelledby={`${id}-h`}
      data-blocking={checksum === null || checksum.blocking || undefined}
    >
      <h3 id={`${id}-h`} tabIndex={-1}>
        {mismatch ? heading : t("importCheck.look.title")}
      </h3>
      {props.named ? (
        <p className="imp-note">
          <bdi>{file}</bdi>
        </p>
      ) : null}
      {props.failed ? (
        <Banner
          tone={props.failed.conflict ? "warning" : "error"}
          title={t(
            props.failed.conflict
              ? "importCheck.changed"
              : `importCard.failed.${props.failed.failure.network ? "network" : "server"}`,
          )}
          {...(!props.failed.conflict &&
            props.failed.failure.supportId && {
              text: t("importCard.failed.code", { code: props.failed.failure.supportId }),
            })}
          {...(!props.failed.conflict &&
            answers.retry && { action: { label: t("importCard.retry"), onAction: answers.retry } })}
        />
      ) : null}
      {reading === "loading" ? <Skeleton variant="block" /> : null}
      {reading === "error" || reading === null ? (
        <ErrorState role="alert" text={t("importRead.error")} onRetry={retry} />
      ) : null}
      {shown ? <Contradicted reading={shown} /> : null}
      {shown ? (
        <Read
          key={`${shown.parseId}:${looked?.join(",")}:${mismatch}`}
          {...props}
          reading={shown}
          mismatch={mismatch}
          atBalance={atBalance === true}
          drafts={drafts}
          answers={answers}
          listOpen={listOpen}
          onListOpen={setListOpen}
          onStale={retry}
        />
      ) : null}
      {checksum ? (
        <>
          <h4>{t("importCheck.choice")}</h4>
          {countOnly ? <p className="imp-q-text">{t("importCheck.choice.count")}</p> : null}
          <ChoiceGroup
            mode="select"
            label={t("importCheck.choice")}
            value={checksum.selected}
            onChange={(v) => {
              if (v === null || !shown || props.posting) return;
              answers.forget();
              props.onBalance(v as BalanceChoice, shown.parseId);
            }}
          >
            <div className="imp-card-variants">
              {checksum.choices.map((c) => (
                <ChoiceCard key={c} value={c} disabled={!shown} className="imp-card-option">
                  <strong>{t(`importReview.flag.checksum-mismatch.${c}` as MessageKey)}</strong>
                  <span className="imp-note">{t(`importCheck.then.${c}` as MessageKey)}</span>
                </ChoiceCard>
              ))}
            </div>
          </ChoiceGroup>
          <p className="imp-note">{t("importCheck.notAdded")}</p>
        </>
      ) : null}
      <div className="imp-q-foot">
        <Link href={props.rulesHref}>{t("importRules.open")}</Link>
        <Link href={props.filesHref}>{t("importCheck.skip")}</Link>
        {props.ownLook && looked && shown ? (
          <Button
            variant="primary"
            label={t("importCheck.looked")}
            disabled={waits || unseen}
            loading={props.posting}
            {...((waits || unseen) && { describedBy: reasonId })}
            onClick={() => {
              answers.forget();
              props.onLooked(shown.parseId);
            }}
          />
        ) : null}
      </div>
      {props.ownLook && looked && (waits || unseen) ? (
        <p id={reasonId} className="imp-note imp-check-reason">
          {t(why)}
        </p>
      ) : null}
    </section>
  );
}

/** What a file may prove against the account's memory (ENG-09@engine FR 3, FR 4), as the server names the fields. */
const PROVEN: ReadonlySet<string> = new Set([
  "date-order",
  "primary-date",
  "number",
  "direction",
  "amount",
  "balance",
  "fee",
]);

/** ENG-09@engine FR 3, FR 4: the file proves another reading than the previous files had; the file's own is in force. */
function Contradicted({ reading }: { reading: Reading }) {
  const { t } = useI18n();
  const of = (mark: string) => [
    ...new Set(
      (reading.remembered ?? []).flatMap((r) =>
        r.fields
          // An open field says it at its own question.
          .filter(
            (f) => f.mark === mark && !reading.open.some((o) => o.field === f.field && o.table === r.table),
          )
          .map((f) => (PROVEN.has(f.field) ? f.field : "unknown")),
      ),
    ),
  ];
  return (["conflict", "format-changed"] as const).map((mark) => {
    const fields = of(mark);
    if (fields.length === 0) return null;
    const what = fields.map((f) => t(`importCheck.memory.field.${f}` as MessageKey)).join(", ");
    return (
      <Banner
        key={mark}
        tone="warning"
        title={t(`importCheck.memory.${mark}`, { what })}
        text={t("importCheck.memory.text")}
      />
    );
  });
}

interface ReadProps {
  readonly reading: Reading;
  readonly mismatch: boolean;
  /** The failed checks are of a balance: a row may be said to break it. */
  readonly atBalance: boolean;
  readonly drafts: ReadRowsProps["drafts"];
  readonly answers: ReturnType<typeof useAnswers>;
  readonly listOpen: boolean;
  readonly onListOpen: (open: boolean) => void;
  readonly onStale: () => void;
}

function Read(props: CheckCardProps & ReadProps) {
  const { batchId, fileId, reading, looked, mismatch, atBalance, answers } = props;
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const num = (n: number) => formatNumber(locale, String(n));
  const [found, setFound] = useState<Around | "loading" | "error">("loading");
  const [tries, setTries] = useState(0);
  const records = reading.status.groups.flatMap((g) => g.review).join(",");
  const rows = (looked ?? []).join(",");
  const followed = mismatch && atBalance && reading.status.groups.length <= 1;
  const starts = reading.tables.map((x) => x.firstRecord).join(",");
  const { onStale, onShown, lookedCount } = props;
  useEffect(() => {
    let live = true;
    const record = new Set(records.split(",").filter(Boolean).map(Number));
    const number = new Set(rows.split(",").filter(Boolean).map(Number));
    const wanted = (r: EngineRow) => record.has(r.record) || (r.row !== null && number.has(r.row));
    // Each set is counted apart: one row may be named by both.
    const seen = (all: readonly EngineRow[]) =>
      all.filter((r) => record.has(r.record)).length >= record.size &&
      all.filter((r) => r.row !== null && number.has(r.row)).length >= number.size;
    const pages = async (view: "operations" | "skipped", done: (all: EngineRow[]) => boolean) => {
      const all: EngineRow[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < PAGES; page++) {
        const o: Page = await loadRows(api, batchId, fileId, view, null, cursor);
        if (!live) return null;
        if (!o.ok || o.data.parseId !== reading.parseId) {
          setFound("error");
          // The file was read again meanwhile: so is its reading.
          if (o.ok || (o.kind === "problem" && o.problem.code === "BATCH_STATE_CONFLICT")) onStale();
          return null;
        }
        all.push(...o.data.items);
        cursor = o.data.nextCursor;
        if (!cursor || done(all)) break;
      }
      return all;
    };
    void (async () => {
      const tables = starts.split(",").map(Number);
      const gaps = (read: readonly EngineRow[]) => (followed ? gapsOf(read, tables) : []);
      const all = await pages("operations", (read) => seen(read) && (!followed || gaps(read).length > 0));
      if (!all) return;
      const other = seen(all) ? [] : await pages("skipped", (read) => seen([...all, ...read]));
      if (!other) return;
      // Each row to look at with the one before and the one after it.
      const breaks = gaps(all);
      const broken = new Set(breaks.map((b) => b.record));
      const flagged = (r: EngineRow) => wanted(r) || broken.has(r.record);
      const near = (r: EngineRow | undefined) => r !== undefined && flagged(r);
      const around = [
        ...all.filter((_, i) => near(all[i - 1]) || near(all[i]) || near(all[i + 1])),
        ...other.filter((r) => wanted(r) && !all.some((x) => x.record === r.record)),
      ].sort((a, b) => a.record - b.record);
      const cut = around.slice(0, SHOWN);
      // With no balance printed at the rows, the check names all of them: none is where it breaks.
      const running = all.some((r) => r.balance !== null);
      const marked = broken.size > 0 ? broken : mismatch && atBalance && running ? record : new Set<number>();
      const wantedCount = Math.max(record.size, number.size, around.filter(flagged).length, lookedCount);
      setFound({ rows: cut, breaks, marked, all, count: cut.filter(flagged).length, of: wantedCount });
    })();
    return () => {
      live = false;
    };
  }, [
    api,
    batchId,
    fileId,
    records,
    rows,
    lookedCount,
    starts,
    followed,
    mismatch,
    atBalance,
    reading.parseId,
    onStale,
    tries,
  ]);
  useEffect(
    () => onShown(fileId, found === "loading" ? null : found === "error" ? "error" : reading.parseId),
    [fileId, onShown, found, reading.parseId],
  );
  const list: Parameters<typeof Rows>[0] = {
    batchId,
    fileId,
    file: props.file,
    reading,
    typable: new Set(),
    typed: 0,
    posting: props.posting,
    drafts: props.drafts,
    keep: answers.keep,
    onType: () => {},
    onAnswer: (set, clear) => answers.answer(set, clear, (s, c) => props.onAnswer(reading.parseId, s, c)),
    view: "operations",
    kind: null,
  };
  return (
    <>
      <FileStatus reading={reading} short={mismatch} />
      {found === "loading" ? <Skeleton variant="row" /> : null}
      {found === "error" ? (
        <ErrorState
          role="alert"
          text={t("importRead.error")}
          onRetry={() => {
            setFound("loading");
            setTries((n) => n + 1);
            onStale();
          }}
        />
      ) : null}
      {typeof found === "object" && found.rows.length > 0 ? (
        <NearRows
          found={found}
          title={t(found.marked.size > 0 ? "importCheck.gap" : "importCheck.look.rows")}
        />
      ) : null}
      {typeof found === "object" && found.count < found.of ? (
        <p className="imp-note">{t("importCheck.shown", { n: num(found.count), total: num(found.of) })}</p>
      ) : null}
      <Disclosure
        variant="row"
        open={props.listOpen}
        onToggle={props.onListOpen}
        panel={<Rows key={reading.parseId} {...list} />}
      >
        {t("importCheck.all", { n: num(reading.counts.operations) })}
      </Disclosure>
    </>
  );
}

interface Around {
  readonly rows: readonly EngineRow[];
  readonly all: readonly EngineRow[];
  readonly breaks: readonly Break[];
  readonly marked: ReadonlySet<number>;
  readonly count: number;
  readonly of: number;
}

/** The rows around the gap; the broken one says so in words. */
function NearRows({ found, title }: { found: Around; title: string }) {
  const { t, locale } = useI18n();
  const balances = found.rows.some((r) => r.balance !== null);
  const money = (value: string | null, currency: string | null) =>
    value === null || !currency ? "" : sumText(locale, value, currency);
  const day = (record: number) => {
    const date = found.all.find((r) => r.record === record)?.date;
    return date ? formatDate(locale, date) : null;
  };
  const [first] = found.breaks;
  const from = first ? day(first.after) : null;
  const to = first ? day(first.record) : null;
  const note = (r: EngineRow) => {
    if (!found.marked.has(r.record)) return null;
    const expected = found.breaks.find((b) => b.record === r.record)?.expected;
    return (
      <span className="imp-check-gap">
        {expected === undefined
          ? t("importCheck.gap.check")
          : t("importCheck.gap.expected", { amount: money(expected, r.currency) })}
      </span>
    );
  };
  return (
    <>
      {from && to ? <p className="imp-q-text">{t("importCheck.gap.between", { from, to })}</p> : null}
      <h4>{title}</h4>
      <Table
        flat
        caption={title}
        columns={[
          { key: "op", label: t("importCheck.column.operation"), width: balances ? "40%" : "65%" },
          { key: "sum", label: t("importCheck.column.amount"), type: "amount" },
          ...(balances
            ? [{ key: "balance", label: t("importCheck.column.balance"), type: "amount" as const }]
            : []),
        ]}
        rows={found.rows.map((r) => ({
          id: String(r.record),
          ...(found.marked.has(r.record) && { marks: { [balances ? "balance" : "op"]: "diff" as const } }),
          cells: {
            op: (
              <span className="imp-check-cell">
                {r.text ? (
                  <bdi>{r.text}</bdi>
                ) : (
                  t("importRead.row", { row: formatNumber(locale, String(r.row ?? r.record)) })
                )}
                {r.date ? <span className="imp-note">{formatDate(locale, r.date)}</span> : null}
                <Marks row={r} />
                {balances ? null : note(r)}
              </span>
            ),
            sum: (
              <span className="imp-check-cell">
                {money(r.amount, r.currency)}
                {r.rateDate ? (
                  <span className="imp-note">
                    {t("importRead.rate", { date: formatDate(locale, r.rateDate) })}
                  </span>
                ) : null}
              </span>
            ),
            balance: (
              <span className="imp-check-cell">
                {money(r.balance, r.currency)}
                {note(r)}
              </span>
            ),
          },
        }))}
      />
    </>
  );
}
