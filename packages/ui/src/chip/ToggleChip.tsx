import { Icon, type IconName } from "../icons/Icon.tsx";

/**
 * CMP-64@PoC toggle chip (the map's type chip, quick filters): a `button` with `aria-pressed`, 32 px, pill. When on it
 * shows a check before the name; the colour is never the only sign.
 */
export function ToggleChip({
  label,
  pressed,
  onToggle,
  icon,
}: {
  label: string;
  pressed: boolean;
  onToggle: (next: boolean) => void;
  /** A 16 px icon on the left; replaced by the check while the chip is on. */
  icon?: IconName | undefined;
}) {
  return (
    <button
      type="button"
      className="ws-toggle-chip"
      aria-pressed={pressed}
      onClick={() => onToggle(!pressed)}
    >
      {pressed ? <Icon name="check" size={16} /> : icon ? <Icon name={icon} size={16} /> : null}
      {label}
    </button>
  );
}
