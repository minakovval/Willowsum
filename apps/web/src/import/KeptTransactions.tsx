import { useEffect, useRef, useState } from "react";
import { formatDate, formatMoney, useI18n } from "@willowsum/i18n";
import { ErrorState, Skeleton } from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import { transactionPath } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import {
  loadImportTransactions,
  loadSpaceAccounts,
  type ImportTransactions,
  type SpaceAccounts,
} from "./doneApi.ts";
import { DonePanel } from "./DoneTables.tsx";
import { MorePages, useAccountName, useImportPages } from "./DoneWritten.tsx";

type Read =
  | { readonly kind: "loading" }
  | { readonly kind: "error" }
  | { readonly kind: "ready"; readonly first: ImportTransactions; readonly space: SpaceAccounts };

/**
 * IMP-16@PoC FR 3, IMP-04@PoC FR 8: what the cancel of an import left in the space (changed transactions and sides of
 * transfers) — after it these are the import's transactions that are in the space. A table, a page at a time.
 * `none`: the counts of the rollback say nothing stayed, so nothing is read.
 */
export function KeptTransactions({ batchId, none }: { batchId: string; none: boolean }) {
  const { t } = useI18n();
  const api = useAuthApi();
  const [attempt, setAttempt] = useState(0);
  const [read, setRead] = useState<Read>({ kind: "loading" });
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (none) return;
    let live = true;
    void Promise.all([loadImportTransactions(api, batchId), loadSpaceAccounts(api)])
      .then(([list, space]): Read =>
        list.ok && space.ok
          ? { kind: "ready", first: list.data, space: space.data.items }
          : { kind: "error" },
      )
      .catch((): Read => ({ kind: "error" }))
      .then((next) => {
        if (live) setRead(next);
      });
    return () => {
      live = false;
    };
  }, [api, batchId, none, attempt]);

  // The pressed «Спробувати ще раз» is gone with the error: the focus goes to the heading.
  const retry = () => {
    heading.current?.focus();
    setRead({ kind: "loading" });
    setAttempt((n) => n + 1);
  };
  const empty = <p className="imp-intro">{t("importResult.kept.empty")}</p>;
  return (
    <section className="imp-result-kept" aria-labelledby="imp-result-kept-title">
      <h3 ref={heading} id="imp-result-kept-title" tabIndex={-1} className="imp-result-kept-title">
        {t("importResult.kept.title")}
      </h3>
      {none ? (
        empty
      ) : read.kind === "loading" ? (
        <>
          <p role="status" className="imp-intro">
            {t("importResult.kept.loading")}
          </p>
          <Skeleton variant="row" lines={3} />
        </>
      ) : read.kind === "error" ? (
        <ErrorState text={t("importResult.kept.error")} onRetry={retry} />
      ) : read.first.items.length === 0 ? (
        empty
      ) : (
        <KeptTable
          batchId={batchId}
          first={read.first}
          space={read.space}
          // The pressed «Показати ще» is gone with the last page: the focus goes to the heading.
          onAll={() => heading.current?.focus()}
        />
      )}
    </section>
  );
}

function KeptTable({
  batchId,
  first,
  space,
  onAll,
}: {
  batchId: string;
  first: ImportTransactions;
  space: SpaceAccounts;
  onAll: () => void;
}) {
  const { t, locale } = useI18n();
  const account = useAccountName(space);
  const pages = useImportPages(batchId, first);
  const paged = useRef(false);
  useEffect(() => {
    if (paged.current && !pages.cursor) onAll();
    paged.current = pages.cursor !== null;
  }, [pages.cursor, onAll]);
  return (
    <>
      <DonePanel
        caption={t("importResult.kept.title")}
        columns={[
          { key: "date", label: t("importDone.col.date"), width: "14%" },
          { key: "description", label: t("importDone.transactions.col.description"), width: "44%" },
          { key: "account", label: t("importDone.accounts.col.account"), width: "24%" },
          { key: "amount", label: t("importDone.col.amount"), type: "amount", width: "18%" },
        ]}
        rows={pages.items.map((i) => {
          const name = i.description ?? t("importResult.kept.unnamed");
          return {
            id: i.id,
            label: name,
            text: "",
            cells: {
              date: formatDate(locale, i.date),
              description: (
                <a className="imp-result-kept-link" href={hrefFor(transactionPath(i.id))}>
                  {name}
                </a>
              ),
              account: account(i.accountId),
              amount: formatMoney(locale, i.amount.amount, i.amount.currency),
            },
          };
        })}
      />
      <MorePages pages={pages} />
    </>
  );
}
