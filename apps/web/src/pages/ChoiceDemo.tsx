import { useState } from "react";
import { useI18n, type MessageKey } from "@willowsum/i18n";
import { ChoiceCard, ChoiceGroup } from "@willowsum/ui";

/**
 * CMP-78@ui-base ChoiceCard in the design-system gallery, on synthetic labels: the kinds «картка» and «компактний
 * номер» in the states not chosen, hover, focus (fixed with `data-state`; real hover and Tab give the same look),
 * chosen and disabled; a live radiogroup (arrows, Space), a live group of action cards (Tab, Enter, Space) and a very
 * long text.
 */
const KINDS = [
  { id: "card", title: "gallery.choice.card", label: "gallery.choice.cardLabel" },
  { id: "number", title: "gallery.choice.number", label: "gallery.choice.numberLabel" },
] as const satisfies readonly { id: string; title: MessageKey; label: MessageKey }[];
const STATES = [
  { id: "rest", title: "gallery.choice.rest" },
  { id: "hover", title: "gallery.choice.hover" },
  { id: "focus", title: "gallery.choice.focus" },
  { id: "checked", title: "gallery.choice.checked" },
  { id: "disabled", title: "gallery.choice.disabledState" },
] as const satisfies readonly { id: string; title: MessageKey }[];
const OPTIONS = ["a", "b", "c"] as const;

export function ChoiceDemo() {
  const { t } = useI18n();
  const [value, setValue] = useState<string | null>(null);
  const [chosen, setChosen] = useState(0);
  return (
    <div className="gallery-button" data-case="choice">
      <p className="ws-muted">{t("gallery.choice.intro")}</p>
      <table className="gallery-button__states">
        <thead>
          <tr>
            <th scope="col">{t("gallery.choice.kind")}</th>
            {STATES.map((s) => (
              <th key={s.id} scope="col">
                {t(s.title)}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {KINDS.map((k) => (
            <tr key={k.id} data-case={`choice-${k.id}`}>
              <th scope="row" className="ws-text-label ws-muted">
                {t(k.title)}
              </th>
              {STATES.map((s) => (
                <td key={s.id}>
                  <ChoiceGroup mode="select" label={t(k.title)} value={s.id === "checked" ? "x" : null}>
                    <ChoiceCard
                      kind={k.id}
                      value="x"
                      disabled={s.id === "disabled"}
                      data-state={s.id === "hover" || s.id === "focus" ? s.id : undefined}
                    >
                      {t(k.label)}
                    </ChoiceCard>
                  </ChoiceGroup>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>

      <div className="gallery-button__grid">
        <figure className="gallery-button__case" data-case="choice-select">
          <figcaption className="ws-text-label ws-muted">{t("gallery.choice.select")}</figcaption>
          <ChoiceGroup mode="select" label={t("gallery.choice.select")} value={value} onChange={setValue}>
            <div className="gallery-button__row">
              {OPTIONS.map((o, i) => (
                <ChoiceCard key={o} value={o} disabled={i === 2}>
                  {t(`gallery.choice.option.${o}` as MessageKey)}
                </ChoiceCard>
              ))}
            </div>
          </ChoiceGroup>
          <span role="status" className="ws-muted">
            {t("gallery.choice.value", { value: value ?? "—" })}
          </span>
        </figure>
        <figure className="gallery-button__case" data-case="choice-action">
          <figcaption className="ws-text-label ws-muted">{t("gallery.choice.action")}</figcaption>
          <ChoiceGroup mode="action" label={t("gallery.choice.action")}>
            <div className="gallery-button__row">
              {OPTIONS.map((o) => (
                <ChoiceCard key={o} onChoose={() => setChosen((n) => n + 1)}>
                  {t(`gallery.choice.option.${o}` as MessageKey)}
                </ChoiceCard>
              ))}
            </div>
          </ChoiceGroup>
          <span role="status" className="ws-muted">
            {t("gallery.choice.pressed", { count: String(chosen) })}
          </span>
        </figure>
        <figure className="gallery-button__case" data-case="choice-long">
          <figcaption className="ws-text-label ws-muted">{t("gallery.choice.longTitle")}</figcaption>
          <div className="gallery-link__narrow">
            <ChoiceGroup mode="action" label={t("gallery.choice.longTitle")}>
              <ChoiceCard>{t("gallery.choice.long")}</ChoiceCard>
            </ChoiceGroup>
          </div>
        </figure>
      </div>
    </div>
  );
}
