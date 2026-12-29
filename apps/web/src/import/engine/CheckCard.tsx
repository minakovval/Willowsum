import { useEffect, useState } from "react";
import { formatNumber, useI18n, type MessageKey } from "@willowsum/i18n";
import { Banner, ChoiceCard, ChoiceGroup, Disclosure, ErrorState, Link, Skeleton } from "@willowsum/ui";
import type { BalanceChoice, ChecksumQuestion } from "../questionsModel.ts";
import type { CardFailure } from "./ConfirmCard.tsx";
import { sumText } from "./cardModel.ts";
import {
  countOut,
  FileStatus,
  Rows,
  useAnswers,
  useReading,
  type FileReading,
  type ReadRowsProps,
} from "./ReadRows.tsx";
import type { Reading } from "./readingApi.ts";
import "./card.css";

export interface CheckCardProps {
  readonly id: string;
  readonly batchId: string;
  readonly fileId: string;
  readonly file: string;
  readonly named: boolean;
  readonly round: number;
  readonly checksum: ChecksumQuestion;
  readonly posting: boolean;
  readonly failed: CardFailure | null;
  readonly rulesHref: string;
  readonly filesHref: string;
  readonly onReading: (fileId: string, reading: FileReading) => void;
  readonly onBalance: (choice: BalanceChoice, parseId: string) => void;
  readonly onAnswer: (parseId: string, ...answer: Parameters<ReadRowsProps["onAnswer"]>) => Promise<boolean>;
}

/** «Не сходиться» (ENG-07@engine FR 8); the app never adds the missing operation. */
export function CheckCard(props: CheckCardProps) {
  const { id, checksum, file } = props;
  const { t, locale } = useI18n();
  const { reading, retry } = useReading(props.batchId, props.fileId, props.round);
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
  // Until the reading says what kind of check failed, the figure is not shown: it may be a count.
  const heading = bad?.difference
    ? (countOut(t, locale, bad.difference) ?? t("importCheck.title", { difference: sum }))
    : t("importRead.status.mismatch.short");
  return (
    <section
      className="ws-card imp-q"
      aria-labelledby={`${id}-h`}
      data-blocking={checksum.blocking || undefined}
    >
      <h3 id={`${id}-h`} tabIndex={-1}>
        {heading}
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
      {reading === "error" ? <ErrorState role="alert" text={t("importRead.error")} onRetry={retry} /> : null}
      {shown ? (
        <Read
          key={shown.parseId}
          {...props}
          reading={shown}
          drafts={drafts}
          answers={answers}
          listOpen={listOpen}
          onListOpen={setListOpen}
        />
      ) : null}
      <h4>{t("importCheck.choice")}</h4>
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
      <div className="imp-q-foot">
        <Link href={props.rulesHref}>{t("importRules.open")}</Link>
        <Link href={props.filesHref}>{t("importCheck.skip")}</Link>
      </div>
    </section>
  );
}

interface ReadProps {
  readonly reading: Reading;
  readonly drafts: ReadRowsProps["drafts"];
  readonly answers: ReturnType<typeof useAnswers>;
  readonly listOpen: boolean;
  readonly onListOpen: (open: boolean) => void;
}

function Read(props: CheckCardProps & ReadProps) {
  const { batchId, fileId, reading, answers } = props;
  const { t, locale } = useI18n();
  const num = (n: number) => formatNumber(locale, String(n));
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
      <FileStatus reading={reading} short />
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
