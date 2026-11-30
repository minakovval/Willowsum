import { useId, useState } from "react";
import { useT } from "@willowsum/i18n";
import { Button } from "@willowsum/ui";
import { outcome, useAuthApi } from "../auth/api.ts";
import { RunNotice } from "../rules/RunNotice.tsx";
import type { Run } from "../rules/api.ts";
import type { SplitCategory } from "./api.ts";

const fold = (s: string) => s.normalize("NFC").toLocaleLowerCase("uk").trim();

/**
 * BUD-01@PoC FR 5, AC2: «Категорія» of S-047 — the field with a search, the switch «Застосувати до всіх транзакцій
 * цього мерчанта» and «Зберегти». «Зберегти» sets the category of this transaction by hand (`PUT …/category`); with the
 * switch on it then creates the rule «контрагент містить <мерчант> → категорія» (`POST /v1/category-rules`, the lowest
 * priority, for the future) and applies it to the past (`POST /v1/category-rules/{id}/apply`: manual changes, transfers
 * and splits are skipped, «Відмінити» for 7 days — the `RunNotice` of «Правила категорій»). The merchant is the cleaned
 * name the server matches (`GET …/merchant`). The switch exists only while `categorization.rules` is on.
 */
export function CategoryEditor({
  transactionId,
  currentId,
  categories,
  rulesOn,
  onSaved,
}: {
  transactionId: string;
  currentId: string | null;
  categories: readonly SplitCategory[];
  rulesOn: boolean;
  /** The category is saved: the page reads the transaction again. */
  onSaved: () => void;
}) {
  const t = useT();
  const api = useAuthApi();
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [chosen, setChosen] = useState<string | null>(currentId);
  const [all, setAll] = useState(false);
  // FIN-03@PoC FR 15, AC8 (owner, 2026-11-30): «Зберегти як правило» — the rule for new transactions only.
  const [asRule, setAsRule] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<"save" | "rule" | null>(null);
  const [run, setRun] = useState<Run | null>(null);

  const shown = categories.filter((c) => fold(c.name).includes(fold(query)));
  const close = () => {
    setOpen(false);
    setQuery("");
    setAll(false);
    setAsRule(false);
    setError(null);
  };

  const save = async () => {
    if (busy || chosen === null) return;
    setBusy(true);
    setError(null);
    const put = await outcome(
      api.PUT("/v1/transactions/{transactionId}/category", {
        params: { path: { transactionId } },
        body: { categoryId: chosen },
      }),
    );
    if (!put.ok) {
      setBusy(false);
      return setError("save");
    }
    let applied: Run | null = null;
    if (all || asRule) {
      const merchant = await outcome(
        api.GET("/v1/transactions/{transactionId}/merchant", { params: { path: { transactionId } } }),
      );
      const name = merchant.ok ? (merchant.data.merchant?.name ?? null) : null;
      const rule =
        name === null
          ? null
          : await outcome(
              api.POST("/v1/category-rules", {
                body: {
                  conditions: [{ field: "merchant", operator: "contains", value: name }],
                  categoryId: chosen,
                },
              }),
            );
      // Only the switch «Застосувати до всіх…» goes back over the past; «Зберегти як правило» is for new transactions.
      const ran =
        rule?.ok && !all
          ? { ok: true as const, data: null }
          : rule?.ok
            ? await outcome(
                api.POST("/v1/category-rules/{ruleId}/apply", {
                  params: { path: { ruleId: rule.data.id } },
                  body: {},
                }),
              )
            : null;
      if (ran?.ok) applied = (ran.data as Run | null) ?? null;
      else {
        // The category of this transaction is saved; only the rule failed — said, not hidden.
        setBusy(false);
        setError("rule");
        onSaved();
        return;
      }
    }
    setBusy(false);
    close();
    setRun(applied);
    onSaved();
  };

  return (
    <div className="txd-category">
      {open ? (
        <form
          className="txd-category-form"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <label htmlFor={`${ids}-q`}>{t("txDetail.category.search")}</label>
          <input
            id={`${ids}-q`}
            type="search"
            className="ws-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <ul className="txd-category-list" aria-label={t("newTx.category")}>
            {shown.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  className="txd-category-option"
                  aria-pressed={chosen === c.id}
                  onClick={() => setChosen(c.id)}
                >
                  {c.name}
                </button>
              </li>
            ))}
          </ul>
          {shown.length === 0 ? <p className="ws-muted">{t("txDetail.category.empty")}</p> : null}
          {rulesOn ? (
            <div className="txd-oneoff">
              <label className="txd-save-rule">
                <input
                  type="checkbox"
                  checked={asRule || all}
                  disabled={busy || all}
                  aria-describedby={`${ids}-rule-hint`}
                  onChange={(e) => setAsRule(e.target.checked)}
                />
                <span>{t("txDetail.category.saveRule")}</span>
              </label>
              <p id={`${ids}-rule-hint`} className="ws-muted">
                {t("txDetail.category.saveRuleHint")}
              </p>
              <label className="ws-switch">
                <input
                  type="checkbox"
                  role="switch"
                  checked={all}
                  disabled={busy}
                  aria-describedby={`${ids}-hint`}
                  onChange={(e) => setAll(e.target.checked)}
                />
                <span className="ws-switch-track" aria-hidden="true" />
                <span>{t("txDetail.category.applyAll")}</span>
              </label>
              <p id={`${ids}-hint`} className="ws-muted">
                {t("txDetail.category.applyAllHint")}
              </p>
            </div>
          ) : null}
          {error ? (
            <p role="alert">
              {t(error === "save" ? "txDetail.category.error" : "txDetail.category.ruleError")}
            </p>
          ) : null}
          {busy ? (
            <p className="ws-muted" role="status">
              {t("tx.saving")}
            </p>
          ) : null}
          <div className="txd-category-actions">
            {busy || chosen === null ? (
              <Button
                label={t("txDetail.save")}
                type="submit"
                disabled
                disabledReason={t(busy ? "tx.saving" : "txDetail.category.pick")}
              />
            ) : (
              <Button label={t("txDetail.save")} type="submit" />
            )}
            {busy ? (
              <Button label={t("newTx.cancel")} variant="quiet" disabled disabledReason={t("tx.saving")} />
            ) : (
              <Button label={t("newTx.cancel")} variant="quiet" onClick={close} />
            )}
          </div>
        </form>
      ) : (
        <Button
          label={t("txDetail.category.change")}
          size="sm"
          variant="quiet"
          onClick={() => setOpen(true)}
        />
      )}
      {run ? (
        <RunNotice run={run} onChange={setRun} onReload={onSaved} onDismiss={() => setRun(null)} />
      ) : null}
    </div>
  );
}
