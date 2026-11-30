import type { Transaction } from "./api.ts";

/** FIN-03@PoC FR 37: the longest «Опис» the server takes (apps/api transactions domain `DESCRIPTION_MAX`). */
export const EDIT_DESCRIPTION_MAX = 1000;

export type EditType = "expense" | "income" | "transfer";

/**
 * FR 37: «Витрата» ↔ «Дохід» only for a transaction entered by hand — the bank sets the sign of an imported one, so its
 * «Дохід» is not offered; «Переказ» is for one that is no side of a transfer yet (one that is, loses it with «Роз'єднати»).
 */
export function typeChoices(t: Pick<Transaction, "source" | "type" | "transfer">): readonly EditType[] {
  if (t.source === "imported") return t.transfer ? [t.type] : [t.type, "transfer"];
  return t.transfer ? [t.type] : ["expense", "income", "transfer"];
}

const flip = (amount: string) => (amount.startsWith("-") ? amount.slice(1) : `-${amount}`);

/**
 * The fields of `PATCH /v1/transactions/{id}` that the form changes: the merchant (the counterparty) and the description,
 * each trimmed (empty removes it), and the amount with the other sign for «Витрата» ↔ «Дохід». `null` — nothing to save.
 * The bank's description is never in it.
 */
export function editBody(
  tx: Pick<Transaction, "counterparty" | "description" | "amount" | "type">,
  form: { counterparty: string; description: string; type: EditType },
): { counterparty?: string; description?: string; amount?: { amount: string; currency: string } } | null {
  const body: { counterparty?: string; description?: string; amount?: { amount: string; currency: string } } =
    {};
  const counterparty = form.counterparty.trim();
  if (counterparty !== (tx.counterparty ?? "")) body.counterparty = counterparty;
  const description = form.description.trim();
  if (description !== (tx.description ?? "")) body.description = description;
  if (form.type !== "transfer" && form.type !== tx.type)
    body.amount = { amount: flip(tx.amount.amount), currency: tx.amount.currency };
  return Object.keys(body).length > 0 ? body : null;
}
