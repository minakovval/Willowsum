import { useEffect, useRef, useState } from "react";
import { useT } from "@willowsum/i18n";
import { Icon, type IconName } from "../icons/Icon.tsx";

type Tool = "search" | "hide" | "bell";

/**
 * The three buttons of the header before «+ Додати» (UX-09@ds FR 23–25): search, «Приховати суми» and notifications,
 * in that order. None of the three is built yet, and each panel says so; the eye never looks pressed, so nobody
 * takes their sums for hidden, and the bell has no counter. One panel at a time; Esc closes it and returns focus to
 * its button. A click outside closes search and the eye panel; the notifications stay beside the page.
 */
export function HeaderTools({
  searchHref,
  idSuffix = "",
}: {
  searchHref: string;
  /** For a second header on a page: keeps the ids of the panels unique. */
  idSuffix?: string;
}) {
  const t = useT();
  const [open, setOpen] = useState<Tool | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const buttons = useRef<Partial<Record<Tool, HTMLButtonElement | null>>>({});

  const close = () => {
    if (open) buttons.current[open]?.focus();
    setOpen(null);
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      buttons.current[open]?.focus();
      setOpen(null);
    };
    const onPointer = (e: MouseEvent) => {
      if (open !== "bell" && !root.current?.contains(e.target as Node)) setOpen(null);
    };
    const onMove = () => setOpen(null);
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onPointer);
    window.addEventListener("hashchange", onMove);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onPointer);
      window.removeEventListener("hashchange", onMove);
    };
  }, [open]);

  const button = (tool: Tool, icon: IconName, label: string) => (
    <button
      type="button"
      ref={(el) => {
        buttons.current[tool] = el;
      }}
      className={`ws-header-tool ws-header-${tool}`}
      aria-label={label}
      aria-expanded={open === tool}
      onClick={() => setOpen(open === tool ? null : tool)}
    >
      <Icon name={icon} size={20} />
    </button>
  );

  return (
    <div className="ws-header-tools" ref={root}>
      <div className="ws-header-toolbox">
        {button("search", "search", t("shell.search"))}
        {open === "search" ? (
          <div className="ws-search" role="search">
            <div className="ws-search-field">
              <Icon name="search" size={16} tone="muted" />
              <input
                type="search"
                autoFocus
                aria-label={t("shell.search.field")}
                placeholder={t("shell.search.field")}
                aria-describedby={`ws-search-note${idSuffix}`}
              />
              <kbd aria-hidden="true">/</kbd>
            </div>
            <div className="ws-header-panel ws-search-panel">
              <p id={`ws-search-note${idSuffix}`}>{t("shell.search.unbuilt")}</p>
              <a href={searchHref} onClick={() => setOpen(null)}>
                {t("shell.search.transactions")}
              </a>
            </div>
          </div>
        ) : null}
      </div>
      <div className="ws-header-toolbox">
        {button("hide", "eye", t("shell.hide"))}
        {open === "hide" ? (
          <div className="ws-header-panel ws-hide-panel" role="status">
            <p>{t("shell.hide.unbuilt")}</p>
          </div>
        ) : null}
      </div>
      <div className="ws-header-toolbox">
        {button("bell", "notifications", t("shell.notifications"))}
        {open === "bell" ? (
          <section className="ws-header-panel ws-bell-panel" aria-labelledby={`ws-bell-title${idSuffix}`}>
            <div className="ws-bell-head">
              <h2 id={`ws-bell-title${idSuffix}`}>{t("shell.notifications")}</h2>
              <button
                type="button"
                className="ws-icon-button"
                aria-label={t("shell.close")}
                autoFocus
                onClick={close}
              >
                <Icon name="close" size={16} inButton />
              </button>
            </div>
            <div className="ws-bell-empty">
              <Icon name="notifications" size={24} tone="muted" />
              <p>{t("shell.notifications.unbuilt")}</p>
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}
