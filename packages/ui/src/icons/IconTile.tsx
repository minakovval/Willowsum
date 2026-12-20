import { Icon, type IconName } from "./Icon.tsx";

/**
 * DS-12@PoC item 14: an icon with its label under it. The icon keeps its 24 px; a long label wraps onto the next
 * line under the icon and never runs over it. The label is the name: the icon is decorative (item 6). The consumer
 * wraps the tile in the link or button that acts.
 */
export function IconTile({ icon, label }: { icon: IconName; label: string }) {
  return (
    <span className="ws-icon-tile">
      <Icon name={icon} size={24} />
      <span className="ws-icon-tile-label">{label}</span>
    </span>
  );
}

/**
 * CMP-09@ds FR 1, AC 7: the plate of a goal's icon in a list row — 36 px, `radius-md`, on `surface-300`, the icon 20 px
 * in `ink` (the amber `accent` is left to the goal icon's drawing: text-size icons on it would miss 3 : 1). Decorative:
 * the goal's name stands beside it.
 */
export function IconPlate({ icon }: { icon: IconName }) {
  return (
    <span className="ws-icon-plate" aria-hidden="true">
      <Icon name={icon} size={20} />
    </span>
  );
}
