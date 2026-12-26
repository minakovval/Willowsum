// The contents of each table as the readers give it: behaviour, not the text of their source (ENG-12 FR 6).
import { knownCurrencies } from "@willowsum/domain-kernel";
import {
  buddhistYear,
  eraYear,
  HIJRI_TABLE,
  hijriToIso,
  JALALI_RANGE,
  jalaliToIso,
  minguoYear,
} from "../../calendars.ts";
import { latinDigits } from "../../values.ts";
import type { ReferenceTableName } from "./tables.ts";
import type { Rows } from "./diff.test-helper.ts";

/** Above it Unicode has no decimal digits. */
const LAST_DIGIT_PLANE_END = 0x1ffff;
const ERA_NAMES = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ", "明治", "大正", "昭和", "平成", "令和"];

const years = ({ first, last }: { readonly first: number; readonly last: number }): number[] =>
  Array.from({ length: last - first + 1 }, (_, i) => first + i);

function currencies(crypto: boolean): Rows {
  return Object.fromEntries(
    knownCurrencies()
      .filter((c) => (c.kind === "crypto") === crypto)
      .map((c) => [c.code, c.kind === "metal" ? `${c.minorUnits} metal` : String(c.minorUnits)]),
  );
}

/** «U+0660: 0123456789»: the first code point of a script and the digits read from it on. */
function digits(): Rows {
  const rows: Record<string, string> = {};
  for (let code = 0x80; code <= LAST_DIGIT_PLANE_END; code++) {
    const read = latinDigits(String.fromCodePoint(code));
    if (!/^\d$/.test(read)) continue;
    const zero = `U+${(code - Number(read)).toString(16).toUpperCase().padStart(4, "0")}`;
    rows[zero] = (rows[zero] ?? "") + read;
  }
  return rows;
}

/** The first day of the table, then twelve months of a year as three hexadecimal digits: 1 — thirty days. */
function hijri(): Rows {
  const month = (y: number, m: number) => (hijriToIso(y, m, 30) === null ? "0" : "1");
  const bits = (y: number) => Array.from({ length: 12 }, (_, i) => month(y, i + 1)).join("");
  return {
    start: String(hijriToIso(HIJRI_TABLE.first, 1, 1)),
    ...Object.fromEntries(
      years(HIJRI_TABLE).map((y) => [String(y), parseInt(bits(y), 2).toString(16).padStart(3, "0")]),
    ),
  };
}

/** The first day of the table, then 1 for a leap year. */
function jalali(): Rows {
  return {
    start: String(jalaliToIso(JALALI_RANGE.first, 1, 1)),
    ...Object.fromEntries(
      years(JALALI_RANGE).map((y) => [String(y), jalaliToIso(y, 12, 30) === null ? "0" : "1"]),
    ),
  };
}

function eras(): Rows {
  const known = ERA_NAMES.flatMap((era) => {
    const first = eraYear(era, 1);
    return first === null ? [] : [[era, String(first)]];
  });
  return {
    ...Object.fromEntries(known),
    buddhist: String(buddhistYear(0)),
    minguo: String(minguoYear(0)),
  };
}

export const readContents = (): Readonly<Record<ReferenceTableName, Rows>> => ({
  currencies: currencies(false),
  crypto: currencies(true),
  digits: digits(),
  hijri: hijri(),
  jalali: jalali(),
  eras: eras(),
});
