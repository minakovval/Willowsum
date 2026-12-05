import { describe, expect, it } from "vitest";
import { MERCHANT_NAME_MAX, normalizeDescription } from "./index.ts";

/**
 * Security review of PR #305 (BUD-14 a): a bank description is untrusted text (a payer chooses the name of a transfer,
 * a user types a counterparty of up to 200 characters), and every description of a space is normalised on each
 * GET /v1/merchants in the API process. Normalising one must take bounded time and give a row the schema accepts.
 */
describe("BUD-14@PoC FR 1: normalising an untrusted bank description is bounded", () => {
  const crafted = [
    // On e038a3d this one takes ~2 s; the 200-character ones below never finish (the API process hangs).
    `1234${"*".repeat(34)}a`,
    `1234${"*".repeat(195)}a`,
    `${"*".repeat(199)}a`,
    `${"X".repeat(199)}!`,
    `1234 ${"x-".repeat(97)}a`,
    `${"•".repeat(199)}Z`,
    `${"*X".repeat(99)}-a`,
  ];

  /**
   * Why a ratio and not a fixed 100 ms: a fixed wall-clock bound measures the CI machine as much as the code, and a
   * full run (many test files in parallel) stretched a normal ~0.02 ms call past it. The property is "linear, not
   * exponential", so it is measured relative to a linear baseline taken in the same process at the same moment:
   * a benign description of the same length (200 characters, no masks), whose cost is one pass over the text. Load
   * slows the baseline and the crafted input alike, so the ratio does not move. Catastrophic backtracking is
   * thousands of times slower than the baseline (about 2 s against 0.02 ms on e038a3d, and the 200-character ones
   * never finish), while a linear pattern stays within a few times of it; the bound of 200x sits far from both.
   * Noise is cut by timing a batch of calls (clock resolution) and taking the median of 9 interleaved rounds
   * (a pause from the scheduler or GC hits one round, not the median).
   */
  const BATCH = 20;
  const ROUNDS = 9;
  const MAX_RATIO = 200;
  const benign = `Synth Shop ${"coffee ".repeat(40)}`.slice(0, 200);
  const timeBatch = (description: string): number => {
    const started = performance.now();
    for (let i = 0; i < BATCH; i++) normalizeDescription(description);
    return performance.now() - started;
  };
  const median = (values: number[]): number =>
    [...values].sort((x, y) => x - y)[Math.floor(values.length / 2)]!;

  it.each(crafted.map((s) => [s.slice(0, 12), s]))(
    "BUD-14@PoC FR 1: a 200-character crafted description «%s…» is normalised in time linear in its length (within 200x of a benign one)",
    (_label, description) => {
      expect(description.length).toBeLessThanOrEqual(200);
      expect(benign.length).toBe(200);
      timeBatch(benign); // warm-up: the first calls compile the patterns
      const baselines: number[] = [];
      const timings: number[] = [];
      for (let round = 0; round < ROUNDS; round++) {
        baselines.push(timeBatch(benign));
        timings.push(timeBatch(description));
      }
      const baseline = Math.max(median(baselines), 0.001);
      expect(median(timings)).toBeLessThan(baseline * MAX_RATIO);
    },
  );

  it("BUD-14@PoC FR 1: card masks are still dropped after the fix", () => {
    expect(normalizeDescription("OKKO **1234")?.name).toBe("Okko");
    expect(normalizeDescription("XXXX4321 NOVA POSHTA")?.name).toBe("Nova Poshta");
    expect(normalizeDescription("444111******1234 ROZETKA")?.name).toBe("Rozetka");
    expect(normalizeDescription("SYNTH SHOP XX-XX-1234")?.name).toBe("Synth Shop");
  });

  it("BUD-14@PoC FR 1: any description of up to 200 characters gives a name and a key the schema accepts", () => {
    let seed = 305;
    const next = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
    const alphabet = [
      "*",
      "X",
      "x",
      "•",
      "-",
      " ",
      "1",
      "9",
      "İ",
      "ﷺ",
      "ß",
      "Ä",
      "a",
      "Z",
      "‮",
      "😀",
      "ТОВ ",
      "PAYPAL *",
    ];
    for (let i = 0; i < 2000; i++) {
      let s = "";
      while (s.length < 1 + Math.floor(next() * 200)) s += alphabet[Math.floor(next() * alphabet.length)]!;
      s = s.slice(0, 200);
      const m = normalizeDescription(s);
      if (m === null) continue;
      expect([...m.name].length).toBeGreaterThanOrEqual(1);
      expect([...m.name].length).toBeLessThanOrEqual(MERCHANT_NAME_MAX);
      expect([...m.key].length).toBeGreaterThanOrEqual(1);
      expect([...m.key].length).toBeLessThanOrEqual(200);
    }
  });
});
