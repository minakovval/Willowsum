import { useMemo, useState, type ReactNode } from "react";
import {
  formatDateTime,
  formatLocaleOf,
  formatNumber,
  useI18n,
  type Locale,
  type MessageKey,
  type Translate,
} from "@willowsum/i18n";
import {
  Badge,
  Button,
  EmptyState as StateEmpty,
  ErrorState,
  Disclosure,
  Table,
  TransactionWhen,
  TruncatedText,
  type TableColumn,
  type TableRow,
} from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import { IMPORT_WIZARD_PATH } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { failureText } from "../importTemplates/TemplatesPage.tsx";
import {
  errorFileUrl,
  linkErrorFile,
  linkOriginal,
  originalUrl,
  tallyOf,
  type HistoryFile,
  type HistoryRecord,
} from "./historyApi.ts";
import { RollbackDialog } from "../import/RollbackDialog.tsx";
import { rollbackBatch } from "../import/resultApi.ts";
import { failureOf, type Failure } from "../import/useReviewStep.ts";
import { useImportHistory } from "./useImportHistory.ts";
import "./importHistory.css";

/**
 * «Історія» (S-163; IMP-01@PoC FR 9, wave 2 row 140): one row per applied batch. The table holds the date, the file, the
 * account, the counts of imported, skipped rows, duplicates and errors, and the balance reconciliation (owner decision
 * 2026-11-30); the author, the batch state, the template or
 * the built-in profile with its version, the engine's version and the link to the original are in the row's expandable
 * detail (a button with `aria-expanded`). «Відкотити» (IMP-16) and the error file (IMP-14) are later parts of the
 * screen: the API returns no error file yet, so no link is drawn.
 */
const RECONCILIATION: Readonly<
  Record<HistoryFile["reconciliation"], { key: MessageKey; tone: "positive" | "attention" | "neutral" }>
> = {
  agrees: { key: "importHistory.reconciliation.agrees", tone: "positive" },
  "not-checked": { key: "importHistory.reconciliation.notChecked", tone: "neutral" },
  "mismatch-updated": { key: "importHistory.reconciliation.mismatchUpdated", tone: "attention" },
  "mismatch-kept": { key: "importHistory.reconciliation.mismatchKept", tone: "attention" },
  mismatch: { key: "importHistory.reconciliation.mismatch", tone: "attention" },
};

const whenText = (locale: Locale, instant: string): string => {
  try {
    return formatDateTime(locale, instant, Intl.DateTimeFormat().resolvedOptions().timeZone);
  } catch {
    return instant;
  }
};

/** The local calendar date and time of a readable instant, in the time zone of `whenText`. */
const whenParts = (locale: Locale, instant: string): { date: string; time: string } => {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const at = new Date(instant);
  const parts = new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone,
  })
    .formatToParts(at)
    .reduce<Record<string, string>>((all, part) => ({ ...all, [part.type]: part.value }), {});
  return {
    date: `${parts.year!.padStart(4, "0")}-${parts.month}-${parts.day}`,
    time: new Intl.DateTimeFormat(formatLocaleOf(locale), {
      hour: "2-digit",
      minute: "2-digit",
      timeZone,
    }).format(at),
  };
};

export function HistoryTab() {
  const { t, locale } = useI18n();
  const { state, retry, more, markRolledBack } = useImportHistory();
  const api = useAuthApi();
  const [opening, setOpening] = useState<string | null>(null);
  const [openFailed, setOpenFailed] = useState(false);
  const [errorOpening, setErrorOpening] = useState<string | null>(null);
  const [errorNote, setErrorNote] = useState<{ kind: "none" | "failed"; name: string } | null>(null);
  const [rollTarget, setRollTarget] = useState<string | null>(null);
  const [rolling, setRolling] = useState(false);
  const [rollFailure, setRollFailure] = useState<Failure | null>(null);
  const [rolledBack, setRolledBack] = useState(false);
  const [now] = useState(() => Date.now());
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) =>
    setExpanded((was) => {
      const next = new Set(was);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  const open = async (batchId: string, file: HistoryFile) => {
    setOpening(file.fileId);
    setOpenFailed(false);
    const link = await linkOriginal(api, batchId, file.fileId).catch(() => null);
    setOpening(null);
    if (link?.ok) window.open(originalUrl(link.data.token), "_blank", "noopener");
    else setOpenFailed(true);
  };

  const openErrorFile = async (batchId: string, file: HistoryFile) => {
    setErrorOpening(file.fileId);
    setErrorNote(null);
    const link = await linkErrorFile(api, batchId, file.fileId).catch(() => null);
    setErrorOpening(null);
    if (link?.ok) window.open(errorFileUrl(link.data.token, locale), "_blank", "noopener");
    else
      setErrorNote({
        kind: link && !link.ok && link.kind === "problem" && link.problem.status === 404 ? "none" : "failed",
        name: file.fileName,
      });
  };

  const rollback = async (mode: "keep-changed" | "all"): Promise<boolean> => {
    if (!rollTarget) return false;
    setRolling(true);
    setRollFailure(null);
    const o = await rollbackBatch(api, rollTarget, mode).catch(() => null);
    setRolling(false);
    if (!o || !o.ok) {
      setRollFailure(o ? failureOf(o) : { code: null, supportId: undefined, network: true });
      return false;
    }
    markRolledBack(rollTarget);
    setRolledBack(true);
    return true;
  };

  const columns: TableColumn[] = [
    { key: "date", label: t("importHistory.col.date"), width: "14%" },
    { key: "file", label: t("importHistory.col.file"), width: "14%" },
    { key: "account", label: t("importHistory.col.account"), width: "14%" },
    { key: "imported", label: t("importHistory.col.imported"), align: "end", width: "11%" },
    { key: "skipped", label: t("importHistory.col.skipped"), align: "end", width: "11%" },
    { key: "duplicates", label: t("importHistory.col.duplicates"), align: "end", width: "7%" },
    { key: "errors", label: t("importHistory.col.errors"), align: "end", width: "8%" },
    { key: "reconciliation", label: t("importHistory.col.reconciliation"), type: "badge", width: "21%" },
  ];

  const rows = useMemo<TableRow[]>(
    () =>
      state.kind === "ready"
        ? state.items.map((r) =>
            rowOf(
              t,
              locale,
              r,
              state.accounts,
              state.recipes,
              {
                opening,
                open,
                errorOpening,
                openErrorFile,
                canRoll:
                  r.batch.state === "applied" &&
                  r.batch.cancelAllowed !== false &&
                  r.batch.rollbackUntil !== null &&
                  Date.parse(r.batch.rollbackUntil) > now,
                startRollback: (id: string) => {
                  setRollFailure(null);
                  setRolledBack(false);
                  setRollTarget(id);
                },
              },
              expanded.has(r.batch.id),
              toggle,
            ),
          )
        : [],
    // `open` only reads `api` and sets state: a new function each render does not change what a row shows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state, t, locale, opening, errorOpening, expanded, now],
  );

  if (state.kind === "error")
    return (
      <div className="imh">
        <ErrorState
          text={failureText(t, state.failed, {
            error: "importHistory.error",
            tooMany: "importTemplates.tooMany",
            tooManyNoWait: "importTemplates.tooManyNoWait",
          })}
          code={state.failed.kind === "problem" ? state.failed.supportId : undefined}
          onRetry={retry}
        />
      </div>
    );
  const loading = state.kind === "loading";
  let note: ReactNode = null;
  if (openFailed)
    note = (
      <p role="alert" className="imh-note">
        {t("importHistory.original.failed")}
      </p>
    );
  const errorMessage = errorNote
    ? errorNote.kind === "none"
      ? t("importHistory.errorFile.none", { name: errorNote.name })
      : t("importHistory.errorFile.failed")
    : null;
  return (
    <div className="imh">
      <div aria-busy={loading} aria-label={loading ? t("importHistory.loading") : undefined}>
        <Table
          className="imh-table"
          caption={t("importHistory.caption")}
          columns={columns}
          rows={rows}
          state={loading ? "loading" : rows.length === 0 ? "empty" : "ready"}
          empty={
            <StateEmpty
              placement="block"
              title={t("importHistory.empty.title")}
              text={t("importHistory.empty.text")}
              primary={{ label: t("action.importStatement"), href: hrefFor(IMPORT_WIZARD_PATH) }}
              primaryVariant="secondary"
            />
          }
        />
      </div>
      {note}
      {errorMessage ? (
        <p role="alert" className="imh-note">
          {errorMessage}
        </p>
      ) : null}
      {rolledBack ? (
        <p role="status" className="imh-note">
          {t("importHistory.rollback.done")}
        </p>
      ) : null}
      {rollTarget ? (
        <RollbackDialog
          batchId={rollTarget}
          open
          rolling={rolling}
          failure={rollFailure}
          onClose={() => setRollTarget(null)}
          onRollback={rollback}
          cancel={cancelOf(state.kind === "ready" ? state.items : [], rollTarget)}
        />
      ) : null}
      {state.kind === "ready" && state.moreFailed ? (
        <p role="alert" className="imh-note">
          {t("importHistory.more.failed")}
        </p>
      ) : null}
      {state.kind === "ready" && state.next ? (
        <div className="imh-more">
          <Button variant="secondary" label={t("importHistory.more")} onClick={more} />
        </div>
      ) : null}
    </div>
  );
}

function rowOf(
  t: Translate,
  locale: Locale,
  r: HistoryRecord,
  accounts: ReadonlyMap<string, string>,
  recipes: ReadonlyMap<string, string>,
  actions: {
    opening: string | null;
    open: (batchId: string, file: HistoryFile) => void;
    errorOpening: string | null;
    openErrorFile: (batchId: string, file: HistoryFile) => void;
    canRoll: boolean;
    startRollback: (batchId: string) => void;
  },
  isOpen: boolean,
  toggle: (id: string) => void,
): TableRow {
  const tally = tallyOf(r.counts);
  const when = whenText(locale, r.appliedAt);
  const detailId = `imh-detail-${r.batch.id}`;
  const stateBadge =
    r.batch.state === "rolled-back" ? (
      <Badge label={t("importHistory.state.rolledBack")} tone="neutral" />
    ) : tally.errors > 0 || r.files.some((f) => f.errorRows > 0) ? (
      <Badge label={t("importHistory.state.withErrors")} tone="attention" />
    ) : (
      <Badge label={t("importHistory.state.done")} tone="positive" />
    );
  const list = (cell: (f: HistoryFile) => ReactNode) => (
    <ul className="imh-files">
      {r.files.map((f) => (
        <li key={f.fileId} className="imh-line">
          {cell(f)}
        </li>
      ))}
    </ul>
  );
  return {
    id: r.batch.id,
    label: r.batch.name ?? r.files[0]?.fileName ?? r.batch.id,
    cells: {
      date: (
        <span className="imh-date">
          <Disclosure
            className="imh-toggle"
            open={isOpen}
            controls={detailId}
            aria-label={t("importHistory.details.toggle", { date: when })}
            onToggle={() => toggle(r.batch.id)}
          >
            {/* `whenText` returns the instant itself when it cannot read it. */}
            {when === r.appliedAt ? (
              <span className="imh-wrap">{when}</span>
            ) : (
              <TransactionWhen {...whenParts(locale, r.appliedAt)} />
            )}
          </Disclosure>
          {r.batch.state === "rolled-back" ? (
            <Badge label={t("importHistory.state.rolledBack")} tone="neutral" />
          ) : null}
        </span>
      ),
      file: list((f) => <TruncatedText text={f.fileName} className="imh-strong" />),
      account: list((f) => (
        <TruncatedText
          text={
            f.accountId
              ? (accounts.get(f.accountId) ?? t("importHistory.account.unknown"))
              : t("importHistory.account.none")
          }
          className="ws-muted"
        />
      )),
      imported: String(tally.imported),
      skipped: String(tally.skipped),
      duplicates: String(tally.duplicates),
      errors: String(tally.errors),
      reconciliation: list((f) => {
        const reconciliation = RECONCILIATION[f.reconciliation];
        return <Badge label={t(reconciliation.key)} tone={reconciliation.tone} />;
      }),
    },
    detail: isOpen ? (
      <dl id={detailId} className="imh-detail">
        <div>
          <dt>{t("importHistory.details.author")}</dt>
          <dd>{t(r.author === "you" ? "importHistory.author.you" : "importHistory.author.member")}</dd>
        </div>
        <div>
          <dt>{t("importHistory.details.state")}</dt>
          <dd>{stateBadge}</dd>
        </div>
        <div className="imh-detail-files">
          <dt>{t("importHistory.details.files")}</dt>
          <dd>
            <ul className="imh-files">
              {r.files.map((f) => (
                <li key={f.fileId} className="imh-file">
                  <b className="imh-wrap">{f.fileName}</b>
                  <span className="imh-wrap ws-muted">{profileText(t, f, recipes)}</span>
                  {f.engineVersion ? (
                    <span className="imh-wrap ws-muted">
                      {t("importHistory.engine", { version: f.engineVersion })}
                    </span>
                  ) : null}
                  {f.errorRows > 0 ? (
                    <span className="imh-wrap ws-muted">
                      {t("importHistory.errorFile.rows", { count: String(f.errorRows) })}
                    </span>
                  ) : null}
                  <span className="imh-recon">
                    <Button
                      variant="quiet"
                      size="sm"
                      icon="download"
                      label={t("importHistory.original", { name: f.fileName })}
                      loading={actions.opening === f.fileId}
                      onClick={() => actions.open(r.batch.id, f)}
                    />
                    {f.errorRows > 0 ? (
                      <Button
                        variant="quiet"
                        size="sm"
                        icon="download"
                        label={t("importHistory.errorFile", { name: f.fileName })}
                        loading={actions.errorOpening === f.fileId}
                        onClick={() => actions.openErrorFile(r.batch.id, f)}
                      />
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
            {r.files.some((f) => f.errorRows > 0) ? (
              <p className="imh-hint ws-muted">{t("importHistory.errorFile.hint")}</p>
            ) : null}
          </dd>
        </div>
        {actions.canRoll ? (
          <div className="imh-detail-files imh-rollback">
            <dt className="ws-visually-hidden">{t("importHistory.details.rollback")}</dt>
            <dd>
              <Button
                variant="secondary"
                className="ws-v1-danger"
                label={t("importDone.cancel.action")}
                onClick={() => actions.startRollback(r.batch.id)}
              />
              <span className="ws-muted">
                {t("importDone.cancel.until", { date: whenText(locale, r.batch.rollbackUntil!) })}
              </span>
            </dd>
          </div>
        ) : r.batch.state === "applied" && r.batch.cancelAllowed !== false ? (
          <div className="imh-detail-files imh-rollback">
            <dt className="ws-visually-hidden">{t("importHistory.details.rollback")}</dt>
            <dd>
              <span className="ws-muted">{t("importResult.rollback.expired")}</span>
            </dd>
          </div>
        ) : null}
        <div className="imh-detail-files">
          <dt>{t("importHistory.details.transactions")}</dt>
          <dd>{formatNumber(locale, String(r.transactions))}</dd>
        </div>
      </dl>
    ) : null,
  };
}

/** FLW-10@main-flows AC4: the dialog of «Скасувати імпорт» names the import's date and the last day, as on «Готово». */
function cancelOf(items: readonly HistoryRecord[], id: string) {
  const r = items.find((i) => i.batch.id === id);
  return r?.batch.rollbackUntil ? { appliedAt: r.appliedAt, until: r.batch.rollbackUntil } : undefined;
}

/** The template (its name and version) or the engine's built-in bank profiles (the set's version). */
function profileText(t: Translate, f: HistoryFile, recipes: ReadonlyMap<string, string>): string {
  if (f.recipe) {
    const name = recipes.get(f.recipe.id) ?? t("importHistory.recipe.unknown");
    return f.recipe.version === null
      ? t("importHistory.recipe", { name })
      : t("importHistory.recipeVersion", { name, version: f.recipe.version });
  }
  return f.profileSetVersion
    ? t("importHistory.profile", { version: f.profileSetVersion })
    : t("importHistory.profile.noVersion");
}
