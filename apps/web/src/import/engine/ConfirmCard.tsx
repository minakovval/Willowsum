import { Fragment, useEffect, useRef, useState } from "react";
import { useI18n } from "@willowsum/i18n";
import { Badge, Banner, Button, ChoiceCard, ChoiceGroup } from "@willowsum/ui";
import { useAuthApi } from "../../auth/api.ts";
import { loadOriginal, ORIGINAL_PAGE_ROWS } from "../originalApi.ts";
import { rowsText } from "../model.ts";
import type { Failure } from "../useReviewStep.ts";
import { mergedAnswers, type CardField, type CardModel, type Option, type Sentence } from "./cardModel.ts";
import type { Answers, Reading } from "./readingApi.ts";
import "./card.css";
import { AnswerFailed } from "./AnswerNotes.tsx";
import { Contradicted } from "./Contradicted.tsx";

export interface CardFailure {
  /** The file was read again meanwhile (409): the card shows the new reading. */
  readonly conflict: boolean;
  readonly failure: Failure;
}

const Words = ({ sentence }: { sentence: Sentence }) => (
  <span>
    {sentence.map((s, i) => {
      if (s.end)
        return (
          <Fragment key={i}>
            <span className="ws-visually-hidden">{s.text}</span>
            <br />
          </Fragment>
        );
      const text = s.bdi ? <bdi>{s.text}</bdi> : s.text;
      return s.strong ? <strong key={i}>{text}</strong> : <span key={i}>{text}</span>;
    })}
  </span>
);

const Lines = ({ option }: { option: Pick<Option, "lines"> }) => (
  <span className="imp-card-option">
    {option.lines.map((line, i) => (
      <Words key={i} sentence={line} />
    ))}
  </span>
);

/** «У файлі: …»: the original cells of one row, as the file prints them. */
export function FileRow({ batchId, fileId, row }: { batchId: string; fileId: string; row: number }) {
  const { t } = useI18n();
  const api = useAuthApi();
  const [cells, setCells] = useState<readonly string[] | null>(null);
  useEffect(() => {
    let live = true;
    void loadOriginal(api, batchId, fileId, Math.ceil(row / ORIGINAL_PAGE_ROWS)).then((o) => {
      // The card stands without the line: «Відкрити файл» shows the same row and says what went wrong.
      if (live && o.ok) setCells(o.data.rows.find((r) => r.row === row)?.cells ?? null);
    });
    return () => {
      live = false;
    };
  }, [api, batchId, fileId, row]);
  if (!cells) return null;
  const parts = cells.filter((c) => c.trim() !== "");
  return (
    <p className="imp-note">
      {t("importCard.inFile")}{" "}
      {parts.map((c, i) => (
        <span key={i}>
          {i > 0 ? " · " : null}
          <bdi>{c}</bdi>
        </span>
      ))}
    </p>
  );
}

/**
 * ENG-08@engine FR 1–3, FR 8, FR 14; IMP-08@engine FR 3: the one confirmation card of a file read by the new engine —
 * the row in words with its ready variants, or one group per open field. Nothing is chosen beforehand: a tap on a variant
 * is the answer (a group of buttons, so moving over the variants with the keyboard answers nothing).
 */
export function ConfirmCard(props: {
  batchId: string;
  fileId: string;
  file: string;
  model: CardModel;
  /** The reading the model is of. */
  reading: Reading;
  posting: boolean;
  failed: CardFailure | null;
  onAnswer: (answers: Answers) => void;
  onOpen: (row: number | null) => void;
  accountsHref: string;
  rulesHref: string;
}) {
  const { batchId, fileId, file, model, posting, failed, onAnswer, onOpen } = props;
  const { t, locale } = useI18n();
  const [editing, setEditing] = useState<ReadonlySet<string>>(new Set());
  const [sent, setSent] = useState<Answers | null>(null);
  const id = (field: string) => `engine:${fileId}:${field}-h`;
  // The button that had the focus is gone or was taken from it: the focus goes to what replaces it.
  const opened = useRef<string | null>(null);
  const retryBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (opened.current === null) return;
    document.getElementById(`engine:${fileId}:${opened.current}`)?.querySelector("button")?.focus();
    opened.current = null;
  }, [editing, fileId]);
  useEffect(() => {
    const button = retryBox.current?.querySelector("button");
    const at = document.activeElement;
    // A person who has gone elsewhere meanwhile is left there.
    if (button && (at === document.body || button.closest("section")!.contains(at))) button.focus();
  }, [failed]);
  const answer = (answers: Answers) => {
    if (posting) return;
    setSent(answers);
    onAnswer(answers);
  };
  const filled = (f: CardField) => f.remembered?.mark === "as-previous" && !editing.has(f.key);
  // ENG-09@engine FR 3: stands on the hints of its table, so only while memory fills every question of it.
  const hinted = model.hinted.filter((h) => {
    const asked = model.fields.filter((f) => f.tables?.includes(h.table) ?? true);
    return asked.length > 0 && asked.every(filled);
  });
  const memory = [...model.fields.filter(filled).map((f) => ({ key: f.key, ...f.remembered! })), ...hinted];
  const remembered = memory.map((m) => m.answers);
  // ENG-09@engine FR 9: said once for a table, under the first row memory fills from it.
  const told = new Set<number>();
  const uncheckedAt = new Set(
    memory.flatMap((m) => {
      const news = m.unchecked.filter((table) => !told.has(table));
      for (const table of news) told.add(table);
      return news.length > 0 ? [m.key] : [];
    }),
  );
  const unchecked = (key: string) =>
    uncheckedAt.has(key) ? <p className="imp-note">{t("importCard.unchecked")}</p> : null;
  // A note's own «Виправити правила» is not repeated in the footer.
  const rulesNoted = model.fields.some((f) => f.note?.to === "rules" && !filled(f));
  const several = model.fields.length > 1;
  const title = several ? t("importCard.title") : model.fields[0]!.heading;

  const markOf = (f: CardField) =>
    f.remembered ? (
      <Badge
        tone={f.remembered.mark === "as-previous" ? "info" : "attention"}
        label={t(`importCard.mark.${f.remembered.mark}`)}
      />
    ) : null;

  const changeName = (f: CardField) => {
    const alike = model.fields.filter((x) => x.heading === f.heading);
    const heading = alike.length > 1 ? `${f.heading} (${alike.indexOf(f) + 1})` : f.heading;
    return t("importCard.change.of", { heading });
  };

  const body = (f: CardField) => {
    if (filled(f))
      return (
        <div className="imp-card-filled">
          <Lines option={f.remembered!} />
          {markOf(f)}
          <Button
            variant="quiet"
            label={t("importCard.change")}
            {...(several && { ariaLabel: changeName(f) })}
            onClick={() => {
              opened.current = f.key;
              // A refused «Підтвердити» is not sent again with what is being changed.
              setSent(null);
              setEditing(new Set([...editing, f.key]));
            }}
          />
        </div>
      );
    if (f.note)
      return (
        <>
          <p className="imp-q-text">{f.note.text}</p>
          <div>
            <Button
              label={t(f.note.to === "accounts" ? "importCard.to.accounts" : "importRules.open")}
              href={f.note.to === "accounts" ? props.accountsHref : props.rulesHref}
            />
          </div>
        </>
      );
    return (
      <ChoiceGroup mode="action" label={f.heading}>
        <div className="imp-card-variants">
          {f.options.map((o) => (
            <ChoiceCard key={o.label} disabled={posting} onChoose={() => answer(o.answers)}>
              <Lines option={o} />
            </ChoiceCard>
          ))}
        </div>
      </ChoiceGroup>
    );
  };

  return (
    <section
      className="ws-card imp-q"
      aria-labelledby={`engine:${fileId}-h`}
      data-blocking
      // A held Enter opens the variants, and its repeats must not choose the one that takes the focus.
      onKeyDown={(e) => {
        if (e.repeat && e.key === "Enter") e.preventDefault();
      }}
    >
      <h3 id={`engine:${fileId}-h`} tabIndex={-1} data-engine-next={several ? undefined : true}>
        {title}
      </h3>
      <p className="imp-note">
        <bdi>{file}</bdi>
      </p>
      <p className="imp-q-text">
        {t(model.joint ? "importCard.row.text" : "importCard.text")}{" "}
        {t("importCard.affects", { rows: rowsText(t, locale, model.rows) })}
      </p>
      <Contradicted reading={props.reading} text="importCard.memory.text" />
      {model.examples
        .filter((row) => !model.fields.some((f) => f.row === row))
        .map((row) => (
          <FileRow key={row} batchId={batchId} fileId={fileId} row={row} />
        ))}
      {model.fields.map((f) => (
        <div key={f.key} id={`engine:${fileId}:${f.key}`} className="imp-card-field">
          {several ? (
            <h4 id={id(f.key)} tabIndex={-1} data-engine-next={f.note ? undefined : true}>
              {f.heading}
            </h4>
          ) : null}
          {f.row !== null ? <FileRow batchId={batchId} fileId={fileId} row={f.row} /> : null}
          {f.reopened ? <Badge tone="attention" label={t("importCard.again")} /> : null}
          {f.remembered && f.remembered.mark !== "as-previous" ? markOf(f) : null}
          {body(f)}
          {unchecked(f.key)}
        </div>
      ))}
      {hinted.map((h) => (
        <div key={h.key} className="imp-card-field">
          <h4>{h.heading}</h4>
          <div className="imp-card-filled">
            <Lines option={h} />
            <Badge tone="info" label={t("importCard.mark.as-previous")} />
          </div>
          {unchecked(h.key)}
        </div>
      ))}
      <p className="imp-note" role="status" aria-live="polite">
        {posting ? t("importCard.saving") : ""}
      </p>
      {failed?.conflict ? <Banner tone="warning" title={t("importCard.conflict")} /> : null}
      {failed && !failed.conflict ? (
        <div ref={retryBox}>
          <AnswerFailed failure={failed.failure} onRetry={sent ? () => answer(sent) : undefined} />
        </div>
      ) : null}
      <div className="imp-q-foot">
        {remembered.length > 0 ? (
          <Button
            variant="primary"
            disabled={posting}
            label={t("importCard.confirm")}
            onClick={() => answer(mergedAnswers(remembered))}
          />
        ) : null}
        <Button
          label={t("importQ.openFile")}
          ariaLabel={t("importQ.openFile.of", { file })}
          onClick={() => onOpen(model.examples[0] ?? null)}
        />
        {rulesNoted ? null : <Button label={t("importRules.open")} href={props.rulesHref} />}
      </div>
    </section>
  );
}
