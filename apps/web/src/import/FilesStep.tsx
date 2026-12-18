import { useId, useRef, useState, type DragEvent } from "react";
import { useI18n, type MessageKey, type Translate } from "@willowsum/i18n";
import {
  Badge,
  Button,
  Dialog,
  EmptyState,
  ErrorState,
  Icon,
  Select,
  Skeleton,
  Stepper,
  WizardBar,
  type BadgeTone,
} from "@willowsum/ui";
import { OriginalPane } from "./OriginalPane.tsx";
import { NewAccountDialog } from "../accounts/NewAccountDialog.tsx";
import { WithSpaceToday } from "../space/today.tsx";
import {
  historyReviewPath,
  importAccountOf,
  importForAccountPath,
  IMPORT_WIZARD_PATH,
  importPath,
  rulesPath,
} from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import {
  canCreateFor,
  choiceLabel,
  choicesOf,
  countsOf,
  nextBlock,
  sizeText,
  transactionsText,
  type Choice,
  type Detected,
  type FileRow,
} from "./model.ts";
import type { FileParse } from "./api.ts";
import "./import.css";
import { useImportStep } from "./useImportStep.ts";
import { stepHref, useWizardRow } from "./useStepRow.ts";
import { useAccountsPassed } from "./useStepOutcomes.ts";

const ACCEPT = ".csv,.tsv,.xlsx,.xls";
const NEXT_REASON = {
  none: "import.next.none",
  busy: "import.next.busy",
  question: "import.next.question",
  account: "import.next.account",
  failed: "import.next.failed",
} as const satisfies Record<string, MessageKey>;
const REASON_WORD = {
  iban: "import.account.reason.iban",
  card: "import.account.reason.card",
  currency: "import.account.reason.currency",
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
    (id) => window.location.replace(hrefFor(preset ? importForAccountPath(preset, id) : importPath(id))),
    preset,
  );
  const { accounts, batch, rows } = step;
  const picker = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const [editing, setEditing] = useState<ReadonlySet<string>>(new Set());
  /** «Створити рахунок» (IMP-08@PoC FR 2, AC 16): the file whose statement the form is open for. */
  const [creating, setCreating] = useState<{ fileId: string; detected: Detected } | null>(null);
  /** The account made for a file from the form, to say so under the file once the file is parsed for it. */
  const [created, setCreated] = useState<ReadonlyMap<string, string>>(new Map());
  /** BUD-21@PoC FR 2: the questions about history files closed with «Скасувати» (the row asks again), and how many are answered. */
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const [answered, setAnswered] = useState(0);
  const [choice, setChoice] = useState<"rules" | "statement" | null>(null);
  const [saving, setSaving] = useState(false);
  const [removeFailed, setRemoveFailed] = useState(false);
  const groupId = useId();

  // CMP-14@main-flows «Крок, якого може не бути»: the row is built from the steps that exist. «Категорії» (IMP-08@main-flows
  // FR 5) is in it when one of the parsed files has the user's category column; it is asked once every file is parsed.
  const parsed = rows.every((r) => r.phase !== "uploading" && r.phase !== "parsing")
    ? rows
        .filter((r) => r.fileId !== null && ["ready", "needs-account", "question"].includes(r.phase))
        .map((r) => r.fileId!)
    : [];
  const { row, steps: rowSteps } = useWizardRow(t, batchId, "files", parsed);
  // IMP-08@main-flows AC 29: one account that is already in the space — «Рахунки» is passed and «Далі» goes past it.
  const accountsPassed = useAccountsPassed(batchId, parsed.length > 0 && parsed.length === rows.length);
  const steps = rowSteps.map((s, i) =>
    accountsPassed && row[i]?.id === "accounts" ? { ...s, state: "done" as const } : s,
  );
  const afterFiles = accountsPassed ? row.filter((r) => r.id !== "accounts") : row;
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
  const byId = new Map(choices.map((c) => [c.id, c]));
  const counts = countsOf(rows);
  const block = nextBlock(rows);
  const questions = rows.filter((r) => r.phase === "question");
  const asked = questions.find((r) => !skipped.has(r.key));
  const answer = async () => {
    if (!asked?.fileId || !choice) return;
    setSaving(true);
    const ok = await step.answerHistory(asked.fileId, choice);
    setSaving(false);
    if (ok) {
      setAnswered((n) => n + 1);
      setChoice(null);
    }
  };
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
  // IMP-01@main-flows FR 7: «Почати заново» closes the draft without writing anything (the batch is «скасовано») and
  // opens an empty step; «Видалити чернетку» removes the unapplied batch with its originals and leaves the wizard.
  const restart = async () => {
    await step.cancel();
    window.location.replace(hrefFor(IMPORT_WIZARD_PATH));
  };
  const remove = async () => {
    setRemoveFailed(false);
    if (await step.remove()) onClose();
    else setRemoveFailed(true);
  };

  return (
    <div className="imp">
      {head}
      <h2 className="imp-title ws-text-heading-3">{t("import.files.title", { count: rows.length })}</h2>
      <p className="imp-intro ws-muted">{t("import.files.text")}</p>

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

      {rows.length > 0 ? (
        <section className="imp-list" aria-label={t("import.list.label")}>
          <div className="imp-head" aria-hidden="true">
            <span className="imp-c-file">{t("import.col.file")}</span>
            <span className="imp-c-account">{t("import.col.account")}</span>
            <span className="imp-c-state">{t("import.col.state")}</span>
          </div>
          <ul>
            {rows.map((row) => (
              <FileLine
                key={row.key}
                row={row}
                batchId={batchId}
                choices={choices}
                byId={byId}
                editing={editing.has(row.key)}
                saveFailed={step.saveFailed === row.fileId}
                canCreate={canCreateFor(row)}
                createdAccount={row.fileId ? byId.get(created.get(row.fileId) ?? "") : undefined}
                preset={preset !== null && byId.has(preset) ? preset : null}
                facts={factsOf(t, row, row.fileId ? step.parse.get(row.fileId) : undefined)}
                onCreate={() =>
                  row.fileId && row.detected && setCreating({ fileId: row.fileId, detected: row.detected })
                }
                onEdit={() => setEditing((old) => new Set(old).add(row.key))}
                onChoose={(accountId) => {
                  setEditing((old) => {
                    const next = new Set(old);
                    next.delete(row.key);
                    return next;
                  });
                  if (row.fileId) void step.choose(row.fileId, accountId);
                }}
                onAnswer={() => {
                  setChoice(null);
                  setSkipped((old) => {
                    const next = new Set(old);
                    next.delete(row.key);
                    return next;
                  });
                }}
                onRetryUpload={() => step.retryUpload(row.key)}
                onRetryParse={() => row.fileId && void step.retryParse(row.fileId)}
                onAnother={() => {
                  step.dismiss(row.key);
                  picker.current?.click();
                }}
              />
            ))}
          </ul>
        </section>
      ) : null}

      {batchId ? (
        <div className="imp-draft-actions">
          <Button
            size="sm"
            variant="quiet"
            label={t("import.draft.restart")}
            onClick={() => void restart()}
          />
          <Button size="sm" variant="quiet" label={t("import.draft.delete")} onClick={() => void remove()} />
          {removeFailed ? (
            <span role="alert" className="ws-muted">
              {t("import.draft.deleteFailed")}
            </span>
          ) : null}
        </div>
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
          disabled: block !== null || !batchId,
          reason: t(NEXT_REASON[block ?? "busy"]),
        }}
      />

      {asked ? (
        <Dialog
          open
          size="default"
          align="start"
          icon="documents"
          tone="info"
          title={t("import.history.title")}
          text={t("import.history.text", { name: asked.name })}
          onClose={() => setSkipped(new Set(questions.map((q) => q.key)))}
          busy={saving}
          error={
            step.answerFailed === asked.fileId ? t("import.history.error", { name: asked.name }) : undefined
          }
          note={choice === null ? t("import.history.pick") : undefined}
          actions={[
            {
              label: t("import.footer.cancel"),
              variant: "secondary",
              onClick: () => setSkipped(new Set(questions.map((q) => q.key))),
            },
            {
              label: t("import.history.continue"),
              variant: "primary",
              disabled: choice === null,
              onClick: () => void answer(),
            },
          ]}
        >
          <p className="imp-q-counter ws-muted">
            {t("import.history.counter", {
              current: answered + questions.indexOf(asked) + 1,
              total: answered + questions.length,
            })}
          </p>
          <fieldset className="imp-q-options">
            {(["rules", "statement"] as const).map((o) => (
              <div key={o} className="imp-q-option" data-checked={choice === o || undefined}>
                <label className="imp-q-head">
                  <input
                    type="radio"
                    name={`${groupId}-answer`}
                    checked={choice === o}
                    onChange={() => setChoice(o)}
                  />
                  <span className="imp-q-body">
                    <b>{t(`import.history.${o}.title`)}</b>
                    <span className="ws-muted">{t(`import.history.${o}.text`)}</span>
                  </span>
                </label>
              </div>
            ))}
          </fieldset>
        </Dialog>
      ) : null}

      {creating ? (
        <WithSpaceToday>
          {(today) => (
            <NewAccountDialog
              open
              today={today}
              prefill={creating.detected}
              onClose={() => setCreating(null)}
              onCreated={(accountId) => {
                const { fileId } = creating;
                setCreating(null);
                setCreated((old) => new Map(old).set(fileId, accountId));
                void (async () => {
                  await step.refreshAccounts();
                  await step.choose(fileId, accountId);
                })();
              }}
            />
          )}
        </WithSpaceToday>
      ) : null}
    </div>
  );
}

interface LineProps {
  row: FileRow;
  batchId: string | null;
  choices: readonly Choice[];
  byId: ReadonlyMap<string, Choice>;
  editing: boolean;
  saveFailed: boolean;
  /** The statement names an account the space does not have: «Створити рахунок» (IMP-08@PoC FR 2, AC 16). */
  canCreate: boolean;
  /** The account made for this file from the form, once it is in the list. */
  createdAccount: Choice | undefined;
  /** The account the account card put in (FLW-17@PoC FR 3): a file of it says «підставлено з картки рахунку». */
  preset: string | null;
  /** IMP-05@main-flows FR 4: the marks of the parse stated as facts on the card. */
  facts: readonly string[];
  onCreate: () => void;
  onEdit: () => void;
  onChoose: (accountId: string) => void;
  onAnswer: () => void;
  onRetryUpload: () => void;
  onRetryParse: () => void;
  onAnother: () => void;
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

function FileLine(p: LineProps) {
  const { t, locale } = useI18n();
  const { row } = p;
  // IMP-08@main-flows FR 3: «що ми знайшли» — the type of data, the account the file names, the transactions.
  const tail = maskTail(row.detected?.mask);
  const meta = [
    row.kind ? t(row.kind === "statement" ? "import.card.statement" : "import.card.table") : null,
    row.kind === "statement" && tail ? t("import.card.card", { tail }) : null,
    row.rowCount !== null ? transactionsText(t, locale, row.rowCount) : null,
    row.sizeBytes !== null ? sizeText(t, locale, row.sizeBytes) : null,
  ].filter((x): x is string => x !== null);
  const refused = row.phase === "rejected" || row.phase === "failed" || row.phase === "network";
  const busy = row.phase === "uploading" || row.phase === "parsing";
  const own = row.accountId ? p.byId.get(row.accountId) : undefined;
  const asking = row.phase === "needs-account" || p.editing;
  const suggested = row.refusal?.suggestedAccountId ? p.byId.get(row.refusal.suggestedAccountId) : undefined;
  const tone: BadgeTone = refused
    ? "negative"
    : row.phase === "needs-account" || row.phase === "question"
      ? "attention"
      : "info";

  return (
    <li className="imp-row" data-phase={row.phase}>
      <span className="imp-file-icon" aria-hidden="true">
        <Icon name="documents" size={20} />
      </span>
      <span className="imp-c-file imp-file">
        <b className="imp-name">{row.name}</b>
        {meta.length > 0 ? <span className="imp-meta ws-muted">{meta.join(" · ")}</span> : null}
        {p.facts.map((fact) => (
          <span key={fact} className="imp-meta ws-muted">
            {fact}
          </span>
        ))}
      </span>

      <span className="imp-c-account">
        {row.phase === "history" && row.historyBatchId ? (
          <span className="imp-history">
            <span className="imp-note ws-muted">{t("import.history.row.movedText")}</span>
            <Button
              size="sm"
              variant="quiet"
              label={t("import.history.row.open")}
              href={hrefFor(historyReviewPath(row.historyBatchId))}
            />
          </span>
        ) : row.phase === "question" ? null : refused ? (
          <span className="imp-reason">
            <span>{reasonText(t, locale, row)}</span>
            {row.code ? (
              <span className="ws-muted">{t("import.refused.code", { code: row.code })}</span>
            ) : null}
          </span>
        ) : asking ? (
          <span className="imp-choose">
            <Select
              className="imp-account"
              label={t("import.account.selectLabel", { name: row.name })}
              placeholder={t("import.account.choose")}
              value={row.accountId ?? ""}
              options={p.choices.map((c) => ({ value: c.id, label: choiceLabel(t, c) }))}
              onChange={(v) => v && p.onChoose(v)}
              error={p.saveFailed ? t("import.account.saveFailed") : undefined}
            />
            {row.refusal && row.refusal.reasons.length > 0 ? (
              <span className="imp-note imp-note-warn">
                {t("import.account.other", {
                  // IMP-05 FR 4: each reason with what the file and the account show (masked by the server).
                  reasons: row.refusal.reasons
                    .map((r) =>
                      t("import.account.reasonDetail", {
                        reason: t(REASON_WORD[r.kind]),
                        file: r.file,
                        account: r.account,
                      }),
                    )
                    .join("; "),
                })}
              </span>
            ) : suggested ? (
              <span className="imp-note imp-note-warn">
                {t("import.account.unsure", { account: suggested.label })}
              </span>
            ) : null}
            {p.canCreate ? (
              <span className="imp-create">
                <span className="imp-note ws-muted">{t("import.account.missing")}</span>
                <Button size="sm" label={t("import.account.create")} onClick={p.onCreate} />
              </span>
            ) : null}
          </span>
        ) : own ? (
          <span className="imp-account-line">
            <span className="imp-account-name">{choiceLabel(t, own)}</span>
            <span className="imp-note ws-muted">
              {t(own.id === p.preset ? "import.account.preset" : "import.account.detected")}
            </span>
            <Button
              size="sm"
              variant="quiet"
              className="imp-change"
              label={t("import.account.change")}
              onClick={p.onEdit}
            />
            {p.createdAccount && own?.id === p.createdAccount.id ? (
              <span className="imp-note ws-muted" role="status">
                {t("import.account.created", { account: p.createdAccount.label })}
              </span>
            ) : null}
          </span>
        ) : null}
        {row.asStatement ? (
          <span className="imp-note ws-muted">{t("import.history.row.statement")}</span>
        ) : null}
        {row.recipeFormat === "match" ? (
          <span className="imp-note ws-muted">{t("import.template.match")}</span>
        ) : null}
        {row.recipeFormat === "changed" ? (
          <span className="imp-note imp-note-warn">{t("import.template.changed")}</span>
        ) : null}
      </span>

      <span className="imp-c-state imp-state">
        {busy ? (
          <span className="imp-busy" role="status">
            <span className="ws-progress-text">
              {t(row.phase === "uploading" ? "import.state.uploading" : "import.state.parsing")}
            </span>
            <span
              className="ws-progress-track"
              role="progressbar"
              aria-label={t(
                row.phase === "uploading" ? "import.progress.uploading" : "import.progress.parsing",
                { name: row.name },
              )}
            />
          </span>
        ) : (
          <Badge
            tone={tone}
            label={t(
              refused
                ? "import.state.error"
                : row.phase === "history"
                  ? "import.history.row.moved"
                  : row.phase === "question"
                    ? "import.history.row.question"
                    : row.phase === "needs-account"
                      ? "import.state.action"
                      : "import.state.ready",
            )}
          />
        )}
        {row.phase === "question" ? (
          <Button size="sm" label={t("import.history.row.answer")} onClick={p.onAnswer} />
        ) : null}
        {row.phase === "network" ? (
          <Button size="sm" label={t("import.action.retry")} onClick={p.onRetryUpload} />
        ) : row.phase === "failed" ? (
          <span className="imp-actions">
            <Button size="sm" label={t("import.action.retry")} onClick={p.onRetryParse} />
            <Button size="sm" variant="quiet" label={t("import.action.another")} onClick={p.onAnother} />
          </span>
        ) : row.phase === "rejected" ? (
          <Button size="sm" variant="quiet" label={t("import.action.another")} onClick={p.onAnother} />
        ) : null}
      </span>
      {row.phase === "needs-account" && row.fileId && p.batchId ? (
        <FileOriginal batchId={p.batchId} fileId={row.fileId} detected={row.detected} />
      ) : null}
    </li>
  );
}

/** The last 4 letters or digits of the mask the statement names (`…1180` gives `1180`), or `null` when it names none. */
export const maskTail = (mask: string | undefined): string | null => {
  const tail = (mask ?? "").replace(/[^\p{L}\p{N}]/gu, "").slice(-4);
  return tail === "" ? null : tail;
};

/**
 * DS-01@PoC FR 17, AC10: beside the question «Оберіть рахунок» the original of the file as it is, and the row the account
 * was read from marked on both sides: here, in what was recognised, and in the original.
 */
function FileOriginal(p: { batchId: string; fileId: string; detected: Detected | null }) {
  const { t } = useI18n();
  const tail = maskTail(p.detected?.mask);
  const facts = [p.detected?.bank, p.detected?.currency, tail ? `··${tail}` : null]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="imp-ask">
      <p className="imp-recognised" data-mark={facts !== "" || undefined}>
        {facts !== "" ? t("import.account.fileShows", { facts }) : t("import.account.fileShowsNone")}
      </p>
      <OriginalPane batchId={p.batchId} fileId={p.fileId} mark={tail} />
    </div>
  );
}
