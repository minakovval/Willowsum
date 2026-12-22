import { currencyInfo, isCurrencyCode } from "@willowsum/domain-kernel";
import { chainOrder, Decimal, formatter, type CheckKind, type Link } from "./checks.ts";
import type { StatementEvent, StatementEvents } from "./events.ts";
import type { DeclaredFigures } from "./figures.ts";
import { FLAG_SEVERITY, type BatchFlag, type StatementChecks } from "./review.ts";

/**
 * IMP-17@import FR 4, FR 5: when a statement's balances disagree — the opening balance plus the operations against the
 * closing one, or a break of the chain of the rows' balances, by more than 1 minor unit of the currency. A pure step
 * over the rows already read and the engine's checks (`checkControls`), apart from the engine: it settles the flag
 * alone and gives it the amount of the difference and the first row where the chain breaks.
 */

const zero = new Decimal("0");

/** 1 minor unit of the currency (EUR 0.01, JPY 1, KWD 0.001); zero — the currency is not known: exact. */
export function balanceTolerance(currency: string | null): Decimal {
  if (currency === null || !isCurrencyCode(currency)) return zero;
  return new Decimal("10").pow(-currencyInfo(currency).minorUnits);
}

export interface ChainResult {
  /** How many links between rows break by more than the tolerance. */
  readonly breaks: number;
  /** The first broken link between rows: the row (from 1), its printed balance and the expected one. */
  readonly broken: { readonly row: number; readonly balance: Decimal; readonly expected: Decimal } | null;
  /** The row where the chain first breaks, the link from the declared opening balance included; null — none. */
  readonly firstRow: number | null;
  /** The balances the rows imply before the oldest and after the newest operation. */
  readonly opening: Decimal;
  readonly closing: Decimal;
}

/** The operations that moved money: the chain's rows. */
const operationsOf = (events: readonly StatementEvent[]) =>
  events.filter((e) => e.bankStatus !== "failed" && e.legs.length > 0);

/**
 * The rows oldest first as links of the chain: a row with no balance adds its amount to the next row that prints one.
 * `trailing` is the sum of the rows after the last printed balance.
 */
function linksOf(ops: readonly StatementEvent[]): { links: Link[]; trailing: Decimal } {
  const links: Link[] = [];
  let pending = zero;
  for (const event of ops) {
    pending = pending.plus(event.legs[0]!.amount);
    if (event.balance === null) continue;
    links.push({ event, amount: pending, balance: new Decimal(event.balance), half: null });
    pending = zero;
  }
  return { links, trailing: pending };
}

/**
 * The chain of one currency's rows (in the file's order, newest first as often as oldest first), with the tolerance.
 * Null — nothing to compare: no link between two printed balances, nor one from a declared opening balance.
 */
export function chainBreaks(
  events: readonly StatementEvent[],
  currency: string | null,
  declaredOpening: string | null = null,
): ChainResult | null {
  const ops = operationsOf(events);
  const printed = ops.filter((e) => e.balance !== null).length;
  if (ops.length < 2 || printed < (declaredOpening === null ? 2 : 1)) return null;
  const tolerance = balanceTolerance(currency);
  const walk = (oldestFirst: readonly StatementEvent[]) => {
    const { links, trailing } = linksOf(oldestFirst);
    const order = chainOrder(links);
    const gaps = order.map((l, k) =>
      k === 0 ? zero : l.balance.minus(order[k - 1]!.balance.plus(l.amount)).abs(),
    );
    const broken = gaps.flatMap((g, k) => (g.gt(tolerance) ? [k] : []));
    const oldest = order[0]!;
    const opening = oldest.balance.minus(oldest.amount);
    const fromOpening = declaredOpening !== null && opening.minus(declaredOpening).abs().gt(tolerance);
    const first = broken[0];
    const result: ChainResult = {
      breaks: broken.length,
      broken:
        first === undefined
          ? null
          : {
              row: order[first]!.event.row,
              balance: order[first]!.balance,
              expected: order[first - 1]!.balance.plus(order[first]!.amount),
            },
      firstRow: fromOpening ? oldest.event.row : first === undefined ? null : order[first]!.event.row,
      opening,
      closing: order[order.length - 1]!.balance.plus(trailing),
    };
    return {
      result,
      score: broken.length + (fromOpening ? 1 : 0),
      exact: gaps.filter((g) => !g.isZero()).length,
    };
  };
  const forward = walk(ops);
  const reverse = walk([...ops].reverse());
  const [first, last] = [ops[0]!.date, ops[ops.length - 1]!.date];
  const difference = reverse.score - forward.score || reverse.exact - forward.exact;
  const reversed = difference < 0 || (difference === 0 && !!first && !!last && first > last);
  return (reversed ? reverse : forward).result;
}

/** The balance checks, the one whose difference the question shows first (FR 5). */
const BALANCE_KINDS: readonly CheckKind[] = [
  "balance-equation",
  "closing-balance",
  "opening-balance",
  "balance-chain",
];

interface Found {
  readonly kind: CheckKind;
  readonly difference: string;
}

/**
 * The engine's review with the question of a mismatch (`checksum-mismatch`) settled by the balances' rule: a balance
 * check off by at most 1 minor unit asks nothing, and the chain is walked again, as the engine names only its first
 * break. The checks themselves («перевірено», «розбіжність») stay as the engine found them (IMP-05 FR 7), and so does a
 * mismatch of the totals, the operations count or the period. For a statement file, rows without a balance between rows
 * with one hide neither a break nor a wrong sum: they are added up across the gap. A user's table with such rows has no
 * chain to check.
 */
export function withBalanceRule(
  checks: StatementChecks,
  events: StatementEvents,
  figures: DeclaredFigures,
  options: { readonly statementFile: boolean },
): StatementChecks {
  const ops = operationsOf(events.events);
  const gaps = ops.some((e) => e.balance === null);
  const walked = options.statementFile || !gaps;
  const { currency } = checks;
  const single =
    events.currencies.length <= 1 && (events.currencies.length === 0 || events.currencies[0] === currency);
  // IMP-02 FR 7: several currencies are one chain each; the declared balances are the statement currency's.
  const series = !walked
    ? []
    : (single ? [null] : events.currencies).flatMap((code) => {
        const rows = code === null ? ops : ops.filter((e) => e.legs[0]!.currency === code);
        const opening = code === null || code === currency ? figures.opening : null;
        const chain = chainBreaks(rows, code ?? currency, opening);
        return chain ? [{ code: code ?? currency, chain }] : [];
      });
  const found: Found[] = [];
  for (const c of checks.controls)
    if (
      c.kind !== "balance-chain" &&
      BALANCE_KINDS.includes(c.kind) &&
      c.status === "mismatch" &&
      new Decimal(c.difference!).abs().gt(balanceTolerance(currency))
    )
      found.push({ kind: c.kind, difference: c.difference! });
  for (const { code, chain } of series) {
    if (!chain.broken) continue;
    const { balance, expected } = chain.broken;
    const fmt = formatter(code, [balance.toFixed(), expected.toFixed()]);
    found.push({ kind: "balance-chain", difference: fmt(balance.minus(expected)) });
  }
  // The engine makes no sum where a row has no balance and an end is not declared: the rows' own ends stand in for it.
  const equation = checks.controls.find((c) => c.kind === "balance-equation");
  const chain = series[0]?.chain;
  const readable = events.events.every((e) => e.legs.length > 0);
  if (options.statementFile && gaps && single && readable && equation?.status === "not-checked" && chain) {
    const opening = figures.opening ?? chain.opening.toFixed();
    const closing = figures.closing ?? chain.closing.toFixed();
    const sum = ops.reduce((total, e) => total.plus(e.legs[0]!.amount), new Decimal(opening));
    const difference = new Decimal(closing).minus(sum);
    if (difference.abs().gt(balanceTolerance(currency)))
      found.push({
        kind: "balance-equation",
        difference: formatter(currency, [opening, closing])(difference),
      });
  }
  const balance = BALANCE_KINDS.flatMap((kind) => found.filter((f) => f.kind === kind))[0];
  const other = checks.controls.find((c) => c.status === "mismatch" && !BALANCE_KINDS.includes(c.kind));
  const flags: BatchFlag[] = checks.flags.filter(
    (f) => f.code !== "checksum-mismatch" && !(balance && f.code === "balance-not-checked"),
  );
  const first = balance ?? other;
  if (first) {
    const row = balance ? series.find((s) => s.chain.firstRow !== null)?.chain.firstRow : null;
    flags.unshift({
      code: "checksum-mismatch",
      severity: FLAG_SEVERITY["checksum-mismatch"],
      check: first.kind,
      ...(first.difference !== null ? { difference: first.difference } : {}),
      ...(row ? { row } : {}),
    });
  }
  // With rows without a balance the engine derives no closing balance: «оновити залишок до виписки» takes the rows' one.
  let { bounds } = checks;
  if (balance && chain && single && options.statementFile && bounds.closing === null) {
    const fmt = formatter(currency, [chain.closing.toFixed()]);
    bounds = { ...bounds, opening: bounds.opening ?? fmt(chain.opening), closing: fmt(chain.closing) };
  }
  return { ...checks, bounds, flags };
}
