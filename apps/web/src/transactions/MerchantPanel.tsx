import { useCallback, useEffect, useId, useState } from "react";
import type { ApiClient, paths } from "@willowsum/api-contract";
import { useT } from "@willowsum/i18n";
import { Button, Dialog, Field, Skeleton } from "@willowsum/ui";
import { outcome, useAuthApi } from "../auth/api.ts";

/**
 * FLW-41@PoC FR 1, FR 2 (BUD-14@PoC FR 2, FR 3) in S-047 «Деталь транзакції»: the merchant with its initials, «Оригінальний
 * опис: …» and the three actions that change the merchant for the space — «Перейменувати мерчанта», «Об'єднати з…»,
 * «Роз'єднати». The bank's description is never edited here. Texts: «Тексти» PocMoneyTxDetailTexts, section «Мерчант».
 */
export type TxMerchant =
  paths["/v1/transactions/{transactionId}/merchant"]["get"]["responses"]["200"]["content"]["application/json"];
type MerchantRow = NonNullable<TxMerchant["merchant"]>;
type Listed =
  paths["/v1/merchants"]["get"]["responses"]["200"]["content"]["application/json"]["items"][number];

const NAME_MAX = 100;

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

type Open = "none" | "rename" | "merge";

export function MerchantActions({ data, onChanged }: { data: TxMerchant; onChanged: () => void }) {
  const t = useT();
  const api = useAuthApi();
  const [open, setOpen] = useState<Open>("none");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const merchant = data.merchant;
  if (!merchant) return null;

  const unmerge = async () => {
    if (busy || !data.joinedFrom) return;
    setBusy(true);
    setFailed(false);
    const o = await outcome(
      api.POST("/v1/merchants/{merchantId}/unmerge", {
        params: { path: { merchantId: data.joinedFrom.id } },
      }),
    );
    setBusy(false);
    if (o.ok) onChanged();
    else setFailed(true);
  };
  const done = () => {
    setOpen("none");
    onChanged();
  };

  return (
    <>
      <div className="txd-actions txd-attr-actions">
        <Button label={t("txDetail.merchant.rename")} onClick={() => setOpen("rename")} />
        <Button label={t("txDetail.merchant.merge")} onClick={() => setOpen("merge")} />
        {data.joinedFrom ? (
          <Button label={t("txDetail.merchant.unmerge")} loading={busy} onClick={() => void unmerge()} />
        ) : null}
      </div>
      {failed ? (
        <p className="txd-error" role="alert">
          {t("txDetail.merchant.error")}
        </p>
      ) : null}
      {open === "rename" ? (
        <RenameDialog merchant={merchant} onClose={() => setOpen("none")} onDone={done} />
      ) : null}
      {open === "merge" ? (
        <MergeDialog merchant={merchant} onClose={() => setOpen("none")} onDone={done} />
      ) : null}
    </>
  );
}

function RenameDialog({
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
  const [name, setName] = useState(merchant.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trimmed = name.trim();
  const invalid = trimmed === "" || [...trimmed].length > NAME_MAX || /[\r\n]/.test(trimmed);

  const submit = async () => {
    if (invalid) return setError(t("txDetail.merchant.rename.invalid"));
    setBusy(true);
    setError(null);
    const o = await outcome(
      api.PATCH("/v1/merchants/{merchantId}", {
        params: { path: { merchantId: merchant.id } },
        body: { name: trimmed },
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
      title={t("txDetail.merchant.rename")}
      text={t("txDetail.merchant.rename.text")}
      closeLabel={t("shell.close")}
      align="start"
      busy={busy}
      error={error ? <p>{error}</p> : undefined}
      actions={[
        { label: t("newTx.cancel"), onClick: onClose },
        {
          label: t("txDetail.merchant.save"),
          variant: "primary",
          busyLabel: t("txDetail.merchant.saving"),
          onClick: () => void submit(),
        },
      ]}
    >
      <Field
        label={t("txDetail.merchant.rename.field")}
        required
        value={name}
        onChange={setName}
        autoComplete="off"
      />
    </Dialog>
  );
}

function MergeDialog({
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
