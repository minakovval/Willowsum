import {
  checkPattern,
  type FileReading,
  type ParseRules,
  type ReadOptions,
  type StatementAnalysis,
} from "../../file-parsers/index.ts";
import {
  checkRecipe,
  recipePatterns,
  type Recipe,
  type RecipeCheck,
  type RecipeError,
} from "../domain/index.ts";

/**
 * A recipe checked whole (IMP-06@PoC FR 2, FR 3, FR 14): its schema and limits (domain), then each pattern against the
 * engine's safe dialect (file-parsers' `checkPattern`; the match itself runs only in the parse worker, #607 item 3) — UNSAFE_PATTERN with the rule it breaks, INVALID_PATTERN for
 * a malformed one — and each extraction's group against the pattern's groups.
 */
export function validateRecipe(input: unknown): RecipeCheck {
  const checked = checkRecipe(input);
  if (!checked.ok) return checked;
  const errors: RecipeError[] = [];
  const groups = new Map<string, number>();
  for (const { path, source } of recipePatterns(checked.recipe)) {
    const compiled = checkPattern(source);
    if (compiled.ok) groups.set(path, compiled.groups);
    else if (compiled.issue === "syntax") errors.push({ code: "INVALID_PATTERN", path });
    else errors.push({ code: "UNSAFE_PATTERN", path, reason: compiled.issue });
  }
  checked.recipe.extract?.forEach((rule, i) => {
    const available = groups.get(`extract[${i}].pattern`);
    if (available !== undefined && rule.group > available)
      errors.push({ code: "GROUP_OUT_OF_RANGE", path: `extract[${i}].group` });
  });
  return errors.length > 0 ? { ok: false, errors } : checked;
}

/** The recipe's file rules as file-parsers reads them (rows from 0; «auto» — detected). */
export function readOptionsOf(recipe: Recipe): ReadOptions {
  const file = recipe.file ?? {};
  return {
    ...(file.encoding && file.encoding !== "auto" ? { encoding: file.encoding } : {}),
    ...(file.delimiter && file.delimiter !== "auto" ? { delimiter: file.delimiter } : {}),
    ...(file.quote ? { quote: file.quote === "none" ? null : file.quote } : {}),
    ...(file.skipRows !== undefined ? { skipRows: file.skipRows } : {}),
    ...(file.headerRow ? { headerRow: file.headerRow - 1 } : {}),
  };
}

/**
 * The recipe's rules over the engine's decisions (IMP-06@PoC FR 4): what `StatementOptions.rules` of file-parsers
 * applies in the parse worker. `sheet` and `dates.timeZone` are kept in the recipe but not applied (EC2: the server
 * picks the sheet, dates are never shifted). `expectedFingerprint` — the format the recipe was made for (FR 6).
 */
export function rulesOf(recipe: Recipe, expectedFingerprint: string | null = null): ParseRules {
  const { columns, dates, numbers, sign, currency, filters, extract, file } = recipe;
  return {
    ...(columns ? { columns } : {}),
    ...(dates
      ? {
          dates: {
            ...(dates.order ? { order: dates.order as "dmy" | "mdy" | "ymd" } : {}),
            ...(dates.format ? { format: dates.format } : {}),
            ...(dates.baseYear ? { baseYear: dates.baseYear } : {}),
          },
        }
      : {}),
    ...(numbers
      ? {
          numbers: {
            ...(numbers.decimalSeparator ? { decimalSeparator: numbers.decimalSeparator as "." | "," } : {}),
            ...(numbers.thousandsSeparator
              ? { thousandsSeparator: numbers.thousandsSeparator as "," | "." | " " | "'" | "none" }
              : {}),
            ...(numbers.ambiguousIntegers
              ? { ambiguousIntegers: numbers.ambiguousIntegers as "thousands" | "decimals" }
              : {}),
          },
        }
      : {}),
    ...(sign ? { sign } : {}),
    ...(currency ? { currency } : {}),
    ...(file && (file.footerRows || file.footerPattern !== undefined)
      ? {
          file: {
            ...(file.footerRows ? { footerRows: file.footerRows } : {}),
            ...(file.footerPattern !== undefined ? { footerPattern: file.footerPattern } : {}),
          },
        }
      : {}),
    ...(filters ? { filters } : {}),
    ...(extract ? { extract } : {}),
    expectedFingerprint,
  };
}

/**
 * A recipe that reproduces the engine's reading (IMP-06@PoC FR 4, AC1): the file's encoding, delimiter and header
 * row, every column's role, the date order, the number format, the sign and the currency as the engine chose them.
 * Applied again it gives the same result. A decision the engine flagged as uncertain is left out: a rule would clear
 * its flags (FR 4), so the user settles it with an explicit rule.
 */
export function recipeFromAnalysis(
  analysis: StatementAnalysis,
  reading: Pick<FileReading, "encoding" | "delimiter">,
): Recipe {
  const sign = analysis.sign?.chosen.value;
  const indicator = analysis.sign?.evidence.find((e) => e.code === "indicator-column")?.column;
  const encoding = reading.encoding.chosen.encoding;
  return {
    schemaVersion: 1,
    file: {
      encoding: encoding as never,
      delimiter: reading.delimiter.chosen.delimiter as never,
      ...(analysis.table.headerRow !== null ? { headerRow: analysis.table.headerRow } : {}),
    },
    columns: analysis.columns.map((c) => ({ column: c.column, role: c.role.chosen.value })),
    ...(analysis.dates && analysis.dates.flags.length === 0
      ? { dates: { order: analysis.dates.chosen.value.order } }
      : {}),
    // #2278: amounts with their own decimal mark have no one number format; a recipe with one would misread them.
    ...(analysis.numbers && analysis.numbers.flags.length === 0 && analysis.amountDecimal === undefined
      ? {
          numbers: {
            decimalSeparator: analysis.numbers.chosen.value.decimalSeparator,
            thousandsSeparator: analysis.numbers.chosen.value.thousandsSeparator,
          },
        }
      : {}),
    ...(sign && sign !== "debit-credit" && analysis.sign!.flags.length === 0
      ? { sign: { mode: sign, ...(sign === "indicator" && indicator ? { column: indicator } : {}) } }
      : {}),
    ...(analysis.currency.mode === "file" && analysis.currency.code
      ? { currency: { mode: "fixed" as const, code: analysis.currency.code } }
      : {}),
  };
}
