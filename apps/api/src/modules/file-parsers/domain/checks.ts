import { currencyInfo, Decimal as KernelDecimal, isCurrencyCode } from "@willowsum/domain-kernel";
import type { StatementEvent, StatementEvents } from "./events.ts";
import type { DeclaredFigures } from "./figures.ts";

/**
 * The statement checked against its own figures (IMP-05@PoC FR 1, EC1): each check is «перевірено» (`verified`),
 * «розбіжність» (`mismatch`) or «не перевірялося» (`not-checked`), with the declared value, the computed value and
 * the difference (declared − computed). Amounts are exact decimals formatted to the currency's scale (JPY 0, KWD 3,
 * crypto up to 18) and never rounded: a value with more decimals keeps them. Codes, never sentences: the client words
 * them. Pure and deterministic.
 */
export const CHECK_KINDS = [
  "opening-balance",
  "closing-balance",
  "balance-equation",
  "debit-total",
  "credit-total",
  "operations",
  "period",
  "balance-chain",
] as const;
export type CheckKind = (typeof CHECK_KINDS)[number];
export type CheckStatus = "verified" | "mismatch" | "not-checked";

export interface ControlCheck {
  readonly kind: CheckKind;
  readonly status: CheckStatus;
  readonly declared: string | null;
  readonly computed: string | null;
  readonly difference: string | null;
  /** `balance-chain`: the first row where the chain breaks, from 1, and how many links break. */
  readonly row?: number;
  readonly breaks?: number;
  /** `balance-chain` of a statement in several currencies (IMP-02 FR 7): the series this check is for. */
  readonly currency?: string;
}

/** What the next statement of the account is compared with (FR 3): the dates and the balances at both ends. */
export interface StatementBounds {
  readonly start: string | null;
  readonly end: string | null;
  readonly opening: string | null;
  readonly closing: string | null;
  readonly currency: string | null;
  /**
   * IMP-17@poc FR 3 (#2492): the file does not show that the closing balance is money of the account (a card's
   * unconfirmed debt, or a balance that may be a debt or a running total): it is offered and recorded as none.
   */
  readonly balanceUnclear?: true;
  /**
   * IMP-08@main-flows FR 8: the balance after the last row where `closing` is null. It proves nothing about the file: it
   * is offered for a new account alone, never compared, recorded or set on an account the space has.
   */
  readonly closingOfRows?: string;
  /** IMP-08@main-flows FR 8: the engine read no balance beside any row and no closing one; absent — not told. */
  readonly noBalances?: true;
  /**
   * IMP-08@main-flows FR 8: the file has a «в обробці» row with an amount. «in-closing» — the file's own equation shows
   * that `closing` holds such rows; «outside» — nothing shows it. Absent — no such row, or recorded before the mark.
   */
  readonly pendingRows?: "in-closing" | "outside";
  /** ENG-07@engine FR 12: `closing` is the figure the person typed: no evidence for another file. */
  readonly closingEntered?: true;
  /**
   * IMP-08@main-flows FR 21: the balance before the operations of the last day (`end`) — what a next statement which
   * repeats that day opens with. Absent — not known (also in checks recorded before it was kept).
   */
  readonly beforeLastDay?: string;
  /** The amounts of the operations of the first day (`start`) and of the last one (`end`): a repeated day is told by them. */
  readonly firstDayAmounts?: readonly string[];
  readonly lastDayAmounts?: readonly string[];
}

export interface ControlResult {
  readonly currency: string | null;
  readonly checks: readonly ControlCheck[];
  readonly bounds: StatementBounds;
  /** Rows (from 1) whose sign the balance chain confirms (FR 5, the strongest basis). */
  readonly chainRows: ReadonlySet<number>;
  /** The statement's debit and credit totals agree with the rows (FR 5, the second basis). */
  readonly totalsVerified: boolean;
  /** «Opening + rows = closing» holds against a printed balance; like the chain, it ties columns, not directions. */
  readonly equationVerified: boolean;
  /**
   * The balance starts from zero, as a running total does (#2487): the declared opening balance is zero, or the oldest
   * printed balance is the sum of the amounts up to it (also where a row has no balance and there is no chain).
   */
  readonly startsAtZero: boolean;
}

/**
 * The checks add what the file prints, whatever its size: a cell of up to 64 characters (`VALUE_CELL_CHARS`) is below
 * 1e64 with at most 18 decimals, and 20 000 rows of them sum below 1e69 — 87 significant digits. The kernel's 60
 * (NUMERIC(38,18)) would round such a sum, and a file that does not add up would be «перевірено».
 */
const Decimal = KernelDecimal.clone({ precision: 120 });
type Decimal = InstanceType<typeof Decimal>;

const zero = new Decimal("0");
const scaleOf = (text: string): number => (text.includes(".") ? text.length - text.indexOf(".") - 1 : 0);

/** The currency's scale, or the widest printed one when the currency is not known. */
function formatter(currency: string | null, printed: readonly string[]): (d: Decimal) => string {
  const scale =
    currency !== null && isCurrencyCode(currency)
      ? currencyInfo(currency).minorUnits
      : printed.reduce((widest, text) => Math.max(widest, scaleOf(text)), 0);
  return (d) => (d.isZero() ? zero : d).toFixed(Math.max(scale, d.decimalPlaces()));
}

function compare(
  kind: CheckKind,
  declared: Decimal | null,
  computed: Decimal | null,
  fmt: (d: Decimal) => string,
): ControlCheck {
  if (declared === null || computed === null)
    return {
      kind,
      status: "not-checked",
      declared: declared && fmt(declared),
      computed: computed && fmt(computed),
      difference: null,
    };
  const difference = declared.minus(computed);
  return {
    kind,
    status: difference.isZero() ? "verified" : "mismatch",
    declared: fmt(declared),
    computed: fmt(computed),
    difference: fmt(difference),
  };
}

const dec = (text: string | null): Decimal | null => (text === null ? null : new Decimal(text));

interface Link {
  readonly event: StatementEvent;
  readonly amount: Decimal;
  readonly balance: Decimal;
  /**
   * IMP-02 FR 11, EC2: half a minor unit of the link's currency — set only when its amount has more decimals than that
   * fiat currency allows and its balance is rounded to the currency's (the bank rounded); null — the link must hold
   * exactly.
   */
  readonly half: Decimal | null;
}

/**
 * The link's tolerance (see `Link.half`): the bank printed an amount with more decimals than the currency has and a
 * balance rounded to the currency's own (the rounding is what the half unit covers). None for a currency that is not
 * settled or a crypto one, and none where the balance is as precise as the amount (a difference there is a break).
 */
function halfUnit(currency: string | null, amount: Decimal, balance: Decimal): Decimal | null {
  if (currency === null || !isCurrencyCode(currency)) return null;
  const info = currencyInfo(currency);
  if (info.kind === "crypto") return null;
  if (amount.decimalPlaces() <= info.minorUnits || balance.decimalPlaces() > info.minorUnits) return null;
  return new Decimal("10").pow(-info.minorUnits).div(2);
}

/**
 * The order of the chain through rows given oldest first (FR 1, AC «ланцюжок залишків у будь-якому порядку рядків»):
 * rows of one day may be printed in any order — a bank prints operations of the same moment as it likes (#698 owner
 * report). Each row of a day is a link from the balance before it (balance − amount) to its balance; the day is put
 * in an order that walks every link once from the balance reached so far (`dayPath`), so a purchase and its refund
 * of the same moment never dead-end the walk where a path through all the rows exists (#703 money check). Where no
 * such path exists (a real break), each next row is the first one, in the printed order, whose balance before it is
 * the balance reached so far, and the rest of the run keeps its printed order (the chain breaks there, as printed).
 * The printed order is kept wherever its links hold; equal rows keep their printed order. Linear per day.
 */
function chainOrder(links: readonly Link[]): Link[] {
  const ordered: Link[] = [];
  const key = (d: Decimal) => d.toFixed();
  const before = (l: Link) => l.balance.minus(l.amount);
  let i = 0;
  while (i < links.length) {
    const day = links[i]!.event.date;
    let j = i + 1;
    while (day !== null && j < links.length && links[j]!.event.date === day) j += 1;
    const rest = links.slice(i, j);
    i = j;
    // Linear per day (#703 round 1): the rows by the balance before them, each list in printed order.
    const byBefore = new Map<string, number[]>();
    rest.forEach((l, k) => {
      const at = key(before(l));
      const list = byBefore.get(at);
      if (list) list.push(k);
      else byBefore.set(at, [k]);
    });
    const used = new Array<boolean>(rest.length).fill(false);
    const take = (k: number) => {
      used[k] = true;
      ordered.push(rest[k]!);
      return rest[k]!.balance;
    };
    let reached = ordered.at(-1)?.balance ?? null;
    let start = -1;
    if (reached === null) {
      // The first day: it starts at the row no other row of the day leads to (else as printed).
      const balances = new Map<string, number>();
      for (const l of rest) balances.set(key(l.balance), (balances.get(key(l.balance)) ?? 0) + 1);
      const ledTo = (l: Link) => (balances.get(key(before(l))) ?? 0) - (l.balance.eq(before(l)) ? 1 : 0) > 0;
      start = Math.max(
        0,
        rest.findIndex((l) => !ledTo(l)),
      );
    }
    // A walk through every link starts where one more link leaves than arrives (out − in = 1); with none (every
    // balance balanced, a cycle) it may start anywhere, here at the row chosen above.
    let from = reached;
    if (from === null) {
      const surplus = new Map<string, number>();
      for (const l of rest) {
        surplus.set(key(before(l)), (surplus.get(key(before(l))) ?? 0) + 1);
        surplus.set(key(l.balance), (surplus.get(key(l.balance)) ?? 0) - 1);
      }
      const first = rest.find((l) => surplus.get(key(before(l))) === 1);
      from = first ? before(first) : before(rest[start]!);
    }
    const path = dayPath(rest, byBefore, from);
    if (path) {
      for (const k of path) ordered.push(rest[k]!);
      continue;
    }
    if (reached === null) reached = take(start);
    for (let left = rest.length - used.filter(Boolean).length; left > 0; left -= 1) {
      const list = byBefore.get(key(reached!));
      while (list && list.length > 0 && used[list[0]!]) list.shift();
      if (!list || list.length === 0) {
        rest.forEach((l, k) => {
          if (!used[k]) ordered.push(l);
        });
        break;
      }
      reached = take(list.shift()!);
    }
  }
  return ordered;
}

/**
 * A walk through every row of one day, each once, from the balance `from` (Hierholzer's algorithm on the links
 * balance before → balance after): the rows' indices in the walk's order, or null where no such walk exists. Each
 * balance's rows are tried in the printed order, so a printed order whose links hold comes back as it is. Linear in
 * the day's rows. `byBefore` lists each balance's rows in the printed order (read, not changed).
 */
function dayPath(rest: readonly Link[], byBefore: ReadonlyMap<string, readonly number[]>, from: Decimal) {
  const key = (d: Decimal) => d.toFixed();
  const next = new Map<string, number>();
  // Each entry: the balance reached and the row that reached it (-1 — the start).
  const stack: { at: string; row: number }[] = [{ at: key(from), row: -1 }];
  const walk: number[] = [];
  while (stack.length > 0) {
    const top = stack[stack.length - 1]!;
    const list = byBefore.get(top.at);
    const k = next.get(top.at) ?? 0;
    if (list && k < list.length) {
      next.set(top.at, k + 1);
      stack.push({ at: key(rest[list[k]!]!.balance), row: list[k]! });
    } else {
      stack.pop();
      if (top.row >= 0) walk.push(top.row);
    }
  }
  if (walk.length !== rest.length) return null;
  walk.reverse();
  // A walk that uses every row is a path only where each row starts where the one before it ended.
  let at = from;
  for (const k of walk) {
    const l = rest[k]!;
    if (!l.balance.minus(l.amount).eq(at)) return null;
    at = l.balance;
  }
  return walk;
}

/**
 * The balance chain (FR 1): every row's balance is the previous one plus its amount. Statements print the newest row
 * first or last: the direction with fewer breaks is taken (ties by the dates); rows of one day follow the chain
 * (`chainOrder`). The opening and the closing balance follow from the chain's ends. A chain that holds over amounts that
 * are all zero proves nothing (#2327): it confirms no row.
 */
function chainOf(links: readonly Link[], declaredOpening: Decimal | null) {
  const walk = (oldestFirst: readonly Link[]) => {
    const order = chainOrder(oldestFirst);
    const ok = order.map(
      (l, k) =>
        k === 0 ||
        order[k - 1]!.balance.plus(l.amount)
          .minus(l.balance)
          .abs()
          .lte(l.half ?? zero),
    );
    return { order, ok, breaks: ok.filter((x) => !x).length };
  };
  const forward = walk(links);
  const reverse = walk([...links].reverse());
  const first = links[0]?.event.date;
  const last = links[links.length - 1]?.event.date;
  const reversed =
    reverse.breaks < forward.breaks ||
    (reverse.breaks === forward.breaks && !!first && !!last && first > last);
  const { order, ok, breaks } = reversed ? reverse : forward;
  const oldest = order[0];
  const newest = order[order.length - 1];
  const opening = oldest ? oldest.balance.minus(oldest.amount) : null;
  const idle = breaks === 0 && order.every((l) => l.amount.isZero());
  const confirmed = new Set<number>();
  if (!idle)
    order.forEach((l, k) => {
      // The oldest row's link is to the opening balance: only a declared one confirms it.
      if (k === 0 ? declaredOpening !== null && opening !== null && declaredOpening.eq(opening) : ok[k])
        confirmed.add(l.event.row);
    });
  const broken = ok.findIndex((x) => !x);
  return {
    opening,
    closing: newest ? newest.balance : null,
    confirmed,
    breaks,
    idle,
    broken:
      broken > 0
        ? { link: order[broken]!, expected: order[broken - 1]!.balance.plus(order[broken]!.amount) }
        : null,
  };
}

/**
 * Whether the oldest printed balance of rows in one currency is the sum of the amounts up to it (within the bank's
 * rounding, `halfUnit`). The oldest end is told by the dates; where they do not tell, either end counts. A row without
 * a date beside dated ones («Total» under the table) is no operation of the column. Linear.
 */
function runsFromZero(ops: readonly StatementEvent[]): boolean {
  // Rows that are all zero say nothing of the column, as an idle chain (#2327).
  if (ops.every((e) => new Decimal(e.legs[0]!.amount).isZero())) return false;
  const dated = ops.filter((e) => e.date !== null);
  const rows = dated.length > 0 ? dated : ops;
  const from = (oldestFirst: readonly StatementEvent[]): boolean => {
    let sum = zero;
    for (const e of oldestFirst) {
      sum = sum.plus(e.legs[0]!.amount);
      if (e.balance === null) continue;
      const balance = new Decimal(e.balance);
      return sum
        .minus(balance)
        .abs()
        .lte(halfUnit(e.legs[0]!.currency, sum, balance) ?? zero);
    }
    return false;
  };
  const first = rows[0]?.date ?? "";
  const last = rows.at(-1)?.date ?? "";
  return (first <= last && from(rows)) || (first >= last && from([...rows].reverse()));
}

const DAY_AMOUNTS_MAX = 200;

export function checkControls(figures: DeclaredFigures, statement: StatementEvents): ControlResult {
  const events = statement.events;
  const currencies = statement.currencies;
  const currency = figures.currency ?? (currencies.length === 1 ? currencies[0]! : null);
  // A batch in several currencies has no one sum: its sum checks are not made.
  const single = currencies.length <= 1 && (currencies.length === 0 || currencies[0] === currency);
  // IMP-01 FR 16: a row the bank marked «Невдала» moved no money — the balances and totals of the statement leave it out.
  const counted = events.filter((e) => e.bankStatus !== "failed");
  const ops = counted.filter((e) => e.legs.length > 0);
  const printed = [
    ...ops.map((e) => e.legs[0]!.amount),
    ...ops.flatMap((e) => (e.balance === null ? [] : [e.balance])),
    ...[figures.opening, figures.closing, figures.debitTotal, figures.creditTotal].filter(
      (v): v is string => v !== null,
    ),
  ];
  const fmt = formatter(currency, printed);
  const amounts = ops.map((e) => new Decimal(e.legs[0]!.amount));
  const sum = amounts.reduce((a, b) => a.plus(b), zero);
  const debits = amounts.filter((a) => a.isNegative()).reduce((a, b) => a.plus(b.abs()), zero);
  const credits = amounts.filter((a) => a.isPositive() && !a.isZero()).reduce((a, b) => a.plus(b), zero);

  const declaredOpening = dec(figures.opening);
  const declaredClosing = dec(figures.closing);
  // The chain needs every operation's balance.
  const withBalance = ops.filter((e) => e.balance !== null);
  const chainable = single && ops.length > 0 && withBalance.length === ops.length;
  const linkOf = (e: StatementEvent): Link => {
    const amount = new Decimal(e.legs[0]!.amount);
    const balance = new Decimal(e.balance!);
    return { event: e, amount, balance, half: halfUnit(e.legs[0]!.currency, amount, balance) };
  };
  const chain = chainable ? chainOf(ops.map(linkOf), declaredOpening) : null;
  // IMP-02 FR 7: a statement in several currencies is checked as one series per currency; its opening balance and
  // closing balance belong to the statement's currency only.
  const series: { currency: string; count: number; chain: ReturnType<typeof chainOf> }[] = [];
  if (!single) {
    const byCurrency = new Map<string, StatementEvent[]>();
    for (const e of ops) {
      const code = e.legs[0]!.currency;
      if (code !== null) byCurrency.set(code, [...(byCurrency.get(code) ?? []), e]);
    }
    for (const [code, list] of [...byCurrency].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      if (list.every((e) => e.balance !== null))
        series.push({
          currency: code,
          count: list.length,
          chain: chainOf(list.map(linkOf), code === currency ? declaredOpening : null),
        });
  }
  // The ends of an idle chain are not the equation's to prove (the bounds of the history still take them).
  const proven = chain?.idle ? null : chain;
  const opening = declaredOpening ?? chain?.opening ?? null;
  const closing = declaredClosing ?? chain?.closing ?? null;
  const unreadable = counted.some((e) => e.legs.length === 0);
  const rowsSum = single && !unreadable ? sum : null;
  const checks: ControlCheck[] = [
    compare("opening-balance", declaredOpening, chain?.opening ?? null, fmt),
    compare("closing-balance", declaredClosing, chain?.closing ?? null, fmt),
    compare(
      "balance-equation",
      declaredClosing ?? proven?.closing ?? null,
      (declaredOpening ?? proven?.opening ?? null) === null || rowsSum === null
        ? null
        : (declaredOpening ?? proven!.opening!).plus(rowsSum),
      fmt,
    ),
    compare("debit-total", dec(figures.debitTotal), single && !unreadable ? debits : null, fmt),
    compare("credit-total", dec(figures.creditTotal), single && !unreadable ? credits : null, fmt),
  ];
  const operations = figures.operations;
  checks.push({
    kind: "operations",
    status: operations === null ? "not-checked" : operations === events.length ? "verified" : "mismatch",
    declared: operations === null ? null : String(operations),
    computed: String(events.length),
    difference: operations === null ? null : String(operations - events.length),
  });
  const dates = events.flatMap((e) => (e.date === null ? [] : [e.date])).sort();
  const span = dates.length > 0 ? { from: dates[0]!, to: dates[dates.length - 1]! } : null;
  const period = figures.period;
  checks.push({
    kind: "period",
    status:
      period === null || span === null
        ? "not-checked"
        : span.from >= period.from && span.to <= period.to
          ? "verified"
          : "mismatch",
    declared: period && `${period.from}/${period.to}`,
    computed: span && `${span.from}/${span.to}`,
    difference: null,
  });
  const chainCheck = (
    c: ReturnType<typeof chainOf> | null,
    count: number,
    format: (d: Decimal) => string,
    code?: string,
  ): ControlCheck => {
    const tag = code === undefined ? {} : { currency: code };
    if (c === null || count < 2 || c.idle)
      return {
        kind: "balance-chain",
        status: "not-checked",
        declared: null,
        computed: null,
        difference: null,
        ...tag,
      };
    if (c.broken === null)
      return {
        kind: "balance-chain",
        status: "verified",
        declared: null,
        computed: null,
        difference: null,
        ...tag,
      };
    const { link, expected } = c.broken;
    return {
      ...compare("balance-chain", link.balance, expected, format),
      row: link.event.row,
      breaks: c.breaks,
      ...tag,
    };
  };
  const serial = series.filter((x) => x.count >= 2);
  if (single || serial.length === 0) checks.push(chainCheck(chain, ops.length, fmt));
  else
    for (const x of serial)
      checks.push(chainCheck(x.chain, x.count, formatter(x.currency, printed), x.currency));
  const status = (kind: CheckKind) => checks.find((c) => c.kind === kind)!.status;
  // Rows that sum to zero satisfy the equation under either sign: it confirms none then.
  const equationFromStatement =
    status("balance-equation") === "verified" &&
    (declaredOpening !== null || declaredClosing !== null) &&
    !sum.isZero();
  const end = period?.to ?? span?.to ?? null;
  // Only of a statement that adds up: one currency, every operation read and dated, no balance control failed.
  const lastDayKnown =
    closing !== null &&
    end !== null &&
    rowsSum !== null &&
    ops.every((e) => e.date !== null) &&
    !checks.some((c) => c.status === "mismatch" && /balance/.test(c.kind));
  const beforeLastDay = lastDayKnown
    ? ops.reduce((a, e) => (e.date! >= end ? a.minus(e.legs[0]!.amount) : a), closing)
    : null;
  const start = period?.from ?? span?.from ?? null;
  // The equation adds the «в обробці» rows, so a verified one shows that the closing balance holds them.
  const pendingRows = ops.some((e) => e.bankStatus === "processing")
    ? status("balance-equation") === "verified"
      ? ("in-closing" as const)
      : ("outside" as const)
    : undefined;
  // Kept only up to DAY_AMOUNTS_MAX operations a day: the worker's answer is bounded; more — not known.
  const amountsOf = (on: readonly StatementEvent[]) => {
    return beforeLastDay === null || on.length > DAY_AMOUNTS_MAX
      ? undefined
      : on.map((e) => fmt(new Decimal(e.legs[0]!.amount)));
  };
  const firstDayAmounts = amountsOf(ops.filter((e) => e.date === start));
  // The same operations `beforeLastDay` takes off the closing balance: of `end` and after it.
  const lastDayAmounts = amountsOf(ops.filter((e) => end !== null && e.date !== null && e.date >= end));
  return {
    currency,
    checks,
    bounds: {
      start,
      end,
      ...(beforeLastDay === null ? {} : { beforeLastDay: fmt(beforeLastDay) }),
      ...(firstDayAmounts ? { firstDayAmounts } : {}),
      ...(lastDayAmounts ? { lastDayAmounts } : {}),
      opening: opening && fmt(opening),
      closing: closing && fmt(closing),
      currency,
      ...(pendingRows && { pendingRows }),
    },
    chainRows: new Set([...(chain?.confirmed ?? []), ...series.flatMap((x) => [...x.chain.confirmed])]),
    totalsVerified: status("debit-total") === "verified" && status("credit-total") === "verified",
    equationVerified: equationFromStatement,
    startsAtZero:
      declaredOpening?.isZero() === true ||
      [chain, ...series.map((x) => x.chain)].some((x) => x !== null && !x.idle && !!x.opening?.isZero()) ||
      [...new Set(ops.map((e) => e.legs[0]!.currency))].some((code) =>
        runsFromZero(ops.filter((e) => e.legs[0]!.currency === code)),
      ),
  };
}

// ——— History (FR 3, AC2, EC2) ———

export type HistoryStatus = "continuous" | "gap" | "overlap" | "unknown";

export interface HistoryGap {
  readonly status: HistoryStatus;
  /** `gap`: the days no statement covers; `overlap`: the days both cover. Null — none (or not known). */
  readonly range: { readonly from: string; readonly to: string } | null;
  readonly previousClosing: string | null;
  readonly newOpening: string | null;
  /** New opening − previous closing, in `currency`; null — a balance is not known or the currencies differ. */
  readonly difference: string | null;
  readonly currency: string | null;
}

const ISO = /^\d{4}-\d{2}-\d{2}$/;
/** The ISO date `days` after `date` (calendar arithmetic, no clock). */
function addDays(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/**
 * The new statement against the previous statement of the same account (FR 3): «безперервно» (the day after and the
 * same balance), «розрив» (days missing, or the next day with another balance), «перекриття» (the new one starts on or
 * before the previous end; duplicates go to the dedup rules, EC2), «невідомо» (no previous statement or no dates).
 */
export function historyGap(
  previous: Pick<StatementBounds, "end" | "closing" | "currency" | "closingEntered"> | null,
  next: Pick<StatementBounds, "start" | "opening" | "currency">,
): HistoryGap {
  const sameCurrency = previous !== null && previous.currency === next.currency;
  const closing = previous?.closingEntered ? null : (previous?.closing ?? null);
  const fmt = formatter(next.currency, [closing ?? "", next.opening ?? ""]);
  const difference =
    sameCurrency && closing !== null && next.opening !== null
      ? new Decimal(next.opening).minus(closing)
      : null;
  const base = {
    previousClosing: closing,
    newOpening: next.opening,
    difference: difference && fmt(difference),
    currency: next.currency,
  };
  if (!previous?.end || !next.start || !ISO.test(previous.end) || !ISO.test(next.start))
    return { status: "unknown", range: null, ...base };
  if (next.start <= previous.end)
    return { status: "overlap", range: { from: next.start, to: previous.end }, ...base };
  const dayAfter = addDays(previous.end, 1);
  if (next.start > dayAfter)
    return { status: "gap", range: { from: dayAfter, to: addDays(next.start, -1) }, ...base };
  return { status: difference !== null && !difference.isZero() ? "gap" : "continuous", range: null, ...base };
}
