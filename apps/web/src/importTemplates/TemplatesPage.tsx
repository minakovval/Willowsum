import { useMemo, useState, type ReactNode } from "react";
import { formatDate, useI18n, type MessageKey, type Translate } from "@willowsum/i18n";
import {
  Badge,
  Button,
  EmptyState as StateEmpty,
  ErrorState,
  PageTabs,
  Table,
  type TableColumn,
  type TableRow,
} from "@willowsum/ui";
import { AppLayout } from "../pages/AppLayout.tsx";
import { ChildHeader } from "../pages/SectionPage.tsx";
import { childPath, IMPORT_WIZARD_PATH, type ChildDef } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { useDocumentTitle } from "../useDocumentTitle.ts";
import type { Failed, Template } from "./templatesApi.ts";
import { HistoryTab } from "../importHistory/HistoryTab.tsx";
import { useTemplates } from "./useTemplates.ts";
import "./importTemplates.css";

export type ImportTab = "history" | "templates";

/**
 * «Імпорт» (S-163 history, S-294 «Шаблони»; IMP-07@PoC FR 13): the page opened by «Історія імпорту» on «Транзакції», with the
 * tabs «Історія» (row 140, `HistoryTab`) and «Шаблони» (row 143).
 */
export function ImportPage({ child, tab }: { child: ChildDef; tab: ImportTab }) {
  const { t } = useI18n();
  const title = t(child.title);
  useDocumentTitle(title);
  return (
    <AppLayout sectionId="money" pageId={child.parent.id}>
      <div className="imt-head">
        <ChildHeader child={child} title={title} />
        <div className="imt-actions">
          <Button
            variant="primary"
            icon="upload"
            label={t("action.importStatement")}
            href={hrefFor(IMPORT_WIZARD_PATH)}
          />
        </div>
      </div>
      <PageTabs
        label={t("importTemplates.tabs")}
        tabs={[
          {
            id: "history",
            label: t("importTemplates.tab.history"),
            href: hrefFor(childPath("importHistory")),
          },
          {
            id: "templates",
            label: t("importTemplates.tab.templates"),
            href: hrefFor(childPath("importTemplates")),
          },
        ]}
        selected={tab}
        panelId="imt-panel"
      >
        {tab === "templates" ? <TemplatesTab /> : <HistoryTab />}
      </PageTabs>
    </AppLayout>
  );
}

type SortKey = "name" | "useCount" | "lastUsedAt";

/** The message of a failed read: «Забагато запитів» (429) names the wait when the server did. */
export function failureText(
  t: Translate,
  failed: Failed,
  texts: { error: MessageKey; tooMany: MessageKey; tooManyNoWait: MessageKey },
) {
  if (failed.kind === "problem" && (failed.problem.status === 429 || failed.problem.code === "RATE_LIMITED"))
    return failed.retryAfterS !== undefined
      ? t(texts.tooMany, { seconds: String(failed.retryAfterS) })
      : t(texts.tooManyNoWait);
  return t(texts.error);
}

function TemplatesTab() {
  const { t, locale } = useI18n();
  const { state, retry } = useTemplates();
  const [sort, setSort] = useState<{ key: SortKey; direction: "asc" | "desc" } | undefined>();

  const columns: TableColumn[] = [
    { key: "name", label: t("importTemplates.col.name"), sortable: true },
    { key: "scope", label: t("importTemplates.col.scope") },
    { key: "uses", label: t("importTemplates.col.uses"), type: "amount", sortable: true },
    { key: "lastUsed", label: t("importTemplates.col.lastUsed"), sortable: true },
    { key: "state", label: t("importTemplates.col.state"), type: "badge" },
  ];
  const sortKey = { name: "name", uses: "useCount", lastUsed: "lastUsedAt" } as const;

  const rows = useMemo<TableRow[]>(() => {
    if (state.kind !== "ready") return [];
    const items = [...state.items];
    if (sort) {
      const dir = sort.direction === "asc" ? 1 : -1;
      items.sort((a, b) => {
        if (sort.key === "name") return dir * a.name.localeCompare(b.name, locale);
        if (sort.key === "useCount") return dir * (a.useCount - b.useCount);
        return dir * (a.lastUsedAt ?? "").localeCompare(b.lastUsedAt ?? "");
      });
    }
    return items.map((tpl) => rowOf(t, locale, tpl, state.accounts));
  }, [state, sort, t, locale]);

  const toggle = (key: string) => {
    const k = sortKey[key as keyof typeof sortKey];
    if (!k) return;
    setSort((s) =>
      s?.key === k && s.direction === "asc" ? { key: k, direction: "desc" } : { key: k, direction: "asc" },
    );
  };
  const active = sort
    ? {
        key: (Object.keys(sortKey) as (keyof typeof sortKey)[]).find((c) => sortKey[c] === sort.key)!,
        direction: sort.direction,
      }
    : undefined;

  let body: ReactNode;
  if (state.kind === "error")
    body = (
      <ErrorState
        text={failureText(t, state.failed, {
          error: "importTemplates.error",
          tooMany: "importTemplates.tooMany",
          tooManyNoWait: "importTemplates.tooManyNoWait",
        })}
        code={state.failed.kind === "problem" ? state.failed.supportId : undefined}
        onRetry={retry}
      />
    );
  else
    body = (
      <>
        <div
          aria-busy={state.kind === "loading"}
          aria-label={state.kind === "loading" ? t("importTemplates.loading") : undefined}
        >
          <Table
            className="imt-table"
            caption={t("importTemplates.caption")}
            columns={columns}
            rows={rows}
            state={state.kind === "loading" ? "loading" : rows.length === 0 ? "empty" : "ready"}
            sort={active}
            onSort={toggle}
            empty={
              <StateEmpty
                placement="block"
                title={t("importTemplates.empty.title")}
                text={t("importTemplates.empty.text")}
                primary={{ label: t("action.importStatement"), href: hrefFor(IMPORT_WIZARD_PATH) }}
                primaryVariant="secondary"
              />
            }
          />
        </div>
        {state.kind === "ready" && rows.length > 0 ? (
          <p className="imt-hint ws-muted">{t("importTemplates.hint")}</p>
        ) : null}
      </>
    );
  return <div className="imt">{body}</div>;
}

function rowOf(
  t: Translate,
  locale: Parameters<typeof formatDate>[0],
  tpl: Template,
  accounts: ReadonlyMap<string, string>,
): TableRow {
  const account = tpl.accountId ? accounts.get(tpl.accountId) : undefined;
  const scope =
    tpl.scope === "space"
      ? t("importTemplates.scope.space")
      : account
        ? t("importTemplates.scope.account", { account })
        : t("importTemplates.scope.accountUnknown");
  return {
    id: tpl.id,
    label: tpl.name,
    cells: {
      name: (
        <span className="imt-name">
          <b>{tpl.name}</b>
          {tpl.stale ? <span className="ws-muted imt-sub">{t("importTemplates.staleNote")}</span> : null}
        </span>
      ),
      scope: <span className="imt-wrap">{scope}</span>,
      uses: String(tpl.useCount),
      lastUsed: (
        <span className="imt-wrap">
          {tpl.lastUsedAt ? formatDate(locale, tpl.lastUsedAt.slice(0, 10)) : t("importTemplates.neverUsed")}
        </span>
      ),
      // IMP-07 FR 5: a template of an old recipe schema is «застарілий»; the mark and the word are together (NFR-08 FR 4).
      state: tpl.stale ? (
        <Badge label={t("importTemplates.state.stale")} tone="attention" />
      ) : (
        <Badge label={t("importTemplates.state.active")} tone="positive" />
      ),
    },
  };
}
