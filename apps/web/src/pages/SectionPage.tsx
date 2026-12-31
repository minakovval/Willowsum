import type { ReactNode } from "react";
import { useT } from "@willowsum/i18n";
import { EmptyState, type IconName } from "@willowsum/ui";
import {
  rootOf,
  sectionOf,
  START_PATH,
  type ChildDef,
  type PageDef,
  type SectionDef,
} from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { useDocumentTitle } from "../useDocumentTitle.ts";
import { AppLayout } from "./AppLayout.tsx";

/** The empty state of a page whose screen is not built yet (DS-01 item 7). */
export function UnbuiltState({ icon }: { icon: IconName }) {
  const t = useT();
  return (
    <div className="ws-card">
      <EmptyState
        icon={icon}
        title={t("shell.empty.title")}
        text={t("shell.empty.body")}
        primary={{ label: t("notFound.home"), href: hrefFor(START_PATH) }}
      />
    </div>
  );
}

/** An L2 page whose screen is not built yet: its heading and the empty state. */
export function SectionPage({ section, page }: { section: SectionDef; page: PageDef }) {
  const t = useT();
  const title = t(page.label);
  useDocumentTitle(title);
  return (
    <AppLayout sectionId={section.id} pageId={page.id}>
      <PageHeader title={title} />
      <UnbuiltState icon={page.icon} />
    </AppLayout>
  );
}

function PageHeader({ title, actions }: { title: string; actions?: ReactNode }) {
  return (
    <div className="app-page-head">
      <h1>{title}</h1>
      {actions}
    </div>
  );
}

/** The breadcrumbs and the heading of a page below an L2 page (UX-09@PoC item 8). */
export function ChildHeader({ child, title }: { child: ChildDef; title: string }) {
  const t = useT();
  const section = sectionOf(child.parent);
  return (
    <>
      <nav className="ws-breadcrumbs" aria-label={t("shell.breadcrumbs")}>
        <ol>
          <li>
            <a href={hrefFor(rootOf(section).path)}>{t(section.label)}</a>
          </li>
          <li>
            <a href={hrefFor(child.parent.path)}>{t(child.parent.label)}</a>
          </li>
          <li aria-current="page">{title}</li>
        </ol>
      </nav>
      <PageHeader title={title} />
    </>
  );
}

/** A page below an L2 page; breadcrumbs follow the hierarchy (UX-09@PoC item 8). */
export function ChildPage({ section, child }: { section: SectionDef; child: ChildDef }) {
  const t = useT();
  const title = t(child.title);
  useDocumentTitle(title);
  return (
    <AppLayout sectionId={section.id} pageId={child.parent.id}>
      <ChildHeader child={child} title={title} />
      <UnbuiltState icon={child.parent.icon} />
    </AppLayout>
  );
}
