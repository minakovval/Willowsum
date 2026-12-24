/**
 * The upper bound of the share of silent errors at 95 % confidence (ENG-12@engine FR 3): the exact one-sided binomial
 * (Clopper–Pearson) bound. Shares are no money, so floats are fine here.
 */
export const CONFIDENCE = 0.95;

/** P(X ≤ errors) of `trials` with chance `p`, in logarithms so that thousands of trials do not underflow. */
function atMost(errors: number, trials: number, p: number): number {
  let logTerm = trials * Math.log1p(-p);
  let sum = Math.exp(logTerm);
  for (let i = 1; i <= errors; i++) {
    logTerm += Math.log((trials - i + 1) / i) + Math.log(p) - Math.log1p(-p);
    sum += Math.exp(logTerm);
  }
  return sum;
}

/** 1 when nothing was tried. */
export function upperBound(errors: number, trials: number): number {
  if (errors >= trials) return 1;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 60; i++) {
    const p = (low + high) / 2;
    if (atMost(errors, trials, p) > 1 - CONFIDENCE) low = p;
    else high = p;
  }
  return high;
}
