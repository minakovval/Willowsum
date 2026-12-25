/** The currency sign of a formatted amount and the text around its first occurrence. */
export function splitCurrency(text: string): { before: string; sign: string; after: string } {
  const m = /^(.*?)(\p{Sc})(.*)$/su.exec(text);
  if (!m) return { before: text, sign: "", after: "" };
  return { before: m[1]!, sign: m[2]!, after: m[3]! };
}
