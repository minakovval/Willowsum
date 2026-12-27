// Descriptions only order the variants of a card (ENG-12@engine FR 8). This moves those that agree with them to the
// front and touches nothing else: no variant is added, dropped or changed, so a wrong description cannot close a field.
// The file goes first: no variant passes one that the file itself supports better.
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

/** Whether the file supports `a` better than `b`. */
export type Better<V> = (a: V, b: V) => boolean;

/** Stable: the agreeing variants move forward, past neither each other nor a better supported one. */
function agreeingFirst<V extends Ordered>(variants: readonly V[], claims: Claims, better: Better<V>): V[] {
  const shown: V[] = [];
  const agreeing = new Set<V>();
  for (const variant of variants) {
    let at = shown.length;
    if (variant.settles.every((field) => holds(variant, field, claims))) {
      agreeing.add(variant);
      while (at > 0 && !agreeing.has(shown[at - 1]!) && !better(shown[at - 1]!, variant)) at--;
    }
    shown.splice(at, 0, variant);
  }
  return shown;
}

export function orderShown<C extends Card>(
  card: C,
  claims: Claims,
  better: Better<Ordered> = () => false,
): C {
  if (Object.keys(claims).length === 0) return card;
  const { variants, fields } = card;
  if (variants) return { ...card, variants: agreeingFirst(variants, claims, better) };
  if (!fields) return card;
  return {
    ...card,
    fields: fields.map((own) => ({ ...own, variants: agreeingFirst(own.variants, claims, better) })),
  };
}
