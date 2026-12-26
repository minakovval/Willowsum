// Descriptions only order the variants of a card (ENG-12@engine FR 8). This moves those that agree with them to the
// front and touches nothing else: no variant is added, dropped or changed, so a wrong description cannot close a field.
import type { OpenField, TableAnswers } from "../search/search.ts";
import type { Claims } from "./match.ts";

type FieldName = OpenField["field"];

/** What the order looks at in a variant and in a card: named here, the card's module imports this one. */
interface Ordered {
  readonly answers: TableAnswers;
  readonly settles: readonly FieldName[];
  readonly doubts: readonly FieldName[];
}

interface Card {
  readonly kind: string;
  readonly variants?: readonly Ordered[];
  readonly fields?: readonly { readonly variants: readonly Ordered[] }[];
}

const agrees = <T>(claimed: T | undefined, answered: T | undefined): boolean =>
  claimed === undefined || answered === undefined || JSON.stringify(claimed) === JSON.stringify(answered);

type Amount = Claims["amount"];

/** A pair whichever way round: which side is which is the direction's to say. */
const columns = (amount: Amount) =>
  typeof amount === "object" ? [amount.out, amount.in].sort((a, b) => a - b) : amount;

/** A variant may hold a pair the other way round than the description: then its «reversed» is the one that agrees. */
function directionOf({ amount, direction }: Claims, answered: Amount) {
  const swapped = typeof amount === "object" && typeof answered === "object" && amount.out === answered.in;
  return swapped ? (direction === "as-marked" ? "reversed" : "as-marked") : direction;
}

/** A field that was not answered, or that equal readings answer differently, speaks neither for nor against. */
function holds({ answers, doubts }: Ordered, field: FieldName, claims: Claims): boolean {
  if (doubts.includes(field)) return true;
  switch (field) {
    case "number":
      return agrees(claims.number, answers.number);
    case "date-order":
      return agrees(claims.dateOrder, answers.dateOrder);
    case "primary-date":
      return agrees(claims.primaryDate, answers.primaryDate);
    case "amount":
      return (
        agrees(columns(claims.amount), columns(answers.roles?.amount)) &&
        (doubts.includes("balance") || agrees(claims.balance, answers.roles?.balance))
      );
    case "direction":
      return agrees(
        directionOf(claims, answers.roles?.amount),
        answers.direction?.findLast((own) => own.field === "table")?.value,
      );
    default:
      return true;
  }
}

/** Stable: within each of the two parts the order of the search stays. */
function agreeingFirst<V extends Ordered>(variants: readonly V[], claims: Claims): readonly V[] {
  const agreeing = new Set(
    variants.filter((variant) => variant.settles.every((field) => holds(variant, field, claims))),
  );
  return [...agreeing, ...variants.filter((variant) => !agreeing.has(variant))];
}

export function orderShown<C extends Card>(card: C, claims: Claims): C {
  if (Object.keys(claims).length === 0) return card;
  const { variants, fields } = card;
  if (variants) return { ...card, variants: agreeingFirst(variants, claims) };
  if (!fields) return card;
  return {
    ...card,
    fields: fields.map((own) => ({ ...own, variants: agreeingFirst(own.variants, claims) })),
  };
}
