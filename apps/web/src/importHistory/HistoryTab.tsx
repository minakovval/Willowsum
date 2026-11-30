import { useMemo, useState, type ReactNode } from "react";
import { formatDateTime, useI18n, type Locale, type MessageKey, type Translate } from "@willowsum/i18n";
import {
  Badge,
  Button,
  EmptyState as StateEmpty,
  ErrorState,
  Table,
  type TableColumn,
  type TableRow,
} from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import { IMPORT_WIZARD_PATH } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { failureText } from "../importTemplates/TemplatesPage.tsx";
import { linkOriginal, originalUrl, tallyOf, type HistoryFile, type HistoryRecord } from "./historyApi.ts";
import { useImportHistory } from "./useImportHistory.ts";
import "./importHistory.css";

/**
 * «Історія» (S-163; IMP-01@PoC FR 9, wave 2 row 140): one row per applied batch — the date, the author, each file with its
 * account, the template or the built-in profile with its version, the balance reconciliation and a link to the original;
 * the engine's version, the counts of imported, skipped rows, duplicates and errors. «Відкотити» (IMP-16) and the error
 * file (IMP-14) are later parts of the screen.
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

export function HistoryTab() {
  const { t, locale } = useI18n();
  const { state, retry, more } = useImportHistory();
  const api = useAuthApi();
  const [opening, setOpening] = useState<string | null>(null);
  const [openFailed, setOpenFailed] = useState(false);

  const open = async (batchId: string, file: HistoryFile) => {
    setOpening(file.fileId);
    setOpenFailed(false);
    const link = await linkOriginal(api, batchId, file.fileId).catch(() => null);
    setOpening(null);
    if (link?.ok) window.open(originalUrl(link.data.token), "_blank", "noopener");
    else setOpenFailed(true);
  };

  const columns: TableColumn[] = [
    { key: "date", label: t("importHistory.col.date"), width: "13%" },
    { key: "author", label: t("importHistory.col.author"), width: "11%" },
    { key: "files", label: t("importHistory.col.files"), width: "40%" },
    { key: "rows", label: t("importHistory.col.rows"), width: "20%" },
    { key: "state", label: t("importHistory.col.state"), type: "badge", width: "16%" },
  ];

  const rows = useMemo<TableRow[]>(
    () =>
      state.kind === "ready"
        ? state.items.map((r) => rowOf(t, locale, r, state.accounts, state.recipes, opening, open))
        : [],
    // `open` only reads `api` and sets state: a new function each render does not change what a row shows.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [state, t, locale, opening],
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
  opening: string | null,
  open: (batchId: string, file: HistoryFile) => void,
): TableRow {
  const tally = tallyOf(r.counts);
  const engines = [...new Set(r.files.map((f) => f.engineVersion).filter(Boolean))].join(", ");
  return {
    id: r.batch.id,
    label: r.batch.name ?? r.files[0]?.fileName ?? r.batch.id,
    cells: {
      date: <span className="imh-wrap">{whenText(locale, r.appliedAt)}</span>,
      author: (
        <span className="imh-wrap">
          {t(r.author === "you" ? "importHistory.author.you" : "importHistory.author.member")}
        </span>
      ),
      files: (
        <ul className="imh-files">
          {r.files.map((f) => {
            const reconciliation = RECONCILIATION[f.reconciliation];
            return (
              <li key={f.fileId} className="imh-file">
                <b className="imh-wrap">{f.fileName}</b>
                <span className="imh-wrap ws-muted">
                  {f.accountId
                    ? (accounts.get(f.accountId) ?? t("importHistory.account.unknown"))
                    : t("importHistory.account.none")}
                </span>
                <span className="imh-wrap ws-muted">{profileText(t, f, recipes)}</span>
                <span className="imh-recon">
                  <Badge label={t(reconciliation.key)} tone={reconciliation.tone} />
                  <Button
                    variant="quiet"
                    size="sm"
                    icon="download"
                    label={t("importHistory.original", { name: f.fileName })}
                    loading={opening === f.fileId}
                    onClick={() => open(r.batch.id, f)}
                  />
                </span>
              </li>
            );
          })}
          {engines ? (
            <li className="imh-wrap ws-muted">{t("importHistory.engine", { version: engines })}</li>
          ) : null}
        </ul>
      ),
      rows: (
        <ul className="imh-counts">
          <li>{t("importHistory.count.imported", { count: tally.imported })}</li>
          <li>{t("importHistory.count.skipped", { count: tally.skipped })}</li>
          <li>{t("importHistory.count.duplicates", { count: tally.duplicates })}</li>
          <li>{t("importHistory.count.errors", { count: tally.errors })}</li>
        </ul>
      ),
      state:
        r.batch.state === "rolled-back" ? (
          <Badge label={t("importHistory.state.rolledBack")} tone="neutral" />
        ) : tally.errors > 0 ? (
          <Badge label={t("importHistory.state.withErrors")} tone="attention" />
        ) : (
          <Badge label={t("importHistory.state.done")} tone="positive" />
        ),
    },
  };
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
