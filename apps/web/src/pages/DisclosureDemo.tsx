import { useState } from "react";
import { useI18n, type MessageKey } from "@willowsum/i18n";
import { Disclosure, type DisclosureVariant } from "@willowsum/ui";

/**
 * CMP-76@ui-base Disclosure in the design-system gallery, on synthetic labels: the kinds «рядок», «вбудований» and
 * «показати все / менше» in the states collapsed, expanded, hover and focus (hover and focus fixed with `data-state`;
 * real hover and Tab give the same look), a live list of three rows, a disabled (empty) one and a very long heading.
 */
const KINDS = [
  { id: "row", title: "gallery.disclosure.row" },
  { id: "inline", title: "gallery.disclosure.inline" },
  { id: "toggle", title: "gallery.disclosure.toggle" },
] as const satisfies readonly { id: DisclosureVariant; title: MessageKey }[];
const STATES = [
  { id: "collapsed", title: "gallery.disclosure.collapsed" },
  { id: "expanded", title: "gallery.disclosure.expanded" },
  { id: "hover", title: "gallery.disclosure.hover" },
  { id: "focus", title: "gallery.disclosure.focus" },
] as const satisfies readonly { id: string; title: MessageKey }[];
const ROWS = ["a", "b", "c"] as const;

export function DisclosureDemo() {
  const { t } = useI18n();
  const [all, setAll] = useState(false);
  return (
    <div className="gallery-button" data-case="disclosure">
      <p className="ws-muted">{t("gallery.disclosure.intro")}</p>
      <table className="gallery-button__states">
        <thead>
          <tr>
            <th scope="col">{t("gallery.disclosure.kind")}</th>
            {STATES.map((s) => (
              <th key={s.id} scope="col">
                {t(s.title)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {KINDS.map((k) => (
            <tr key={k.id} data-case={`disclosure-${k.id}`}>
              <th scope="row" className="ws-text-label ws-muted">
                {t(k.title)}
              </th>
              {STATES.map((s) => {
                const open = s.id === "expanded";
                const label =
                  k.id === "toggle"
                    ? t(open ? "gallery.disclosure.less" : "gallery.disclosure.showAll")
                    : t("gallery.disclosure.heading");
                return (
                  <td key={s.id}>
                    <Disclosure
                      variant={k.id}
                      open={open}
                      onToggle={() => undefined}
                      data-state={s.id === "hover" || s.id === "focus" ? s.id : undefined}
                    >
                      {label}
                    </Disclosure>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>

      <div className="gallery-button__grid">
        <figure className="gallery-button__case" data-case="disclosure-list">
          <figcaption className="ws-text-label ws-muted">{t("gallery.disclosure.list")}</figcaption>
          {ROWS.map((r) => (
            <Disclosure
              key={r}
              variant="row"
              panel={<p className="ws-muted">{t(`gallery.disclosure.panel.${r}` as MessageKey)}</p>}
            >
              {t(`gallery.disclosure.row.${r}` as MessageKey)}
            </Disclosure>
          ))}
        </figure>
        <figure className="gallery-button__case" data-case="disclosure-showAll">
          <figcaption className="ws-text-label ws-muted">{t("gallery.disclosure.toggle")}</figcaption>
          <Disclosure
            variant="toggle"
            open={all}
            onToggle={setAll}
            panel={<p className="ws-muted">{t("gallery.disclosure.panel.all")}</p>}
          >
            {t(all ? "gallery.disclosure.less" : "gallery.disclosure.showAll")}
          </Disclosure>
        </figure>
        <figure className="gallery-button__case" data-case="disclosure-empty">
          <figcaption className="ws-text-label ws-muted">{t("gallery.disclosure.emptyTitle")}</figcaption>
          <Disclosure variant="row" empty>
            {t("gallery.disclosure.heading")}
          </Disclosure>
        </figure>
        <figure className="gallery-button__case" data-case="disclosure-long">
          <figcaption className="ws-text-label ws-muted">{t("gallery.disclosure.longTitle")}</figcaption>
          <div className="gallery-link__narrow">
            <Disclosure variant="row">{t("gallery.disclosure.long")}</Disclosure>
          </div>
        </figure>
      </div>
    </div>
  );
}
