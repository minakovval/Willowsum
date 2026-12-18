import type { ReactNode } from "react";
import { PageHeader, type PageHeaderControl } from "../header/PageHeader.tsx";
import type { MenuItem } from "../shell/MenuButton.tsx";
import { Skeleton } from "../skeleton/Skeleton.tsx";
import { PageTabs, type PageTab } from "../tabs/PageTabs.tsx";

export interface PageHeaderTemplateProps {
  title: string;
  subtitle?: string | undefined;
  /** The actions of the row, left to right (buttons); at most one `primary`. */
  actions?: ReactNode;
  /** Quiet icon controls before the actions. */
  controls?: readonly PageHeaderControl[] | undefined;
  /** Rare actions: «…» is always the last control of the row. */
  more?: readonly MenuItem[] | undefined;
  /** Sub-pages of the page: the tab row stays right under the header, the same on every tab. */
  tabs?: { label: string; items: readonly PageTab[]; selected: string; panelId: string } | undefined;
  /** The title is not known yet: a skeleton in the shape of the row. */
  loading?: boolean | undefined;
  as?: "h1" | "h2" | undefined;
  /** The content of the page (the tab panel when there are tabs). */
  children?: ReactNode;
}

/**
 * DS-24@ui-base FR 1 (R1) page header template: the title, the actions in the same row (at least `space-5` from the
 * title), «…» last, and under them the tab row. A page builds its head only from this template.
 */
export function PageHeaderTemplate({
  title,
  subtitle,
  actions,
  controls,
  more,
  tabs,
  loading = false,
  as,
  children,
}: PageHeaderTemplateProps) {
  return (
    <div className="ws-page-template">
      {loading ? (
        <div className="ws-page-header" data-loading="true">
          <Skeleton variant="text" lines={1} />
        </div>
      ) : (
        <PageHeader
          title={title}
          subtitle={subtitle}
          primary={actions}
          controls={controls}
          more={more}
          as={as}
        />
      )}
      {tabs ? (
        <PageTabs label={tabs.label} tabs={tabs.items} selected={tabs.selected} panelId={tabs.panelId}>
          {children}
        </PageTabs>
      ) : (
        children
      )}
    </div>
  );
}
