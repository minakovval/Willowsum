import { useState, type ClipboardEvent } from "react";
import { useI18n, type Locale, type MessageKey } from "@willowsum/i18n";
import { displayAmount, editAmount } from "./amount.ts";
import { findAmountInPaste, oneLine, readAmountText } from "./amountText.ts";

/** What an amount field says about a text it cannot take, with an example (CMP-02@ds FR 11, ux-guide 6.5). */
export function amountErrorText(
  t: (key: MessageKey, params?: Record<string, string>) => string,
  locale: Locale,
  places: number,
  currency: string | null,
  problem: "invalid" | "currency",
): string {
  const example = displayAmount(locale, "1200.5", places).text;
  return problem === "currency" && currency !== null
    ? t("field.amount.error.currency", { currency, example })
    : t("field.amount.error.number", { example });
}

/**
 * CMP-02@ds FR 17 for an input that does not read a currency itself: a pasted amount with its sign or word («12,50 €»,
 * «1 250,00 грн») as the amount field reads it. Null: digits only, or not an amount of this field.
 */
export function markedAmount(
  pasted: string,
  locale: Locale,
  places: number,
  currency: string | null,
): string | null {
  const text = pasted.trim();
  if (/^[-\u2212]?[\d\s.,]*$/.test(text)) return null;
  const read = readAmountText(text, locale, places, currency);
  return read.problem === null ? read.value : null;
}

/**
 * CMP-02@ds FR 12 for an amount input that is not an `AmountField`: from a longer pasted text only the amount is
 * taken and said under the field; what cannot be told stays as pasted, with the error. `clear` — on typing.
 */
export function useAmountPaste(
  currency: string | null,
  places: number,
  onText: (text: string, value: string | null) => void,
  /** For an input that reads no currency itself (the filter): take «1 250,00 грн» too, see `markedAmount`. */
  marked = false,
) {
  const { t, locale } = useI18n();
  const [state, setState] = useState<{ taken?: string; problem?: "invalid" | "currency" }>({});
  return {
    onPaste: (e: ClipboardEvent<HTMLInputElement>) => {
      const pasted = e.clipboardData.getData("text");
      const found = findAmountInPaste(pasted, locale, places, currency);
      if (!found) {
        const value = marked ? markedAmount(pasted, locale, places, currency) : null;
        if (value !== null) {
          e.preventDefault();
          onText(editAmount(locale, value, places), value);
        }
        return setState({});
      }
      e.preventDefault();
      if (found.kind === "taken") {
        const taken = editAmount(locale, found.value, places);
        onText(taken, found.value);
        setState({ taken });
      } else {
        onText(oneLine(pasted), null);
        setState({ problem: found.kind === "currency" ? "currency" : "invalid" });
      }
    },
    note: state.taken === undefined ? null : t("field.amount.pasted", { value: state.taken }),
    error: state.problem ? amountErrorText(t, locale, places, currency, state.problem) : null,
    clear: () => setState({}),
  };
}
