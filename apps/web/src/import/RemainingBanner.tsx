import { useEffect, useState } from "react";
import { formatNumber, useI18n } from "@willowsum/i18n";
import { Banner } from "@willowsum/ui";
import { outcome, useAuthApi } from "../auth/api.ts";
import { importPath } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import { itemsLeft } from "./doneModel.ts";
import { loadResult, type FollowUp } from "./resultApi.ts";
import { useDone } from "./useDone.ts";

/**
 * IMP-08@main-flows FR 14, ПВ-25 (G17; canvas «Лишилось вирішити» on «Транзакції», CMP-19 tone `info`): while the list of
 * «Лишилось вирішити» of the latest applied import is not done, «Транзакції» carry this banner with «Продовжити розбір» —
 * the only way back to «Готово». It has no «×» (C.20). The history row does not open «Готово». Variant: the latest applied
 * batch still inside its 30 days; an older import's list is not offered again.
 */
export function RemainingBanner() {
  const api = useAuthApi();
  const [found, setFound] = useState<{ batchId: string; followUp: FollowUp } | null>(null);
  useEffect(() => {
    let live = true;
    void (async () => {
      const list = await outcome(api.GET("/v1/import/batches", { params: { query: { limit: 10 } } })).catch(
        () => null,
      );
      if (!live || !list?.ok) return;
      const batch = list.data.items
        .filter(
          (b) =>
            b.state === "applied" && b.rollbackUntil !== null && Date.parse(b.rollbackUntil) > Date.now(),
        )
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      if (!batch) return;
      const r = await loadResult(api, batch.id).catch(() => null);
      if (!live || !r?.ok || !r.data.followUp) return;
      setFound({ batchId: batch.id, followUp: r.data.followUp });
    })();
    return () => {
      live = false;
    };
  }, [api]);
  return found ? <BannerFor batchId={found.batchId} followUp={found.followUp} /> : null;
}

function BannerFor({ batchId, followUp }: { batchId: string; followUp: FollowUp }) {
  const { t, locale } = useI18n();
  const done = useDone(batchId, followUp);
  if (!done.data) return null;
  const left = itemsLeft(done.counts);
  if (left === 0) return null;
  const num = (n: number) => formatNumber(locale, String(n));
  const text = t("importDone.banner.text", { count: num(left) });
  return (
    <Banner
      tone="info"
      title={t("importDone.banner.title")}
      // The categories still being set are said too; they are not one of the items.
      text={
        done.categorizing > 0
          ? `${text} ${t("importDone.banner.sorting", { count: num(done.categorizing) })}`
          : text
      }
      action={{
        label: t("importDone.banner.action"),
        onAction: () => window.location.assign(hrefFor(importPath(batchId, "result"))),
      }}
    />
  );
}
