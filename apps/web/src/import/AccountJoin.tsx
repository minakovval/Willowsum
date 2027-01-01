import { shortFileName } from "@willowsum/domain-kernel";
import { formatDate, useI18n, type MessageKey } from "@willowsum/i18n";
import { Banner, Button, Disclosure } from "@willowsum/ui";
import type { AccountRow } from "./accountsApi.ts";
import { pluralForm, type Shown } from "./accountsModel.ts";

/**
 * IMP-08@main-flows FR 21: what a row of several files of one account says — how many files and
 * years, why they are one, the days no file covers — and the offer to join files the system is not sure about.
 */
type Reason = NonNullable<AccountRow["offer"]>["reasons"][number];

const REASON = {
  "bank-unknown": "importAccounts.reason.bank-unknown",
  "bank-mismatch": "importAccounts.reason.bank-mismatch",
  "currency-unknown": "importAccounts.reason.currency-unknown",
  "currency-mismatch": "importAccounts.reason.currency-mismatch",
  "number-mismatch": "importAccounts.reason.number-mismatch",
  "period-unknown": "importAccounts.reason.period-unknown",
  overlap: "importAccounts.reason.overlap",
  "balance-unknown": "importAccounts.reason.balance-unknown",
  "balance-mismatch": "importAccounts.reason.balance-mismatch",
  "zero-balance": "importAccounts.reason.zero-balance",
} as const satisfies Record<Reason, MessageKey>;

/** The gaps shown before «ще N». */
const GAPS_SHOWN = 2;

/** The name and the period of one file of the batch, as the step read them. */
export interface FileInfo {
  readonly name: string;
  readonly period: { readonly from: string; readonly to: string } | null;
}

function usePhrases() {
  const { t, locale } = useI18n();
  return {
    t,
    locale,
    files: (count: number) =>
      t(`importAccounts.joined.files.${pluralForm(locale, count)}` as MessageKey, { count }),
    reasons: (list: readonly Reason[]) => list.map((r) => t(REASON[r])).join("; "),
  };
}

/** «Один рахунок · 11 файлів · 2017–2026». */
export function JoinedSummary({ shown }: { shown: Shown }) {
  const { t, files } = usePhrases();
  const [from, to] = [shown.period?.from.slice(0, 4), shown.period?.to.slice(0, 4)];
  const years = from && to ? (from === to ? from : `${from}–${to}`) : "";
  return (
    <span className="imp-note imp-acc-ground">
      {[t("importAccounts.joined.one"), files(shown.row.parts.length), years].filter(Boolean).join(" · ")}
    </span>
  );
}

export function JoinedNote({
  name,
  row,
  files: info,
  source,
  split,
}: {
  name: string;
  row: AccountRow;
  files: ReadonlyMap<string, FileInfo>;
  /** Where the row's other facts come from (the offered balance, the card). */
  source: string;
  /** «Розділити»; null — no account can be made now. */
  split: { readonly id: string; readonly busy: boolean; onSplit(): void } | null;
}) {
  const { t, locale, reasons } = usePhrases();
  const joined = row.joined!;
  // A period of one day is one date.
  const days = (p: { from: string; to: string }) =>
    [...new Set([p.from, p.to])].map((d) => formatDate(locale, d)).join(" – ");
  const gap = (g: { from: string; to: string }) => (
    <span key={g.from} className="imp-note">
      {t("importAccounts.joined.gap", { days: days(g) })}
    </span>
  );
  const rest = joined.gaps.slice(GAPS_SHOWN);
  const known = row.parts.flatMap((p) => {
    const f = info.get(p.fileId);
    return f ? [{ id: p.fileId, ...f }] : [];
  });
  return (
    <span className="imp-acc-join">
      <span className="imp-note">
        {joined.status === "proven"
          ? t("importAccounts.joined.proven")
          : t("importAccounts.joined.byYou", { reasons: reasons(joined.reasons) })}
      </span>
      {joined.gaps.slice(0, GAPS_SHOWN).map(gap)}
      {rest.length > 0 ? (
        <Disclosure panel={<span className="imp-acc-join">{rest.map(gap)}</span>}>
          {t("importAccounts.joined.moreGaps", { count: rest.length })}
        </Disclosure>
      ) : null}
      {source ? <span className="imp-note">{source}</span> : null}
      <span className="imp-acc-actions">
        {known.length > 0 ? (
          <Disclosure
            panel={
              <ul className="imp-acc-files imp-note">
                {known.map((f) => (
                  <li key={f.id}>
                    {f.period ? `${shortFileName(f.name)} · ${days(f.period)}` : shortFileName(f.name)}
                  </li>
                ))}
              </ul>
            }
          >
            {t("importAccounts.joined.showFiles")}
          </Disclosure>
        ) : null}
        {split ? (
          <Button
            size="sm"
            variant="quiet"
            label={t("importAccounts.joined.split")}
            ariaLabel={t("importAccounts.joined.split.label", { name })}
            loading={split.busy}
            data-focus={`split-${split.id}`}
            onClick={split.onSplit}
          />
        ) : null}
      </span>
    </span>
  );
}

/** The one line of an offered group, on its first row; never joined without this press. */
export function OfferNote({
  offer,
  canJoin,
  currencyNeeded,
  busy,
  onJoin,
}: {
  offer: NonNullable<AccountRow["offer"]>;
  canJoin: boolean;
  /** No file of the group has a known currency: there is nothing to make the account in. */
  currencyNeeded: boolean;
  busy: boolean;
  onJoin(): void;
}) {
  const { t, locale, reasons } = usePhrases();
  const others = offer.fileIds.length - 1;
  const text = t("importAccounts.offer.why", { reasons: reasons(offer.reasons) });
  return (
    <Banner
      tone="info"
      inline
      title={t(`importAccounts.offer.title.${pluralForm(locale, others)}` as MessageKey, { count: others })}
      text={currencyNeeded ? `${text} ${t("importAccounts.offer.currency")}` : text}
      action={
        canJoin ? { label: t("importAccounts.offer.join"), onAction: onJoin, loading: busy } : undefined
      }
    />
  );
}
