import { useT } from "@willowsum/i18n";
import { NoAccessState } from "@willowsum/ui";
import { START_PATH } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { useDocumentTitle } from "../useDocumentTitle.ts";
import { AppLayout } from "./AppLayout.tsx";

/**
 * UX-09@PoC item 19: a short explanation without record names and «На Бюджет», in the look of «Немає доступу».
 */
export function NotFoundPage() {
  const t = useT();
  useDocumentTitle(t("notFound.title"));
  return (
    <AppLayout sectionId={null} pageId={null}>
      <div className="no-access-page">
        <NoAccessState
          icon="search"
          title={t("notFound.title")}
          text={t("notFound.body")}
          action={{ label: t("notFound.home"), href: hrefFor(START_PATH) }}
        />
      </div>
    </AppLayout>
  );
}
