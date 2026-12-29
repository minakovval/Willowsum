import { useRef, useState } from "react";
import { useT } from "@willowsum/i18n";
import { AmountField, Button, DateField, Popover } from "@willowsum/ui";

const TODAY = "2026-11-15";

/**
 * CMP-61@PoC FR 8 in the design-system gallery: the popover of a button — a dialog with no backdrop. The form inside
 * uses the fields of the real one («Внести», `ContributePopover`).
 */
export function PopoverDemo() {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState<string | null>(null);
  const [date, setDate] = useState(TODAY);
  const anchor = useRef<HTMLSpanElement>(null);
  return (
    <div className="gallery-popover">
      <p className="ws-muted">{t("gallery.popover.intro")}</p>
      <span className="ws-popover-host" ref={anchor}>
        <Button label={t("gallery.popover.open")} onClick={() => setOpen((o) => !o)} />
        <Popover
          open={open}
          onClose={() => setOpen(false)}
          label={t("gallery.popover.name")}
          anchor={anchor}
          align="start"
        >
          <form
            className="gallery-popover__form"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              setOpen(false);
            }}
          >
            <AmountField
              label={t("planning.goals.contribute.amount")}
              required
              currency="EUR"
              value={amount}
              hint={t("planning.goals.contribute.amountHint")}
              onChange={(value) => setAmount(value)}
            />
            <DateField
              label={t("planning.goals.contribute.date")}
              required
              value={date}
              today={TODAY}
              onChange={setDate}
            />
            <div className="gallery-popover__actions">
              <Button label={t("gallery.popover.cancel")} onClick={() => setOpen(false)} />
              <Button label={t("gallery.popover.submit")} variant="primary" type="submit" />
            </div>
          </form>
        </Popover>
      </span>
    </div>
  );
}
