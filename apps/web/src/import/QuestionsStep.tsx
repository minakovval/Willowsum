import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  formatDate,
  formatMoney,
  formatNumber,
  useI18n,
  type Locale,
  type MessageKey,
} from "@willowsum/i18n";
import {
  Badge,
  Banner,
  Button,
  ChoiceCard,
  ChoiceGroup,
  EmptyState,
  ErrorState,
  Skeleton,
  Stepper,
  WizardBar,
} from "@willowsum/ui";
import { hrefFor } from "../routing/useHashPath.ts";
import { importPath, rulesPath } from "../routing/routes.ts";
import { ReparseDialog } from "../importTemplates/ReparseDialog.tsx";
import { AccountSummaryCard } from "./AccountSummaryCard.tsx";
import { armApply } from "./applyIntent.ts";
import { peekNewPairs, spendNewPairs } from "./newPairs.ts";
import { DuplicatesCompare } from "./DuplicatesCompare.tsx";
import { ReimportReview } from "./reimport/ReimportReview.tsx";
import { rowsText, willAddText } from "./model.ts";
import { pluralForm } from "./engine/Gaps.tsx";
import { CheckCard } from "./engine/CheckCard.tsx";
import { FileRows, type FileReading } from "./engine/ReadRows.tsx";
import { doubtOf } from "./engine/doubt.ts";
import { ConfirmCard } from "./engine/ConfirmCard.tsx";
import { awaitsAccounts, openHere } from "./engine/accountQuestions.ts";
import { cardOf } from "./engine/cardModel.ts";
import { OriginalPane } from "./OriginalPane.tsx";
import { blockerOf } from "./readiness.ts";
import {
  decisionOf,
  type ChecksumQuestion,
  type DateOrder,
  type Decimal,
  type Question,
  type SignAction,
  reasonOf,
  toBeWritten,
} from "./questionsModel.ts";
import type { DecisionInput } from "./reviewApi.ts";
import { ErrorRows } from "./errorRows.tsx";
import { FilledRows, FillDialog, FillOffer } from "./FillAmount.tsx";
import { fillChoiceOf } from "./fillAmount.ts";
import { LeaveOutErrors, type LeaveOutHandle } from "./leaveOut.tsx";
import { SignRows } from "./SignRows.tsx";
import { TypedRowDialog, type TypingRow } from "./TypedRowDialog.tsx";
import type { TypedRow } from "./typedFields.ts";
import { TypedRows } from "./TypedRows.tsx";
import { AnswerNotes } from "./engine/AnswerNotes.tsx";
import { useQuestionsStep } from "./useQuestionsStep.ts";
import { neighbour, stepHref, useWizardRow } from "./useStepRow.ts";
import "./import.css";
import { ReadAgainPanel } from "./ReadAgainPanel.tsx";

type T = (key: MessageKey, params?: Record<string, string | number>) => string;

/** «3 питання»: the plural form of a question count (uk: one, few, many, other). */
const questionsText = (t: T, locale: Locale, count: number): string => {
  const rule = new Intl.PluralRules(locale === "uk" ? "uk-UA" : "en-GB").select(count);
  const form = rule === "one" || rule === "few" || rule === "many" ? rule : "other";
  return t(`importQ.count.${form}` as MessageKey, { count });
};

/**
 * IMP-08@main-flows FR 16: a sentence with text from the file or an amount in it. The values of `isolated` are
 * wrapped in `<bdi>`, so an Arabic or Hebrew text does not reorder the words and the numbers around it.
 */
const isolating = (
  t: T,
  key: MessageKey,
  params: Record<string, string | number>,
  isolated: readonly string[],
): ReactNode => {
  const marked: Record<string, string | number> = { ...params };
  for (const name of isolated) marked[name] = `\u0000${name}\u0000`;
  const parts = t(key, marked).split("\u0000");
  return parts.map((part, i) =>
    i % 2 === 1 ? <bdi key={i}>{String(params[part] ?? "")}</bdi> : part === "" ? null : part,
  );
};

const FLAG_KNOWN = ["card-sign", "no-transactions"];

const ignoreReading = () => {};

/**
 * IMP-08@main-flows FR 12, FR 13, AC 2–9 (G16; boards «Review» and «ReviewDupes5»): the step «Перевірка» — only the
 * questions whose answer changes what is written, each with the variant the system chose already marked, «Відкрити
 * файл» at the question's row, the comparison of duplicates and «Застосувати». The rows read without a doubt are one
 * line. Every answer is a decision of the import API; nothing is written before «Застосувати».
 */
export function QuestionsStep({ batchId }: { batchId: string }) {
  const { t, locale } = useI18n();
  const step = useQuestionsStep(batchId);
  const { view, questions } = step;
  const [open, setOpen] = useState<{ fileId: string; row: number | null } | null>(null);
  // IMP-18@main-flows FR 3: the pairs the apply sent back (409 `new-pair`); their file's comparison opens at once.
  const [fresh] = useState(() => peekNewPairs(batchId));
  const [compare, setCompare] = useState<string | null>(() => fresh[0]?.fileId ?? null);
  const leaveOut = useRef<LeaveOutHandle>(null);
  const [leftOut, setLeftOut] = useState<ReadonlyMap<string, number>>(new Map());
  // A file with no account of its own: only the rows that do not wait for the account's currency may be skipped. Of a
  // file whose card waits (ENG-08@engine FR 8) none may: its rows are not read yet.
  const only = useMemo(
    () =>
      view.kind === "ready"
        ? new Map<string, ReadonlySet<number>>([
            ...[...view.unbound.keys()].flatMap((id) => {
              const d = view.data.get(id);
              return d ? [[id, new Set(d.errorRows.map((r) => r.row))] as const] : [];
            }),
            ...view.files.flatMap((f) => (f.engine?.length ? [[f.fileId, new Set<number>()] as const] : [])),
          ])
        : new Map<string, ReadonlySet<number>>(),
    [view],
  );
  // ENG-08@engine: the readings the cards of rows have read; the heading speaks by them.
  const [readings, setReadings] = useState<ReadonlyMap<string, FileReading>>(new Map());
  const onReading = useCallback(
    (fileId: string, reading: FileReading) => setReadings((m) => new Map(m).set(fileId, reading)),
    [],
  );
  // The files whose last answer was sent from «Пропущені рядки»: its failure is said there, else on the check card.
  const [fromRows, setFromRows] = useState<ReadonlySet<string>>(new Set());
  const sentFrom = (fileId: string, rows: boolean) =>
    setFromRows((s) => (rows ? new Set(s).add(fileId) : new Set([...s].filter((id) => id !== fileId))));
  const [shownRows, setShownRows] = useState<ReadonlyMap<string, string | null>>(new Map());
  const onShown = useCallback(
    (fileId: string, seen: string | null) => setShownRows((m) => new Map(m).set(fileId, seen)),
    [],
  );
  // IMP-05@main-flows FR 10–12: the file whose empty amounts are being filled, and the block to focus once it is drawn.
  const [filling, setFilling] = useState<string | null>(null);
  const focusBlock = useRef<{ id: string; from: unknown } | null>(null);
  // IMP-07@PoC FR 8–12: «Перечитати іншим шаблоном» of a file stays on this step; `opened` renews the dialog's state.
  const [reparse, setReparse] = useState<{ fileId: string; n: number } | null>(null);
  const [opened, setOpened] = useState(0);
  const [done, setDone] = useState<{ changed: number; added: number; removed: number } | null>(null);
  // IMP-05@main-flows FR 7: the rows typed by hand, the row open in «Вписати» and the row whose button takes the focus.
  const [typed, setTyped] = useState<ReadonlyMap<string, readonly TypedRow[]>>(new Map());
  const [typing, setTyping] = useState<TypingRow | null>(null);
  const focusRow = useRef<{ fileId: string; row: number; typed: boolean; from: typeof view } | null>(null);
  // ENG-08@engine FR 16: «Прочитайте файл ще раз» replaces the step; its dialogs do not open again after the reading.
  if (view.kind === "readAgain" && (filling || typing || reparse)) {
    setReparse(null);
    setFilling(null);
    setTyping(null);
  }
  // The row moves between the error question and the typed rows: once the server's list says so, its button (or the
  // heading of the block) gets the focus the closed dialog or the pressed button lost.
  const awaited = useRef<MutationObserver | null>(null);
  useEffect(() => () => awaited.current?.disconnect(), []);
  useEffect(() => {
    const want = focusRow.current;
    if (!want || view === want.from || view.kind !== "ready") return;
    if ((typed.get(want.fileId)?.some((r) => r.row === want.row) ?? false) !== want.typed) return;
    focusRow.current = null;
    // A row whose error stays keeps its button, and the focus the closed dialog gave it.
    if (want.typed && view.data.get(want.fileId)?.errorRows.some((r) => r.row === want.row)) return;
    // The typed block's button is «Змінити», a list's is «Вписати».
    const name = t(want.typed ? "importQ.typed.change.of" : "importQ.type.of", {
      row: formatNumber(locale, String(want.row)),
    });
    const block = document.getElementById(`typed:${want.fileId}-h`);
    const within = want.typed ? block?.parentElement : document;
    const button = within?.querySelector<HTMLElement>(`button[aria-label="${name}"]`);
    if (button) return button.focus();
    const fallback = block ?? document.getElementById(`errors:${want.fileId}-h`);
    fallback?.focus();
    // The list of rows may still be reading: its button takes the focus once drawn, unless the person moved on.
    awaited.current?.disconnect();
    awaited.current = new MutationObserver(() => {
      const late = document.querySelector<HTMLElement>(`button[aria-label="${name}"]`);
      if (!late) return;
      awaited.current?.disconnect();
      if (document.activeElement === fallback || document.activeElement === document.body) late.focus();
    });
    awaited.current.observe(document.body, { childList: true, subtree: true });
  }, [typed, view, t, locale]);

  // The card of rows looked at goes: the focus its button had goes on.
  const [gone, setGone] = useState<unknown>(null);
  useEffect(() => {
    if (gone) focusBlock.current = { id: "engine-next", from: gone };
  }, [gone]);
  useEffect(() => {
    const want = focusBlock.current;
    if (!want || view === want.from || view.kind !== "ready") return;
    focusBlock.current = null;
    // After an answer of the card: its next open question, else the heading of the step.
    if (want.id === "engine-next")
      (
        document.querySelector<HTMLElement>("[data-engine-next]") ?? document.getElementById("imp-q-title")
      )?.focus();
    else document.getElementById(want.id)?.focus();
  }, [view]);

  // ENG-08@engine FR 4, AC 12: what «Рахунки» asks is not asked again; the card opens once that step is done.
  const askedThere = useMemo(
    () =>
      view.kind === "ready"
        ? view.files.filter((f) => {
            const reading = view.data.get(f.fileId)?.reading;
            return reading && openHere(reading, f.engine ?? []).length > 0;
          })
        : [],
    [view],
  );

  // ENG-08@engine FR 4: one card per file, on this one screen.
  const cards = useMemo(() => {
    if (view.kind !== "ready") return [];
    return view.files.flatMap((f) => {
      const reading = view.data.get(f.fileId)?.reading;
      const waits = askedThere.includes(f) || awaitsAccounts(f.fileId, view.readiness.refusals);
      const model =
        reading && !waits
          ? cardOf(reading, {
              locale,
              currency: f.currency,
              asked: f.engine ?? [],
              reopened: step.reopened.get(f.fileId) ?? new Set(),
            })
          : null;
      return model ? [{ file: f, reading: reading!, parseId: reading!.parseId, model }] : [];
    });
  }, [view, locale, step.reopened, askedThere]);

  // IMP-08@main-flows FR 6: never «не потрібен» while the server waits for it or asks there (a file with a debt).
  const accountsOpen =
    askedThere.length > 0 ||
    (view.kind === "ready" && blockerOf(view.readiness.refusals)?.blocker === "accounts");
  const {
    row,
    steps: rowSteps,
    blocked: newStep,
    accountsNew,
  } = useWizardRow(t, batchId, "review", undefined, accountsOpen);
  const [showRows, setShowRows] = useState(false);
  const head = (
    <Stepper
      size="page"
      steps={rowSteps}
      label={t("import.steps.label")}
      onSelect={(i) => {
        const r = row[i];
        if (r && r.id !== "review" && r.id !== "result") window.location.assign(stepHref(batchId, r.id));
      }}
    />
  );
  const back = () => window.location.assign(stepHref(batchId, neighbour(row, "review", -1) ?? "accounts"));

  if (view.kind === "loading")
    return (
      <div className="imp" aria-busy="true">
        {head}
        <Skeleton variant="row" lines={3} />
      </div>
    );
  if (view.kind === "readAgain")
    return (
      <div className="imp">
        {head}
        <ReadAgainPanel batchId={batchId} onRead={step.reload} />
      </div>
    );
  if (view.kind === "missing")
    return (
      <div className="imp">
        {head}
        <EmptyState
          icon="upload"
          title={t("import.notFound.title")}
          text={t("import.notFound.text")}
          primary={{ label: t("import.notFound.action"), href: hrefFor("/import") }}
        />
      </div>
    );
  if (view.kind === "closed")
    return (
      <div className="imp">
        {head}
        <EmptyState
          icon="check"
          title={t("importQ.closed.title")}
          text={t("importQ.closed.text")}
          primary={{ label: t("importQ.closed.action"), href: hrefFor(importPath(batchId, "result")) }}
        />
      </div>
    );
  if (view.kind === "error")
    return (
      <div className="imp">
        {head}
        <ErrorState text={t("importQ.error")} code={view.failure.supportId} onRetry={step.reload} />
      </div>
    );

  // IMP-08@main-flows FR 13: with no file read there is nothing to check and nothing to apply.
  if (view.compared.length === 0)
    return (
      <div className="imp">
        {head}
        <EmptyState
          icon="upload"
          title={t("importQ.noFiles.title")}
          text={t("importQ.noFiles.text")}
          primary={{ label: t("importQ.noFiles.action"), href: stepHref(batchId, "files") }}
        />
      </div>
    );

  const blocked = blockerOf(view.readiness.refusals);
  const noAccounts = blocked?.blocker === "accounts";
  // A refusal no question below answers is named above, with a way on.
  const unasked =
    blocked !== null &&
    !noAccounts &&
    !questions.some((q) => q.blocking) &&
    !(blocked.refusal.code === "engine-fields" && (cards.length > 0 || askedThere.length > 0)) &&
    // «Потрібен перегляд рядків» is answered on the card of the file.
    !(
      blocked.refusal.code === "review-rows" &&
      blocked.refusal.files.every((f) => questions.some((q) => q.fileId === f.fileId))
    );
  // The rows of the duplicate preview that stand for an operation already recorded.
  const recordedOf = (fileId: string): ReadonlySet<number> =>
    new Set(
      (view.data.get(fileId)?.duplicates ?? []).filter((d) => d.transactionIds.length > 0).map((d) => d.row),
    );
  const typingError = typing
    ? view.data.get(typing.fileId)?.errorRows.find((r) => r.row === typing.row)
    : undefined;
  const nameOf = (fileId: string) => view.files.find((f) => f.fileId === fileId)?.name ?? "";
  const open1 = questions.filter((q) => q.blocking);
  const rows = view.files.reduce((n, f) => n + (view.data.get(f.fileId)?.review.counts.rows ?? 0), 0);
  // A skipped question is answered: the heading counts what still needs the person.
  const told = new Set(questions.flatMap((q) => (q.kind === "checksum" && q.auto ? [q.fileId] : [])));
  const asking = questions.filter(
    (q) => !(q.kind === "errors" && q.excluded) && !(q.kind === "checksum" && q.auto),
  );
  const count =
    asking.length + cards.reduce((n, c) => n + c.model.questions, 0) + (askedThere.length > 0 ? 1 : 0);
  const errorRows = questions.reduce((n, q) => n + (q.kind === "errors" && !q.excluded ? q.rows : 0), 0);
  const typeable = questions.some(
    (x) =>
      x.kind === "errors" &&
      !x.excluded &&
      x.errors.some((r) => !["account", "unknown"].includes(reasonOf(r))),
  );
  // Of the rows read as they are, those the person typed: the summary names them apart.
  const typedClear = Math.min(
    step.clear,
    view.files.reduce((n, f) => {
      const wrong = new Set(view.data.get(f.fileId)?.errorRows.map((r) => r.row));
      return n + (typed.get(f.fileId)?.filter((r) => !wrong.has(r.row)).length ?? 0);
    }, 0),
  );
  const refusal = view.readiness.refusals[0];
  const reason = refusal
    ? refusal.message[locale === "uk" ? "uk" : "en"]
    : errorRows > 0
      ? // «Впишіть» only when a row of the question has a field that typing settles.
        t(typeable ? "importQ.apply.errors" : "importQ.apply.errorsSkip")
      : newStep
        ? // IMP-08@main-flows AC 26: the row gained a step that has not been opened.
          t(accountsNew ? "importQ.apply.newStep.accounts" : "importQ.apply.newStep")
        : null;
  const answer = (d: readonly DecisionInput[]) => void step.answer(d);
  const num = (n: number) => formatNumber(locale, String(n));
  const money = (fileId: string, v: string | null) => {
    if (v === null) return "";
    const currency = view.files.find((f) => f.fileId === fileId)?.currency;
    return currency ? formatMoney(locale, v, currency) : formatNumber(locale, v);
  };

  // ENG-08@engine: of a file read by the new engine the heading says only what its reading bears out.
  const doubt = doubtOf(
    view.files
      .filter((f) => f.engine !== undefined)
      .map((f) => ({
        reading: f.engine!.length
          ? (view.data.get(f.fileId)?.reading ?? null)
          : readings.has(f.fileId)
            ? readings.get(f.fileId)!
            : "loading",
        typed: typed.get(f.fileId)?.length ?? 0,
        told: told.has(f.fileId),
      })),
  );
  const doubts = doubt && [
    doubt.failed && t("importQ.engine.failed"),
    doubt.mismatch && t("importQ.engine.mismatch"),
    doubt.unverified && t("importQ.engine.unverified"),
    doubt.unread > 0 && t("importQ.engine.unread", { n: num(doubt.unread) }),
  ];

  // The rows the server asks to look at, by file read by the new engine: the card of each shows them.
  const askedLook = (fileId: string) =>
    view.readiness.refusals
      .flatMap((r) => (r.code === "review-rows" ? r.files : []))
      .find((f) => f.fileId === fileId);
  const lookOf = (fileId: string) => askedLook(fileId)?.rows ?? null;
  const ofCard = (q: Question) =>
    q.kind === "looked" ||
    (q.kind === "checksum" && view.files.find((f) => f.fileId === q.fileId)?.engine?.length === 0);
  const checked = new Set(questions.filter(ofCard).map((q) => q.fileId));
  // With several files to look at, each card has its own «Я переглянув рядки».
  const lookers = [...checked].filter((id) => lookOf(id) !== null);
  const looker = lookers.length === 1 ? lookers[0]! : null;
  const looked = (fileId: string, parseId: string) => {
    const from = view;
    sentFrom(fileId, false);
    void step
      .decideReading(fileId, { kind: "rows-reviewed", fileId, parseId })
      .then((ok) => ok && setGone(from));
  };
  // What offers «Виправити правила» of a file on its own card: the list of files does not offer it twice.
  const linked = new Set([...checked, ...cards.map((c) => c.file.fileId)]);

  const card = (q: Question): ReactNode => {
    const file = nameOf(q.fileId);
    const busy = step.deciding;
    const openFile = (
      <Button
        label={t("importQ.openFile")}
        onClick={() => setOpen({ fileId: q.fileId, row: q.row })}
        ariaLabel={t("importQ.openFile.of", { file })}
      />
    );
    const checkCard = (fileId: string, checksum: ChecksumQuestion | null) => (
      <CheckCard
        key={q.id}
        id={q.id}
        batchId={batchId}
        fileId={fileId}
        file={nameOf(fileId)}
        round={step.round}
        checksum={checksum}
        bounds={view.files.find((f) => f.fileId === fileId)?.bounds ?? null}
        looked={lookOf(fileId)}
        lookedCount={askedLook(fileId)?.count ?? 0}
        named={view.files.length > 1}
        ownLook={looker !== fileId}
        onReading={onReading}
        seen={shownRows.get(fileId)}
        onShown={onShown}
        posting={step.posting.has(fileId)}
        failed={fromRows.has(fileId) ? null : (step.cardFailures.get(fileId) ?? null)}
        rulesHref={hrefFor(rulesPath(batchId, fileId, null, "review"))}
        filesHref={stepHref(batchId, "files")}
        onBalance={(choice, parseId) => {
          sentFrom(fileId, false);
          void step.decideReading(fileId, { kind: "balance", fileId, choice, parseId });
        }}
        onLooked={(parseId) => looked(fileId, parseId)}
        onAnswer={(parseId, set, clear) => {
          sentFrom(fileId, false);
          return step.answerCard(fileId, parseId, set, clear).then((done) => done === "saved");
        }}
      />
    );
    const frame = (title: ReactNode, text: ReactNode, body: ReactNode, extra?: ReactNode) => (
      <section
        key={q.id}
        className="ws-card imp-q"
        aria-labelledby={`${q.id}-h`}
        data-blocking={q.blocking || undefined}
      >
        <h3 id={`${q.id}-h`} tabIndex={-1}>
          {title}
        </h3>
        <p className="imp-q-text">{text}</p>
        {body}
        <div className="imp-q-foot">
          {extra}
          {openFile}
        </div>
      </section>
    );
    const group = (
      label: string,
      value: string | null,
      options: readonly Option[],
      onPick: (v: string) => void,
    ) => (
      <ChoiceGroup
        mode="select"
        label={label}
        value={value}
        onChange={(v) => v !== null && !busy && onPick(v)}
      >
        <div className="imp-q-options">
          {options.map((o) => (
            <ChoiceCard key={o.value} value={o.value} disabled={o.disabled ?? false}>
              <span className="imp-q-option">
                <strong>{o.label}</strong>
                {o.note ? <span className="imp-note">{o.note}</span> : null}
                {o.system ? <Badge tone="info" label={t("importQ.system")} /> : null}
                {o.disabled && o.reason ? <span className="imp-note">{o.reason}</span> : null}
              </span>
            </ChoiceCard>
          ))}
        </div>
      </ChoiceGroup>
    );

    switch (q.kind) {
      case "account":
        return frame(
          isolating(t, "importQ.account.title", { file }, ["file"]),
          q.reasons.length > 0
            ? q.reasons.map((r, i) => (
                <span key={i}>
                  {i > 0 ? " " : null}
                  {isolating(
                    t,
                    `importQ.account.${r.kind}` as MessageKey,
                    { file: r.file, account: r.account },
                    ["file", "account"],
                  )}
                </span>
              ))
            : t("importQ.account.text"),
          group(
            t("importQ.account.title", { file }),
            q.answered ? "confirm" : null,
            [{ value: "confirm", label: t("importQ.account.confirm") }],
            () => answer([decisionOf.account(q.fileId)]),
          ),
        );
      case "date-order": {
        const ex = q.example;
        const day = (iso: string) => formatDate(locale, iso);
        return frame(
          t("importQ.date.title", { cell: ex.cell, dmy: day(ex.dmy), mdy: day(ex.mdy) }),
          t("importQ.date.text", { file, count: q.dates === null ? "" : num(q.dates) }),
          group(
            t("importQ.date.title", { cell: ex.cell, dmy: day(ex.dmy), mdy: day(ex.mdy) }),
            q.selected,
            (["dmy", "mdy"] as const).map((o) => ({
              value: o,
              label: day(o === "dmy" ? ex.dmy : ex.mdy),
              note: t(o === "dmy" ? "importReview.dateOrder.dmy" : "importReview.dateOrder.mdy"),
              system: q.system === o,
            })),
            (v) => answer([decisionOf.dateOrder(q.fileId, v as DateOrder)]),
          ),
        );
      }
      case "number": {
        const byDecimal = (d: Decimal) => q.sample.readings.find((r) => r.decimal === d);
        return frame(
          isolating(t, "importQ.number.title", { file }, ["file"]),
          isolating(t, "importQ.number.text", { cell: q.sample.cell, rows: rowsText(t, locale, q.rows) }, [
            "cell",
          ]),
          group(
            t("importQ.number.title", { file }),
            q.selected,
            q.sample.readings.map((r) => ({
              value: r.decimal,
              label: t(r.decimal === "," ? "importQ.number.comma" : "importQ.number.dot"),
              note: (
                <>
                  <bdi>{q.sample.cell}</bdi> → <bdi>{money(q.fileId, r.value)}</bdi>
                </>
              ),
              system: q.system === r.decimal,
            })),
            (v) => {
              const r = byDecimal(v as Decimal);
              if (r) answer([decisionOf.number(q.fileId, q.sampleRow, r.value)]);
            },
          ),
        );
      }
      case "sign":
        return frame(
          isolating(t, "importQ.sign.title", { file }, ["file"]),
          t("importQ.sign.text", { rows: rowsText(t, locale, q.rows) }),
          <>
            <SignRows batchId={batchId} fileId={q.fileId} sample={q.sample} asked={q.rows} />
            {group(
              t("importQ.sign.title", { file }),
              q.selected,
              [
                { value: "accept", label: t("importQ.sign.accept"), system: true },
                { value: "flip-sign", label: t("importQ.sign.flip") },
              ],
              (v) => answer([decisionOf.sign(q.fileId, v as SignAction)]),
            )}
          </>,
        );
      case "duplicates":
        return frame(
          t("importQ.dups.title", { count: num(q.pairs) }),
          q.repeats > 0
            ? t("importQ.dups.textRepeats", {
                doubtful: num(q.doubtful),
                repeats: rowsText(t, locale, q.repeats),
              })
            : t("importQ.dups.text", { doubtful: num(q.doubtful) }),
          <>
            {group(
              t("importQ.dups.title", { count: num(q.pairs) }),
              "one",
              [
                { value: "one", label: t("importQ.dups.one", { count: num(q.kept) }), system: true },
                {
                  value: "both",
                  label: t("importQ.dups.both"),
                  disabled: true,
                  reason: t("importQ.dups.bothWaits"),
                },
              ],
              () => undefined,
            )}
            {view.data.get(q.fileId)?.duplicates.some((d) => d.importable) &&
            fillChoiceOf(view.data.get(q.fileId)?.decisions ?? [], q.fileId) ? (
              <p className="imp-note">{t("importQ.dups.fillNote")}</p>
            ) : null}
          </>,
          <Button
            key="cmp"
            label={t("importQ.dups.compare")}
            onClick={() => setCompare(compare === q.fileId ? null : q.fileId)}
          />,
        );
      case "errors": {
        const count = rowsText(t, locale, q.rows);
        const one = q.reasons.length === 1 ? q.reasons[0]!.reason : null;
        return frame(
          q.excluded
            ? t("importQ.errors.titleDone", { rows: count })
            : one && one !== "unknown"
              ? t("importQ.errors.titleReason", { rows: count, reason: t(`importQ.errors.reason.${one}`) })
              : t("importQ.errors.title", { rows: count }),
          q.excluded ? t("importQ.errors.textDone") : t("importQ.errors.text"),
          q.excluded ? null : (
            <>
              {q.reasons.length > 1 ? (
                <ul className="imp-q-reasons">
                  {q.reasons.map((r) => (
                    <li key={r.reason}>
                      {t("importQ.errors.reasonCount", {
                        reason: t(`importQ.errors.reason.${r.reason}`),
                        rows: rowsText(t, locale, r.count),
                      })}
                    </li>
                  ))}
                </ul>
              ) : null}
              <ErrorRows
                key={q.fileId}
                batchId={batchId}
                fileId={q.fileId}
                file={file}
                rows={q.errors}
                onType={(r) => setTyping({ fileId: q.fileId, row: r.row, label: r.fileRow ?? r.row })}
              />
            </>
          ),
          // IMP-01@PoC FR 11: one action, so a button, not a choice. Nothing is written here: the confirmation of this
          // file's rows opens. The error file has no button before the apply: there is none yet.
          // In the footer, beside «Відкрити файл»: the body is a grid and would stretch a lone button over the card.
          <>
            {q.excluded || fillChoiceOf(view.data.get(q.fileId)!.decisions, q.fileId) ? null : (
              <FillOffer
                batchId={batchId}
                fileId={q.fileId}
                again={view.data}
                onOpen={() => setFilling(q.fileId)}
              />
            )}
            {q.excluded ? null : (
              <Button label={t("importQ.errors.skip")} onClick={() => leaveOut.current?.skip(q.fileId)} />
            )}
            {leftOut.get(q.fileId) ? (
              <Button
                variant="quiet"
                label={t("importReview.leaveOut.undo", { rows: rowsText(t, locale, leftOut.get(q.fileId)!) })}
                onClick={() => leaveOut.current?.restore(q.fileId)}
              />
            ) : null}
          </>,
        );
      }
      case "looked":
        return checkCard(q.fileId, null);
      case "checksum":
        // ENG-08@engine: of a file read by the new engine the sum is settled in the card with its rows.
        if (ofCard(q)) return checkCard(q.fileId, q);
        return frame(
          t("importReview.flag.checksum-mismatch.title"),
          isolating(
            t,
            "importReview.flag.checksum-mismatch.text",
            { difference: money(q.fileId, q.difference) },
            ["difference"],
          ),
          group(
            t("importReview.flag.checksum-mismatch.title"),
            q.selected,
            q.choices.map((c) => ({
              value: c,
              label: t(`importReview.flag.checksum-mismatch.${c}` as MessageKey),
            })),
            (v) => {
              // ENG-08@engine AC 18: a file still asking about its fields names the reading here too.
              const parseId = view.data.get(q.fileId)?.reading?.parseId;
              const choice = decisionOf.balance(q.fileId, v === "keep" ? "keep" : "update");
              answer([{ ...choice, ...(parseId && { parseId }) } as DecisionInput]);
            },
          ),
        );
      case "flag": {
        const known = FLAG_KNOWN.includes(q.code);
        const base = known ? `importReview.flag.${q.code}` : "importReview.flag.unknown";
        const options: Option[] = [{ value: "confirm", label: t("importReview.flag.confirm"), system: true }];
        if (q.code === "card-sign") options.push({ value: "flip", label: t("importQ.sign.flip") });
        return frame(
          t(`${base}.title` as MessageKey),
          t(`${base}.text` as MessageKey, {
            difference: money(q.fileId, q.difference),
            positive: q.positive ?? 0,
            negative: q.negative ?? 0,
          }),
          group(t(`${base}.title` as MessageKey), q.confirmed ? "confirm" : null, options, (v) =>
            answer([
              v === "flip" ? decisionOf.sign(q.fileId, "flip-sign") : decisionOf.flag(q.fileId, q.code),
            ]),
          ),
        );
      }
      case "history": {
        const h = q.history;
        return frame(
          t(h.status === "gap" ? "importReview.history.title" : "importReview.history.overlapTitle"),
          [
            h.status === "gap" ? t("importReview.history.gap") : t("importReview.history.overlap"),
            h.range
              ? t(h.status === "gap" ? "importReview.history.range" : "importReview.history.overlapRange", {
                  from: formatDate(locale, h.range.from),
                  to: formatDate(locale, h.range.to),
                })
              : "",
          ]
            .filter(Boolean)
            .join(" "),
          // IMP-05@main-flows FR 2: a gap offers «Записати так» (chosen by the system) and «Додати пропущений файл» (back to «Файли»).
          h.status === "gap"
            ? group(
                t("importReview.history.title"),
                "keep",
                [
                  { value: "keep", label: t("importQ.history.keep"), system: true },
                  { value: "add", label: t("importQ.history.add") },
                ],
                (v) => {
                  if (v === "add") window.location.assign(hrefFor(importPath(batchId)));
                },
              )
            : null,
        );
      }
    }
  };

  // IMP-08@main-flows FR 6: nothing to ask at all — the summary is the whole screen and the rest waits for a tap.
  const { account } = view;
  const allClear = account !== null && count === 0 && reason === null && !doubt;
  const engineRows = view.files.some((f) => f.engine?.length === 0);
  const toggleRows = () => {
    if (!engineRows) setOpen(showRows ? null : { fileId: view.files[0]!.fileId, row: null });
    setShowRows(!showRows);
  };

  const files = view.files.length;
  // IMP-17@engine FR 4: while the card of a file waits for its balance, the bar says so.
  const unchosen = questions.find((c) => c.kind === "checksum" && ofCard(c) && c.selected === null);
  const waiting = unchosen ? readings.get(unchosen.fileId) : undefined;
  const operations = typeof waiting === "object" ? waiting?.counts.operations : undefined;
  // IMP-08@main-flows FR 6: how much «Застосувати» will add — said only when it is available now.
  const applies =
    reason === null &&
    open1.length === 0 &&
    !doubt &&
    looker === null &&
    !step.deciding &&
    step.posting.size === 0;
  const add = applies ? toBeWritten(view.files, view.data) : null;
  const usual = allClear
    ? t("importSkip.undoNote")
    : files === 1 && operations !== undefined
      ? t(`importCheck.footer.${pluralForm(locale, operations)}` as MessageKey, { count: num(operations) })
      : t("importQ.status", { rows: rowsText(t, locale, rows), files: num(files) });
  const lookReading = looker === null ? undefined : readings.get(looker);
  const lookSeen = looker === null ? undefined : shownRows.get(looker);
  // With no reading (the server has none, or it is not here yet) no rows were shown: nothing to confirm.
  const lookParse = typeof lookReading === "object" ? (lookReading?.parseId ?? null) : null;
  const lookUnseen = lookParse === null || lookSeen !== lookParse;
  const lookWaits = questions.some(
    (q) => q.kind === "checksum" && q.fileId === looker && q.selected === null,
  );
  // With one file to look at, the look takes the place of «Застосувати» in the bar until it is made.
  const status = !add
    ? usual
    : allClear
      ? `${willAddText(t, locale, add)} ${usual}`
      : willAddText(t, locale, add);
  const lookPrimary = looker !== null && {
    label: t("importCheck.looked"),
    disabled: lookWaits || lookUnseen,
    reason: lookWaits
      ? t("importCheck.choose")
      : t(
          lookReading === "error" || lookReading === null || lookSeen === "error"
            ? "importRead.error"
            : "importQ.engine.loading",
        ),
    loading: looker !== null && step.posting.has(looker),
    onClick: () => {
      if (!lookUnseen) looked(looker, lookParse);
    },
  };
  const compareQ = compare
    ? questions.find((q) => q.kind === "duplicates" && q.fileId === compare)
    : undefined;
  const dups = compare ? (view.data.get(compare)?.duplicates ?? []) : [];

  return (
    <div className="imp" aria-busy={step.deciding || undefined}>
      {head}
      {count > 0 || !blocked ? (
        <h2 id="imp-q-title" tabIndex={-1} className="imp-q-title">
          {allClear
            ? t("importSkip.title")
            : count > 0
              ? t("importQ.title", { questions: questionsText(t, locale, count) })
              : doubt
                ? t(doubt.loading ? "importQ.engine.loading" : "importQ.engine.title")
                : t("importQ.none.title")}
        </h2>
      ) : null}
      {/* Rows of accounts not decided yet are not all checked, and of a file with no currency column none are: no count
          of rows «without a doubt» then. */}
      {doubt && count === 0 && !noAccounts && !doubt.loading ? (
        <p className="imp-note">{doubts!.filter(Boolean).join(" ")}</p>
      ) : null}
      {account ? (
        <AccountSummaryCard
          account={account}
          href={stepHref(batchId, "accounts")}
          {...(allClear && { operations: { shown: showRows, onToggle: toggleRows } })}
        />
      ) : null}
      {allClear ||
      doubt ||
      noAccounts ||
      step.clear === 0 ||
      (count === 0 && (questions.length > 0 || blocked)) ? null : (
        <p className="imp-note">
          {typedClear > 0
            ? [
                t(step.clear > typedClear ? "importQ.counts.typed" : "importQ.counts.typedOnly", {
                  rows: rowsText(t, locale, step.clear - typedClear),
                  typed: num(typedClear),
                }),
                count > 0
                  ? reason === null && !questions.some((q) => q.kind === "errors")
                    ? t("importQ.counts.chosen")
                    : null
                  : reason === null
                    ? t("importQ.counts.canApply")
                    : null,
              ]
                .filter(Boolean)
                .join(" ")
            : count > 0
              ? // «Можна застосувати й так» only when «Застосувати» below really is available.
                t(
                  reason === null && !questions.some((q) => q.kind === "errors")
                    ? "importQ.summary"
                    : "importQ.summary.held",
                  {
                    rows: rowsText(t, locale, step.clear),
                  },
                )
              : // «Можна застосовувати» only when «Застосувати» below really is available.
                t(reason === null ? "importQ.none.text" : "importQ.none.read", {
                  rows: rowsText(t, locale, step.clear),
                })}
        </p>
      )}
      {step.held > 0 &&
      !doubt &&
      !noAccounts &&
      step.clear > 0 &&
      (count > 0 || (!questions.length && !blocked)) ? (
        <p className="imp-note">{t("importQ.counts.held", { rows: rowsText(t, locale, step.held) })}</p>
      ) : null}
      {noAccounts ? (
        <Banner
          tone="warning"
          title={t("importBlocked.accounts.title")}
          text={t("importBlocked.accounts.text")}
          action={{ label: t("importBlocked.accounts.action"), href: stepHref(batchId, "accounts") }}
        />
      ) : null}
      {!noAccounts && askedThere.length > 0 ? (
        <Banner
          tone="warning"
          title={t("importAccounts.engine.first")}
          action={{ label: t("importBlocked.accounts.action"), href: stepHref(batchId, "accounts") }}
        />
      ) : null}
      {unasked ? (
        <Banner
          tone="warning"
          title={blocked.refusal.message[locale === "uk" ? "uk" : "en"]}
          action={{ label: t("importResult.toFiles"), href: stepHref(batchId, "files") }}
        />
      ) : null}
      <ul className="imp-q-files" aria-label={t("importQ.files.label")} hidden={allClear && !showRows}>
        {view.files.map((f) => (
          <li key={f.fileId}>
            <b>
              <bdi>{f.name}</bdi>
            </b>
            <Button
              label={t("reparse.open")}
              onClick={() => {
                setOpened((n) => n + 1);
                setReparse({ fileId: f.fileId, n: opened + 1 });
              }}
            />
            {linked.has(f.fileId) ? null : (
              <Button
                label={t("importRules.open")}
                href={hrefFor(rulesPath(batchId, f.fileId, null, "review"))}
              />
            )}
          </li>
        ))}
      </ul>
      {fresh.length > 0 ? (
        <Banner tone="warning" title={t("importQ.newPairs.title", { count: num(fresh.length) })}>
          {t("importQ.newPairs.text")}
        </Banner>
      ) : null}
      {done ? (
        <Banner
          tone="success"
          title={t("reparse.done", {
            changed: String(done.changed),
            added: String(done.added),
            removed: String(done.removed),
          })}
        />
      ) : null}
      <AnswerNotes notes={step.notes} />
      {reparse ? (
        <ReparseDialog
          key={reparse.n}
          batchId={batchId}
          fileId={reparse.fileId}
          open
          onClose={() => setReparse(null)}
          onDone={(result) => {
            setReparse(null);
            setDone(result);
            step.reload();
          }}
        />
      ) : null}
      {/* IMP-04@main-flows FR 3, IMP-18@main-flows (scenario 5): a table imported before, against its last import. */}
      {view.compared.map((fileId) => (
        <ReimportReview key={fileId} batchId={batchId} fileId={fileId} />
      ))}
      {step.decisionFailure ? (
        <Banner
          tone="error"
          title={t(
            step.decisionFailure.network
              ? "importReview.error.decisionNetwork"
              : "importReview.error.decision",
          )}
        />
      ) : null}
      {/* IMP-01@PoC FR 11: the rows with an error of all the files left out in one confirmed action. */}
      <LeaveOutErrors
        batchId={batchId}
        fileNames={new Map(view.files.map((f) => [f.fileId, f.name]))}
        round={step.round}
        onChanged={step.refresh}
        ref={leaveOut}
        inCards
        onCounted={setLeftOut}
        onTyped={setTyped}
        only={only}
      />
      <div className={open ? "imp-q-body imp-q-body-open" : "imp-q-body"}>
        <div className="imp-q-list">
          {cards.map(({ file, reading, parseId, model }) => (
            <ConfirmCard
              // A new reading is a new card: no answer or cells of the old one stay on it.
              key={`${file.fileId}:${parseId}`}
              batchId={batchId}
              fileId={file.fileId}
              file={file.name}
              model={model}
              reading={reading}
              posting={step.posting.has(file.fileId)}
              failed={step.cardFailures.get(file.fileId) ?? null}
              accountsHref={stepHref(batchId, "accounts")}
              rulesHref={hrefFor(rulesPath(batchId, file.fileId, null, "review"))}
              onOpen={(row) => setOpen({ fileId: file.fileId, row })}
              onAnswer={(answers) => {
                const from = view;
                void step.answerCard(file.fileId, parseId, answers).then((ok) => {
                  if (ok) focusBlock.current = { id: "engine-next", from };
                });
              }}
            />
          ))}
          {questions.map((q) => (
            <div key={q.id}>
              {card(q)}
              {compareQ && compareQ.id === q.id ? (
                <DuplicatesCompare
                  batchId={batchId}
                  fileId={compareQ.fileId}
                  items={dups}
                  fresh={new Set(fresh.filter((p) => p.fileId === compareQ.fileId).map((p) => p.row))}
                  onClose={() => setCompare(null)}
                />
              ) : null}
            </div>
          ))}
          {view.files.map((f) =>
            // ENG-08@engine FR 11: once nothing of the file is left to confirm, every row of it can be looked at.
            f.engine?.length === 0 ? (
              // Its reading is what the heading speaks by, so the card is read while it is not shown too.
              <div key={f.fileId} className="imp-q-rows" hidden={allClear && !showRows}>
                <FileRows
                  open={showRows}
                  batchId={batchId}
                  fileId={f.fileId}
                  file={f.name}
                  answered={step.reopened.has(f.fileId)}
                  named={view.files.length > 1}
                  statusSaid={checked.has(f.fileId)}
                  onReading={checked.has(f.fileId) ? ignoreReading : onReading}
                  round={step.round}
                  typable={new Set(view.data.get(f.fileId)?.errorRows.map((r) => r.row))}
                  typed={typed.get(f.fileId)?.length ?? 0}
                  posting={step.posting.has(f.fileId)}
                  onType={(row) => setTyping({ fileId: f.fileId, row, label: row })}
                  failed={
                    checked.has(f.fileId) && !fromRows.has(f.fileId)
                      ? null
                      : (step.cardFailures.get(f.fileId) ?? null)
                  }
                  onAnswer={(parseId, set, clear) => {
                    const from = view;
                    sentFrom(f.fileId, true);
                    return step.answerCard(f.fileId, parseId, set, clear).then((done) => {
                      if (done) focusBlock.current = { id: "engine-next", from };
                      return done === "saved";
                    });
                  }}
                />
              </div>
            ) : null,
          )}
          {view.files.map((f) => {
            const choice = fillChoiceOf(view.data.get(f.fileId)?.decisions ?? [], f.fileId);
            return choice ? (
              <FilledRows
                key={f.fileId}
                batchId={batchId}
                fileId={f.fileId}
                file={f.name}
                choice={choice}
                again={view.data}
                duplicates={view.data.get(f.fileId)?.duplicates ?? []}
                decisions={view.data.get(f.fileId)?.decisions ?? []}
                onDecided={step.refresh}
                onChange={() => setFilling(f.fileId)}
                onReturned={() => {
                  focusBlock.current = { id: `errors:${f.fileId}-h`, from: view };
                  step.refresh();
                }}
              />
            ) : null;
          })}
          {view.files.map((f) => {
            const rows = typed.get(f.fileId);
            return rows ? (
              <TypedRows
                key={f.fileId}
                batchId={batchId}
                fileId={f.fileId}
                file={f.name}
                rows={rows}
                recorded={recordedOf(f.fileId)}
                onType={(row) => setTyping({ fileId: f.fileId, row, label: row })}
                onReturned={(row) => {
                  focusRow.current = { fileId: f.fileId, row, typed: false, from: view };
                  step.refresh();
                }}
              />
            ) : null;
          })}
        </div>
        {open ? (
          <aside className="imp-q-original" aria-label={t("importQ.original.label")}>
            <Button label={t("importQ.original.close")} onClick={() => setOpen(null)} />
            <OriginalPane
              batchId={batchId}
              fileId={open.fileId}
              selected={open.row}
              // Columns of several accounts hold several rows of the review in one row of the file: not offered there.
              {...(view.files.find((f) => f.fileId === open.fileId)?.wide ||
              view.files.find((f) => f.fileId === open.fileId)?.engine?.length
                ? {}
                : { onType: (row: number) => setTyping({ fileId: open.fileId, row, label: row }) })}
            />
          </aside>
        ) : null}
      </div>
      {typing ? (
        <TypedRowDialog
          batchId={batchId}
          target={typing}
          error={typingError}
          typed={typed.get(typing.fileId)?.find((r) => r.row === typing.row)}
          recorded={recordedOf(typing.fileId).has(typing.row)}
          onClose={() => setTyping(null)}
          onSaved={() => {
            focusRow.current = { fileId: typing.fileId, row: typing.row, typed: true, from: view };
            setTyping(null);
            step.refresh();
          }}
        />
      ) : null}
      {filling ? (
        <FillDialog
          batchId={batchId}
          fileId={filling}
          file={nameOf(filling)}
          chosen={fillChoiceOf(view.data.get(filling)?.decisions ?? [], filling)}
          decisions={view.data.get(filling)?.decisions ?? []}
          fileCurrency={view.files.find((f) => f.fileId === filling)?.currency ?? null}
          onClose={() => setFilling(null)}
          onSaved={() => {
            focusBlock.current = { id: `filled:${filling}-h`, from: view };
            setFilling(null);
            step.refresh();
          }}
        />
      ) : null}
      <WizardBar
        onBack={back}
        status={status}
        primary={{
          label: t("importReview.apply"),
          disabled: reason !== null || open1.length > 0 || step.deciding || step.posting.size > 0,
          reason: reason ?? (open1.length > 0 ? t("importQ.apply.waits") : undefined),
          onClick: () => {
            armApply(batchId);
            spendNewPairs(batchId);
            window.location.assign(hrefFor(importPath(batchId, "result")));
          },
          ...lookPrimary,
        }}
      />
    </div>
  );
}

interface Option {
  readonly value: string;
  readonly label: string;
  readonly note?: ReactNode;
  readonly system?: boolean;
  readonly disabled?: boolean;
  readonly reason?: string;
}
