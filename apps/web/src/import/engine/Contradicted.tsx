import { useI18n, type MessageKey } from "@willowsum/i18n";
import { Banner } from "@willowsum/ui";
import type { Reading } from "./readingApi.ts";

/** What a file may prove against the account's memory (ENG-09@engine FR 3, FR 4), as the server names the fields. */
const PROVEN: ReadonlySet<string> = new Set([
  "date-order",
  "primary-date",
  "number",
  "direction",
  "amount",
  "balance",
  "fee",
]);

/** ENG-09@engine FR 3, FR 4: the file proves another reading than the previous files had; the file's own is in force. */
export function Contradicted({
  reading,
  text,
}: {
  reading: Reading;
  /** What the card can truly say has been read. */
  text: "importCheck.memory.text" | "importCard.memory.text";
}) {
  const { t } = useI18n();
  const of = (mark: string) => [
    ...new Set(
      (reading.remembered ?? []).flatMap((r) =>
        r.fields
          // An open field says it at its own question.
          .filter(
            (f) => f.mark === mark && !reading.open.some((o) => o.field === f.field && o.table === r.table),
          )
          .map((f) => (PROVEN.has(f.field) ? f.field : "unknown")),
      ),
    ),
  ];
  return (["conflict", "format-changed"] as const).map((mark) => {
    const fields = of(mark);
    if (fields.length === 0) return null;
    const what = fields.map((f) => t(`importCheck.memory.field.${f}` as MessageKey)).join(", ");
    return (
      <Banner key={mark} tone="warning" title={t(`importCheck.memory.${mark}`, { what })} text={t(text)} />
    );
  });
}
