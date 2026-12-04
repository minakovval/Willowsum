import { useState, type ReactNode } from "react";
import { useI18n } from "@willowsum/i18n";
import { Checkbox } from "@willowsum/ui";

function Case({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <figure className="gallery-checkbox__case" data-case={id}>
      <figcaption className="ws-text-label ws-muted">{title}</figcaption>
      {children}
    </figure>
  );
}

/**
 * CMP-04@PoC Checkbox in the design-system gallery, on synthetic values: every state, a long label cut off with
 * a tooltip, and a parent checkbox over five items (indeterminate while some are checked).
 */
export function CheckboxDemo() {
  const { t } = useI18n();
  const [one, setOne] = useState(false);
  const [items, setItems] = useState([true, true, false, false, false]);
  const checkedCount = items.filter(Boolean).length;
  const none = () => undefined;
  const reminders = t("gallery.checkbox.label.reminders");
  return (
    <div className="gallery-checkbox">
      <p className="ws-muted">{t("gallery.checkbox.intro")}</p>
      <div className="gallery-checkbox__grid">
        <Case id="unchecked" title={t("gallery.checkbox.unchecked")}>
          <Checkbox label={reminders} checked={one} onChange={setOne} hint={t("gallery.checkbox.hint")} />
        </Case>
        <Case id="checked" title={t("gallery.checkbox.checked")}>
          <Checkbox label={reminders} checked onChange={none} />
        </Case>
        <Case id="indeterminate" title={t("gallery.checkbox.indeterminate")}>
          <Checkbox
            label={t("gallery.checkbox.label.parent")}
            checked={false}
            indeterminate
            onChange={none}
          />
        </Case>
        <Case id="hover" title={t("gallery.checkbox.hover")}>
          <div className="gallery-checkbox__hover">
            <Checkbox label={reminders} checked={false} onChange={none} />
          </div>
        </Case>
        <Case id="focus" title={t("gallery.checkbox.focus")}>
          <div className="gallery-checkbox__focus">
            <Checkbox label={reminders} checked={false} onChange={none} />
          </div>
        </Case>
        <Case id="disabled" title={t("gallery.checkbox.disabled")}>
          <Checkbox
            label={reminders}
            checked={false}
            disabled
            disabledReason={t("gallery.checkbox.reason")}
            onChange={none}
          />
        </Case>
        <Case id="error" title={t("gallery.checkbox.error")}>
          <Checkbox
            label={t("gallery.checkbox.label.consent")}
            checked={false}
            error={t("gallery.checkbox.errorText")}
            onChange={none}
          />
        </Case>
        <Case id="long" title={t("gallery.checkbox.long")}>
          <Checkbox label={t("gallery.checkbox.label.long")} checked={false} onChange={none} />
        </Case>
        <Case id="group" title={t("gallery.checkbox.group")}>
          <Checkbox
            label={t("gallery.checkbox.label.parent")}
            checked={checkedCount === items.length}
            indeterminate={checkedCount > 0 && checkedCount < items.length}
            onChange={(v) => setItems(items.map(() => v))}
          />
          {items.map((on, i) => (
            <Checkbox
              key={i}
              label={`${t("gallery.checkbox.label.reminders")} ${i + 1}`}
              checked={on}
              onChange={(v) => setItems(items.map((x, j) => (j === i ? v : x)))}
            />
          ))}
        </Case>
      </div>
    </div>
  );
}
