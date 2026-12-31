import { useState } from "react";
import { formatMoney, speakMoney, useI18n, type MessageKey } from "@willowsum/i18n";
import { Badge, Button } from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import { dismissPair, mergePair, useDoubtful, type DoubtfulPair } from "./doubtful.ts";
import { pairFailure } from "./pairs.ts";
import { refreshReviewCount } from "./reviewCount.ts";
import { Side } from "./PairsPanel.tsx";
import "./pairs.css";

const REASONS: Readonly<Record<string, MessageKey>> = {
  date: "review.dupes.reason.date",
  amount: "review.dupes.reason.amount",
  ambiguous: "review.dupes.reason.ambiguous",
  refund: "review.dupes.reason.refund",
  transfer: "review.dupes.reason.transfer",
};

/**
 * FIN-03@main-flows FR 5, AC3, AC4 (G19; П-16): the doubtful pairs «Можливий дубль» at the top of «До розбору», each with
 * «Об'єднати» and «Не дубль». Nothing is shown while loading, with no pairs or when they cannot be read: the queue
 * below is the tab's own state. A decision reads the list again, so a closed pair leaves it.
 */
export function DoubtfulPairs() {
  const { t } = useI18n();
  const { state, reload } = useDoubtful();
  if (state.kind !== "ready") return null;
  const { pairs, names } = state.data;
  // A pair without both sides cannot be shown or decided: it is left out, as an unreadable list is.
  const items = pairs.items.filter((p) => p.first && p.second);
  if (items.length === 0) return null;
  return (
    <section className="pairs" aria-labelledby="review-dupes-title">
      <h2 id="review-dupes-title" className="ws-text-heading-3">
        {t("review.dupes.title", { count: String(pairs.count) })}
      </h2>
      <ul className="pairs-list">
        {items.map((p) => (
          <li key={`${p.first.transactionId}:${p.second.transactionId}`}>
            <Card pair={p} names={names} onDone={reload} />
          </li>
        ))}
      </ul>
      {pairs.more ? (
        <p className="ws-muted">{t("review.dupes.more", { shown: String(items.length) })}</p>
      ) : null}
    </section>
  );
}

function Card({
  pair: p,
  names,
  onDone,
}: {
  pair: DoubtfulPair;
  names: ReadonlyMap<string, string>;
  onDone: () => void;
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const [busy, setBusy] = useState<"merge" | "dismiss" | null>(null);
  const [failure, setFailure] = useState<ReturnType<typeof pairFailure> | null>(null);
  const run = async (kind: "merge" | "dismiss") => {
    if (busy) return;
    setBusy(kind);
    setFailure(null);
    const o = await (kind === "merge" ? mergePair(api, p) : dismissPair(api, p));
    setBusy(null);
    if (o.ok) {
      onDone();
      void refreshReviewCount(api);
    } else setFailure(pairFailure(o));
  };
  const diff = p.amountDifference;
  return (
    <article className="ws-card pairs-card" aria-label={t("transactionRow.possibleDuplicate")}>
      <header className="pairs-head">
        <Badge label={t("transactionRow.possibleDuplicate")} tone="attention" />
        {p.reason ? (
          <span className="ws-muted">{t(REASONS[p.reason] ?? "review.dupes.reason.ambiguous")}</span>
        ) : null}
        {diff ? (
          <span className="ws-muted" aria-label={speakMoney(locale, diff.amount, diff.currency)}>
            {t("review.dupes.difference", { amount: formatMoney(locale, diff.amount, diff.currency) })}
          </span>
        ) : null}
      </header>
      <div className="pairs-sides">
        <Side side={p.first} names={names} />
        <span className="pairs-arrow" aria-hidden="true">
          ↔
        </span>
        <Side side={p.second} names={names} />
      </div>
      {failure ? (
        <p className="pairs-error" role="alert">
          {t(failure.key)}
          {failure.code ? ` ${t("state.error.code", { code: failure.code })}` : ""}
        </p>
      ) : null}
      <div className="pairs-actions">
        <Button label={t("txDetail.merge")} loading={busy === "merge"} onClick={() => void run("merge")} />
        <Button
          label={t("review.dupes.dismiss")}
          variant="quiet"
          loading={busy === "dismiss"}
          onClick={() => void run("dismiss")}
        />
      </div>
    </article>
  );
}
