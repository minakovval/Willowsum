import { useId, useState } from "react";
import { formatDate, formatNumber, useI18n, type MessageKey } from "@willowsum/i18n";
import { Button } from "@willowsum/ui";
import { Decimal } from "@willowsum/domain-kernel";
import { isDecimalText, sumText } from "./cardModel.ts";
import type { Reading } from "./readingApi.ts";

export type Breaks = NonNullable<Reading["status"]["groups"][number]["breaks"]>;

/** The places shown before «Показати ще». */
const FIRST = 1;

export const pluralForm = (locale: string, count: number) => {
  const rule = new Intl.PluralRules(locale === "uk" ? "uk-UA" : "en-GB").select(count);
  return rule === "one" || rule === "few" || rule === "many" ? rule : "other";
};

/** A difference without its sign: the sentence says which figure is which. */
export const magnitude = (value: string) =>
  isDecimalText(value) ? new Decimal(value).abs().toFixed() : value;

/** IMP-17@engine FR 4: each place as the two neighbouring rows, the oldest first, and what should stand there. */
export function Gaps({
  breaks,
  currency,
  told = false,
}: {
  breaks: Breaks;
  currency: string | null;
  /** The card has already said what it means: no sentence of its own above the places. */
  told?: boolean;
}) {
  const { t, locale } = useI18n();
  const [all, setAll] = useState(false);
  const id = useId();
  const num = (n: number) => formatNumber(locale, String(n));
  const money = (value: string) => sumText(locale, value, currency);
  const shown = all ? breaks.pairs : breaks.pairs.slice(0, FIRST);
  const hidden = breaks.pairs.length - shown.length;
  return (
    <>
      {told ? null : (
        <p className="imp-q-text">
          {t(breaks.count === 1 ? "importCheck.pairs.text" : "importCheck.pairs.text.several")}
        </p>
      )}
      {shown.map(({ before, after, expected, difference }, i) => {
        const caption = `${id}-${i}`;
        const row = (r: typeof before, off: boolean) => (
          <tr>
            <td>{r.date ? formatDate(locale, r.date) : "—"}</td>
            <td>
              <bdi>{r.text ?? "—"}</bdi>
            </td>
            <td className="imp-filerow-sum">{money(r.amount)}</td>
            <td className={off ? "imp-filerow-sum imp-filerow-asked" : "imp-filerow-sum"}>
              {money(r.balance)}
              {off ? <span className="ws-visually-hidden"> ({t("importCheck.pairs.off")})</span> : null}
            </td>
          </tr>
        );
        return (
          <div key={after.record} className="imp-filerow">
            <div
              className="ws-dtable-frame imp-filerow-scroll"
              tabIndex={0}
              role="region"
              aria-labelledby={caption}
            >
              <table>
                <caption id={caption} className="ws-visually-hidden">
                  {t("importCheck.pairs.caption", { n: num(i + 1), total: num(breaks.count) })}
                </caption>
                <thead>
                  <tr>
                    {(["date", "operation", "amount", "fileBalance"] as const).map((c, at) => (
                      <th key={c} scope="col" className={at > 1 ? "imp-filerow-sum" : undefined}>
                        {t(`importCheck.column.${c}` as MessageKey)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {row(before, false)}
                  <tr className="imp-check-pair">
                    <td colSpan={4}>
                      {t("importCheck.pairs.expected", {
                        expected: money(expected),
                        balance: money(after.balance),
                        difference: money(magnitude(difference)),
                      })}
                    </td>
                  </tr>
                  {row(after, true)}
                </tbody>
              </table>
            </div>
          </div>
        );
      })}
      {hidden > 0 ? (
        <div className="imp-filerow-more">
          <Button
            variant="quiet"
            size="sm"
            label={t("importCheck.pairs.more", { n: num(hidden) })}
            onClick={() => setAll(true)}
          />
        </div>
      ) : null}
      {hidden === 0 && breaks.count > breaks.pairs.length ? (
        <p className="imp-note">
          {t("importCheck.pairs.cut", { n: num(breaks.pairs.length), total: num(breaks.count) })}
        </p>
      ) : null}
    </>
  );
}
