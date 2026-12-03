import { useId, type ReactNode } from "react";
import { TruncatedText } from "../tooltip/Tooltip.tsx";

export interface CardProps {
  /** The card's title (CMP-53@PoC): one line, then 85 %, then two lines, then the ellipsis with the full text in a tooltip. */
  title: string;
  /** `flat` (default), `raised` (one per screen) or `sunken` (quiet content inside another card). */
  tone?: "flat" | "raised" | "sunken";
  /** `state` is the empty / error card with the 12 px radius (CMP-53@PoC AC4). */
  kind?: "default" | "state";
  children?: ReactNode;
}

/** CMP-53@PoC Card: a `section` named by its title. Colour belongs to the content, never to the card's edges. */
export function Card({ title, tone = "flat", kind = "default", children }: CardProps) {
  const id = useId();
  return (
    <section className="ws-card" data-tone={tone} data-kind={kind} aria-labelledby={id}>
      <h2 id={id} className="ws-card-title">
        <TruncatedText text={title} maxLines={2} />
      </h2>
      {children}
    </section>
  );
}
