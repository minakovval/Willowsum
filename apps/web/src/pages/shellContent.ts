import type { MessageKey } from "@willowsum/i18n";
import type { MenuItem, NavSection, ShellHeaderProps } from "@willowsum/ui";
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
  type PageDef,
  type UnbuiltId,
} from "../routing/routes.ts";

/**
 * What the header of the user shell shows (UX-09@ds, CMP-69@ds): one list for the app (`AppLayout`) and for the card of
 * the gallery, so the card cannot drift from the app. The caller gives the data, the links and the actions.
 */
export function shellContent(
  t: (key: MessageKey, params?: Record<string, string | number>) => string,
  {
    href,
    reviewCount,
    pageClick,
    userName,
    spaceName,
    onAddTransaction,
    onSignOut,
  }: {
    href: (path: string) => string;
    /** BUD-12@PoC FR 2: the «До розбору» queue; nothing when empty or unknown. */
    reviewCount?: number | null | undefined;
    pageClick?: (page: PageDef) => (() => void) | undefined;
    /** `null` until known: the profile shows the role only, the space its placeholder. */
    userName: string | null;
    spaceName: string | null;
    onAddTransaction: () => void;
    onSignOut: () => void;
  },
): Omit<ShellHeaderProps, "currentSectionId" | "currentPageId"> {
  // CMP-69@ds: a section is a link to its root page; the pages of the current one are the row under the header.
  const sections: NavSection[] = SECTIONS.map((s) => ({
    id: s.id,
    label: t(s.label),
    href: href(rootOf(s).path),
    pages: s.pages.map((p) => ({
      id: p.id,
      label: t(p.label),
      href: href(p.path),
      onClick: pageClick?.(p),
      ...(p.id === TRANSACTIONS.id && reviewCount
        ? { badge: { count: reviewCount, label: t("review.nav", { count: reviewCount }) } }
        : {}),
    })),
  }));

  // UX-09@ds FR 13, FR 22: the eight items of the canvas in its three groups; the unbuilt ones say so and open their page.
  const unbuilt = (id: UnbuiltId, icon: MenuItem["icon"]): MenuItem => ({
    id,
    label: t(unbuiltOf(id).title),
    subtitle: t("shell.add.unbuilt"),
    icon,
    href: href(unbuiltOf(id).path),
  });
  const addItems: MenuItem[] = [
    {
      id: "transaction",
      label: t("shell.add.transaction"),
      subtitle: t("shell.add.transaction.subtitle"),
      icon: "transactions",
      onSelect: onAddTransaction,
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
      href: href(childPath("newAccount")),
    },
    {
      id: "goal",
      label: t("shell.add.goal"),
      subtitle: t("shell.add.goal.subtitle"),
      icon: "goals",
      href: href(childPath("newGoal")),
    },
    { ...unbuilt("document", "documents"), separator: true },
    unbuilt("vaultDocument", "lock"),
  ];

  // ACC-08@PoC FR 2: one space per user, and its user is the owner.
  const space = spaceName ?? t("shell.profile.space");
  const link = (id: string, label: string, icon: MenuItem["icon"], to: string): MenuItem => ({
    id,
    label,
    icon,
    href: href(to),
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
    { id: "signOut", label: t("shell.signOut"), icon: "sign-out", onSelect: onSignOut, separator: true },
  ];

  return {
    sections,
    brand: {
      href: href(START_PATH),
      label: t("shell.brandLink", { brand: t("brand.name"), page: t(BUDGET.label) }),
    },
    add: { label: t("shell.add"), kicker: t("shell.add.kicker"), items: addItems },
    profile: {
      name: userName,
      role: t("shell.profile.role"),
      space,
      ownerLine: t("shell.profile.ownerOf", { space }),
      menuLabel: t("shell.profile.menu"),
      items: profileItems,
    },
    searchHref: href(TRANSACTIONS.path),
  };
}
