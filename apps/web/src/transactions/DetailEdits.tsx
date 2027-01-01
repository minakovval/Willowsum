import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useI18n, useT, type MessageKey } from "@willowsum/i18n";
import {
  Button,
  Checkbox,
  CategorySelect,
  ErrorState,
  Field,
  GuardedDialog,
  IconButton,
  Segmented,
  Skeleton,
  useBeforeUnload,
} from "@willowsum/ui";
import type { ApiClient } from "@willowsum/api-contract";
import { outcome, useAuthApi } from "../auth/api.ts";
import type { ConditionIn } from "../rules/api.ts";
import {
  announceAutoRule,
  autoRuleSession,
  madeRule,
  rulesChanged,
  type AutoRuleNotice,
} from "./autoRule.ts";
import { changeFailure, type Transaction } from "./api.ts";
import { CategoryPast, type PastMatches } from "./CategoryPast.tsx";
import type { CategorySource } from "./detail.ts";
import { counted } from "./format.ts";
import { editBody, EDIT_DESCRIPTION_MAX, typeChoices, type EditType } from "./edit.ts";
import { Candidate, Difference } from "./ManualPairDialog.tsx";
import { markPair, useCounterparts } from "./pairs.ts";
import { frequentFor, loadCategories, type Categories } from "./review.ts";
import { QuickCategory } from "./NewTransactionDialog.tsx";
import { choicesOf } from "./ReviewQueue.tsx";
import "./pairs.css";

/**
 * E-4 «Деталь транзакції» (canvas ScreenTxDetail, rules 4, 6, 9, 10; FIN-03@PoC FR 38, BUD-14@PoC, IMP-03@PoC FR 24):
 * one pencil at the end of a row opens the dialog that changes that one value — there is no «Редагувати».
 */

/** A row «назва — значення» with the action over its one value as an icon at the end of the row (rule 4). */
export function ValueRow({
  label,
  edit,
  children,
}: {
  label: string;
  edit?: { label: string; onClick: () => void } | null | undefined;
  children: ReactNode;
}) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
      <dd className="txd-row-action">
        {edit ? <IconButton icon="edit" label={edit.label} onClick={edit.onClick} /> : null}
      </dd>
    </div>
  );
}

type Failure = { key: MessageKey; code?: string | undefined } | null;

const errorText = (t: ReturnType<typeof useT>, f: Exclude<Failure, null>) =>
  `${t(f.key)}${f.code ? ` ${t("state.error.code", { code: f.code })}` : ""}`;

/** The key suffix of «отримувач» (an expense) or «платник» (an income); none where it may be either (a transfer). */
export const partySuffix = (tx: Transaction) =>
  tx.transfer !== null || tx.oneSidedTransfer?.state === "marked"
    ? ""
    : tx.type === "income"
      ? ".income"
      : ".expense";

/** «Змінити опис»: the user's own description (the bank's text is never edited). */
export function DescriptionDialog({
  transaction,
  onClose,
  onSaved,
}: {
  transaction: Transaction;
  onClose: () => void;
  onSaved: (t: Transaction) => void;
}) {
  const t = useT();
  const api = useAuthApi();
  const [text, setText] = useState(transaction.description ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Failure>(null);
  const tooLong = [...text].length > EDIT_DESCRIPTION_MAX;
  const save = async () => {
    const body = editBody(transaction, {
      counterparty: transaction.counterparty ?? "",
      description: text,
      type: transaction.type === "income" ? "income" : "expense",
    });
    if (body === null) return onClose();
    setBusy(true);
    setError(null);
    const o = await outcome(
      api.PATCH("/v1/transactions/{transactionId}", {
        params: { path: { transactionId: transaction.id } },
        body: { description: body.description ?? "" },
      }),
    );
    setBusy(false);
    if (o.ok) onSaved(o.data);
    else setError(changeFailure(o));
  };
  return (
    <GuardedDialog
      unsaved={{
        dirty: text !== (transaction.description ?? ""),
        canSave: !tooLong,
        subject: "description",
        busyLabel: t("txDetail.merchant.saving"),
        onSave: () => void save(),
      }}
      open
      onClose={onClose}
      title={t("txDetail.description.title")}
      closeLabel={t("shell.close")}
      align="start"
      busy={busy}
      error={error ? <p>{errorText(t, error)}</p> : undefined}
      actions={[
        { label: t("newTx.cancel"), onClick: onClose, variant: "secondary" },
        {
          label: t("txDetail.merchant.save"),
          busyLabel: t("txDetail.merchant.saving"),
          variant: "primary",
          onClick: () => void save(),
          disabled: tooLong,
        },
      ]}
    >
      <Field
        label={t("newTx.description")}
        value={text}
        onChange={setText}
        autoComplete="off"
        error={tooLong ? t("txDetail.edit.descriptionLong") : undefined}
      />
    </GuardedDialog>
  );
}

/**
 * «Змінити мерчанта» (BUD-14@PoC FR 3, FIN-03@PoC FR 38; rule 9): the name, and the dialog itself asks where to change it —
 * «Лише в цій транзакції» (the counterparty of this one) or «В усіх N транзакціях …» (renames the merchant).
 */
export function MerchantDialog({
  transaction,
  merchant,
  onClose,
  onSaved,
}: {
  transaction: Transaction;
  merchant: { id: string; name: string } | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const t = useT();
  const api = useAuthApi();
  const groupId = useId();
  const initialName = merchant?.name ?? transaction.counterparty ?? "";
  const [name, setName] = useState(initialName);
  const [scope, setScope] = useState<"one" | "all">("one");
  const [count, setCount] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Failure>(null);
  const trimmed = name.trim();
  const invalid = trimmed === "" || [...trimmed].length > 100 || /[\r\n]/.test(trimmed);

  useEffect(() => {
    if (!merchant) return;
    let live = true;
    void outcome(api.GET("/v1/merchants")).then((o) => {
      if (live && o.ok) setCount(o.data.items.find((m) => m.id === merchant.id)?.transactionCount ?? null);
    });
    return () => {
      live = false;
    };
  }, [api, merchant]);

  const save = async () => {
    if (invalid) return setError({ key: "txDetail.merchant.rename.invalid" });
    setBusy(true);
    setError(null);
    const o =
      scope === "all" && merchant
        ? await outcome(
            api.PATCH("/v1/merchants/{merchantId}", {
              params: { path: { merchantId: merchant.id } },
              body: { name: trimmed },
            }),
          )
        : await outcome(
            api.PATCH("/v1/transactions/{transactionId}", {
              params: { path: { transactionId: transaction.id } },
              body: { counterparty: trimmed },
            }),
          );
    setBusy(false);
    if (o.ok) onSaved();
    else
      setError(
        o.kind === "problem"
          ? changeFailure(o)
          : { key: `txDetail.merchant.error${partySuffix(transaction)}` },
      );
  };

  return (
    <GuardedDialog
      unsaved={{
        dirty: name !== initialName || scope !== "one",
        canSave: !invalid,
        subject: "merchant",
        busyLabel: t("txDetail.merchant.saving"),
        onSave: () => void save(),
      }}
      open
      onClose={onClose}
      title={t(`txDetail.merchant.change${partySuffix(transaction)}`)}
      closeLabel={t("shell.close")}
      align="start"
      busy={busy}
      error={error ? <p>{errorText(t, error)}</p> : undefined}
      actions={[
        { label: t("newTx.cancel"), onClick: onClose, variant: "secondary" },
        {
          label: t("txDetail.merchant.save"),
          busyLabel: t("txDetail.merchant.saving"),
          variant: "primary",
          onClick: () => void save(),
        },
      ]}
    >
      <Field
        label={t(`txDetail.merchant.rename.field${partySuffix(transaction)}`)}
        required
        value={name}
        onChange={setName}
        autoComplete="off"
      />
      {merchant ? (
        <fieldset className="aclose-options">
          <legend className="ws-field-label">{t("txDetail.merchant.scope")}</legend>
          {(["one", "all"] as const).map((v) => (
            <div key={v} className="aclose-option" data-checked={scope === v || undefined}>
              <label className="aclose-option-head">
                <input
                  type="radio"
                  name={`${groupId}-scope`}
                  checked={scope === v}
                  onChange={() => setScope(v)}
                />
                <span className="aclose-option-body">
                  <b>
                    {v === "one"
                      ? t("txDetail.merchant.scope.one")
                      : t("txDetail.merchant.scope.all", {
                          count: String(count ?? "…"),
                          name: merchant.name,
                        })}
                  </b>
                  {v === "all" ? (
                    <span className="ws-muted">
                      {t(`txDetail.merchant.scope.allHint${partySuffix(transaction)}`)}
                    </span>
                  ) : null}
                </span>
              </label>
            </div>
          ))}
        </fieldset>
      ) : null}
    </GuardedDialog>
  );
}

/**
 * «Змінити категорію» (BUD-01@PoC FR 5, BUD-14@PoC FR 20; rule 6): the picker of «До розбору». The server makes the
 * merchant's rule by itself after a change (a message with «Відмінити»); «Змінити й у N уже розібраних»
 * (BUD-01@main-flows FR 3) applies that rule to the past too — the server skips the manual and «з файлу» ones; undo in
 * 7 days.
 */
export function CategoryChangeDialog({
  transaction,
  merchant,
  currentId,
  currentSource,
  rulesOn,
  onClose,
  onSaved,
}: {
  transaction: Transaction;
  merchant: string;
  currentId: string | null;
  /** The source of this transaction's category: counted in `applicable` unless «вручну» or «з файлу». */
  currentSource: CategorySource;
  rulesOn: boolean;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const [categories, setCategories] = useState<Categories | "loading" | "error">("loading");
  const [frequent, setFrequent] = useState<string[]>([]);
  const [chosen, setChosen] = useState<string | null>(currentId);
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<"save" | "apply" | "limit" | null>(null);
  const [stamp, setStamp] = useState(0);
  const [past, setPast] = useState(false);
  /** The category is saved but the past was not changed: the dialog shows why, closing it reloads the page. */
  const [saved, setSaved] = useState(false);
  const close = () => (saved ? finish() : onClose());
  /** The message of the rule waits for the dialog to close: behind a modal it could not be reached. */
  const notice = useRef<AutoRuleNotice | null>(null);
  /** The dialog's session: an answer that comes after its end is not told to the next account. */
  const [session] = useState(autoRuleSession);
  /**
   * The other transactions of the merchant the rule matches (BUD-01@main-flows FR 3): their number N and what they are;
   * "loading" and "error" — not known, so nothing is said about them.
   */
  const [matches, setMatches] = useState<
    /** `off` — the merchant's rule is switched off: a change makes and changes none. */
    { others: number; detail: PastMatches | null; off: boolean } | "loading" | "error"
  >("loading");
  const [matchesTry, setMatchesTry] = useState(0);
  const others = typeof matches === "string" ? null : matches.others;

  useEffect(() => {
    if (!rulesOn || !merchant) return;
    let live = true;
    // N is counted with the conditions of the rule that is applied: the merchant's own one (an older «містить» stays
    // as it is), else «Мерчант дорівнює», the one the change makes.
    void merchantRuleNow(api, merchant).then(async (rule) => {
      if (!rule) {
        if (live) setMatches("error");
        return;
      }
      const r = await outcome(
        api.POST("/v1/category-rules/matches", {
          params: { query: { otherThan: transaction.id } },
          body: { conditions: rule.conditions },
        }),
      );
      if (!live) return;
      if (!r.ok) return setMatches("error");
      // N = the ones the run will change (the server leaves «вручну» and «з файлу»), without this transaction: the
      // breakdown counts exactly those; without one, `applicable` less this transaction when it is in it.
      const { applicable, applicableCategories, items } = r.data;
      const self = currentSource === "manual" || currentSource === "file" ? 0 : 1;
      setMatches(
        applicableCategories
          ? {
              others: applicableCategories.reduce((sum, c) => sum + c.count, 0),
              detail: { categories: applicableCategories, items },
              off: rule.off,
            }
          : { others: Math.max(0, applicable - self), detail: null, off: rule.off },
      );
    });
    return () => {
      live = false;
    };
  }, [api, rulesOn, merchant, currentSource, transaction.id, matchesTry]);

  useEffect(() => {
    let live = true;
    void loadCategories(api).then((r) => {
      if (live) setCategories(r.kind === "ready" ? r.data : "error");
    });
    void frequentFor(api, transaction.counterparty).then((ids) => live && setFrequent(ids));
    return () => {
      live = false;
    };
  }, [api, transaction.counterparty, stamp]);

  const kind = transaction.type === "income" ? "income" : "expense";
  const groups = useMemo(
    () => (typeof categories === "string" ? [] : choicesOf(categories, kind)),
    [categories, kind],
  );
  const top = useMemo(() => {
    const all = new Map(groups.flatMap((g) => g.categories.map((c) => [c.value, c] as const)));
    return frequent.flatMap((id) => {
      const c = all.get(id);
      return c ? [c] : [];
    });
  }, [groups, frequent]);
  const categoryName = (id: string | null) =>
    id === null
      ? t("transactionRow.uncategorized")
      : ((typeof categories === "string" ? undefined : categories.byId.get(id)?.name) ?? "—");

  const finish = () => {
    if (notice.current && session === autoRuleSession()) announceAutoRule(notice.current);
    notice.current = null;
    onSaved();
  };

  const save = async () => {
    if (busy || chosen === null) return;
    setBusy(true);
    setError(null);
    const put = await outcome(
      api.PUT("/v1/transactions/{transactionId}/category", {
        params: { path: { transactionId: transaction.id } },
        // The switch is an explicit choice: the merchant's rule is made or changed even when the category stays.
        body: {
          categoryId: chosen,
          // Also with no name known here (the merchant not read): the server knows the merchant, if there is one.
          ...(rulesOn ? { merchantRule: past ? "always" : "auto" } : {}),
        },
      }),
    );
    if (!put.ok) {
      setBusy(false);
      return setError("save");
    }
    const autoRule = put.data.autoRule;
    const made = madeRule(autoRule);
    if (made) {
      rulesChanged();
      notice.current = { kind: "made", rule: made, category: categoryName(made.change.categoryId) };
    } else if (autoRule?.result === "limit") notice.current = { kind: "limit" };
    if (past) {
      // BUD-01@main-flows FR 3: the explicit «Застосувати до минулих» — the server skips «вручну», «з файлу», transfers and splits.
      const ruleId = autoRule?.ruleId;
      const run = ruleId
        ? await outcome(
            api.POST("/v1/category-rules/{ruleId}/apply", { params: { path: { ruleId } }, body: {} }),
          )
        : null;
      if (!run?.ok) {
        // The category is saved: the dialog stays open with the message; closing it reloads the page.
        setBusy(false);
        setError(autoRule?.result === "limit" ? "limit" : "apply");
        setSaved(true);
        return;
      }
    }
    setBusy(false);
    finish();
  };

  // Once saved (the past was not changed) nothing typed is left to lose.
  const dirty = !saved && (chosen !== currentId || past);
  // «Нова категорія» takes the dialog's place; the choices made behind it are still unsaved.
  useBeforeUnload(creating && dirty);

  if (creating && typeof categories !== "string")
    return (
      <QuickCategory
        groups={categories.groups.filter((g) => g.kind !== "service" && g.kind === kind)}
        onCancel={() => setCreating(false)}
        onCreated={async (id) => {
          setStamp((n) => n + 1);
          setChosen(id);
          setCreating(false);
        }}
      />
    );
  return (
    <GuardedDialog
      unsaved={{
        dirty,
        canSave: chosen !== null,
        subject: "categoryChange",
        busyLabel: t("tx.saving"),
        onSave: () => void save(),
      }}
      open
      onClose={close}
      title={t("txDetail.category.change")}
      closeLabel={t("shell.close")}
      align="start"
      busy={busy}
      error={
        error ? (
          <p>
            {t(
              error === "save"
                ? "txDetail.category.error"
                : error === "limit"
                  ? "autoRule.limit"
                  : "txDetail.category.applyError",
            )}
          </p>
        ) : undefined
      }
      actions={[
        { label: t("newTx.cancel"), onClick: close, variant: "secondary" },
        {
          label: t("txDetail.save"),
          busyLabel: t("tx.saving"),
          variant: "primary",
          onClick: () => void save(),
          disabled: chosen === null || saved,
        },
      ]}
    >
      {categories === "loading" ? (
        <div aria-busy="true">
          <Skeleton variant="text" lines={3} />
        </div>
      ) : categories === "error" ? (
        <p role="alert">{t("txDetail.category.error")}</p>
      ) : (
        <CategorySelect
          label={t("newTx.category")}
          value={chosen ?? ""}
          onChange={setChosen}
          merchant={merchant}
          top={top}
          groups={groups}
          onCreate={() => setCreating(true)}
          placeholder={t("transactionRow.uncategorized")}
        />
      )}
      {rulesOn && merchant ? (
        <div className="txd-oneoff">
          {/* FR 20: said only for another category, and not under the merchant's rule switched off (none is made). */}
          {chosen !== null &&
          chosen !== currentId &&
          typeof matches !== "string" &&
          (past || !matches.off) ? (
            <p className="ws-muted">{t("txDetail.category.ruleHint", { merchant })}</p>
          ) : null}
          <Checkbox
            label={
              others === null
                ? t("txDetail.category.reviewed.other", { count: "…", merchant })
                : counted(t, locale, "txDetail.category.reviewed", others, { merchant })
            }
            hint={t("txDetail.category.reviewedHint")}
            checked={past}
            disabled={busy || chosen === null || !others}
            onChange={setPast}
          />
          {matches === "loading" ? (
            <div aria-busy="true">
              <Skeleton variant="text" lines={2} />
            </div>
          ) : matches === "error" ? (
            <div role="alert">
              <p>{t("txDetail.category.past.error")}</p>
              <Button
                label={t("state.error.retry")}
                onClick={() => {
                  setMatches("loading");
                  setMatchesTry((n) => n + 1);
                }}
              />
            </div>
          ) : matches.others > 0 && matches.detail && typeof categories !== "string" ? (
            <CategoryPast
              past={matches.detail}
              count={matches.others}
              nameOf={categoryName}
              // These rows change only with the box on.
              next={past ? chosen : null}
            />
          ) : null}
        </div>
      ) : null}
    </GuardedDialog>
  );
}

/**
 * The merchant's own rule, as the server picks it: its conditions, else «Мерчант дорівнює», and whether it is switched
 * off; null — not read.
 */
async function merchantRuleNow(
  api: ApiClient,
  merchant: string,
): Promise<{ readonly conditions: ConditionIn[]; readonly off: boolean } | null> {
  const [o, categories] = await Promise.all([outcome(api.GET("/v1/category-rules")), loadCategories(api)]);
  if (!o.ok || categories.kind !== "ready") return null;
  // BUD-21 FR 16: a rule «Переказ» only flags; the server never takes it for the merchant's category rule.
  const transfer = new Set(
    categories.data.groups
      .filter((g) => g.kind === "service")
      .flatMap((g) => g.categories.filter((c) => c.systemKey === "transfer").map((c) => c.id)),
  );
  const fold = (s: string) => s.trim().toLocaleLowerCase("uk");
  const own = o.data.items.filter((r) => {
    const [c, ...more] = r.conditions;
    return (
      r.accountIds.length === 0 &&
      !transfer.has(r.categoryId) &&
      more.length === 0 &&
      c?.field === "merchant" &&
      (c.operator === "equals" || c.operator === "contains") &&
      fold(c.value) === fold(merchant)
    );
  });
  const rule = own.find((r) => r.enabled) ?? own[0];
  return {
    conditions: (rule?.conditions as ConditionIn[] | undefined) ?? [
      { field: "merchant", operator: "equals", value: merchant },
    ],
    off: rule !== undefined && !rule.enabled,
  };
}

const TYPE_KEY = {
  expense: "txDetail.edit.type.expense",
  income: "txDetail.edit.type.income",
  transfer: "txDetail.edit.type.transfer",
} as const;

/**
 * «Змінити тип» (IMP-03@PoC FR 24, FR 78; rule 10): «Витрата» · «Дохід» · «Переказ». «Переказ» lists the candidates the
 * server gives (the rule of 7 days and 5 % is the server's) and, always last, «Друга частина — на рахунку поза
 * Willowsum». One candidate — chosen already; none — the last one is. «Зберегти» is off until a side is chosen.
 */
export function TypeDialog({
  transaction,
  refund,
  onClose,
  onSaved,
}: {
  transaction: Transaction;
  /** The inflow is a refund: its choice reads «Повернення», not «Дохід». */
  refund: boolean;
  onClose: () => void;
  onSaved: (t: Transaction) => void;
}) {
  const t = useT();
  const api = useAuthApi();
  const choices = typeChoices(transaction);
  const initialType: EditType = transaction.type === "income" ? "income" : "expense";
  const [type, setType] = useState<EditType>(initialType);
  const [side, setSide] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Failure>(null);

  const save = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    if (type === "transfer") {
      const o =
        side === "external"
          ? await outcome(
              api.PUT("/v1/transactions/{transactionId}/one-sided-transfer", {
                params: { path: { transactionId: transaction.id } },
                body: { isTransfer: true },
              }),
            )
          : side
            ? await markPair(api, transaction.id, side)
            : null;
      setBusy(false);
      if (o?.ok) return onSaved(transaction);
      return setError(o ? changeFailure(o) : { key: "pairs.manual.error" });
    }
    const body = editBody(transaction, {
      counterparty: transaction.counterparty ?? "",
      description: transaction.description ?? "",
      type,
    });
    if (body === null) return onClose();
    const o = await outcome(
      api.PATCH("/v1/transactions/{transactionId}", {
        params: { path: { transactionId: transaction.id } },
        body: { amount: body.amount! },
      }),
    );
    setBusy(false);
    if (o.ok) onSaved(o.data);
    else setError(changeFailure(o));
  };

  return (
    <GuardedDialog
      unsaved={{
        dirty: type !== initialType,
        canSave: !(type === "transfer" && side === null),
        subject: "type",
        busyLabel: t("txDetail.merchant.saving"),
        onSave: () => void save(),
      }}
      open
      onClose={onClose}
      title={t("txDetail.type.change")}
      closeLabel={t("shell.close")}
      align="start"
      busy={busy}
      error={error ? <p>{errorText(t, error)}</p> : undefined}
      actions={[
        { label: t("newTx.cancel"), onClick: onClose, variant: "secondary" },
        {
          label: t("txDetail.merchant.save"),
          busyLabel: t("txDetail.merchant.saving"),
          variant: "primary",
          onClick: () => void save(),
          disabled: type === "transfer" && side === null,
        },
      ]}
    >
      <Segmented
        legend={t("txDetail.edit.type")}
        options={choices.map((c) => ({
          value: c,
          label: t(c === "income" && refund ? "txDetail.edit.type.refund" : TYPE_KEY[c]),
        }))}
        value={type}
        onChange={(v) => setType(v as EditType)}
      />
      {type === "transfer" ? <Sides transactionId={transaction.id} side={side} onSide={setSide} /> : null}
    </GuardedDialog>
  );
}

function Sides({
  transactionId,
  side,
  onSide,
}: {
  transactionId: string;
  side: string | null;
  onSide: (id: string) => void;
}) {
  const { t } = useI18n();
  const { state, reload } = useCounterparts(transactionId);
  const ready = state.kind === "ready" ? state.data : null;
  const items = useMemo(() => ready?.counterparts.items ?? [], [ready]);
  // One candidate is chosen already; with none the last item is. A layout effect: the choice is in the same
  // commit as the list, never a frame with the radios unchecked.
  useLayoutEffect(() => {
    if (state.kind !== "ready" || side !== null) return;
    if (items.length === 0) onSide("external");
    else if (items.length === 1 && items[0]!.markable) onSide(items[0]!.transactionId);
  }, [state.kind, items, side, onSide]);
  const picked = items.find((c) => c.transactionId === side) ?? null;
  if (state.kind === "loading")
    return (
      <div aria-busy="true" aria-label={t("pairs.loading")}>
        <Skeleton variant="row" lines={3} />
      </div>
    );
  if (state.kind !== "ready")
    return (
      <ErrorState
        placement="block"
        text={t("pairs.manual.loadError")}
        code={state.kind === "error" ? state.supportId : undefined}
        onRetry={reload}
      />
    );
  return (
    <>
      <fieldset className="pair-candidates">
        <legend>{t("txDetail.type.otherSide")}</legend>
        {items.length === 0 ? <p className="ws-muted">{t("pairs.manual.empty")}</p> : null}
        {items.map((c) => (
          <Candidate
            key={c.transactionId}
            c={c}
            name={ready!.names.get(c.accountId) ?? "—"}
            checked={side === c.transactionId}
            onChoose={() => onSide(c.transactionId)}
          />
        ))}
        <label className="pair-candidate">
          <input
            type="radio"
            name="pair-candidate"
            checked={side === "external"}
            onChange={() => onSide("external")}
          />
          <span className="pair-candidate-text">
            <span>{t("txDetail.type.external")}</span>
            <span className="ws-muted">{t("txDetail.type.externalHint")}</span>
          </span>
        </label>
      </fieldset>
      {picked ? <Difference c={picked} /> : null}
    </>
  );
}
