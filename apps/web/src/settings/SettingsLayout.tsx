import type { ReactNode } from "react";
import { useT } from "@willowsum/i18n";
import { AppLayout } from "../pages/AppLayout.tsx";
import {
  CATEGORIES_SETTINGS_PATH,
  PROFILE_PATH,
  SETTINGS_PATH,
  SPACE_SETTINGS_PATH,
} from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import "./settings.css";

/**
 * The one layout of the four settings pages (GRID-05@accounts FR 1, ux-guide 11.9): the header, then the navigation
 * in 3 columns and the form in 9. A nested page has breadcrumbs above its h1 (UX-09@accounts); «Загальне» has none,
 * so its h1 stays at the top and the same block is reserved, hidden, under it: the navigation stands in one place on
 * all four pages.
 */
export function SettingsLayout({
  current,
  title,
  children,
}: {
  current: string;
  title: string;
  children: ReactNode;
}) {
  const t = useT();
  const nested = current !== SETTINGS_PATH;
  return (
    <AppLayout sectionId="more" pageId="settings">
      <div className="settings-head">
        {nested ? (
          <nav className="ws-breadcrumbs" aria-label={t("shell.breadcrumbs")}>
            <ol>
              <li>
                <a href={hrefFor(SETTINGS_PATH)}>{t("shell.settings")}</a>
              </li>
              <li aria-current="page">{title}</li>
            </ol>
          </nav>
        ) : null}
        <h1>{title}</h1>
        {nested ? null : (
          <div className="ws-breadcrumbs settings-head-room" aria-hidden="true">
            <ol>
              <li>{"\u00a0"}</li>
            </ol>
          </div>
        )}
      </div>
      <div className="settings-layout">
        <SettingsNav current={current} />
        <div className="settings-form">{children}</div>
      </div>
    </AppLayout>
  );
}

/** The 3-column navigation of the settings (GRID-05@PoC FR 1): the current page is marked `aria-current`. */
function SettingsNav({ current }: { current: string }) {
  const t = useT();
  const items = [
    { path: SETTINGS_PATH, label: t("settings.nav.general") },
    { path: PROFILE_PATH, label: t("settings.profile") },
    { path: SPACE_SETTINGS_PATH, label: t("settings.space") },
    { path: CATEGORIES_SETTINGS_PATH, label: t("categories.title") },
  ];
  return (
    <nav className="settings-nav" aria-label={t("settings.nav")}>
      <ul>
        {items.map((i) => (
          <li key={i.path}>
            <a href={hrefFor(i.path)} aria-current={i.path === current ? "page" : undefined}>
              {i.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
