import type { ReactNode } from "react";
import { useI18n } from "@willowsum/i18n";

export type ChangedValueProps =
  /** One value of a pair, on a line that already says which side it is («Було:», «Стало:»). */
  | { side: "before" | "after"; children: ReactNode; before?: never; after?: never }
  /** Inline: the old value, an arrow, the new one. */
  | { before: ReactNode; after: ReactNode; side?: never; children?: never };

/**
 * A value that differs from the one it replaces: the old one muted, the new one in weight 600 on `brand-tint`; never
 * struck through, never green or red (those mean income and loss). `<del>` and `<ins>` carry the meaning; inline, where
 * no label names the sides, hidden words «було» and «стало» do.
 */
export function ChangedValue(props: ChangedValueProps) {
  const { t } = useI18n();
  if (props.side !== undefined) {
    const Tag = props.side === "before" ? "del" : "ins";
    return <Tag className={`ws-changed-${props.side}`}>{props.children}</Tag>;
  }
  return (
    <span>
      <del className="ws-changed-before">
        <span className="ws-visually-hidden">{t("changedValue.before")} </span>
        {props.before}
      </del>
      <span aria-hidden="true"> → </span>
      <ins className="ws-changed-after">
        <span className="ws-visually-hidden">{t("changedValue.after")} </span>
        {props.after}
      </ins>
    </span>
  );
}
