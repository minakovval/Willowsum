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
import type { ReviewFile } from "../reviewModel.ts";
import type { CardFailure } from "./ConfirmCard.tsx";
import { isDecimalText, sumText } from "./cardModel.ts";
import { gapsOf, type Break } from "./gap.ts";
import { Gaps, magnitude, pluralForm } from "./Gaps.tsx";
import { Decimal } from "@willowsum/domain-kernel";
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
import { Contradicted } from "./Contradicted.tsx";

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
  /** The statement's closing balance and end date as the server took them; null — it took none. */
  readonly bounds?: ReviewFile["bounds"] | null;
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
  const sum = difference === null ? "" : sumText(locale, difference, bad!.currency);
  const mismatch = checksum !== null || bad !== undefined;
  const atBalance = shown?.status.groups.every((g) => g.status !== "mismatch" || ofBalance(g.difference));
  // Until the reading says what kind of check failed, the figure is not shown: it may be a count.
  const places = bad?.breaks?.count ?? 0;
  // A balance out with no place to show: said in plain words, the difference stands in the sentence under it.
  const unplaced =
    places === 0 && shown?.status.groups.length === 1 && atBalance === true && !!bad?.difference;
  // IMP-17@engine: missing operations are told, not asked.
  const auto = checksum?.auto ?? null;
  const heading =
    places > 0
      ? t(
          `importCheck.${auto ? "told" : "pairs"}.title.${auto && places === 1 ? "single" : pluralForm(locale, places)}` as MessageKey,
          {
            count: formatNumber(locale, String(places)),
          },
        )
      : unplaced
        ? t(shown.answers.balance ? "importCheck.unmatched.typed" : "importCheck.unmatched.title")
        : bad?.difference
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
      ? "importCheck.rows.failed"
      : "importQ.engine.loading";
  const bounds = props.bounds;
  const closing = bounds?.closing ?? null;
  const typed = shown?.answers.balance !== undefined;
  /** What each choice is called and what it does (IMP-17@engine FR 4); the server says which there are. */
  const card = (choice: BalanceChoice) => {
    if (choice === "keep")
      return [
        t("importCheck.card.keep"),
        // The mark on the account stands only where its balance could be taken from the file.
        t(checksum?.choices.includes("update") ? "importCheck.card.badge" : "importCheck.then.keep"),
      ] as const;
    return [
      closing === null
        ? t("importReview.flag.checksum-mismatch.update")
        : t(typed ? "importCheck.card.typed" : "importCheck.card.file", {
            amount: sumText(locale, closing, bounds!.currency),
          }),
      bounds?.end
        ? t("importCheck.card.on", { date: formatDate(locale, bounds.end) })
        : t("importCheck.then.update"),
    ] as const;
  };
  const operations = shown?.counts.operations ?? 0;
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
      {shown ? <Contradicted reading={shown} text="importCheck.memory.text" /> : null}
      {shown ? (
        <Read
          key={`${shown.parseId}:${looked?.join(",")}:${mismatch}`}
          {...props}
          reading={shown}
          mismatch={mismatch}
          atBalance={atBalance === true}
          closing={closing}
          auto={auto}
          drafts={drafts}
          answers={answers}
          listOpen={listOpen}
          onListOpen={setListOpen}
          onStale={retry}
        />
      ) : null}
      {checksum && !auto ? (
        <>
          <h4>{t("importCheck.balance")}</h4>
          {countOnly ? <p className="imp-q-text">{t("importCheck.choice.count")}</p> : null}
          <ChoiceGroup
            mode="select"
            label={t("importCheck.balance")}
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
                  <strong>{card(c)[0]}</strong>
                  <span className="imp-note">{card(c)[1]}</span>
                </ChoiceCard>
              ))}
            </div>
          </ChoiceGroup>
          <p className="imp-note">
            {shown && checksum.choices.length > 1
              ? t(`importCheck.both.${pluralForm(locale, operations)}` as MessageKey, {
                  count: formatNumber(locale, String(operations)),
                })
              : t("importCheck.notAdded")}
          </p>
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

interface ReadProps {
  readonly reading: Reading;
  readonly mismatch: boolean;
  /** The failed checks are of a balance: a row may be said to break it. */
  readonly atBalance: boolean;
  readonly closing: string | null;
  /** What the server does with the account's balance where nothing is asked; null — the card asks. */
  readonly auto: ChecksumQuestion["auto"];
  readonly drafts: ReadRowsProps["drafts"];
  readonly answers: ReturnType<typeof useAnswers>;
  readonly listOpen: boolean;
  readonly onListOpen: (open: boolean) => void;
  readonly onStale: () => void;
}

function Read(props: CheckCardProps & ReadProps) {
  const { batchId, fileId, reading, looked, mismatch, atBalance, answers, auto, bounds, closing } = props;
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const num = (n: number) => formatNumber(locale, String(n));
  const [found, setFound] = useState<Around | "loading" | "error">("loading");
  const [tries, setTries] = useState(0);
  const records = reading.status.groups.flatMap((g) => g.review).join(",");
  const rows = (looked ?? []).join(",");
  const [group] = reading.status.groups;
  const alone = reading.status.groups.length === 1;
  const breaks = alone && group!.breaks && group!.breaks.count > 0 ? group!.breaks : null;
  // The server looked for the places: none is guessed here. Only a reading stored earlier has none of its own.
  const unsearched = group?.breaks === undefined;
  const followed = mismatch && atBalance && reading.status.groups.length <= 1 && unsearched;
  const paired = new Set(breaks?.pairs.flatMap((p) => [p.before.record, p.after.record]));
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
      // A server that looked for the places and found none leaves no row to be marked as the break.
      const named = unsearched && mismatch && atBalance && running ? record : new Set<number>();
      const marked = broken.size > 0 ? broken : named;
      const wantedCount = Math.max(record.size, number.size, around.filter(flagged).length, lookedCount);
      const count = cut.filter(flagged).length;
      const listed = cut.filter(flagged).map((r) => r.record);
      setFound({ rows: cut, breaks, marked, all, count, of: wantedCount, flagged: listed });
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
    unsearched,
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
  // With the pairs shown, the list of rows to look at is only for a row that is in none of them.
  const near = typeof found === "object" && found.rows.length > 0;
  const beyond = near && (!breaks || found.flagged.some((record) => !paired.has(record)));
  const difference = alone && !breaks && mismatch && atBalance ? (group!.difference ?? null) : null;
  // A closing balance with no date is not offered by the server: the account then keeps what it has.
  const notice =
    auto === "update" && closing && bounds?.end
      ? t("importCheck.told.update", {
          amount: sumText(locale, closing, bounds.currency),
          date: formatDate(locale, bounds.end),
        })
      : auto
        ? t(auto === "keep-newer" ? "importCheck.told.newer" : "importCheck.told.keep")
        : null;
  const looks = mismatch && !auto && group?.looks !== "missing" ? group?.looks : undefined;
  const told = notice ? (
    <>
      <p className="imp-q-text">
        {t((breaks?.count ?? 1) > 1 ? "importCheck.told.text.several" : "importCheck.told.text")}
      </p>
      <p className="imp-q-text">{notice}</p>
    </>
  ) : null;
  return (
    <>
      {looks ? <p className="imp-q-text">{t(`importCheck.looks.${looks}`)}</p> : null}
      {breaks ? (
        <>
          {told}
          <Gaps breaks={breaks} currency={group!.currency} told={auto !== null || looks !== undefined} />
        </>
      ) : (
        <FileStatus reading={reading} short={mismatch} />
      )}
      {difference ? (
        <Unmatched reading={reading} bounds={props.bounds ?? null} difference={difference} />
      ) : null}
      {breaks ? null : told}
      {found === "loading" ? <Skeleton variant="row" /> : null}
      {found === "error" ? (
        <ErrorState
          role="alert"
          text={t("importCheck.rows.failed")}
          onRetry={() => {
            setFound("loading");
            setTries((n) => n + 1);
            onStale();
          }}
        />
      ) : null}
      {beyond ? (
        <NearRows
          found={found}
          title={t(found.marked.size > 0 ? "importCheck.gap" : "importCheck.look.rows")}
        />
      ) : null}
      {typeof found === "object" && beyond && found.count < found.of ? (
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
  readonly flagged: readonly number[];
}

/** IMP-17@engine FR 4: with no pair to show, what does not match is said in words. */
function Unmatched({
  reading,
  bounds,
  difference,
}: {
  reading: Reading;
  bounds: ReviewFile["bounds"] | null;
  difference: NonNullable<Reading["status"]["groups"][number]["difference"]>;
}) {
  const { t, locale } = useI18n();
  const currency = reading.status.groups[0]!.currency;
  const money = (value: string) => sumText(locale, value, currency);
  const closing = bounds?.closing ?? null;
  const off = money(magnitude(difference.value));
  const ends = difference.kind === "closing-balance";
  const sums = [closing, difference.value].every((v) => v !== null && isDecimalText(v));
  // With the closing one the only figure of the file, its sentence says it all, the date included.
  const alone = ends && sums && !bounds?.opening;
  const dated = alone && !reading.answers.balance && bounds?.end;
  // The file's own figures, where the reading has them; a typed one is not the file's.
  const printed =
    reading.answers.balance || alone
      ? []
      : ([
          ["opening", bounds?.opening, bounds?.start],
          ["closing", closing, bounds?.end],
        ] as const);
  return (
    <>
      <p className="imp-q-text">
        {ends && sums
          ? t(`importCheck.sum.${reading.answers.balance ? "typed" : dated ? "closing.dated" : "closing"}`, {
              ...(dated && { date: formatDate(locale, dated) }),
              computed: money(new Decimal(closing!).minus(difference.value).toFixed()),
              closing: money(closing!),
              difference: off,
            })
          : t(
              // An opening figure that is off leaves the rows following each other: it is the ends that differ.
              ends || difference.kind === "opening-balance"
                ? "importCheck.sum.ends"
                : difference.kind === "previous-closing-balance"
                  ? "importCheck.sum.previous"
                  : "importCheck.sum.rows",
              { difference: off },
            )}
      </p>
      {printed.map(([end, value, date]) =>
        value ? (
          <p key={end} className="imp-q-text">
            {t(`importCheck.file.${end}${date ? "" : ".undated"}` as MessageKey, {
              amount: sumText(locale, value, bounds!.currency),
              ...(date && { date: formatDate(locale, date) }),
            })}
          </p>
        ) : null,
      )}
    </>
  );
}

/** The rows around the gap; the broken one says so in words. */
function NearRows({ found, title }: { found: Around; title: string }) {
  const { t, locale } = useI18n();
  const balances = found.rows.some((r) => r.balance !== null);
  const money = (value: string | null, currency: string | null) =>
    value === null ? "" : sumText(locale, value, currency);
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
