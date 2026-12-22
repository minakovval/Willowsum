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
import { useShortcuts } from "../routing/shortcuts.ts";
import { hrefFor, useHashPath } from "../routing/useHashPath.ts";
import { useSpaceName } from "../space/api.ts";
import { NewTransactionDialog } from "../transactions/NewTransactionDialog.tsx";
import { ShortcutsDialog } from "./ShortcutsDialog.tsx";
import { useReviewCount } from "../transactions/reviewCount.ts";

/**
 * The user shell (UX-09@ds, CMP-69@ds): L1 «Гроші» and «Планування» in the header with the L2 pages of the
 * current one under it, «+ Додати» (Транзакція, Рахунок, Ціль), the profile menu with «Налаштування» and «Вийти» (ACC-04@PoC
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

  // CMP-69@ds: a section is a link to its first page; the pages of the current one are the row under the header.
  // The current page pressed again returns to its root and scrolls up (UX-09 item 6).
  const sections: NavSection[] = SECTIONS.map((s) => ({
    id: s.id,
    label: t(s.label),
    href: hrefFor(rootOf(s).path),
    pages: s.pages.map((p) => ({
      id: p.id,
      label: t(p.label),
      href: hrefFor(p.path),
      onClick: p.id === pageId && path === p.path ? () => window.scrollTo(0, 0) : undefined,
      ...(p.id === TRANSACTIONS.id && review
        ? { badge: { count: review, label: t("review.nav", { count: review }) } }
        : {}),
    })),
  }));

  const addItems: MenuItem[] = [
    {
      id: "transaction",
      label: t("shell.add.transaction"),
      subtitle: t("shell.add.transaction.subtitle"),
      icon: "transactions",
      onSelect: () => setAdding(true),
      shortcut: { code: "KeyT", label: "T" },
    },
    {
      id: "account",
      label: t("shell.add.account"),
      subtitle: t("shell.add.account.subtitle"),
      icon: "accounts",
      href: hrefFor(childPath("newAccount")),
    },
    {
      id: "goal",
      label: t("shell.add.goal"),
      subtitle: t("shell.add.goal.subtitle"),
      icon: "goals",
      href: hrefFor(childPath("newGoal")),
    },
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
      add={{ label: t("shell.add"), kicker: t("shell.add.kicker"), items: addItems }}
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
