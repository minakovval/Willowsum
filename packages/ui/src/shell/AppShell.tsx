import { useEffect, useState, type MouseEvent, type ReactNode } from "react";
import { useT } from "@willowsum/i18n";
import { WillowsumMark } from "../brand/Mark.tsx";
import { Icon } from "../icons/Icon.tsx";
import { IconButton } from "../icons/IconButton.tsx";
import { Dialog } from "../dialog/Dialog.tsx";
import { MenuButton, type MenuItem } from "./MenuButton.tsx";
import { HeaderTools } from "./HeaderTools.tsx";

/** An L2 page of a section (UX-09@ds FR 2): a label only, no icon. */
export interface NavPage {
  id: string;
  label: string;
  href: string;
  /** A count (e.g. the «До розбору» queue); hidden at 0. `label` is read as part of the item name. */
  badge?: { count: number; label: string };
  /** The current page pressed again returns to its root (the app passes the scroll-to-top here). */
  onClick?: ((e: MouseEvent<HTMLAnchorElement>) => void) | undefined;
}

/** An L1 section (UX-09@ds FR 6): a link in the header to its first page. */
export interface NavSection {
  id: string;
  label: string;
  href: string;
  pages: readonly NavPage[];
}

export const MAIN_ID = "ws-main";
export const NAV_ID = "ws-nav";
/** CMP-71@ds: the mark in the header. */
const MARK_SIZE = 26;

/** Moves focus without changing the URL (the app routes on the hash). */
const focusTarget = (id: string) => (e: MouseEvent<HTMLAnchorElement>) => {
  e.preventDefault();
  const el = document.getElementById(id);
  if (!el) return;
  const focusable = id === NAV_ID ? el.querySelector<HTMLElement>("a, button") : el;
  // The main area draws a focus ring only when a person asked to go there by the skip link (shell.css).
  if (focusable && id === MAIN_ID) {
    focusable.dataset.skipTarget = "";
    focusable.addEventListener("blur", () => delete focusable.dataset.skipTarget, { once: true });
  }
  focusable?.focus();
};

const initial = (name: string) => name.trim().charAt(0).toUpperCase();

/** What the header and the row of pages show. */
export interface ShellHeaderProps {
  sections: readonly NavSection[];
  currentSectionId: string | null;
  currentPageId: string | null;
  /** CMP-71@ds: the mark links here; `label` is the accessible name («Willowsum, Бюджет»). */
  brand: { href: string; label: string };
  add: { label: string; kicker: string; items: readonly MenuItem[] };
  profile: {
    /** `null` until the profile is loaded. */
    name: string | null;
    role: string;
    space: string;
    ownerLine: string;
    menuLabel: string;
    items: readonly MenuItem[];
  };
  /** Where search already exists, offered while the search of the header is not built. */
  searchHref: string;
}

/**
 * The header of the shell and the row of L2 pages under it, presentational: the scrolled state comes in. `copy` is for a
 * second header on a page (the gallery card): it takes no `NAV_ID`, its ids get the suffix `id` and its landmarks the
 * `name`, so neither repeats.
 */
export function ShellHeader({
  sections,
  currentSectionId,
  currentPageId,
  brand,
  add,
  profile,
  searchHref,
  scrolled,
  copy,
}: ShellHeaderProps & { scrolled: boolean; copy?: { id: string; name: string } }) {
  const t = useT();
  const current = sections.find((s) => s.id === currentSectionId);
  const who = profile.name ? `${profile.name} · ${profile.role}` : profile.role;
  const named = (label: string) => (copy ? `${label}, ${copy.name}` : label);

  return (
    <>
      <header className="ws-header" data-scrolled={scrolled || undefined}>
        <a className="ws-header-brand" href={brand.href} aria-label={brand.label}>
          <span className="ws-wordmark">
            <WillowsumMark size={MARK_SIZE} decorative />
            <span className="ws-wordmark-name">{t("brand.name")}</span>
          </span>
        </a>

        <nav id={copy ? undefined : NAV_ID} className="ws-nav" aria-label={named(t("shell.mainNav"))}>
          <ul className="ws-nav-list">
            {sections.map((section) => (
              <li key={section.id} className="ws-nav-section">
                <a
                  className="ws-nav-item ws-nav-top-item"
                  href={section.href}
                  aria-current={section.id === currentSectionId ? "true" : undefined}
                >
                  {section.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="ws-header-actions">
          <HeaderTools searchHref={searchHref} idSuffix={copy ? `-${copy.id}` : ""} />
          <MenuButton
            menuLabel={add.label}
            kicker={add.kicker}
            items={add.items}
            placement="down"
            align="end"
            menuClassName="ws-menu-add"
            className="ws-button ws-button-primary ws-nav-add"
          >
            <Icon name="plus" size={16} inButton />
            <span>{add.label}</span>
          </MenuButton>
          <div className="ws-header-space">
            <MenuButton
              menuLabel={profile.menuLabel}
              items={profile.items}
              placement="down"
              align="end"
              ariaLabel={`${profile.space}, ${who}, ${profile.menuLabel}`}
              className="ws-nav-profile"
              menuClassName="ws-menu-profile"
              header={
                <>
                  <span className="ws-avatar" aria-hidden="true">
                    {initial(profile.name ?? profile.role)}
                  </span>
                  <span className="ws-nav-profile-text">
                    <span className="ws-nav-profile-space">{profile.name ?? profile.role}</span>
                    <span className="ws-nav-profile-name">{profile.ownerLine}</span>
                  </span>
                </>
              }
            >
              <span className="ws-avatar" aria-hidden="true">
                {initial(profile.space)}
              </span>
              <span className="ws-nav-profile-text">
                <span className="ws-nav-profile-space">{profile.space}</span>
                <span className="ws-nav-profile-name">{who}</span>
              </span>
              <span className="ws-nav-profile-chevron" aria-hidden="true">
                <Icon name="chevron-down" size={16} />
              </span>
            </MenuButton>
          </div>
        </div>
      </header>

      {current && current.pages.length > 1 ? (
        <nav className="ws-subnav" aria-label={named(current.label)}>
          <ul className="ws-nav-pages">
            {current.pages.map((page) => {
              const badge = page.badge && page.badge.count > 0 ? page.badge : null;
              return (
                <li key={page.id} className="ws-nav-page">
                  <a
                    className="ws-nav-item ws-nav-subitem"
                    href={page.href}
                    aria-current={page.id === currentPageId ? "page" : undefined}
                    onClick={page.onClick}
                  >
                    <span className="ws-nav-label">
                      {page.label}
                      {badge ? <span className="ws-visually-hidden">, {badge.label}</span> : null}
                    </span>
                    {badge ? (
                      <span className="ws-nav-badge" aria-hidden="true">
                        {badge.count}
                      </span>
                    ) : null}
                  </a>
                </li>
              );
            })}
          </ul>
        </nav>
      ) : null}
    </>
  );
}

/**
 * The application shell (CMP-69@ds, UX-09@ds FR 4, 16–17, 23–25, GRID-00@ds FR 10): skip links, a header with the
 * brand, the L1 sections, search, «Приховати суми», notifications, «+ Додати» and the space block (profile menu),
 * then a row with the L2 pages of the current section when it has more than one, and the main area. The header stays
 * at the top while the window scrolls, with a shadow once it has scrolled; the row does not stay.
 * No side panel, bottom bar or width-driven rail.
 */
export function AppShell({ children, ...header }: ShellHeaderProps & { children: ReactNode }) {
  const t = useT();
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 0);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  return (
    <div className="ws-shell" data-nav="top">
      <a className="ws-skip" href={`#${MAIN_ID}`} onClick={focusTarget(MAIN_ID)}>
        {t("shell.skipToContent")}
      </a>
      <a className="ws-skip" href={`#${NAV_ID}`} onClick={focusTarget(NAV_ID)}>
        {t("shell.skipToNav")}
      </a>

      <ShellHeader {...header} scrolled={scrolled} />

      <main id={MAIN_ID} className="ws-main" tabIndex={-1}>
        <div className="ws-main-inner">{children}</div>
      </main>
    </div>
  );
}

/**
 * Focus mode (UX-09@PoC item 10, GRID-00@PoC item 12): no navigation, a title and «×». With `unsaved`
 * (the page holds unsaved data) «×» first asks «Зберегти зміни?» in a dialog inside the page (UX-09@PoC AC6):
 * «Редагувати далі» stays, «Не зберігати» leaves, «Зберегти» runs `onSave` and leaves.
 */
export function FocusShell({
  title,
  closeLabel,
  onClose,
  unsaved,
  children,
}: {
  title: string;
  closeLabel: string;
  onClose: () => void;
  unsaved?: { onSave: () => void } | undefined;
  children: ReactNode;
}) {
  const t = useT();
  const [asking, setAsking] = useState(false);
  const leave = () => {
    setAsking(false);
    onClose();
  };
  return (
    <div className="ws-shell ws-focus" data-nav="none">
      <a className="ws-skip" href={`#${MAIN_ID}`} onClick={focusTarget(MAIN_ID)}>
        {t("shell.skipToContent")}
      </a>
      <main id={MAIN_ID} className="ws-main" tabIndex={-1}>
        <div className="ws-focus-inner">
          <div className="ws-focus-head">
            <h1>{title}</h1>
            <IconButton icon="close" label={closeLabel} onClick={unsaved ? () => setAsking(true) : onClose} />
          </div>
          {children}
        </div>
      </main>
      {unsaved ? (
        <Dialog
          open={asking}
          onClose={() => setAsking(false)}
          title={t("shell.unsaved.title")}
          text={t("shell.unsaved.text")}
          icon="edit"
          alert
          closeLabel={closeLabel}
          actions={[
            { label: t("shell.unsaved.edit"), onClick: () => setAsking(false) },
            { label: t("shell.unsaved.discard"), variant: "danger", onClick: leave },
            {
              label: t("shell.unsaved.save"),
              variant: "primary",
              onClick: () => {
                unsaved.onSave();
                leave();
              },
            },
          ]}
        />
      ) : null}
    </div>
  );
}
