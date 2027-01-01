// Shared pure code (AGENTS.md, ARC-01): money, identifiers, errors — and one rule every money screen shares (flow.ts).
export { DomainError } from "./errors.ts";
export {
  AMOUNT_MAX_INTEGER_DIGITS,
  AMOUNT_MAX_SCALE,
  AmountOutOfRangeError,
  CurrencyMismatchError,
  Decimal,
  Money,
  sumMoney,
} from "./money.ts";
export {
  currencyAcceptedBefore,
  currencyCode,
  currencyInfo,
  isCurrencyAcceptedOn,
  isCurrencyCode,
  knownCurrencies,
} from "./currency.ts";
export type { CurrencyCode, CurrencyInfo, CurrencyKind } from "./currency.ts";
export { InvalidRateError, RATE_MAX_SCALE, assertValidRate, convert, exchangeRate } from "./conversion.ts";
export type { Conversion, ExchangeRate } from "./conversion.ts";
export { isCalendarDate } from "./rate-date.ts";
export { flowOf, resolveMergedCategory } from "./flow.ts";
export type { Flow, FlowCategory } from "./flow.ts";
export { isId, newId, parseId } from "./ids.ts";
export type { Id } from "./ids.ts";
export { nameFromStem, shortFileName, UUID } from "./file-name.ts";
export { BRAND_NAME } from "./brand.generated.ts";
