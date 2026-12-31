/**
 * CMP-02@ds FR 13: a rate as a person types or pastes it — «12,5», «12,5 %», «12.5%» — → «12.5», or null when it is
 * not a number from 0 to 100 with at most `places` digits after the point. A string all the way: no floats.
 */
export function parsePercent(text: string, places = 2): string | null {
  const m = /^(\d{1,3})(?:[.,](\d+))?%?$/.exec(text.replace(/[\s\u00a0\u202f]/g, ""));
  if (!m) return null;
  const whole = String(Number.parseInt(m[1] ?? "", 10));
  const fraction = m[2] ?? "";
  if (fraction.length > places) return null;
  if (whole.length > 2 && (whole !== "100" || /[1-9]/.test(fraction))) return null;
  return fraction ? `${whole}.${fraction}` : whole;
}
