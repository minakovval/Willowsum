import { useState, type ReactNode } from "react";
import { useT } from "@willowsum/i18n";
import { AppShell, Toast, type MenuItem, type NavSection } from "@willowsum/ui";
import { useSignOut } from "../auth/signOut.ts";
import { useProfile } from "../settings/api.ts";
import {
  BUDGET,
  childPath,
  PROFILE_PATH,
  rootOf,
  SECTIONS,
  unbuiltOf,
  SPACE_SETTINGS_PATH,
  START_PATH,
  TRANSACTIONS,
  type SectionId,
  type UnbuiltId,
} from "../routing/routes.ts";
import { useShortcuts } from "../routing/shortcuts.ts";
import { hrefFor, useHashPath } from "../routing/useHashPath.ts";
import { useSpaceName } from "../space/api.ts";
import { NewTransactionDialog } from "../transactions/NewTransactionDialog.tsx";
import { ShortcutsDialog } from "./ShortcutsDialog.tsx";
import { useReviewCount } from "../transactions/reviewCount.ts";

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
  const { load: profileLoad } = useProfile();
  const userName = profileLoad.state === "ready" ? profileLoad.profile.name : null;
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
  const review = useReviewCount(sectionId === "money");

  // CMP-69@ds: a section is a link to its root page; the pages of the current one are the row under the header.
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

  // UX-09@ds FR 13, FR 22: the eight items of the canvas in its three groups; the unbuilt ones say so and open their page.
  const unbuilt = (id: UnbuiltId, icon: MenuItem["icon"]): MenuItem => ({
    id,
    label: t(unbuiltOf(id).title),
    subtitle: t("shell.add.unbuilt"),
    icon,
    href: hrefFor(unbuiltOf(id).path),
  });
  const addItems: MenuItem[] = [
    {
      id: "transaction",
      label: t("shell.add.transaction"),
      subtitle: t("shell.add.transaction.subtitle"),
      icon: "transactions",
      onSelect: () => setAdding(true),
      shortcut: { code: "KeyT", label: "T" },
    },
    unbuilt("receipt", "receipt"),
    unbuilt("asset", "assets"),
    unbuilt("liability", "debts"),
    {
      id: "account",
      separator: true,
      label: t("shell.add.account"),
      subtitle: t("shell.add.account.subtitle"),
      icon: "wallet",
      href: hrefFor(childPath("newAccount")),
    },
    {
      id: "goal",
      label: t("shell.add.goal"),
      subtitle: t("shell.add.goal.subtitle"),
      icon: "goals",
      href: hrefFor(childPath("newGoal")),
    },
    { ...unbuilt("document", "documents"), separator: true },
    unbuilt("vaultDocument", "lock"),
  ];

  // ACC-08@PoC FR 2: one space per user, and its user is the owner.
  const space = spaceName ?? t("shell.profile.space");
  const role = t("shell.profile.role");
  const link = (id: string, label: string, icon: MenuItem["icon"], to: string): MenuItem => ({
    id,
    label,
    icon,
    href: hrefFor(to),
  });
  const unbuiltLink = (id: UnbuiltId, icon: MenuItem["icon"]): MenuItem =>
    link(id, t(unbuiltOf(id).title), icon, unbuiltOf(id).path);
  const profileItems: MenuItem[] = [
    {
      ...link("profile", t("shell.profile.profile"), "person", PROFILE_PATH),
      group: t("shell.profile.personal"),
    },
    link("security", t("shell.profile.security"), "shield", PROFILE_PATH),
    unbuiltLink("language", "globe"),
    { ...unbuiltLink("members", "household"), group: t("shell.profile.spaceGroup", { space }) },
    link("currency", t("shell.profile.currency"), "money", SPACE_SETTINGS_PATH),
    unbuiltLink("access", "key"),
    {
      ...link("space", space, "home", SPACE_SETTINGS_PATH),
      avatar: space,
      current: true,
      group: t("shell.profile.spaces"),
    },
    { ...link("help", t("shell.profile.help"), "info", unbuiltOf("help").path), separator: true },
    // ACC-04@PoC AC3 (#1123): last, in the ordinary tone (canvas PocProfile).
    { id: "signOut", label: t("shell.signOut"), icon: "sign-out", onSelect: signOut, separator: true },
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
        name: userName,
        role,
        space,
        ownerLine: t("shell.profile.ownerOf", { space }),
        menuLabel: t("shell.profile.menu"),
        items: profileItems,
      }}
      searchHref={hrefFor(TRANSACTIONS.path)}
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
