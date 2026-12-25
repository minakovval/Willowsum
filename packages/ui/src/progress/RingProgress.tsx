import { formatPercent, useI18n } from "@willowsum/i18n";
import { useState, type CSSProperties } from "react";
import { goalProgressColour } from "../chart/math.ts";
import { space } from "../tokens/spacing.ts";
import { TruncatedText, useTooltip } from "../tooltip/Tooltip.tsx";

export interface RingProgressProps {
  /** The name of the goal («Відпустка»): the line under the ring and the accessible name. */
  label: string;
  /** The share reached, in percent; over 100 for a goal exceeded. */
  percent: number;
  /** A goal: the arc takes the colour of the goal scale at the share; otherwise `brand`. */
  goal?: boolean;
  /** The side of the square in px. */
  size?: number;
  /** A skeleton circle instead of the ring. */
  loading?: boolean;
  /** Makes the ring and its label one link. */
  href?: string | undefined;
}

/** CMP-49@ds FR 1: the thickness of the track and of the arc, `space-2` in components.css too. */
const STROKE = space["space-2"];

/**
 * CMP-49@ds: the progress to one goal as a compact ring — an 8 px track and arc, the percent in the centre («Готово»
 * once reached), the name under it. No motion.
 */
export function RingProgress({
  label,
  percent,
  goal = false,
  size = 96,
  loading = false,
  href,
}: RingProgressProps) {
  const { t, locale } = useI18n();
  const [cut, setCut] = useState(false);
  const { triggerProps, tooltip } = useTooltip(label, href !== undefined && cut);
  const fill = Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;
  // Rounded down, as the goals pass their percent to the linear bar: «100 %» only once it is reached.
  const whole = Math.floor(fill);
  const text = formatPercent(locale, String(whole), { digits: 0 });
  const spoken = `${label}, ${text}`;
  const box = { inlineSize: `${size}px` } as CSSProperties;

  if (loading)
    return (
      <div className="ws-ring" style={box} aria-busy="true">
        <span
          className="ws-skeleton ws-ring-skeleton"
          style={{ inlineSize: `${size}px`, blockSize: `${size}px` }}
          aria-hidden="true"
        />
      </div>
    );

  const centre = size / 2;
  const radius = (size - STROKE) / 2;
  const length = 2 * Math.PI * radius;
  const circle = { cx: centre, cy: centre, r: radius };
  const body = (
    <>
      <div
        className="ws-ring-graphic"
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={whole}
        aria-valuetext={spoken}
        style={{ blockSize: `${size}px` }}
      >
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
          <circle className="ws-ring-track" {...circle} />
          {/* At 0 % there is no arc: its round caps would leave a dot. */}
          {whole > 0 && (
            <circle
              className="ws-ring-arc"
              {...circle}
              transform={`rotate(-90 ${centre} ${centre})`}
              strokeDasharray={fill < 100 ? `${(length * fill) / 100} ${length}` : undefined}
              style={
                { "--ws-ring-arc": goal ? goalProgressColour(fill) : "var(--ws-brand)" } as CSSProperties
              }
            />
          )}
        </svg>
        <span className="ws-ring-value">{fill >= 100 ? t("ring.done") : text}</span>
      </div>
      {/* In a link the link is the only focus stop, so it carries the tooltip of a cut label. */}
      <TruncatedText
        text={label}
        className="ws-ring-label"
        onTruncate={href === undefined ? undefined : setCut}
      />
    </>
  );

  if (href === undefined)
    return (
      <div className="ws-ring" style={box}>
        {body}
      </div>
    );
  return (
    <>
      <a {...triggerProps} className="ws-ring" style={box} href={href} aria-label={spoken}>
        {body}
      </a>
      {tooltip}
    </>
  );
}
