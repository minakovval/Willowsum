import { useCallback, useEffect, useId, useState } from "react";
import type { ApiClient, paths } from "@willowsum/api-contract";
import { useT } from "@willowsum/i18n";
import { Dialog, Field, Skeleton } from "@willowsum/ui";
import { outcome, useAuthApi } from "../auth/api.ts";

/**
 * FLW-41@PoC FR 1, FR 2 (BUD-14@PoC FR 2, FR 3) in S-047 «Деталь транзакції»: the merchant with its initials, «Оригінальний
 * опис: …» and the merge dialog; the actions «Об'єднати мерчанта з…» and «Роз'єднати» are items of «…» (E-4). The bank's description is never edited here. Texts: «Тексти» PocMoneyTxDetailTexts, section «Мерчант».
 */
export type TxMerchant =
  paths["/v1/transactions/{transactionId}/merchant"]["get"]["responses"]["200"]["content"]["application/json"];
export type MerchantRow = NonNullable<TxMerchant["merchant"]>;
type Listed =
  paths["/v1/merchants"]["get"]["responses"]["200"]["content"]["application/json"]["items"][number];

/** The merchant of the transaction as the space shows it; `null` while loading or when the flag is off or the read fails. */
export function useTxMerchant(api: ApiClient, transactionId: string) {
  const [data, setData] = useState<TxMerchant | null>(null);
  const [stamp, setStamp] = useState(0);
  useEffect(() => {
    let live = true;
    void outcome(
      api.GET("/v1/transactions/{transactionId}/merchant", { params: { path: { transactionId } } }),
    ).then((o) => {
      if (live) setData(o.ok ? o.data : null);
    });
    return () => {
      live = false;
    };
  }, [api, transactionId, stamp]);
  const reload = useCallback(() => setStamp((n) => n + 1), []);
  return { data, reload };
}

/** «Оригінальний опис: …» and «Канал: …» under the name; the bank's text wraps, never clamps. */
export function MerchantLines({ data }: { data: TxMerchant }) {
  const t = useT();
  return (
    <>
      {data.originalDescription ? (
        <p className="ws-muted txd-bank-text">
          {t("txDetail.merchant.original", { text: data.originalDescription })}
        </p>
      ) : null}
      {data.channel ? (
        <p className="ws-muted txd-bank-text">{t("txDetail.merchant.channel", { channel: data.channel })}</p>
      ) : null}
    </>
  );
}

/** «Роз’єднати» (BUD-14@PoC FR 3): the merchant that was joined to this one leaves it; `true` when the server did it. */
export async function unmergeMerchant(api: ApiClient, joinedFromId: string): Promise<boolean> {
  const o = await outcome(
    api.POST("/v1/merchants/{merchantId}/unmerge", { params: { path: { merchantId: joinedFromId } } }),
  );
  return o.ok;
}

export function MergeDialog({
  merchant,
  onClose,
  onDone,
}: {
  merchant: MerchantRow;
  onClose: () => void;
  onDone: () => void;
}) {
  const t = useT();
  const api = useAuthApi();
  const groupId = useId();
  const [search, setSearch] = useState("");
  const [items, setItems] = useState<Listed[] | "loading" | "error">("loading");
  const [picked, setPicked] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const timer = setTimeout(
      () => {
        void outcome(api.GET("/v1/merchants", { params: { query: search.trim() ? { search } : {} } })).then(
          (o) => {
            if (live) setItems(o.ok ? o.data.items.filter((m) => m.id !== merchant.id) : "error");
          },
        );
      },
      search === "" ? 0 : 250,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, search, merchant.id]);

  const submit = async () => {
    if (!picked) return setError(t("txDetail.merchant.merge.pickError"));
    setBusy(true);
    setError(null);
    // The merchant of the body joins this one: its transactions show the name of the merchant shown here.
    const o = await outcome(
      api.POST("/v1/merchants/{merchantId}/merge", {
        params: { path: { merchantId: merchant.id } },
        body: { merchantId: picked },
      }),
    );
    setBusy(false);
    if (o.ok) onDone();
    else setError(t("txDetail.merchant.error"));
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={t("txDetail.merchant.merge.title", { name: merchant.name })}
      text={t("txDetail.merchant.merge.text", { name: merchant.name })}
      closeLabel={t("shell.close")}
      align="start"
      busy={busy}
      error={error ? <p>{error}</p> : undefined}
      actions={[
        { label: t("newTx.cancel"), onClick: onClose },
        {
          label: t("txDetail.merchant.merge.submit"),
          variant: "primary",
          busyLabel: t("txDetail.merchant.merge.busy"),
          onClick: () => void submit(),
        },
      ]}
    >
      <Field
        label={t("txDetail.merchant.merge.search")}
        value={search}
        onChange={(v) => {
          setSearch(v);
          setPicked("");
        }}
        autoComplete="off"
      />
      {items === "loading" ? (
        <div aria-busy="true">
          <Skeleton variant="text" lines={3} />
        </div>
      ) : items === "error" ? (
        <p role="alert">{t("txDetail.merchant.error")}</p>
      ) : items.length === 0 ? (
        <p className="ws-muted">{t("txDetail.merchant.merge.none")}</p>
      ) : (
        <fieldset className="aclose-options">
          <legend className="ws-field-label">{t("txDetail.merchant.merge.pick")}</legend>
          {items.map((m) => (
            <div key={m.id} className="aclose-option" data-checked={picked === m.id || undefined}>
              <label className="aclose-option-head">
                <input
                  type="radio"
                  name={`${groupId}-pick`}
                  checked={picked === m.id}
                  onChange={() => {
                    setPicked(m.id);
                    setError(null);
                  }}
                />
                <span className="aclose-option-body">
                  <b>{m.name}</b>
                  <span className="ws-muted">
                    {t("txDetail.merchant.merge.count", { count: String(m.transactionCount) })}
                  </span>
                </span>
              </label>
            </div>
          ))}
        </fieldset>
      )}
    </Dialog>
  );
}
