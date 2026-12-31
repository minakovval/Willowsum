import { useState, type ReactNode } from "react";
import { useT } from "@willowsum/i18n";
import { AppShell } from "@willowsum/ui";
import { useSignOut } from "../auth/signOut.ts";
import { useProfileName } from "../settings/api.ts";
import type { SectionId } from "../routing/routes.ts";
import { useShortcuts } from "../routing/shortcuts.ts";
import { hrefFor, useHashPath } from "../routing/useHashPath.ts";
import { useSpaceName } from "../space/api.ts";
import { NewTransactionDialog } from "../transactions/NewTransactionDialog.tsx";
import { shellContent } from "./shellContent.ts";
import { ShortcutsDialog } from "./ShortcutsDialog.tsx";
import { useReviewWaiting } from "../transactions/reviewCount.ts";
import { AppToast } from "../toast/AppToast.tsx";

/**
 * The user shell (UX-09@ds, CMP-69@ds): the five sections of the canvas in the header with the pages of the current
 * one under it, search, «Приховати суми», notifications, «+ Додати», the space block with its menu and the keyboard
 * shortcuts (DS-01@PoC FR 11: «?» the list, «/» search, «N» «+ Додати», «G» then a page). What is not built yet opens
 * its own page «ще будується» (UX-09@ds FR 22). «+ Додати → Транзакція» (S-025, FIN-03@PoC FR 1) opens
 * «Нова транзакція» (S-048) over the page. Nothing here is invented: no notifications, member counts or other spaces.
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
  // UX-09@ds FR 17: the user's name as the profile holds it; only the role until it is known.
  const userName = useProfileName();
  const [adding, setAdding] = useState(false);
  const [helping, setHelping] = useState(false);
  const { signOut, failed: signOutFailed, dismiss: dismissSignOut } = useSignOut();
  useShortcuts({
    // «/» presses «Пошук» itself, as «N» does «+ Додати».
    onSearch: () => {
      const button = document.querySelector<HTMLButtonElement>("button.ws-header-search");
      if (button && button.getAttribute("aria-expanded") !== "true") button.click();
    },
    onHelp: () => setHelping(true),
    // «N» presses «+ Додати» itself: its menu opens with the focus on the first item, as from the mouse.
    onAdd: () => {
      const button = document.querySelector<HTMLButtonElement>("button.ws-nav-add");
      if (button && button.getAttribute("aria-expanded") !== "true") button.click();
    },
  });

  // BUD-12@PoC FR 2, AC9: the number of «До розбору» on «Транзакції» of «Гроші»; none when the queue is empty.
  const review = useReviewWaiting(sectionId === "money");

  const content = shellContent(t, {
    href: hrefFor,
    reviewCount: review,
    // The current page pressed again returns to its root and scrolls up (UX-09 item 6).
    pageClick: (p) => (p.id === pageId && path === p.path ? () => window.scrollTo(0, 0) : undefined),
    userName,
    spaceName,
    onAddTransaction: () => setAdding(true),
    onSignOut: signOut,
  });

  return (
    <AppShell {...content} currentSectionId={sectionId} currentPageId={pageId}>
      {children}
      <NewTransactionDialog open={adding} onClose={() => setAdding(false)} />
      <ShortcutsDialog open={helping} onClose={() => setHelping(false)} />
      {signOutFailed > 0 ? (
        <AppToast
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
