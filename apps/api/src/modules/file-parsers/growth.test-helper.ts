// Growth measured on the same machine, instead of a fixed time ceiling that measures the machine.
import { expect } from "vitest";

/** CPU time of this process, so that waiting for a busy core does not count. */
function cpu(work: () => unknown): number {
  const from = process.cpuUsage();
  work();
  const { user, system } = process.cpuUsage(from);
  return (user + system) / 1000;
}

/**
 * Fails when `large`, `times` the size of `small`, costs more than 2.5 × `times` as much: linear work costs about
 * `times` as much, quadratic work `times` × `times`. So `times` is at least 4. `small` runs once to warm up and is
 * timed as the best of 3. `large` runs once, and up to twice more while it is over the bound; the best counts.
 */
export function expectLinearGrowth(times: number, small: () => unknown, large: () => unknown): void {
  small();
  let least = Math.min(cpu(small), cpu(small), cpu(small));
  let most = cpu(large);
  // 5 ms: below this the timer and a garbage collection decide.
  const bound = () => 2.5 * times * Math.max(least, 5);
  for (let again = 0; again < 2 && most >= bound(); again++) {
    least = Math.min(least, cpu(small));
    most = Math.min(most, cpu(large));
  }
  console.info(
    `growth: ${times}x size, ${least.toFixed(0)} -> ${most.toFixed(0)} ms, ratio ${(most / least).toFixed(1)}, bound ${(bound() / least).toFixed(1)}`,
  );
  expect(most, `${times}x the size, ${least.toFixed(0)} ms before`).toBeLessThan(bound());
}
