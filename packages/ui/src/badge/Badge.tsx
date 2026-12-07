import { TruncatedText } from "../tooltip/Tooltip.tsx";

export type BadgeTone = "positive" | "negative" | "attention" | "info" | "neutral";

/** The symbol of each tone: the colour only strengthens it (CMP-18 «Будова», NFR-08 FR 4). */
const SYMBOL: Record<BadgeTone, string> = {
  positive: "✓",
  negative: "✕",
  attention: "!",
  info: "i",
  neutral: "•",
};

/**
 * The part of CMP-18 Badge that the rows use (CMP-27, CMP-28): a flat 20 px plate with the tone's symbol and a
 * one- or two-word label on its tint; not a button, never wrapped, the symbol is always there. The `label` is
 * passed in (no strings here). A label wider than its container is cut with an ellipsis and its full text is in the
 * tooltip (CMP-18@PoC AC4).
 */
export function Badge({ label, tone = "neutral" }: { label: string; tone?: BadgeTone }) {
  return (
    <span className={`ws-badge ws-badge-${tone}`} data-tone={tone}>
      <span aria-hidden="true">{SYMBOL[tone]}</span>
      <TruncatedText text={label} className="ws-badge-label" />
    </span>
  );
}
