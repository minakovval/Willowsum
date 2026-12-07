import { useState, type ReactNode } from "react";
import { useT } from "@willowsum/i18n";
import { AppShell, Toast, type MenuItem, type NavSection } from "@willowsum/ui";
import { useSignOut } from "../auth/signOut.ts";
import {
  BUDGET,
  childPath,
  rootOf,
  SECTIONS,
  SETTINGS_PATH,
  START_PATH,
  TRANSACTIONS,
  type SectionId,
} from "../routing/routes.ts";
import { lastPageOf } from "../routing/session.ts";
import { useShortcuts } from "../routing/shortcuts.ts";
import { hrefFor, useHashPath } from "../routing/useHashPath.ts";
import { useSpaceName } from "../space/api.ts";
import { NewTransactionDialog } from "../transactions/NewTransactionDialog.tsx";
import { ShortcutsDialog } from "./ShortcutsDialog.tsx";
import { useReviewCount } from "../transactions/reviewCount.ts";
import { BUILD_INFO, shortCommit } from "../buildInfo.ts";

/**
 * The PoC user shell (UX-09@PoC, CMP-69@PoC): L1 «Гроші» and «Планування» with the L2 pages of the
 * current one, «+ Додати» (Транзакція, Рахунок, Ціль), the profile menu with «Налаштування» and «Вийти» (ACC-04@PoC
 * AC3, canvas PocProfile) and the keyboard shortcuts (DS-01@PoC FR 11: «?» the list, «N» «+ Додати», «G» then a page). «+ Додати → Транзакція» (S-025, FIN-03@PoC FR 1) opens «Нова транзакція» (S-048) over the page. No «Приховати суми», search or notifications.
 */
export function AppLayout({
  sectionId,
  pageId,
  children,
}: {
  sectionId: SectionId | null;
  pageId: string | null;
  children: ReactNode;
}) {
  const t = useT();
  const path = useHashPath();
  // ACC-08@PoC FR 2: the space's name in the profile; the placeholder until it is known.
  const spaceName = useSpaceName();
  const [adding, setAdding] = useState(false);
  const [helping, setHelping] = useState(false);
  const { signOut, failed: signOutFailed, dismiss: dismissSignOut } = useSignOut();
  useShortcuts({
    onHelp: () => setHelping(true),
    // «N» presses «+ Додати» itself: its menu opens with the focus on the first item, as from the mouse.
    onAdd: () => {
      const button = document.querySelector<HTMLButtonElement>("button.ws-nav-add");
      if (button && button.getAttribute("aria-expanded") !== "true") button.click();
    },
  });

  // BUD-12@PoC FR 2, AC9: the number of «До розбору» on «Транзакції» of «Гроші»; none when the queue is empty.
  const review = useReviewCount(sectionId === "money");

  const sections: NavSection[] = SECTIONS.map((s) => {
    const root = rootOf(s).path;
    const current = s.id === sectionId;
    // UX-09 item 6: the first press opens the last L2 page of this session; the active section
    // returns to its root and scrolls up.
    const target = current ? root : (lastPageOf(s.id) ?? root);
    return {
      id: s.id,
      label: t(s.label),
      icon: s.icon,
      href: hrefFor(target),
      onClick: current && path === root ? () => window.scrollTo(0, 0) : undefined,
      pages: s.pages.map((p) => ({
        id: p.id,
        label: t(p.label),
        icon: p.icon,
        href: hrefFor(p.path),
        ...(p.id === TRANSACTIONS.id && review
          ? { badge: { count: review, label: t("review.nav", { count: review }) } }
          : {}),
      })),
    };
  });

  const addItems: MenuItem[] = [
    {
      id: "transaction",
      label: t("shell.add.transaction"),
      icon: "transactions",
      onSelect: () => setAdding(true),
      shortcut: { code: "KeyT", label: "T" },
    },
    {
      id: "account",
      label: t("shell.add.account"),
      icon: "accounts",
      href: hrefFor(childPath("newAccount")),
    },
    { id: "goal", label: t("shell.add.goal"), icon: "goals", href: hrefFor(childPath("newGoal")) },
  ];

  return (
    <AppShell
      sections={sections}
      currentSectionId={sectionId}
      currentPageId={pageId}
      brand={{
        href: hrefFor(START_PATH),
        label: t("shell.brandLink", { brand: t("brand.name"), page: t(BUDGET.label) }),
      }}
      add={{ label: t("shell.add"), items: addItems }}
      profile={{
        name: t("shell.profile.name"),
        space: spaceName ?? t("shell.profile.space"),
        menuLabel: t("shell.profile.menu"),
        items: [
          { id: "settings", label: t("shell.settings"), icon: "settings", href: hrefFor(SETTINGS_PATH) },
          // ACC-04@PoC AC3 (#1123): last, after a separator, in the ordinary tone (canvas PocProfile).
          { id: "signOut", label: t("shell.signOut"), icon: "sign-out", onSelect: signOut, separator: true },
        ],
      }}
    >
      {children}
      {/* Owner decision 2026-12-03: the build's version and commit at the foot of every app page. */}
      <footer
        className="app-build"
        title={t("shell.build", { version: BUILD_INFO.version, commit: BUILD_INFO.commit })}
      >
        {t("shell.build", { version: BUILD_INFO.version, commit: shortCommit(BUILD_INFO.commit) })}
      </footer>
      <NewTransactionDialog open={adding} onClose={() => setAdding(false)} />
      <ShortcutsDialog open={helping} onClose={() => setHelping(false)} />
      {signOutFailed > 0 ? (
        <Toast
          key={signOutFailed}
          tone="error"
          text={t("shell.signOut.error")}
          closeLabel={t("shell.close")}
          onDismiss={dismissSignOut}
        />
      ) : null}
    </AppShell>
  );
}
