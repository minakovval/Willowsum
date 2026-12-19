import { useState } from "react";
import { useI18n, type MessageKey } from "@willowsum/i18n";
import { Link, type IconName, type LinkProps } from "@willowsum/ui";

/**
 * CMP-75@ui-base Link in the design-system gallery, on synthetic labels: the kinds «звичайний», «приглушений»,
 * «з іконкою», «на всю ширину» at rest, hover, focus (the last two fixed with `data-state`; real hover and Tab
 * give the same look) and disabled; the `<a>` and `<button>` forms, an external link, a link in running text,
 * a very long text and the 44 px hit area made visible.
 */
const KINDS: readonly { id: string; title: MessageKey; label: MessageKey; props: Partial<LinkProps> }[] = [
  { id: "default", title: "gallery.link.default", label: "gallery.link.reset", props: {} },
  { id: "muted", title: "gallery.link.muted", label: "gallery.link.back", props: { tone: "muted" } },
  {
    id: "icon",
    title: "gallery.link.icon",
    label: "gallery.link.add",
    // eslint-disable-next-line no-restricted-syntax -- «plus» is the icon name, not a plan
    props: { icon: "plus" satisfies IconName },
  },
  { id: "full", title: "gallery.link.full", label: "gallery.link.more", props: { fullWidth: true } },
];
const STATES = [
  { id: "rest", title: "gallery.link.rest" },
  { id: "hover", title: "gallery.link.hover" },
  { id: "focus", title: "gallery.link.focus" },
  { id: "disabled", title: "gallery.link.disabledState" },
] as const satisfies readonly { id: string; title: MessageKey }[];

export function LinkDemo() {
  const { t } = useI18n();
  const [pressed, setPressed] = useState(0);
  const noop = () => undefined;
  return (
    <div className="gallery-button" data-case="link">
      <p className="ws-muted">{t("gallery.link.intro")}</p>
      <table className="gallery-button__states">
        <thead>
          <tr>
            <th scope="col">{t("gallery.link.kind")}</th>
            {STATES.map((s) => (
              <th key={s.id} scope="col">
                {t(s.title)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {KINDS.map((k) => (
            <tr key={k.id} data-case={`link-${k.id}`}>
              <th scope="row" className="ws-text-label ws-muted">
                {t(k.title)}
              </th>
              {STATES.map((s) => (
                <td key={s.id}>
                  <Link
                    {...k.props}
                    onClick={noop}
                    disabled={s.id === "disabled"}
                    data-state={s.id === "hover" || s.id === "focus" ? s.id : undefined}
                  >
                    {t(k.label)}
                  </Link>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>

      <div className="gallery-button__grid">
        <figure className="gallery-button__case" data-case="link-forms">
          <figcaption className="ws-text-label ws-muted">{t("gallery.link.forms")}</figcaption>
          <div className="gallery-button__row">
            <Link href="#/gallery/tokens">{t("gallery.link.anchor")}</Link>
            <Link href="https://example.com" external>
              {t("gallery.link.external")}
            </Link>
            <Link onClick={() => setPressed((n) => n + 1)}>{t("gallery.link.action")}</Link>
            <span role="status" className="ws-muted">
              {t("gallery.link.pressed", { count: String(pressed) })}
            </span>
          </div>
        </figure>
        <figure className="gallery-button__case" data-case="link-inline">
          <figcaption className="ws-text-label ws-muted">{t("gallery.link.inlineTitle")}</figcaption>
          <p>
            {t("gallery.link.inlineBefore")}{" "}
            <Link href="#/gallery/tokens" inline>
              {t("gallery.link.inlineLink")}
            </Link>{" "}
            {t("gallery.link.inlineAfter")}
          </p>
        </figure>
        <figure className="gallery-button__case" data-case="link-long">
          <figcaption className="ws-text-label ws-muted">{t("gallery.link.longTitle")}</figcaption>
          <div className="gallery-link__narrow">
            <Link onClick={noop}>{t("gallery.link.long")}</Link>
          </div>
        </figure>
      </div>
    </div>
  );
}
