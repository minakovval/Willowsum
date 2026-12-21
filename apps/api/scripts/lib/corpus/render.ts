import type {
  Column,
  CsvLayout,
  Digits,
  Expected,
  NumberStyle,
  Operation,
  Profile,
  Statement,
} from "./model.ts";
import { representable } from "./encode.ts";
import { HELD_OUT } from "./profiles.ts";
import { describe } from "./texts.ts";

/** A seeded generator (mulberry32): the same key gives the same file on every machine. */
function seeded(key: string): () => number {
  let h = 2166136261;
  for (const ch of key) h = Math.imul(h ^ ch.codePointAt(0)!, 16777619);
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const KINDS: readonly { kind: Operation["kind"]; sign: 1n | -1n; cents: [number, number] }[] = [
  { kind: "salary", sign: 1n, cents: [180_000, 320_000] },
  { kind: "card", sign: -1n, cents: [350, 4_500] },
  { kind: "card", sign: -1n, cents: [800, 12_000] },
  { kind: "utility", sign: -1n, cents: [3_000, 9_000] },
  { kind: "transfer-out", sign: -1n, cents: [10_000, 150_000] },
  { kind: "card", sign: -1n, cents: [350, 4_500] },
  { kind: "cash", sign: -1n, cents: [2_000, 20_000] },
  { kind: "transfer-in", sign: 1n, cents: [2_500, 60_000] },
  { kind: "card", sign: -1n, cents: [500, 25_000] },
  { kind: "refund", sign: 1n, cents: [500, 4_000] },
  { kind: "fee", sign: -1n, cents: [100, 900] },
  { kind: "card", sign: -1n, cents: [350, 4_500] },
];
/** Dates over a month boundary; days ≤ 12 and > 12 both occur, and two rows share a day. */
const DAYS = [
  "2025-10-28",
  "2025-10-30",
  "2025-11-03",
  "2025-11-03",
  "2025-11-07",
  "2025-11-12",
  "2025-11-14",
  "2025-11-18",
  "2025-11-21",
  "2025-11-25",
  "2025-11-30",
  "2025-12-04",
];

/** «0.32» or «160» → a rational [numerator, denominator]. */
function rational(text: string): [bigint, bigint] {
  const [whole, frac = ""] = text.split(".");
  return [BigInt(`${whole}${frac}`), 10n ** BigInt(frac.length)];
}

export function statementOf(profile: Profile): Statement {
  const random = seeded(profile.key);
  const [num, den] = rational(String(profile.magnitude));
  const scale = 10n ** BigInt(profile.minor);
  const round =
    profile.trap === "whole-units" ? scale : profile.minor === 0 && num / den >= 1000n ? 100n : 1n;
  const currencies = profile.currencies ?? [profile.currency];
  const operations: Operation[] = KINDS.map((k, i) => {
    const cents = BigInt(k.cents[0] + Math.floor(random() * (k.cents[1] - k.cents[0])));
    let minor = (cents * num * scale) / (100n * den);
    minor = (minor / round) * round;
    if (minor === 0n) minor = round;
    const currency = currencies[i % 4 === 3 ? 1 % currencies.length : 0]!;
    const hour = 8 + Math.floor(random() * 13);
    const minute = Math.floor(random() * 60);
    const second = Math.floor(random() * 60);
    // An own expense list holds only spends; a card's statement has no salary, only payments to the card.
    const kind: Operation["kind"] =
      profile.trap === "running-total" && k.sign > 0n
        ? "card"
        : profile.trap === "card-debt" && k.kind === "salary"
          ? "transfer-in"
          : k.kind;
    const description = describe(profile.texts, kind, i);
    return {
      date: profile.trap === "monthly-same-day" ? `2025-${String(i + 1).padStart(2, "0")}-05` : DAYS[i]!,
      time: [hour, minute, second].map((n) => String(n).padStart(2, "0")).join(":"),
      minor: (profile.trap === "running-total" ? -1n : k.sign) * minor,
      currency,
      description,
      counterparty: description.split(/\s+/).slice(-2).join(" "),
      kind,
    };
  });
  const sign = profile.trap === "card-debt" ? -1n : 1n;
  const opening =
    sign * ((BigInt(50_000 + Math.floor(random() * 400_000)) * num * scale) / (100n * den) / round) * round;
  const monthly = profile.trap === "monthly-same-day";
  return {
    profile,
    operations,
    opening,
    from: monthly ? "2025-01-01" : "2025-10-27",
    to: "2025-12-05",
    account: `${profile.country}00 9999 0000 1234 5678`,
  };
}

// ── numbers ──────────────────────────────────────────────────────────────────────────────────────────────────────────

const DIGIT_ZERO: Record<Digits, number> = {
  latn: 0x30,
  arab: 0x660,
  arabext: 0x6f0,
  deva: 0x966,
  beng: 0x9e6,
  thai: 0xe50,
  fullwidth: 0xff10,
};
export function toDigits(text: string, digits: Digits = "latn"): string {
  if (digits === "latn") return text;
  return text.replace(/[0-9]/g, (d) => String.fromCodePoint(DIGIT_ZERO[digits] + Number(d)));
}

function group(int: string, style: NumberStyle): string {
  const grouping = style.grouping ?? "3";
  if (grouping === "none" || style.group === "") return int;
  if (grouping === "indian" && int.length > 3) {
    const head = int.slice(0, -3);
    const tail = int.slice(-3);
    return `${head.replace(/\B(?=(\d{2})+(?!\d))/g, style.group)}${style.group}${tail}`;
  }
  return int.replace(/\B(?=(\d{3})+(?!\d))/g, style.group);
}

/** Decimal text of signed minor units: «-12.50». */
export function decimalOf(minor: bigint, scale: number): string {
  const negative = minor < 0n;
  const abs = (negative ? -minor : minor).toString().padStart(scale + 1, "0");
  const int = abs.slice(0, abs.length - scale);
  const frac = abs.slice(abs.length - scale);
  return `${negative ? "-" : ""}${int}${scale > 0 ? `.${frac}` : ""}`;
}

export function formatAmount(minor: bigint, profile: Profile, opts: { unsigned?: boolean } = {}): string {
  const style = profile.number;
  const scale = style.scale ?? profile.minor;
  const shift = scale - profile.minor;
  const adjusted = shift >= 0 ? minor * 10n ** BigInt(shift) : minor / 10n ** BigInt(-shift);
  const plain = decimalOf(adjusted < 0n ? -adjusted : adjusted, scale);
  const [int, frac] = plain.split(".");
  let body = `${group(int!, style)}${frac !== undefined ? `${style.decimal}${frac}` : ""}`;
  if (style.symbol) {
    const sp = style.symbol.space ? " " : "";
    body = style.symbol.before ? `${style.symbol.text}${sp}${body}` : `${body}${sp}${style.symbol.text}`;
  }
  body = toDigits(body, style.digits);
  const negative = minor < 0n && !opts.unsigned;
  switch (style.negative ?? "minus") {
    case "minus":
      return negative ? `-${body}` : body;
    case "unicode-minus":
      return negative ? `\u2212${body}` : body;
    case "paren":
      return negative ? `(${body})` : body;
    case "trailing":
      return negative ? `${body}-` : body;
    case "plus-minus":
      return opts.unsigned ? body : negative ? `-${body}` : `+${body}`;
    case "dr-cr":
      return opts.unsigned ? body : `${body} ${negative ? "Dr" : "Cr"}`;
    case "db-cr":
      return opts.unsigned ? body : `${body} ${negative ? "DB" : "CR"}`;
  }
}

// ── dates ────────────────────────────────────────────────────────────────────────────────────────────────────────────

export function formatDate(
  iso: string,
  profile: Pick<Profile, "date" | "calendar" | "locale" | "dateDigits">,
): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const when = new Date(Date.UTC(y, m - 1, d, 12));
  const calendar = profile.calendar ?? "gregory";
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat(`${profile.locale}-u-ca-${calendar}-nu-latn`, {
      timeZone: "UTC",
      era: "short",
      year: "numeric",
      month: "numeric",
      day: "numeric",
    })
      .formatToParts(when)
      .map((p) => [p.type, p.value]),
  ) as Record<string, string>;
  const year = parts.year ?? parts.relatedYear ?? String(y);
  const month = Number(parts.month);
  const day = Number(parts.day);
  const short = new Intl.DateTimeFormat(`${profile.locale}-u-ca-${calendar}`, {
    timeZone: "UTC",
    month: "short",
  }).format(when);
  const out = profile.date.replace(/ERA|YYYY|YY|Y|MMM|MM|M|DD|D/g, (t) => {
    switch (t) {
      case "ERA":
        return parts.era ?? "";
      case "YYYY":
        return year.padStart(4, "0");
      case "YY":
        return year.slice(-2);
      case "Y":
        return year;
      case "MMM":
        return short;
      case "MM":
        return String(month).padStart(2, "0");
      case "M":
        return String(month);
      case "DD":
        return String(day).padStart(2, "0");
      default:
        return String(day);
    }
  });
  return toDigits(out, profile.dateDigits);
}

// ── layouts ──────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Row {
  readonly op: Operation;
  readonly balance: bigint;
}

function rowsOf(s: Statement): { rows: Row[]; closing: bigint } {
  const balances = new Map<string, bigint>();
  const rows = s.operations.map((op) => {
    const before =
      balances.get(op.currency) ?? (op.currency === s.profile.currency ? s.opening : s.opening / 3n);
    balances.set(op.currency, before + op.minor);
    return { op, balance: before + op.minor };
  });
  return { rows, closing: balances.get(s.profile.currency) ?? s.opening };
}

function quoteCell(cell: string, layout: CsvLayout, textual: boolean): string {
  const needs = cell.includes(layout.delimiter) || cell.includes('"') || cell.includes("\n");
  const policy = layout.quote ?? "needed";
  if (policy === "all" || needs || (policy === "text" && textual)) return `"${cell.replace(/"/g, '""')}"`;
  return cell;
}

const TEXTUAL = new Set<Column>([
  "description",
  "counterparty",
  "reference",
  "category",
  "type",
  "currency",
  "indicator",
  "account",
  "account-type",
  "counter-iban",
]);

function csv(s: Statement): string {
  const p = s.profile;
  const layout = p.layout as CsvLayout;
  const { rows, closing } = rowsOf(s);
  const ordered = p.newestFirst ? [...rows].reverse() : rows;
  const debits = rows
    .filter((r) => r.op.minor < 0n && r.op.currency === p.currency)
    .reduce((a, r) => a - r.op.minor, 0n);
  const credits = rows
    .filter((r) => r.op.minor > 0n && r.op.currency === p.currency)
    .reduce((a, r) => a + r.op.minor, 0n);
  // An amount that holds the delimiter ("$4,127.25" in a comma file) is quoted, as a bank's export would.
  const cell = (v: string): string => (v.includes(layout.delimiter) ? `"${v}"` : v);
  const fill = (line: string): string =>
    line
      // A placeholder the template already quotes ("{closing}") is filled bare, or the quotes would double.
      .replace('"{opening}"', `"${formatAmount(s.opening, p)}"`)
      .replace('"{closing}"', `"${formatAmount(closing, p)}"`)
      .replace("{opening}", cell(formatAmount(s.opening, p)))
      .replace("{closing}", cell(formatAmount(closing, p)))
      .replace("{debits}", cell(formatAmount(debits, p, { unsigned: true })))
      .replace("{credits}", cell(formatAmount(credits, p, { unsigned: true })))
      .replace("{count}", toDigits(String(rows.length), p.number.digits))
      .replace("{from}", formatDate(s.from, p))
      .replace("{to}", formatDate(s.to, p))
      .replace("{account}", s.account)
      .replace("{currency}", p.currency);
  const zero = formatAmount(0n, p, { unsigned: true });
  // With a direction column (Af/Bij, S/H, 收/支, Cr/Dr) the amount is printed without a sign.
  const hasIndicator = layout.columns.some((c) => c.column === "indicator");
  const spent = new Map<Row, bigint>();
  let sum = 0n;
  for (const r of rows) spent.set(r, (sum += r.op.minor < 0n ? -r.op.minor : r.op.minor));
  const cellOf = (column: Column, r: Row): string => {
    const { op } = r;
    const abs = op.minor < 0n ? -op.minor : op.minor;
    const side = (want: boolean): string =>
      want ? formatAmount(abs, p, { unsigned: true }) : layout.emptySide === "zero" ? zero : "";
    switch (column) {
      case "date":
        return formatDate(op.date, p);
      case "value-date":
        return formatDate(op.date, p);
      case "datetime":
        return `${formatDate(op.date, p)} ${toDigits(op.time, p.dateDigits)}`;
      case "time":
        return toDigits(op.time, p.dateDigits);
      case "description":
        return op.description;
      case "counterparty":
        return op.counterparty;
      case "reference":
        return `REF${op.date.replace(/-/g, "")}${String(op.time).replace(/:/g, "")}`;
      case "category":
        return op.kind;
      case "type":
        return op.minor < 0n ? (layout.indicator?.out ?? "DEBIT") : (layout.indicator?.in ?? "CREDIT");
      // A card statement prints purchases as positive (they add to the debt); an own list prints spending unsigned.
      case "amount":
        return formatAmount(p.trap === "card-debt" ? -op.minor : op.minor, p, {
          unsigned: hasIndicator || p.trap === "running-total",
        });
      case "debit":
        return side(op.minor < 0n);
      case "credit":
        return side(op.minor > 0n);
      case "indicator":
        return op.minor < 0n ? layout.indicator!.out : layout.indicator!.in;
      // A card's debt is printed as a positive number.
      case "balance":
        return formatAmount(p.trap === "card-debt" ? -r.balance : r.balance, p);
      case "running-total":
        return formatAmount(spent.get(r)!, p);
      case "currency":
        return op.currency;
      case "account":
        return `00123-${s.account.slice(-7).replace(/ /g, "")}`;
      case "account-type":
        return "Chequing";
      case "counter-iban":
        return `${p.country}00TEST${String(1000000000n + r.op.minor * 7919n).slice(-10)}`;
    }
  };
  const lines: string[] = [];
  for (const line of layout.preamble ?? []) lines.push(fill(line));
  if (layout.header !== false)
    lines.push(layout.columns.map((c) => quoteCell(c.header, layout, true)).join(layout.delimiter));
  for (const r of ordered)
    lines.push(
      layout.columns
        .map((c) => quoteCell(cellOf(c.column, r), layout, TEXTUAL.has(c.column)))
        .join(layout.delimiter),
    );
  for (const line of layout.footer ?? []) lines.push(fill(line));
  return lines.join(p.eol ?? "\n") + (p.eol ?? "\n");
}

const compact = (iso: string): string => iso.replace(/-/g, "");
const xml = (t: string): string => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function ofx(s: Statement): string {
  const p = s.profile;
  const { rows, closing } = rowsOf(s);
  const dot = (m: bigint): string => decimalOf(m, p.minor);
  const tx = rows.map((r, i) =>
    [
      "<STMTTRN>",
      `<TRNTYPE>${r.op.minor < 0n ? "DEBIT" : "CREDIT"}`,
      `<DTPOSTED>${compact(r.op.date)}120000[-3:BRT]`,
      `<TRNAMT>${dot(r.op.minor)}`,
      `<FITID>${compact(r.op.date)}${String(i + 1).padStart(4, "0")}`,
      `<MEMO>${r.op.description}`,
      "</STMTTRN>",
    ].join("\n"),
  );
  return [
    "OFXHEADER:100",
    "DATA:OFXSGML",
    "VERSION:102",
    "SECURITY:NONE",
    "ENCODING:USASCII",
    "CHARSET:1252",
    "COMPRESSION:NONE",
    "OLDFILEUID:NONE",
    "NEWFILEUID:NONE",
    "",
    "<OFX>",
    "<BANKMSGSRSV1>",
    "<STMTTRNRS>",
    "<TRNUID>1",
    "<STMTRS>",
    `<CURDEF>${p.currency}`,
    "<BANKACCTFROM>",
    "<BANKID>0999",
    "<ACCTID>99990000",
    "<ACCTTYPE>CHECKING",
    "</BANKACCTFROM>",
    "<BANKTRANLIST>",
    `<DTSTART>${compact(s.from)}`,
    `<DTEND>${compact(s.to)}`,
    ...tx,
    "</BANKTRANLIST>",
    "<LEDGERBAL>",
    `<BALAMT>${dot(closing)}`,
    `<DTASOF>${compact(s.to)}`,
    "</LEDGERBAL>",
    "</STMTRS>",
    "</STMTTRNRS>",
    "</BANKMSGSRSV1>",
    "</OFX>",
    "",
  ].join(p.eol ?? "\r\n");
}

function qif(s: Statement): string {
  const p = s.profile;
  const { rows } = rowsOf(s);
  const out = ["!Type:Bank"];
  for (const r of rows)
    out.push(`D${formatDate(r.op.date, p)}`, `T${formatAmount(r.op.minor, p)}`, `P${r.op.description}`, "^");
  return out.join(p.eol ?? "\n") + (p.eol ?? "\n");
}

function mt940(s: Statement): string {
  const p = s.profile;
  const { rows, closing } = rowsOf(s);
  const yymmdd = (iso: string): string => compact(iso).slice(2);
  const amt = (m: bigint): string =>
    decimalOf(m < 0n ? -m : m, p.minor).replace(".", ",") + (p.minor === 0 ? "," : "");
  const dc = (m: bigint): string => (m < 0n ? "D" : "C");
  const out = [
    ":20:STARTUMSE",
    ":25:99990000/0012345678",
    ":28C:00001/001",
    `:60F:${dc(s.opening)}${yymmdd(s.from)}${p.currency}${amt(s.opening)}`,
  ];
  for (const r of rows) {
    out.push(
      `:61:${yymmdd(r.op.date)}${compact(r.op.date).slice(4)}${dc(r.op.minor)}${amt(r.op.minor)}NTRFNONREF`,
    );
    out.push(`:86:${r.op.description}`);
  }
  out.push(`:62F:${dc(closing)}${yymmdd(s.to)}${p.currency}${amt(closing)}`, "-");
  return out.join("\r\n") + "\r\n";
}

function camt053(s: Statement): string {
  const p = s.profile;
  const { rows, closing } = rowsOf(s);
  const abs = (m: bigint): string => decimalOf(m < 0n ? -m : m, p.minor);
  const ind = (m: bigint): string => (m < 0n ? "DBIT" : "CRDT");
  const bal = (code: string, m: bigint, date: string): string =>
    `      <Bal><Tp><CdOrPrtry><Cd>${code}</Cd></CdOrPrtry></Tp><Amt Ccy="${p.currency}">${abs(m)}</Amt><CdtDbtInd>${ind(m)}</CdtDbtInd><Dt><Dt>${date}</Dt></Dt></Bal>`;
  const entries = rows.map(
    (r) =>
      `      <Ntry><Amt Ccy="${r.op.currency}">${abs(r.op.minor)}</Amt><CdtDbtInd>${ind(r.op.minor)}</CdtDbtInd><Sts><Cd>BOOK</Cd></Sts><BookgDt><Dt>${r.op.date}</Dt></BookgDt><ValDt><Dt>${r.op.date}</Dt></ValDt><NtryDtls><TxDtls><RmtInf><Ustrd>${xml(r.op.description)}</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>`,
  );
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08">',
    "  <BkToCstmrStmt>",
    "    <GrpHdr><MsgId>SYNTH-0001</MsgId><CreDtTm>2025-12-05T18:00:00</CreDtTm></GrpHdr>",
    "    <Stmt>",
    "      <Id>SYNTH-STMT-1</Id>",
    `      <Acct><Id><IBAN>${s.profile.country}0099990000123456789</IBAN></Id><Ccy>${p.currency}</Ccy></Acct>`,
    bal("OPBD", s.opening, s.from),
    bal("CLBD", closing, s.to),
    ...entries,
    "    </Stmt>",
    "  </BkToCstmrStmt>",
    "</Document>",
    "",
  ].join("\n");
}

export function render(s: Statement): string {
  switch (s.profile.layout.kind) {
    case "csv":
      return csv(s);
    case "ofx":
      return ofx(s);
    case "qif":
      return qif(s);
    case "mt940":
      return mt940(s);
    case "camt053":
      return camt053(s);
    default:
      throw new Error(`no renderer for ${s.profile.layout.kind}`);
  }
}

/** Every row is in the account currency's minor units; a multi-currency profile names currencies of the same scale. */
export function expectedOf(s: Statement): Expected {
  const p = s.profile;
  const { rows, closing } = rowsOf(s);
  const ordered = p.newestFirst ? [...rows].reverse() : rows;
  return {
    key: p.key,
    country: p.country,
    region: p.region,
    locale: p.locale,
    format: p.layout.kind,
    encoding: p.encoding,
    accountCurrency: p.currency,
    multiCurrency: (p.currencies?.length ?? 1) > 1,
    heldOut: HELD_OUT.has(p.key),
    nuances: p.nuances,
    source: p.source,
    opening: decimalOf(s.opening, p.minor),
    closing: decimalOf(closing, p.minor),
    rows: ordered.map((r) => ({
      date: r.op.date,
      amount: decimalOf(r.op.minor, p.minor),
      currency: r.op.currency,
      // As the bytes hold it: «» in a code page without them is printed as plain quotes.
      description: representable(r.op.description, p.encoding),
    })),
  };
}

export const EXTENSION: Record<string, string> = {
  csv: "csv",
  ofx: "ofx",
  qif: "qif",
  mt940: "sta",
  camt053: "xml",
};
