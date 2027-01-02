import { useEffect, useId, useRef, useState, type DragEvent } from "react";
import { formatDate, useI18n, type Locale, type MessageKey, type Translate } from "@willowsum/i18n";
import {
  Badge,
  Button,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Icon,
  Skeleton,
  Stepper,
  WizardBar,
} from "@willowsum/ui";
import {
  importAccountOf,
  importForAccountPath,
  IMPORT_WIZARD_PATH,
  importPath,
  rulesPath,
} from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import {
  choiceLabel,
  choicesOf,
  countsOf,
  nextBlock,
  sizeText,
  transactionsText,
  type Choice,
  type FileRow,
} from "./model.ts";
import type { FileParse } from "./api.ts";
import "./import.css";
import { useImportStep } from "./useImportStep.ts";
import { stepHref, useWizardRow } from "./useStepRow.ts";
import { useAccountsPassed } from "./useStepOutcomes.ts";
import { ReadAgainPanel } from "./ReadAgainPanel.tsx";
import { replaceRoute } from "../routing/origin.ts";

const ACCEPT = ".csv,.tsv,.xlsx,.xls";
/** A refusal by what the file is (IMP-01@engine FR 2): it reads the same every time, so no retry and no code. */
const FINAL_REASONS: ReadonlySet<string> = new Set([
  "NO_TRANSACTIONS",
  "WEB_PAGE",
  "INVESTMENT_STATEMENT",
  "LOAN_SCHEDULE",
  "ENCODING_UNSUPPORTED",
]);
const NEXT_REASON = {
  none: "import.next.none",
  busy: "import.next.busy",
  rules: "import.next.rules",
  failed: "import.next.failed",
} as const satisfies Record<string, MessageKey>;

/** The rejection codes of file-storage and of a batch whose texts the catalogue holds (IMP-01 FR 13–15). */
const KNOWN_CODES: ReadonlySet<string> = new Set([
  "UNSUPPORTED_FORMAT",
  "ENCRYPTED",
  "CORRUPTED",
  "NO_TRANSACTIONS",
  "FILE_TOO_LARGE",
  "REQUEST_TOO_LARGE",
  "ARCHIVE_LIMIT",
  "ARCHIVE_TOO_LARGE",
  "TOO_MANY_ROWS",
  "TOO_MANY_CELLS",
  "TOO_MANY_SHEETS",
  "PARSE_TIMEOUT",
  "PARSE_MEMORY",
  "SPACE_STORAGE_LIMIT",
  "BATCH_TOO_MANY_FILES",
  "BATCH_TOO_LARGE",
  // IMP-19 FR 2: the upload body did not arrive in time.
  "REQUEST_TIMEOUT",
]);

/**
 * The text of a refusal by its code (IMP-01 FR 15): the catalogue's, or — for a code it does not know — the API's own
 * text in the user's language, or a plain «Файл не прийнято».
 */
function reasonText(t: Translate, locale: string, row: FileRow): string {
  if (row.phase === "network") return t("import.refused.network");
  if (row.code === "BATCH_STATE_CONFLICT") return t("import.refused.batchState");
  if (row.code !== null && KNOWN_CODES.has(row.code)) return t(`import.refused.${row.code}` as MessageKey);
  return row.message?.[locale === "uk" ? "uk" : "en"] ?? t("import.refused.generic");
}

export function FilesStep({ batchId, onClose }: { batchId: string | null; onClose: () => void }) {
  const { t, locale } = useI18n();
  // FLW-17@PoC FR 3: «Імпортувати виписку» of an account card puts its account in (`?account=<id>`), kept on reload.
  const [preset] = useState(() => importAccountOf(window.location.hash));
  const step = useImportStep(
    batchId,
    (id) => replaceRoute(hrefFor(preset ? importForAccountPath(preset, id) : importPath(id))),
    preset,
  );
  const { accounts, batch, rows } = step;
  const picker = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  /**
   * IMP-01@main-flows FR 7: the action that waits for its confirmation; `busy` while its request runs. It is about the
   * batch it was opened for: the dialog and its late answer do nothing to another one.
   */
  const [confirm, setConfirm] = useState<{
    kind: "restart" | "delete";
    of: string | null;
    busy: boolean;
    failed: boolean;
  }>();
  const confirming = useRef(false);
  const shown = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    shown.current = batchId;
    return () => {
      shown.current = undefined;
      confirming.current = false;
    };
  }, [batchId]);
  /** The ready files and the passed «Рахунки» as they were when no file was pending. */
  const [settled, setSettled] = useState<{ ids: readonly string[]; passed: boolean }>({
    ids: [],
    passed: false,
  });
  const groupId = useId();
  const root = useRef<HTMLDivElement>(null);
  // IMP-01@main-flows FR 10: the rows whose «Прибрати файл» runs or did not work, the announcement and the next focus.
  const removing = useRef(new Set<string>());
  const [busyRows, setBusyRows] = useState<ReadonlySet<string>>(new Set());
  const [failedRows, setFailedRows] = useState<ReadonlySet<string>>(new Set());
  const [announcement, setAnnouncement] = useState("");
  const focusKey = useRef<string | null>(null);
  useEffect(() => {
    const key = focusKey.current;
    if (key === null) return;
    focusKey.current = null;
    // Only a focus that went with the removed row is placed again.
    if (document.activeElement === null || document.activeElement === document.body) {
      const next = root.current?.querySelector<HTMLElement>(`[data-remove-key="${key}"]`);
      (next ?? root.current?.querySelector<HTMLElement>(".imp-drop button"))?.focus();
    }
  });

  // CMP-14@main-flows «Крок, якого може не бути»: the row is built from the steps that exist. «Категорії» (IMP-08@main-flows
  // FR 5) is in it when one of the parsed files has the user's category column; it is asked once every file is parsed.
  // While a file is pending, only the files that were ready before it count: a file read again changes no step of the
  // header (FR 11).
  const working = rows.some(isBusy);
  const readyIds = rows
    .filter((r) => r.fileId !== null && ["ready", "needs-rules"].includes(r.phase))
    .map((r) => r.fileId!);
  const parsed = working ? settled.ids.filter((id) => rows.some((r) => r.fileId === id)) : readyIds;
  const { row, steps: rowSteps } = useWizardRow(t, batchId, "files", parsed);
  // ENG-08@engine FR 16: files the space's engine can no longer show; the step waits until they are read again.
  const readAgain = rows.flatMap((r) => (r.fileId && step.parse.get(r.fileId)?.readAgain ? [r.fileId] : []));
  // IMP-08@main-flows AC 29: one account that is already in the space — «Рахунки» is passed and «Далі» goes past it.
  const passed = useAccountsPassed(
    batchId,
    !working && parsed.length > 0 && parsed.length === rows.length && readAgain.length === 0,
  );
  if (!working && (passed !== settled.passed || readyIds.join() !== settled.ids.join()))
    setSettled({ ids: readyIds, passed });
  const accountsPassed = working ? settled.passed : passed;
  const steps = rowSteps.map((s, i) =>
    accountsPassed && row[i]?.id === "accounts" ? { ...s, state: "done" as const } : s,
  );
  const afterFiles = row.filter((r) => !r.skipped && !(accountsPassed && r.id === "accounts"));
  const nextStep = afterFiles[1]?.label ?? "";
  const head = (
    <Stepper
      size="page"
      steps={steps}
      label={t("import.steps.label")}
      onSelect={(i) => {
        // The later steps open through «Далі» only; «Категорії» marked «!» (AC 26) opens from the row.
        const r = row[i];
        if (batchId && r?.id === "categories" && steps[i]?.state === "error")
          window.location.assign(stepHref(batchId, "categories"));
        else if (batchId && r?.id === "accounts" && accountsPassed)
          window.location.assign(stepHref(batchId, "accounts"));
      }}
    />
  );

  if (accounts.kind === "loading" || batch.kind === "loading")
    return (
      <div className="imp" aria-busy="true">
        {head}
        <Skeleton variant="row" lines={3} />
      </div>
    );
  if (accounts.kind === "error")
    return (
      <div className="imp">
        {head}
        <ErrorState
          text={t("import.error.accounts")}
          code={accounts.supportId}
          onRetry={step.reloadAccounts}
        />
      </div>
    );
  if (batch.kind === "error")
    return (
      <div className="imp">
        {head}
        <ErrorState
          text={t("import.error.batch")}
          code={batch.supportId}
          onRetry={() => window.location.reload()}
        />
      </div>
    );
  if (batch.kind === "missing")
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
  const choices = choicesOf(accounts.accounts);
  const byId: ReadonlyMap<string, Choice> = new Map(choices.map((c) => [c.id, c]));
  const counts = countsOf(rows);
  const block = nextBlock(rows);
  const changedFiles = rows.filter((r) => r.recipeFormat === "changed" && r.fileId !== null);

  const take = (files: FileList | null) => {
    if (files && files.length > 0) step.addFiles(Array.from(files));
    if (picker.current) picker.current.value = "";
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    take(e.dataTransfer.files);
  };
  /** The empty step: the account of the card it was opened from stays (FLW-17@PoC FR 3). */
  const emptyStep = hrefFor(preset ? importForAccountPath(preset) : IMPORT_WIZARD_PATH);
  // IMP-01@main-flows FR 7: «Почати заново» closes the draft without writing anything (the batch is «скасовано») and
  // opens an empty step; «Видалити чернетку» removes the unapplied batch with its originals and leaves the wizard.
  // Both ask first.
  const ask = (kind: "restart" | "delete") => setConfirm({ kind, of: batchId, busy: false, failed: false });
  const confirmed = async (kind: "restart" | "delete") => {
    if (confirming.current) return;
    confirming.current = true;
    setConfirm({ kind, of: batchId, busy: true, failed: false });
    const done = kind === "restart" ? await step.cancel() : await step.remove();
    if (shown.current !== batchId) return;
    confirming.current = false;
    if (!done) return setConfirm({ kind, of: batchId, busy: false, failed: true });
    if (kind === "delete") return onClose();
    setConfirm(undefined);
    // The new address moves the focus to the main area (DS-14 item 8): the opener is gone with the draft.
    replaceRoute(emptyStep);
  };
  const firstName = rows[0]?.name;
  const rest = rows.length - 1;
  const form = new Intl.PluralRules(locale === "uk" ? "uk-UA" : "en-GB").select(rest);
  const files =
    firstName === undefined
      ? t("import.draft.files", { count: rows.length })
      : rest > 0
        ? t(
            `import.draft.more.${form === "one" || form === "few" || form === "many" ? form : "other"}` as MessageKey,
            { name: firstName, count: rest },
          )
        : firstName;

  const removeRow = async (row: FileRow) => {
    if (removing.current.has(row.key)) return;
    removing.current.add(row.key);
    setBusyRows(new Set(removing.current));
    setFailedRows((old) => new Set([...old].filter((k) => k !== row.key)));
    setAnnouncement("");
    const next = rows.slice(rows.indexOf(row) + 1).find(removable)?.key ?? "";
    const result = await step.removeRow(row);
    removing.current.delete(row.key);
    if (result !== "failed") focusKey.current = typeof result === "string" ? next : result.reread;
    setBusyRows(new Set(removing.current));
    if (typeof result !== "string") return;
    if (result === "failed") return setFailedRows((old) => new Set([...old, row.key]));
    setAnnouncement(t("import.file.removed", { name: row.name }));
    if (result === "emptied") replaceRoute(emptyStep);
  };

  return (
    <div className="imp" ref={root}>
      {head}
      <span className="ws-visually-hidden" data-testid="import-announcement" aria-live="polite">
        {announcement}
      </span>
      <h2 className="imp-title ws-text-heading-3">{t("import.files.title", { count: rows.length })}</h2>
      {rows.length > 0 ? <p className="imp-intro ws-muted ws-measure">{t("import.files.text")}</p> : null}
      {/* Guide 8.2: said while it is true — an applied import opened by its address is in the books already. */}
      {batch.kind === "ready" && batch.written ? null : (
        <p className="imp-intro ws-muted ws-measure">{t("import.notWritten")}</p>
      )}

      <div
        className="imp-drop"
        data-dragging={dragging || undefined}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
      >
        <span className="imp-drop-icon" aria-hidden="true">
          <Icon name="upload" size={24} />
        </span>
        <p className="imp-drop-title">
          {dragging
            ? t("import.drop.release")
            : t(rows.length > 0 ? "import.drop.more" : "import.drop.title")}
        </p>
        <p className="imp-drop-formats ws-muted">{t("import.drop.formats")}</p>
        <input
          ref={picker}
          type="file"
          multiple
          accept={ACCEPT}
          className="ws-visually-hidden"
          tabIndex={-1}
          aria-label={t("import.drop.label")}
          onChange={(e) => take(e.target.files)}
        />
        <Button
          label={t(rows.length > 0 ? "import.drop.chooseMore" : "import.drop.choose")}
          onClick={() => picker.current?.click()}
        />
      </div>

      {step.refreshFailed ? (
        <ErrorState placement="block" text={t("import.error.refresh")} onRetry={step.retryResume} />
      ) : null}

      {changedFiles.length > 0 && batchId ? (
        // FLW-10@PoC AC6 (owner decision 2026-12-03, answer «2. а»): the banner «Формат змінився — перегляньте» with
        // «Виправити правила»; the rule editor opens only on that click, the wizard never goes there by itself.
        <section className="imp-banner imp-banner-format" aria-labelledby={`${groupId}-format`}>
          <p id={`${groupId}-format`}>
            <Icon name="warning" size={16} /> <b>{t("import.template.changed")}</b>{" "}
            {t("import.template.banner")}
          </p>
          <span className="imp-banner-actions">
            {changedFiles.map((r) => (
              <Button
                key={r.key}
                size="sm"
                variant="secondary"
                label={
                  changedFiles.length > 1
                    ? t("import.template.fixFor", { name: r.name })
                    : t("importRules.open")
                }
                href={hrefFor(rulesPath(batchId, r.fileId!))}
              />
            ))}
          </span>
        </section>
      ) : null}

      {batchId && readAgain.length > 0 ? (
        // Removing one of them draws the panel anew, with the names that are left.
        <ReadAgainPanel key={readAgain.join()} batchId={batchId} onRead={step.retryResume} />
      ) : null}

      {rows.length > 0 ? (
        <section className="imp-list" aria-label={t("import.list.label")}>
          <ul>
            {rows.map((row) => (
              <FileLine
                key={row.key}
                row={row}
                batchId={batchId}
                byId={byId}
                preset={preset !== null && byId.has(preset) ? preset : null}
                facts={factsOf(t, row, row.fileId ? step.parse.get(row.fileId) : undefined)}
                onCategories={(answer) => row.fileId && void step.answerCategories(row.fileId, answer)}
                answerFailed={step.answerFailed === row.fileId}
                groupId={groupId}
                onRetryUpload={() => step.retryUpload(row.key)}
                onRetryParse={() => row.fileId && void step.retryParse(row.fileId)}
                onAnother={() => {
                  step.dismiss(row.key);
                  picker.current?.click();
                }}
                onRemove={() => void removeRow(row)}
                removing={busyRows.has(row.key)}
                removeFailed={failedRows.has(row.key)}
              />
            ))}
          </ul>
        </section>
      ) : null}

      {batchId && batch.kind !== "none" ? (
        <div className="imp-draft-actions">
          <Button
            size="sm"
            variant="quiet"
            label={t("import.draft.restart")}
            onClick={() => ask("restart")}
          />
          <Button size="sm" variant="quiet" label={t("import.draft.delete")} onClick={() => ask("delete")} />
        </div>
      ) : null}
      {confirm && confirm.of === batchId ? (
        <ConfirmDialog
          open
          onClose={() => setConfirm(undefined)}
          tone={confirm.kind === "restart" ? "warning" : "danger"}
          icon={confirm.kind === "restart" ? "warning" : "trash"}
          alert
          title={t(`import.${confirm.kind}Dialog.title`)}
          closeLabel={t("shell.close")}
          text={t(`import.${confirm.kind}Dialog.text`, { files })}
          cancelLabel={t(`import.${confirm.kind}Dialog.keep`)}
          confirmLabel={t(`import.draft.${confirm.kind}`)}
          busyLabel={t(`import.${confirm.kind}Dialog.busy`)}
          busy={confirm.busy}
          error={confirm.failed ? t(`import.${confirm.kind}Dialog.error`) : undefined}
          onConfirm={() => void confirmed(confirm.kind)}
        />
      ) : null}

      {/* IMP-08@main-flows FR 5, SCR-02: no «Назад» on the first step; the status line counts the files by state. */}
      <WizardBar
        status={
          rows.length > 0
            ? // Board «Файли»: while a file is still parsed, the line says why «Далі» waits.
              t("import.footer.status", {
                ready: counts.ready,
                action: counts.action,
                parsing: counts.parsing,
              }) + (counts.parsing > 0 ? ` — ${t("import.footer.waits")}` : "")
            : ""
        }
        primary={{
          label: t("import.footer.nextTo", { step: nextStep.toLocaleLowerCase(locale) }),
          onClick: () =>
            batchId && window.location.assign(stepHref(batchId, afterFiles[1]?.id ?? "accounts")),
          disabled: block !== null || !batchId || readAgain.length > 0,
          reason: t(
            block === null && readAgain.length > 0
              ? readAgain.length > 1
                ? "importAgain.titleMany"
                : "importAgain.title"
              : NEXT_REASON[block ?? "busy"],
          ),
        }}
      />
    </div>
  );
}

interface LineProps {
  row: FileRow;
  batchId: string | null;
  /** The space's active accounts by id: the account a file was found for is named on its card. */
  byId: ReadonlyMap<string, Choice>;
  /** The account the account card put in (FLW-17@PoC FR 3): a file of it says «підставлено з картки рахунку». */
  preset: string | null;
  /** IMP-05@main-flows FR 4: the marks of the parse stated as facts on the card. */
  facts: readonly string[];
  /** IMP-08@main-flows FR 4: the answer to the one question of the card. */
  onCategories: (answer: "bank" | "user") => void;
  answerFailed: boolean;
  groupId: string;
  onRetryUpload: () => void;
  onRetryParse: () => void;
  onAnother: () => void;
  onRemove: () => void;
  removing: boolean;
  removeFailed: boolean;
}

/** A file being uploaded or parsed. */
function isBusy(row: FileRow): boolean {
  return row.phase === "uploading" || row.phase === "parsing";
}

/** IMP-01@main-flows FR 10: the rows that hold the import back or were refused have «Прибрати файл». */
function removable(row: FileRow): boolean {
  return ["failed", "rejected", "network", "needs-rules"].includes(row.phase);
}

/**
 * IMP-05@main-flows FR 4, AC 3, EC 1: «клітинки з формулами», «приховані аркуші» and, for a statement, «залишок не
 * перевірявся» stand on the file's card as facts; a statement whose totals agree says so. A table of the user's own
 * never shows «залишок не перевірявся».
 */
function factsOf(t: Translate, row: FileRow, parse: FileParse | undefined): string[] {
  if (!parse || parse.state === "pending" || parse.state === "failed") return [];
  const flags = new Set((parse.checks?.flags ?? []).map((f) => f.code));
  const out: string[] = [];
  if (flags.has("formula-cells")) out.push(t("importReview.flag.formula-cells.title"));
  if (flags.has("hidden-sheets")) out.push(t("importReview.flag.hidden-sheets.title"));
  if (row.kind === "statement") {
    if (flags.has("balance-not-checked")) out.push(t("importReview.flag.balance-not-checked.title"));
    else if (!flags.has("checksum-mismatch") && parse.checks) out.push(t("importReview.sums.ok"));
  }
  return out;
}

/**
 * FLW-10@main-flows AC1, IMP-08@main-flows FR 3, AC27 (board «Файли»): the lines of the card the parse states as facts.
 * `main` — the period and the share of the rows parsed on one line, then what the workbook's sheets were read as;
 * `technical` — how the file was read (encoding, delimiter), a secondary line of the card.
 */
function cardLines(
  t: Translate,
  locale: Locale,
  card: FileRow["card"],
  unsettled: boolean,
): { main: string[]; technical: string | null } {
  if (!card) return { main: [], technical: null };
  const technical =
    card.encoding === null
      ? null
      : card.delimiter !== null
        ? t("import.card.read", { encoding: card.encoding, delimiter: card.delimiter })
        : t("import.card.encoding", { encoding: card.encoding });
  const first = [
    card.period
      ? t("import.card.period", {
          from: formatDate(locale, card.period.from),
          to: formatDate(locale, card.period.to),
        })
      : null,
    unsettled ? null : t("import.card.share", { parsed: card.rows.parsed, total: card.rows.inTable }),
  ].filter((x): x is string => x !== null);
  const main = first.length > 0 ? [first.join(" · ")] : [];
  const names = (reason: "continuation" | "no-transactions") =>
    card.sheets
      .filter((x) => x.reason === reason)
      .map((x) => `«${x.sheet}»`)
      .join(", ");
  if (names("continuation") !== "")
    main.push(t("import.card.sheets.continuation", { sheets: names("continuation") }));
  if (names("no-transactions") !== "")
    main.push(t("import.card.sheets.skipped", { sheets: names("no-transactions") }));
  return { main, technical };
}

/**
 * IMP-08@main-flows FR 3 (board «Файли», flow v2): the card «що ми знайшли» of one file — its name with the state on the
 * first line, then the type of data, the card and the transactions, then the period and the share parsed; how the
 * file was read and its size are a secondary line. No account is chosen here (FR 3): the account a file was found for
 * is a fact of the card, and the file's accounts are decided on «Рахунки».
 */
function FileLine(p: LineProps) {
  const { t, locale } = useI18n();
  const { row } = p;
  // IMP-08@main-flows FR 3: «що ми знайшли» — the type of data, the account the file names, the transactions.
  const tail = maskTail(row.detected?.mask);
  const meta = [
    row.kind ? t(row.kind === "statement" ? "import.card.statement" : "import.card.table") : null,
    row.kind === "statement" && tail ? t("import.card.card", { tail }) : null,
    row.rowCount !== null ? transactionsText(t, locale, row.rowCount) : null,
  ].filter((x): x is string => x !== null);
  const lines = cardLines(t, locale, row.card, row.unsettled);
  const technical = [lines.technical, row.sizeBytes !== null ? sizeText(t, locale, row.sizeBytes) : null]
    .filter((x): x is string => x !== null)
    .join(" · ");
  const refused = row.phase === "rejected" || row.phase === "failed" || row.phase === "network";
  const busy = isBusy(row);
  const own = row.accountId ? p.byId.get(row.accountId) : undefined;

  return (
    <li className="imp-row" data-phase={row.phase}>
      <span className="imp-file-icon" aria-hidden="true">
        <Icon name="documents" size={20} />
      </span>
      <span className="imp-file">
        <span className="imp-file-head">
          <b className="imp-name">{row.name}</b>
          {busy ? (
            // A wait of unknown length: a moving bar with no value and no percent, and the state in words (FR 11).
            <span className="imp-busy">
              <span
                className="imp-bar"
                role="progressbar"
                aria-label={t(
                  row.phase === "uploading" ? "import.progress.uploading" : "import.progress.parsing",
                  { name: row.name },
                )}
              >
                <span className="imp-bar-fill" />
              </span>
              <span role="status">
                <span aria-hidden="true">
                  {t(row.phase === "uploading" ? "import.state.uploading" : "import.state.parsing")}
                </span>
                <span className="ws-visually-hidden">
                  {t(row.phase === "uploading" ? "import.progress.uploading" : "import.progress.parsing", {
                    name: row.name,
                  })}
                </span>
              </span>
            </span>
          ) : (
            <Badge
              tone={refused ? "negative" : row.phase === "needs-rules" ? "attention" : "info"}
              label={t(
                refused
                  ? "import.state.error"
                  : row.phase === "needs-rules"
                    ? "import.state.action"
                    : "import.state.ready",
              )}
            />
          )}
        </span>
        {meta.length > 0 ? <span className="imp-meta">{meta.join(" · ")}</span> : null}
        {lines.main.map((line) => (
          <span key={line} className="imp-meta ws-muted">
            {line}
          </span>
        ))}
        {row.phase === "needs-rules" ? (
          <span className="imp-meta imp-note imp-note-warn" role="status">
            {t("import.card.readTooLittle")}
          </span>
        ) : null}
        {p.facts.map((fact) => (
          <span key={fact} className="imp-meta ws-muted">
            {fact}
          </span>
        ))}
        {own ? (
          // FR 3: the account the file was found for (or put in by the account card) and where it came from — a fact.
          <span className="imp-meta ws-muted">
            <span>{choiceLabel(t, own)}</span> ·{" "}
            <span>{t(own.id === p.preset ? "import.account.preset" : "import.account.detected")}</span>
          </span>
        ) : null}
        {row.recipeFormat === "match" ? (
          <span className="imp-note ws-muted">{t("import.template.match")}</span>
        ) : null}
        {row.recipeFormat === "changed" ? (
          <span className="imp-note imp-note-warn">{t("import.template.changed")}</span>
        ) : null}
        {technical !== "" ? <span className="imp-tech ws-muted">{technical}</span> : null}
        {refused ? (
          <span className="imp-reason">
            <span>{reasonText(t, locale, row)}</span>
            {row.code && !FINAL_REASONS.has(row.code) ? (
              <span className="ws-muted">{t("import.refused.code", { code: row.code })}</span>
            ) : null}
          </span>
        ) : null}
        {!refused && !busy && p.batchId && row.fileId ? (
          <Button
            size="sm"
            variant="quiet"
            className="imp-change"
            label={t("import.card.readAs")}
            href={hrefFor(rulesPath(p.batchId, row.fileId))}
          />
        ) : null}
        {row.card?.categoryQuestion ? (
          <fieldset className="imp-q-options">
            <legend className="ws-muted">{t("import.card.categories.question")}</legend>
            {(["bank", "user"] as const).map((o) => (
              <label key={o} className="imp-q-head">
                <input
                  type="radio"
                  name={`${p.groupId}-categories`}
                  checked={row.card?.categoryQuestion?.choice === o}
                  onChange={() => p.onCategories(o)}
                />
                <span className="imp-q-body">
                  <b>{t(`import.card.categories.${o}.title`)}</b>
                  <span className="ws-muted">{t(`import.card.categories.${o}.text`)}</span>
                </span>
              </label>
            ))}
            {p.answerFailed ? (
              <span role="alert" className="imp-note imp-note-warn">
                {t("import.card.categories.error", { name: row.name })}
              </span>
            ) : null}
          </fieldset>
        ) : null}
        {removable(row) ? (
          <span className="imp-actions">
            {row.phase === "network" ? (
              <Button size="sm" label={t("import.action.retry")} onClick={p.onRetryUpload} />
            ) : null}
            {row.phase === "failed" && !FINAL_REASONS.has(row.code ?? "") ? (
              <Button size="sm" label={t("import.action.retry")} onClick={p.onRetryParse} />
            ) : null}
            {row.phase === "failed" || row.phase === "rejected" ? (
              <Button size="sm" variant="quiet" label={t("import.action.another")} onClick={p.onAnother} />
            ) : null}
            <Button
              size="sm"
              variant="quiet"
              label={t("import.file.remove")}
              ariaLabel={`${t("import.file.remove")} ${row.name}`}
              disabled={p.removing}
              data-remove-key={row.key}
              onClick={p.onRemove}
            />
          </span>
        ) : null}
        {p.removeFailed ? (
          <span role="alert" className="imp-note imp-note-warn">
            {t("import.file.removeFailed")}
          </span>
        ) : null}
      </span>
    </li>
  );
}

/** The last 4 letters or digits of the mask the statement names (`…1180` gives `1180`), or `null` when it names none. */
export const maskTail = (mask: string | undefined): string | null => {
  const tail = (mask ?? "").replace(/[^\p{L}\p{N}]/gu, "").slice(-4);
  return tail === "" ? null : tail;
};
