import { useId } from "react";

export interface SegmentedOption {
  value: string;
  label: string;
}

/**
 * CMP-12@PoC: a segmented switch of 2–4 visible choices (a native radio group: arrows move and choose, the
 * chosen segment is also marked by weight and a raised tile, not by colour alone). The `legend` is the group's name.
 * With `radiogroup` (always in the `quiet` variant) the group is announced as `radiogroup` with `aria-checked` on its
 * radios (CMP-12@PoC AC6, AC8), not as a plain group or a tablist; the other switches move to it one screen at a
 * time (follow-up: their tests still look for the role `group`). The `quiet` variant (the chart period «1М · 3М · 1Р · Усе») has no track and no frame: the chosen segment is the grey
 * tile with a 2 px `brand` underline.
 */
export function Segmented({
  legend,
  options,
  value,
  onChange,
  variant = "default",
  radiogroup = false,
  legendVisible = false,
}: {
  legend: string;
  options: readonly SegmentedOption[];
  value: string;
  onChange: (value: string) => void;
  variant?: "default" | "quiet";
  radiogroup?: boolean;
  /** The legend is shown as the field's label (a switch inside a form); else it is only the group's name. */
  legendVisible?: boolean;
}) {
  const asRadiogroup = radiogroup || variant === "quiet";
  const name = useId();
  return (
    <fieldset className="ws-segmented" role={asRadiogroup ? "radiogroup" : undefined} data-variant={variant}>
      <legend className={legendVisible ? "ws-segmented-legend" : "ws-segmented-legend ws-visually-hidden"}>
        {legend}
      </legend>
      <div className="ws-segmented-options">
        {options.map((o) => (
          <label key={o.value} className="ws-segmented-option">
            <input
              type="radio"
              name={name}
              value={o.value}
              checked={value === o.value}
              aria-checked={asRadiogroup ? value === o.value : undefined}
              onChange={() => onChange(o.value)}
            />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
