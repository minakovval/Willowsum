import { useT } from "@willowsum/i18n";
import { EmptyState } from "@willowsum/ui";
import { START_PATH, type UnbuiltDef } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { useDocumentTitle } from "../useDocumentTitle.ts";
import { AppLayout } from "./AppLayout.tsx";

/** UX-09@ds FR 22: the page of a menu item that is not built yet — its name, what will be here and «Відкрити бюджет». */
export function UnbuiltPage({ page }: { page: UnbuiltDef }) {
  const t = useT();
  const title = t(page.title);
  useDocumentTitle(title);
  return (
    <AppLayout sectionId={page.sectionId} pageId={page.sectionId ? page.id : null}>
      <div className="app-page-head">
        <h1>{title}</h1>
      </div>
      <EmptyState
        title={t("unbuilt.title")}
        text={t(page.body)}
        primaryVariant="secondary"
        primary={{ label: t("unbuilt.back"), href: hrefFor(START_PATH) }}
      />
    </AppLayout>
  );
}
