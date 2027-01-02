import { useEffect, useRef, useState, type ReactNode } from "react";
import { formatNumber, useI18n, type MessageKey, type Translate } from "@willowsum/i18n";
import {
  Banner,
  Button,
  EmptyState,
  ErrorState,
  Icon,
  Skeleton,
  Stepper,
  Progress,
  WizardBarFrame,
} from "@willowsum/ui";
import type { IconName, StepperStep } from "@willowsum/ui";
import { importPath, transactionPath, TRANSACTIONS } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { LeaveOutErrors } from "./leaveOut.tsx";
import { canRollback, plural, tilesOf, whenText, type RefusedRow } from "./resultModel.ts";
import type { BatchResult, RollbackMode, RolledBack } from "./resultApi.ts";
import { RollbackDialog, codeOf } from "./RollbackDialog.tsx";
import { DoneSummary, ITEM_TITLE_KEY, nextPath, pairCountText } from "./DoneSummary.tsx";
import { isOpenable, openItems, pairFigures } from "./doneModel.ts";
import { useDone } from "./useDone.ts";
import { useErrorFiles, type ErrorFiles as ErrorFilesState } from "./useErrorFiles.ts";
import { useResultStep, useRollbackCounts, type ResultView, type StopState } from "./useResultStep.ts";
import { blockerOf, type Blocker, type Refusal } from "./readiness.ts";
import { stepHref, useWizardRow } from "./useStepRow.ts";
import type { Failure } from "./useReviewStep.ts";
import { PAGE } from "./reviewApi.ts";
import "./import.css";
import { ReadAgainPanel } from "./ReadAgainPanel.tsx";
import { replaceRoute } from "../routing/origin.ts";

const ISSUE = {
  unreadable: "importReview.issue.unreadable",
  // What an unreadable row misses (the server names it instead of «unreadable»).
  "no-date": "importReview.issue.no-date",
  "no-amount": "importReview.issue.no-amount",
  "no-date-amount": "importReview.issue.no-date-amount",
  currency: "importReview.issue.currency",
  "too-precise": "importReview.issue.too-precise",
  fee: "importReview.issue.fee",
  account: "importReview.issue.account",
  text: "importReview.issue.text",
} as const satisfies Record<string, MessageKey>;

/** The text of each reason the server does not apply the batch; `accounts` is settled on «Рахунки», the rest on «Перевірка». */
const BLOCKED_TEXT = {
  accounts: "importBlocked.accounts.result",
  account: "importBlocked.account.result",
  totals: "importBlocked.totals.result",
  rows: "importBlocked.rows.result",
} as const satisfies Record<Blocker, MessageKey>;

/** A refusal that a second try of the same apply does not change: the batch itself has to change first. */
const DEFINITIVE = new Set([
  "IMPORT_NOT_READY",
  "IMPORT_PLAN_TOO_LARGE",
  "IMPORT_APPLY_UNSUPPORTED",
  "ACCOUNT_CLOSED",
]);

/**
 * CMP-14@main-flows «Поведінка»: during the write and after it the earlier steps are shown passed and are not pressed. The server has
 * written the batch, so this does not wait for the row's own reads: a readiness asked during the apply answers 409.
 */
const passed = (s: StepperStep): StepperStep =>
  s.state === "current" || s.notNeeded ? s : { label: s.label, state: "done", locked: true };

/**
 * IMP-08@PoC c) (wave 2, row 138): S-174 «Результат» — canvas PocMoneyImport3 and its «Тексти» board PocMoneyImport3Texts.
 * Opening `/import/<batch>/result` (where «Застосувати» of the review leads) applies the reviewed batch and shows the outcome:
 * the counts of created, replaced and skipped rows, what is left to do after it — the pairs of transfers («Пари · N»), the
 * transactions without a category («До розбору»), the card payments recorded as transfers — and «Відкотити» for 30 days.
 * A refused apply (all rows or none) lists the rows with the API's issue codes. Every number is the API's.
 */
export function ResultStep({ batchId }: { batchId: string }) {
  const { t } = useI18n();
  const step = useResultStep(batchId);
  const { view } = step;
  const root = useRef<HTMLDivElement>(null);
  // IMP-08@main-flows FR 13: «Зупинити» goes with the view of the write; the focus goes to the heading that follows.
  const pressedStop = useRef(false);
  useEffect(() => {
    if (!pressedStop.current || view.kind === "applying" || view.kind === "loading") return;
    const heading = root.current?.querySelector<HTMLElement>("h2");
    if (!heading) return;
    pressedStop.current = false;
    heading.tabIndex = -1;
    heading.focus();
  }, [view]);

  // A stopped write is over: the import is back on «Перевірка».
  const at = view.kind === "stopped" ? "review" : "result";
  const { row, steps } = useWizardRow(t, batchId, at);
  const head = (
    <Stepper
      size="page"
      steps={view.kind === "done" || view.kind === "applying" ? steps.map(passed) : steps}
      label={t("import.steps.label")}
      onSelect={(i) => {
        const r = row[i];
        if (r && r.id !== at) window.location.assign(stepHref(batchId, r.id));
      }}
    />
  );
  const title = (text: string) => <h2 className="imp-review-title">{text}</h2>;
  const shell = (children: ReactNode, busy = false) => (
    <div ref={root} className="imp imp-result" {...(busy ? { "aria-busy": true } : {})}>
      {head}
      {children}
    </div>
  );

  switch (view.kind) {
    case "loading":
      return shell(
        <>
          <p role="status" className="imp-intro">
            {t("importResult.loading")}
          </p>
          <Skeleton variant="row" lines={4} />
        </>,
        true,
      );
    case "applying":
      return shell(
        <>
          {title(
            t(
              step.stopState === "stopping"
                ? "importResult.applying.stopping"
                : "importResult.applying.title",
            ),
          )}
          <Applying
            view={view}
            writing={step.writing}
            onResume={step.apply}
            stopState={step.stopState}
            onStop={() => {
              pressedStop.current = true;
              void step.stop();
            }}
          />
        </>,
        !step.writing.stalled,
      );
    case "ready":
    case "stopped":
      return shell(
        <>
          {title(t(view.kind === "ready" ? "importResult.ready.title" : "importResult.stopped.title"))}
          <p className="imp-intro">
            {t(view.kind === "ready" ? "importResult.ready.text" : "importResult.stopped.text")}
          </p>
          <WizardBarFrame>
            <Button label={t("importResult.toReview")} href={hrefFor(importPath(batchId, "review"))} />
            <div className="ws-wizard-bar-actions">
              <Button label={t("importReview.apply")} variant="primary" onClick={step.apply} />
            </div>
          </WizardBarFrame>
        </>,
      );
    case "read-again":
      return shell(<ReadAgainPanel batchId={batchId} onRead={step.retry} />);
    case "missing":
      return shell(
        <EmptyState
          icon="upload"
          title={t("import.notFound.title")}
          text={t("import.notFound.text")}
          primary={{ label: t("import.notFound.action"), href: hrefFor("/import") }}
        />,
      );
    case "cancelled":
      return shell(
        <EmptyState
          icon="upload"
          title={t("importResult.cancelled.title")}
          text={t("importResult.cancelled.text")}
          primary={{ label: t("import.notFound.action"), href: hrefFor("/import") }}
        />,
      );
    case "not-parsed":
      return shell(
        <EmptyState
          icon="documents"
          title={t("importResult.notParsed.title")}
          text={t("importResult.notParsed.text")}
          primary={{ label: t("importResult.toFiles"), href: hrefFor(importPath(batchId)) }}
        />,
      );
    case "error":
      return shell(
        <>
          {view.where === "result" ? title(t("importResult.title")) : null}
          <ErrorState text={errorText(t, view)} code={codeOf(view.failure)} onRetry={step.retry} />
          {view.where === "apply" && !DEFINITIVE.has(view.failure.code ?? "") ? (
            <p className="imp-intro">{t("importResult.error.safe")}</p>
          ) : null}
          {view.where === "apply" && view.failure.code === "ACCOUNT_CLOSED" ? (
            <WizardBarFrame>
              <Button label={t("importResult.toFiles")} href={hrefFor(importPath(batchId))} />
            </WizardBarFrame>
          ) : null}
        </>,
      );
    case "blocked":
      return shell(<Blocked batchId={batchId} refusals={view.refusals} />);
    case "refused":
      return shell(<Refused batchId={batchId} view={view} onRetry={step.retry} />);
    case "new-pairs":
      return shell(<NewPairs batchId={batchId} view={view} />);
    case "done":
      return shell(
        <Done
          batchId={batchId}
          result={view.result}
          already={view.already}
          rolledBack={step.rolledBack}
          onRefresh={step.refresh}
          rolling={step.rolling}
          rollbackFailure={step.rollbackFailure}
          onRollback={step.rollback}
          onOpenRollback={step.clearRollbackFailure}
          pairing={{ searching: step.searching, failure: step.pairingFailure, onSearch: step.searchPairs }}
        />,
      );
  }
}

/**
 * IMP-08@main-flows FR 13: the bar of the running write. The server gives «handled of rows», not «saved»: all is written
 * together at the end. No number yet — an empty track that claims no share. The number is not announced.
 */
function Applying({
  view,
  writing,
  onResume,
  stopState,
  onStop,
}: {
  view: Extract<ResultView, { kind: "applying" }>;
  writing: ReturnType<typeof useResultStep>["writing"];
  onResume: () => void;
  stopState: StopState;
  onStop: () => void;
}) {
  const { t, locale } = useI18n();
  const known = writing.progress && writing.progress.rows > 0 ? writing.progress : null;
  const done = known ? Math.min(known.done, known.rows) : 0;
  const num = (n: number) => formatNumber(locale, String(n));
  const text = known
    ? plural(t, locale, "importResult.applying.rows", known.rows, num(known.rows), { done: num(done) })
    : t("importResult.applying.progress");
  const finishing = known !== null && done === known.rows;
  const stopping = stopState === "stopping";
  // Nothing to stop before the request is sent; a stalled write keeps its own two buttons.
  const stoppable = view.sent === true && !view.noStop && (!writing.stalled || stopState !== "idle");
  return (
    <>
      <Progress
        label={t("importResult.applying.progress")}
        text={text}
        {...(known ? { value: done, max: known.rows } : { state: "counting" as const })}
        layout="stacked"
        announce={false}
      />
      <p role="status" className="imp-intro">
        {stopping
          ? t("importResult.applying.stoppingStay")
          : writing.stalled
            ? t("importResult.applying.stalled")
            : [
                finishing ? t("importResult.applying.finishing") : "",
                view.sent ? t("importResult.applying.mayClose") : "",
              ]
                .filter(Boolean)
                .join(" ")}
      </p>
      {stopState === "failed" ? (
        <p className="imp-banner imp-banner-error" role="alert">
          <Icon name="warning" size={16} />
          <span>{t("importResult.applying.stopFailed")}</span>
        </p>
      ) : null}
      {writing.stalled || stoppable ? (
        <WizardBarFrame>
          {writing.stalled ? (
            <Button label={t("importResult.applying.refresh")} onClick={writing.checkAgain} />
          ) : null}
          <div className="ws-wizard-bar-actions">
            {stoppable ? (
              <Button label={t("importResult.applying.stop")} disabled={stopping} onClick={onStop} />
            ) : null}
            {writing.stalled ? (
              <Button label={t("importResult.applying.resume")} variant="primary" onClick={onResume} />
            ) : null}
          </div>
        </WizardBarFrame>
      ) : null}
    </>
  );
}

function errorText(t: Translate, v: Extract<ResultView, { kind: "error" }>): string {
  const c = v.failure.code;
  if (v.where === "batch") return t("import.error.batch");
  if (v.where === "result") return t("importResult.error.result");
  if (v.failure.network) return t("importResult.error.applyNetwork");
  if (c === "IMPORT_PLAN_TOO_LARGE") return t("importResult.tooLarge");
  if (c === "IMPORT_APPLY_UNSUPPORTED") return t("importResult.unsupported");
  if (c === "ACCOUNT_CLOSED") return t("importResult.accountClosed");
  if (c === "BATCH_STATE_CONFLICT") return t("importResult.conflict");
  return t("importResult.error.apply");
}

// ——— The server does not apply the batch yet (IMP-08@main-flows FR 13): the reason and the one way to settle it ———

function Blocked({ batchId, refusals }: { batchId: string; refusals: readonly Refusal[] | null }) {
  const { t, locale } = useI18n();
  const found = refusals ? blockerOf(refusals) : null;
  const accounts = found?.blocker === "accounts";
  return (
    <EmptyState
      icon="documents"
      title={
        !found
          ? t("importBlocked.unknown.title")
          : accounts
            ? t("importBlocked.accounts.title")
            : found.refusal.message[locale === "uk" ? "uk" : "en"]
      }
      text={t(found ? BLOCKED_TEXT[found.blocker] : "importBlocked.unknown.text")}
      primary={
        accounts
          ? { label: t("importBlocked.accounts.action"), href: stepHref(batchId, "accounts") }
          : { label: t("importResult.toReview"), href: stepHref(batchId, "review") }
      }
    />
  );
}

// ——— A refused apply: all rows or none (IMP-05 FR 11), the rows with the API's issue codes ———

function Refused({
  batchId,
  view,
  onRetry,
}: {
  batchId: string;
  view: Extract<ResultView, { kind: "refused" }>;
  onRetry: () => void;
}) {
  const { t, locale } = useI18n();
  const [shown, setShown] = useState(PAGE);
  // IMP-01 FR 11: the refusal names at most 20 rows; the heading counts all of them.
  const total = view.refusedRows;
  const listed = view.rows.length;
  const code = codeOf(view.failure);
  // Once the rows are skipped, the list and the call to skip them are no longer true.
  const [skipped, setSkipped] = useState(false);
  return (
    <>
      <h2 className="imp-review-title">{t("importResult.refused.title")}</h2>
      {skipped ? null : (
        <p className="imp-banner imp-banner-error" role="alert">
          <Icon name="warning" size={16} />
          <span>
            {t("importResult.refused.text")}
            {code ? ` ${t("import.refused.code", { code })}` : ""}
          </span>
        </p>
      )}
      <LeaveOutErrors
        batchId={batchId}
        fileNames={view.names}
        round={0}
        onDone={(action) => setSkipped(action === "exclude")}
      />
      {total > 0 && !skipped ? (
        <section className="imp-list">
          <h3 className="imp-result-heading">
            {t("importResult.refused.list", { count: formatNumber(locale, String(total)) })}
          </h3>
          <ul>
            {view.rows.slice(0, shown).map((r, i) => (
              <li key={`${r.fileId ?? ""}/${r.row ?? ""}/${i}`} className="imp-result-issue">
                <RefusedLine r={r} names={view.names} />
              </li>
            ))}
          </ul>
          <div className="imp-result-more">
            <p className="imp-summary">
              {total > listed
                ? t("importResult.refused.first", { shown: formatNumber(locale, String(listed)) })
                : t("importReview.shown", {
                    shown: formatNumber(locale, String(Math.min(shown, listed))),
                    total: formatNumber(locale, String(listed)),
                  })}
            </p>
            {shown < listed ? (
              <Button label={t("importReview.more")} onClick={() => setShown((n) => n + PAGE)} />
            ) : null}
          </div>
        </section>
      ) : null}
      <WizardBarFrame>
        <Button label={t("importResult.toReview")} href={hrefFor(importPath(batchId, "review"))} />
        <div className="ws-wizard-bar-actions">
          <Button label={t("importResult.retry")} variant="primary" onClick={onRetry} />
        </div>
      </WizardBarFrame>
    </>
  );
}

// ——— IMP-18@main-flows FR 3: the apply sent new doubtful pairs back to «Перевірка» ———

/**
 * The apply was refused with 409 `new-pair`: a transaction recorded after the last look at the batch makes some rows doubtful
 * pairs. Nothing is written; the rows are listed by file and number, «Вирішити пари» leads to the review step that shows them.
 * The heading takes the focus, so a screen reader starts with what happened.
 */
function NewPairs({ batchId, view }: { batchId: string; view: Extract<ResultView, { kind: "new-pairs" }> }) {
  const { t, locale } = useI18n();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const [shown, setShown] = useState(PAGE);
  const total = view.rows.length;
  return (
    <>
      <h2 ref={heading} tabIndex={-1} className="imp-review-title">
        {t("importResult.newPairs.title")}
      </h2>
      <Banner tone="warning" title={t("importResult.newPairs.text")} />
      <section className="imp-list">
        <h3 className="imp-result-heading">
          {t("importResult.newPairs.list", { count: formatNumber(locale, String(total)) })}
        </h3>
        <ul>
          {view.rows.slice(0, shown).map((r, i) => (
            <li key={`${r.fileId ?? ""}/${r.row ?? ""}/${i}`} className="imp-result-issue">
              <b className="imp-result-where">
                {t("importResult.refused.row", {
                  file: view.names.get(r.fileId ?? "") ?? r.fileId ?? "",
                  row: String(r.row ?? ""),
                })}
              </b>
            </li>
          ))}
        </ul>
        {shown < total ? (
          <div className="imp-result-more">
            <p className="imp-summary">
              {t("importReview.shown", {
                shown: formatNumber(locale, String(shown)),
                total: formatNumber(locale, String(total)),
              })}
            </p>
            <Button label={t("importReview.more")} onClick={() => setShown((n) => n + PAGE)} />
          </div>
        ) : null}
      </section>
      <WizardBarFrame>
        <div className="ws-wizard-bar-actions">
          <Button
            label={t("importResult.newPairs.decide")}
            variant="primary"
            href={hrefFor(importPath(batchId, "review"))}
          />
        </div>
      </WizardBarFrame>
    </>
  );
}

function RefusedLine({ r, names }: { r: RefusedRow; names: ReadonlyMap<string, string> }) {
  const { t } = useI18n();
  const name = r.fileId === null ? null : (names.get(r.fileId) ?? r.fileId);
  const where =
    name === null
      ? t("importResult.refused.batch")
      : r.row === null
        ? t("importResult.refused.file", { file: name })
        : t("importResult.refused.row", { file: name, row: r.row });
  const known = r.issue in ISSUE;
  return (
    <>
      <b className="imp-result-where">{where}</b>
      <span>
        {t(known ? ISSUE[r.issue as keyof typeof ISSUE] : "importReview.issue.other")}
        {known ? "" : ` (${r.issue})`}
      </span>
    </>
  );
}

// ——— The outcome ———

function Done({
  batchId,
  result,
  already,
  rolledBack,
  rolling,
  rollbackFailure,
  onRollback,
  onOpenRollback,
  onRefresh,
  pairing,
}: {
  batchId: string;
  result: BatchResult;
  already: boolean;
  rolledBack: RolledBack["rollback"] | null;
  rolling: boolean;
  rollbackFailure: Failure | null;
  onRollback: (mode: RollbackMode) => Promise<boolean>;
  onOpenRollback: () => void;
  onRefresh: () => void;
  pairing: PairingSearch;
}) {
  const { t, locale } = useI18n();
  const num = (n: number) => formatNumber(locale, String(n));
  const { batch, followUp } = result;
  const gone = batch.state === "rolled-back";
  // #683: the stored rollback of the result (also on a later visit), else this visit's answer of «Відкотити».
  const shown: Rollback | null = result.rollback ?? rolledBack;
  const pending = result.rollback?.reversalsPending ?? 0;
  const tiles = tilesOf(result.result.counts);
  const files = plural(t, locale, "importResult.files", batch.files.accepted, num(batch.files.accepted));
  const done = useDone(batchId, gone ? null : followUp);
  const errorFiles = useErrorFiles(batchId, locale, !gone);
  const left = openItems(done.counts);
  const morePairs = !!done.data && pairFigures(done.data.followUp, done.data.proposals).more;
  // IMP-08@main-flows FR 14, ПВ-25: once the list is done, «Готово» of this import is not opened again by its address —
  // unless it has error files (or that is not known): their buttons stay here.
  const finished =
    already &&
    !gone &&
    !done.loading &&
    done.data !== null &&
    done.categorizing === 0 &&
    !done.watched &&
    ![...done.seen].some(isOpenable) &&
    done.data.errorRows === 0 &&
    !followUp?.pairingFailed;
  useEffect(() => {
    if (finished) replaceRoute(hrefFor(TRANSACTIONS.path));
  }, [finished]);

  return (
    <>
      <h2 className="imp-review-title">
        {gone ? (
          t(pending > 0 ? "importResult.rollingBack.title" : "importResult.rolledBack.title")
        ) : (
          <>
            <span aria-hidden="true">✓ </span>
            {t("importDone.title")}
          </>
        )}
      </h2>
      <p className="imp-intro imp-result-sub">{gone ? files : `${t("importDone.intro")} ${files}`}</p>
      {already && !gone ? (
        <p className="imp-banner imp-banner-ok" role="status">
          <Icon name="check" size={16} />
          <span>{t("importResult.already", { date: whenText(locale, result.appliedAt) })}</span>
        </p>
      ) : null}

      {gone ? (
        <RolledBackNote rolledBack={shown} pending={pending} onRefresh={onRefresh} />
      ) : (
        <>
          <DoneSummary result={result} done={done} errorFiles={errorFiles} />
          {tiles.replaced > 0 ? (
            <p className="imp-note">
              {plural(t, locale, "importResult.replaced", tiles.replaced, num(tiles.replaced))}
            </p>
          ) : null}
          {tiles.skipped + tiles.failed + tiles.reverted > 0 ? (
            <ul className="imp-result-tiles imp-done-extra" aria-label={t("importResult.counts.label")}>
              {(
                [
                  ...(tiles.skipped > 0 ? ([["importResult.tile.skipped", tiles.skipped]] as const) : []),
                  ...(tiles.failed > 0 ? ([["importResult.tile.failed", tiles.failed]] as const) : []),
                  ...(tiles.reverted > 0 ? ([["importResult.tile.reverted", tiles.reverted]] as const) : []),
                ] as const
              ).map(([key, n]) => (
                <li key={key} className="imp-result-tile">
                  <span className="imp-result-tile-label">{t(key)}</span>
                  <b className="imp-result-tile-n">{num(n)}</b>
                </li>
              ))}
            </ul>
          ) : null}

          <ErrorFiles errors={errorFiles} />

          {followUp?.pairingFailed ? <PairingFailed pairing={pairing} /> : null}

          {followUp && followUp.cardPaymentTransfers > 0 ? (
            <section className="imp-result-follow" aria-label={t("importResult.follow.label")}>
              <FollowLine
                icon="card"
                text={plural(
                  t,
                  locale,
                  "importResult.cardTransfers",
                  followUp.cardPaymentTransfers,
                  num(followUp.cardPaymentTransfers),
                )}
                action={null}
              />
            </section>
          ) : null}

          <RollbackLine
            result={result}
            rolling={rolling}
            failure={rollbackFailure}
            onRollback={onRollback}
            onOpen={onOpenRollback}
          />
        </>
      )}

      <WizardBarFrame>
        {gone ? null : (
          <p className="ws-wizard-bar-status">
            {t(
              done.data && left.length === 0 && done.categorizing === 0
                ? "importDone.status.done"
                : "importDone.status",
            )}
          </p>
        )}
        <div className="ws-wizard-bar-actions">
          <Button label={t("importResult.again")} href={hrefFor("/import")} />
          <Button
            label={t("importResult.toTransactions")}
            variant={left.length > 0 && !gone ? "secondary" : "primary"}
            href={hrefFor(TRANSACTIONS.path)}
          />
          {left[0] && !gone ? (
            <Button
              label={t("importDone.next", {
                item: t(ITEM_TITLE_KEY[left[0]]).toLocaleLowerCase(locale),
                count: pairCountText(t, num(done.counts[left[0]]), left[0] === "pairs" && morePairs),
              })}
              variant="primary"
              onClick={() => window.location.assign(hrefFor(nextPath(left[0]!, batchId)))}
            />
          ) : null}
        </div>
      </WizardBarFrame>
    </>
  );
}

/** The files listed before «Показати всі»: a long list does not push the rest of «Готово» away. */
const ERROR_FILES_SHOWN = 5;

/**
 * FLW-10@PoC AC2, IMP-14@PoC FR 3: after «Застосувати» the result offers «Завантажити файл помилок» for each file with
 * error rows (the board S-174: «Завантажити файл помилок»; several files — the total of rows not taken and one list, a short button per file, named by it for screen readers).
 */
function ErrorFiles({ errors }: { errors: ErrorFilesState }) {
  const { t, locale } = useI18n();
  const [all, setAll] = useState(false);
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    // The button that was pressed is gone: the focus goes on to the first file it has shown.
    if (all) list.current?.children[ERROR_FILES_SHOWN]?.querySelector("button")?.focus();
  }, [all]);
  if (errors.files.length === 0) return null;
  const many = errors.files.length > 1;
  // Row counts, not money. With the history unreadable the counts are unknown: no total then.
  const total = errors.files.reduce<number | null>(
    (sum, f) => (sum === null || f.rows === null ? null : sum + f.rows),
    0,
  );
  return (
    <section className="imp-result-errors" aria-label={t("importResult.errorFile.label")}>
      {many && total !== null ? (
        <p>
          {t("importResult.errorFile.total", {
            rows: formatNumber(locale, String(total)),
            files: formatNumber(locale, String(errors.files.length)),
          })}
        </p>
      ) : null}
      <ul ref={list}>
        {(all ? errors.files : errors.files.slice(0, ERROR_FILES_SHOWN)).map((f) => (
          <li key={f.fileId} className="imp-result-error-file">
            {many || f.rows !== null ? (
              <span>
                {many ? <b>{f.name}</b> : null}{" "}
                {f.rows !== null
                  ? t("importHistory.errorFile.rows", { count: formatNumber(locale, String(f.rows)) })
                  : null}
              </span>
            ) : null}
            <Button
              size="sm"
              icon="download"
              label={many ? t("importResult.errorFile.download") : t("importResult.errorFile")}
              ariaLabel={many ? t("importResult.errorFile.for", { name: f.name }) : undefined}
              loading={errors.opening === f.fileId}
              onClick={() => void errors.open(f)}
            />
          </li>
        ))}
      </ul>
      {!all && errors.files.length > ERROR_FILES_SHOWN ? (
        <div>
          <Button
            variant="quiet"
            size="sm"
            label={t("importResult.errorFile.showAll", {
              count: formatNumber(locale, String(errors.files.length)),
            })}
            onClick={() => setAll(true)}
          />
        </div>
      ) : null}
      <p className="ws-muted">{t("importHistory.errorFile.hint")}</p>
      {errors.note ? (
        <p role="alert" className="imp-result-pairing-error">
          {errors.note.kind === "none"
            ? t("importHistory.errorFile.none", { name: errors.note.name })
            : t("importHistory.errorFile.failed")}
        </p>
      ) : null}
    </section>
  );
}

interface PairingSearch {
  readonly searching: boolean;
  /** The last «Шукати пари знову»: its request failed, or the pairing failed `again`; null — none or it succeeded. */
  readonly failure: Failure | "again" | null;
  readonly onSearch: () => Promise<void>;
}

/**
 * IMP-03@PoC FR 16, AC12: the pairing after the apply failed — the apply is saved (the counts above are its own), and the
 * step offers «Шукати пари знову» for the batch. Shown while the result says the pairing failed.
 */
function PairingFailed({ pairing }: { pairing: PairingSearch }) {
  const { t } = useI18n();
  const { failure } = pairing;
  return (
    <section
      className="imp-banner imp-banner-warn imp-result-pairing"
      aria-labelledby="imp-result-pairing-text"
    >
      <Icon name="warning" size={16} />
      <p id="imp-result-pairing-text">{t("importResult.pairing.failed")}</p>
      <Button
        label={t("importResult.pairing.retry")}
        loading={pairing.searching}
        onClick={() => void pairing.onSearch()}
      />
      {failure ? (
        <p role="alert" className="imp-result-pairing-error">
          {failure === "again" ? t("importResult.pairing.again") : pairingError(t, failure)}
        </p>
      ) : null}
    </section>
  );
}

function FollowLine({
  icon,
  text,
  action,
}: {
  icon: IconName;
  text: string;
  action: { label: string; href: string; primary: boolean } | null;
}) {
  return (
    <div className="imp-result-line">
      <Icon name={icon} size={20} />
      <span className="imp-result-text">{text}</span>
      {action ? (
        <Button label={action.label} href={action.href} variant={action.primary ? "primary" : "secondary"} />
      ) : null}
    </div>
  );
}

/** The rollback shown: the stored one of the result (with `reversalsPending`) or the answer of «Відкотити». */
type Rollback = NonNullable<BatchResult["rollback"]> | RolledBack["rollback"];

/**
 * After the rollback (IMP-04 FR 8, IMP-16 FR 3): its counts and the kept transactions — at most 200 listed, the rest as
 * «і ще N» (#683). While reversals are still written (`pending`, #674) — «Партія відкочується» with «Оновити».
 */
function RolledBackNote({
  rolledBack,
  pending,
  onRefresh,
}: {
  rolledBack: Rollback | null;
  pending: number;
  onRefresh: () => void;
}) {
  const { t, locale } = useI18n();
  const num = (n: number) => formatNumber(locale, String(n));
  const more = rolledBack
    ? (rolledBack.counts["kept"] ?? 0) + (rolledBack.counts["transfers"] ?? 0) - rolledBack.kept.length
    : 0;
  const lines: [MessageKey, number][] = rolledBack
    ? [
        ["importResult.rolledBack.done", rolledBack.counts["rolledBack"] ?? 0],
        ["importResult.rolledBack.kept", rolledBack.counts["kept"] ?? 0],
        ["importResult.rolledBack.transfers", rolledBack.counts["transfers"] ?? 0],
        ["importResult.rolledBack.restored", rolledBack.counts["restored"] ?? 0],
      ]
    : [];
  // Changed transactions and sides of transfers stay: the first line says not everything was cancelled.
  const stayed = (rolledBack?.counts["kept"] ?? 0) + (rolledBack?.counts["transfers"] ?? 0);
  return (
    <section className="imp-result-follow" role="status">
      {pending > 0 ? (
        <div className="imp-result-line">
          <Icon name="info" size={20} />
          <span className="imp-result-text">
            {t("importResult.rollingBack.text", { count: num(pending) })}
          </span>
          <Button label={t("importResult.rollingBack.refresh")} variant="secondary" onClick={onRefresh} />
        </div>
      ) : (
        <div className="imp-result-line">
          <Icon name="check" size={20} />
          <span className="imp-result-text">
            {t(stayed > 0 ? "importResult.rolledBack.partial" : "importResult.rolledBack.text")}
          </span>
        </div>
      )}
      {lines
        // The first line is always shown; the others only when there is something to say.
        .filter(([key, n], i) => i === 0 || (n > 0 && key !== "importResult.rolledBack.done"))
        .map(([key, n]) => (
          <div key={key} className="imp-result-line">
            <span className="imp-result-text">{t(key, { count: num(n) })}</span>
          </div>
        ))}
      {rolledBack && rolledBack.kept.length > 0 ? (
        <div className="imp-result-kept">
          <h3 className="imp-result-heading">{t("importResult.kept.title")}</h3>
          <ul aria-label={t("importResult.kept.title")}>
            {rolledBack.kept.map((id, i) => (
              <li key={id} className="imp-result-line">
                <a href={hrefFor(transactionPath(id))}>{t("importResult.kept.item", { n: num(i + 1) })}</a>
              </li>
            ))}
          </ul>
          {more > 0 ? (
            <div className="imp-result-line">
              <span className="imp-result-text">{t("importResult.kept.more", { count: num(more) })}</span>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

/** «Партію можна відкотити протягом 30 днів.» and «Відкотити партію» (IMP-04 FR 8; the dialog asks which changed rows to keep). */
function RollbackLine({
  result,
  rolling,
  failure,
  onRollback,
  onOpen,
}: {
  result: BatchResult;
  rolling: boolean;
  failure: Failure | null;
  onRollback: (mode: RollbackMode) => Promise<boolean>;
  onOpen: () => void;
}) {
  const { t, locale } = useI18n();
  const [now] = useState(() => Date.now());
  const [open, setOpen] = useState(false);
  const { batch } = result;
  const counts = useRollbackCounts(batch.id);
  const { load } = counts;
  useEffect(() => {
    if (batch.state === "applied" && batch.cancelAllowed !== false) load();
  }, [batch.state, batch.cancelAllowed, load]);
  const num = (n: number) => formatNumber(locale, String(n));
  // IMP-08@main-flows FR 14: the line says what disappears — the numbers of «Залишити змінені вручну» on (the default).
  // A part with 0 is not named; the transactions always are.
  const gone =
    counts.view.kind === "ready" && counts.view.counts.removal
      ? (
          [
            ["importDone.cancel.vanish.transactions", counts.view.counts.transactions],
            [
              "importDone.cancel.vanish.accounts",
              counts.view.counts.removal.keepChanged.accounts.remove.length,
            ],
            [
              "importDone.cancel.vanish.categories",
              counts.view.counts.removal.keepChanged.categories.remove.length,
            ],
            ["importDone.cancel.vanish.groups", counts.view.counts.removal.keepChanged.groups.remove.length],
          ] as const
        )
          .filter(([key, n]) => n > 0 || key === "importDone.cancel.vanish.transactions")
          .map(([key, n]) => t(key, { count: num(n) }))
          .join(", ")
      : null;
  if (batch.state !== "applied" || batch.cancelAllowed === false) return null;
  if (!canRollback(batch, now))
    return (
      <p className="imp-result-rollback">
        <Icon name="info" size={16} /> {t("importResult.rollback.expired")}
      </p>
    );
  return (
    <div className="imp-result-rollback">
      <Icon name="info" size={16} />
      <span>
        {t("importDone.cancel.until", { date: whenText(locale, batch.rollbackUntil!) })}{" "}
        {gone ? t("importDone.cancel.vanish", { list: gone }) : null} {t("importDone.cancel.manual")}
      </span>
      <Button
        label={t("importDone.cancel.action")}
        onClick={() => {
          onOpen();
          setOpen(true);
        }}
      />
      <RollbackDialog
        batchId={batch.id}
        open={open}
        rolling={rolling}
        failure={failure}
        onClose={() => setOpen(false)}
        onRollback={onRollback}
        cancel={{ appliedAt: result.appliedAt, until: batch.rollbackUntil! }}
      />
    </div>
  );
}

/** «Шукати пари знову» refused or not sent: the reason and the code for support. */
function pairingError(t: Translate, f: Failure): string {
  const text = f.network
    ? t("importResult.pairing.error.network")
    : f.code === "BATCH_STATE_CONFLICT"
      ? t("importResult.rollback.error.conflict")
      : t("importResult.pairing.error");
  const code = codeOf(f);
  return code ? `${text} ${t("import.refused.code", { code })}` : text;
}
