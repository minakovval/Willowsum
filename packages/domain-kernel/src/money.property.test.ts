import { describe, expect, it } from "vitest";
import { CurrencyMismatchError, Decimal, Money, knownCurrencies, sumMoney } from "./index.ts";

/**
 * CICD-02@PoC FR 6: property tests of Money — the laws hold for every generated amount, not only for chosen examples.
 * A seeded generator (no dependency), so a failure repeats with the same seed; amounts are synthetic decimal strings
 * of up to 12 integer and 18 fraction digits, both signs.
 */
function generator(seed: number) {
  let s = seed >>> 0;
  const next = () => {
    // mulberry32
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (max: number) => Math.floor(next() * (max + 1));
  const digits = (n: number) => Array.from({ length: n }, () => String(int(9))).join("");
  /** A plain decimal string: sign, 1–12 integer digits, 0–18 fraction digits (often 2, the common case). */
  const amount = () => {
    const whole = digits(1 + int(11)).replace(/^0+(?=\d)/, "");
    const scale = next() < 0.4 ? 2 : int(18);
    const frac = scale > 0 ? `.${digits(scale)}` : "";
    return `${next() < 0.5 ? "-" : ""}${whole}${frac}`;
  };
  const currencies = knownCurrencies().map((c) => c.code);
  const currency = () => currencies[int(currencies.length - 1)]!;
  return { int, amount, currency };
}

const RUNS = 400;

describe("CICD-02@PoC FR 6: Money laws on generated amounts (property tests)", () => {
  it("CICD-02@PoC FR 6: addition is exact, commutative and associative; zero is neutral", () => {
    const g = generator(1);
    for (let i = 0; i < RUNS; i += 1) {
      const c = g.currency();
      const [a, b, d] = [Money.of(g.amount(), c), Money.of(g.amount(), c), Money.of(g.amount(), c)];
      expect(a.plus(b).equals(b.plus(a))).toBe(true);
      expect(
        a
          .plus(b)
          .plus(d)
          .equals(a.plus(b.plus(d))),
      ).toBe(true);
      expect(a.plus(Money.zero(c)).equals(a)).toBe(true);
      expect(
        a.plus(b).amount.equals(new Decimal(a.toDecimalString()).plus(new Decimal(b.toDecimalString()))),
      ).toBe(true);
    }
  });

  it("CICD-02@PoC FR 6: subtraction undoes addition, and an amount plus its negation is zero", () => {
    const g = generator(2);
    for (let i = 0; i < RUNS; i += 1) {
      const c = g.currency();
      const [a, b] = [Money.of(g.amount(), c), Money.of(g.amount(), c)];
      expect(a.plus(b).minus(b).equals(a)).toBe(true);
      expect(a.plus(a.negated()).isZero()).toBe(true);
      expect(a.negated().negated().equals(a)).toBe(true);
      expect(a.minus(b).compare(Money.zero(c))).toBe(a.compare(b));
    }
  });

  it("CICD-02@PoC FR 6: a sum does not depend on the order of its items", () => {
    const g = generator(3);
    for (let i = 0; i < RUNS / 4; i += 1) {
      const c = g.currency();
      const items = Array.from({ length: 1 + g.int(12) }, () => Money.of(g.amount(), c));
      const shuffled = [...items];
      for (let j = shuffled.length - 1; j > 0; j -= 1) {
        const k = g.int(j);
        [shuffled[j], shuffled[k]] = [shuffled[k]!, shuffled[j]!];
      }
      expect(sumMoney(shuffled, c).equals(sumMoney(items, c))).toBe(true);
    }
  });

  it("CICD-02@PoC FR 6: amounts of two currencies never combine", () => {
    const g = generator(4);
    for (let i = 0; i < RUNS; i += 1) {
      const [c1, c2] = [g.currency(), g.currency()];
      if (c1 === c2) continue;
      const [a, b] = [Money.of(g.amount(), c1), Money.of(g.amount(), c2)];
      expect(() => a.plus(b)).toThrow(CurrencyMismatchError);
      expect(() => a.minus(b)).toThrow(CurrencyMismatchError);
      expect(() => a.compare(b)).toThrow(CurrencyMismatchError);
      expect(a.equals(b)).toBe(false);
    }
  });

  it("CICD-02@PoC FR 6: the decimal string round-trips, and display rounding moves an amount by at most half a minor unit", () => {
    const g = generator(5);
    const minor = new Map(knownCurrencies().map((c) => [c.code, c.minorUnits]));
    for (let i = 0; i < RUNS; i += 1) {
      const c = g.currency();
      const a = Money.of(g.amount(), c);
      expect(Money.of(a.toDecimalString(), c).equals(a)).toBe(true);
      const half = new Decimal("10").pow(-minor.get(c)!).div(2);
      expect(a.toDisplayDecimal().minus(a.amount).abs().lte(half)).toBe(true);
      expect(a.toDisplayDecimal().decimalPlaces()).toBeLessThanOrEqual(minor.get(c)!);
    }
  });
});
