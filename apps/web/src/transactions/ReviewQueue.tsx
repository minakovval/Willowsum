import { cardOf } from "../categories/look.ts";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  formatDate,
  formatLocaleOf,
  formatMoney,
  formatNumber,
  speakMoney,
  useI18n,
  useT,
  type Locale,
  type MessageKey,
  type Translate,
} from "@willowsum/i18n";
import {
  Amount,
  Button,
  CategoryChip,
  CategorySelect,
  Checkbox,
  Dialog,
  Icon,
  IconButton,
  Progress,
  Skeleton,
  type CategoryChoice,
  type ToastTone,
  ErrorState,
} from "@willowsum/ui";
import { useAuthApi, type Outcome } from "../auth/api.ts";
import { UNDO_KEYS, useUndoToastKeys } from "../toast/useUndoToastKeys.ts";
import { TRANSACTIONS, transactionPath } from "../routing/routes.ts";
import { hrefFor } from "../routing/useHashPath.ts";
import type { Loaded, TransactionItem } from "./list.ts";
import { QuickCategory } from "./NewTransactionDialog.tsx";
import { loadRuleQuestion, RuleQuestion, type Question } from "./RuleQuestion.tsx";
import { refreshReviewCount, useDoubtfulCount, useReviewCount, useReviewSum } from "./reviewCount.ts";
import {
  confirmCard,
  frequentFor,
  groupIds,
  loadCards,
  loadCategories,
  loadExplanation,
  loadGroupRows,
  loadGroups,
  loadUngroupedCards,
  merchantFromDescription,
  reloadCard,
  rememberGroup,
  type RuleRun,
  reopenCard,
  runBulk,
  setCategory,
  undoableReports,
  undoBulk,
  undoRuleRun,
  type BulkReport,
  type Categories,
  type GroupExplanation,
  type GroupRow,
  type ReviewCard,
  type ReviewGroup,
  type ReviewGroups,
} from "./review.ts";
import { AppToast } from "../toast/AppToast.tsx";
import { autoRuleText, madeRule, rulesChanged, undoAutoRule, type MadeRule } from "./autoRule.ts";

/**
 * BUD-12@PoC b) (wave 2, row 121): S-058 «До розбору», the tab of «Гроші → Транзакції» (canvas PocMoneyReview,
 * PocMoneyReviewDone; texts PocMoneyReviewTexts). The progress in transactions (FR 15), the switch «Мерчанти / По
 * одній» (FR 14; «Мерчанти» by default when a merchant has more than one transaction), the merchant groups, the cards
 * one by one with «Пропустити», «Змінити категорію» and «Підтвердити» (FR 2–5), «Відмінити» of the last action in a
 * toast (FR 6), the version conflict (FR 7), the category picker (FR 16) and «Усе розібрано» (FR 13). There is no
 * group «Без мерчанта» (owner correction 2026-11-26, row 226): the transactions the server reports as `ungrouped`
 * follow the merchant groups as cards one by one, each with the merchant its bank description names (FR 14).
 * A group is a row with up to two category buttons and «Інша категорія»: one press makes the merchant's rule and
 * confirms the group (FR 14, FR 16). The row opens under itself — «Чому <мерчант>» and the first 4 transactions — and
 * the progress says «лишилось N на <сума>» (FR 15). On a page of groups read from part of the queue (`truncated`, #491
 * security review) a group's suggestion may come from part of the group: its row has no actions there.
 */
type Mode = "groups" | "cards";
const FORMS = ["one", "few", "many", "other"] as const;

function plural(t: Translate, locale: Locale, base: string, count: number): string {
  const rule = new Intl.PluralRules(formatLocaleOf(locale)).select(count);
  const form = (FORMS as readonly string[]).includes(rule) ? rule : "other";
  return t(`${base}.${form}` as MessageKey, { count });
}

interface ToastState {
  readonly key: number;
  readonly text: string;
  readonly tone: ToastTone;
  readonly undo?: (() => void) | undefined;
  /** The action's label when it is not «Відмінити» (FR 14: «Скасувати» of «Запам'ятати»). */
  readonly undoLabel?: MessageKey | undefined;
}

interface Base {
  readonly groups: ReviewGroups | null;
  readonly categories: Categories;
}

export function ReviewQueue() {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const count = useReviewCount(false);
  const doubtful = useDoubtfulCount();
  const sum = useReviewSum();
  const [attempt, setAttempt] = useState(0);
  const [base, setBase] = useState<Loaded<Base>>({ kind: "loading" });
  const [chosen, setChosen] = useState<Mode | null>(null);
  const [done, setDone] = useState(0);
  const [toast, setToast] = useState<ToastState | null>(null);
  /** BUD-21@main-flows FR 13: the transaction just decided; its question (if the server has one) is shown under the queue. */
  const [decided, setDecided] = useState<{ id: string; question: Question } | null>(null);
  const decide = (id: string, question: Question | null) => setDecided(question ? { id, question } : null);
  const modeId = useId();
  /** The group row an action started on: when it leaves the queue with the focus, the focus goes on. */
  const leaving = useRef<{ id: string; index: number } | null>(null);
  useEffect(() => {
    const row = leaving.current;
    if (!row || base.kind !== "ready" || base.data.groups?.items.some((g) => g.id === row.id)) return;
    leaving.current = null;
    if (document.activeElement && document.activeElement !== document.body) return;
    const rows = document.querySelectorAll<HTMLElement>(".review-group-name");
    (rows[Math.min(row.index, rows.length - 1)] ?? document.querySelector<HTMLElement>("h1"))?.focus();
  });

  useEffect(() => {
    let live = true;
    void Promise.all([loadGroups(api), loadCategories(api), refreshReviewCount(api)]).then(
      ([groups, categories]) => {
        if (!live) return;
        if (categories.kind !== "ready") return setBase(categories);
        // Grouping switched off (`merchants.review-groups`): the queue is the cards alone.
        if (groups.kind === "off")
          return setBase({ kind: "ready", data: { groups: null, categories: categories.data } });
        if (groups.kind !== "ready") return setBase(groups);
        setBase({ kind: "ready", data: { groups: groups.data, categories: categories.data } });
      },
      () => live && setBase({ kind: "error" }),
    );
    return () => {
      live = false;
    };
  }, [api, attempt]);

  const reloadGroups = useCallback(async () => {
    const [groups] = await Promise.all([loadGroups(api), refreshReviewCount(api)]);
    if (groups.kind === "ready")
      setBase((b) => (b.kind === "ready" ? { kind: "ready", data: { ...b.data, groups: groups.data } } : b));
  }, [api]);
  /** The categories as last read: a confirmation started before «Нова категорія» still names the new one. */
  const lastRead = useRef<Categories | null>(null);
  const reloadCategories = useCallback(async () => {
    const categories = await loadCategories(api);
    if (categories.kind !== "ready") return;
    lastRead.current = categories.data;
    setBase((b) =>
      b.kind === "ready" ? { kind: "ready", data: { ...b.data, categories: categories.data } } : b,
    );
  }, [api]);

  const reloadCount = useCallback(() => void reloadGroups(), [reloadGroups]);
  const show = useCallback(
    (text: string, undo?: () => void, tone: ToastTone = "success", undoLabel?: MessageKey) =>
      setToast((prev) => ({ key: (prev?.key ?? 0) + 1, text, tone, undo, undoLabel })),
    [],
  );
  /** BUD-14@poc FR 20: the message of a rule, alone: its «Відмінити» takes back the rule only. */
  const ruleText = useCallback(
    (made: MadeRule) =>
      autoRuleText(
        t,
        made,
        lastRead.current?.byId.get(made.change.categoryId)?.name ??
          (base.kind === "ready" ? base.data.categories.byId.get(made.change.categoryId)?.name : null) ??
          "—",
      ),
    [t, base],
  );
  const showRule = useCallback(
    (made: MadeRule, track?: RuleTrack) =>
      show(
        ruleText(made),
        () => {
          track?.(true);
          void undoAutoRule(api, made).then((ok) => {
            if (ok) return show(t(made.result === "created" ? "autoRule.undone" : "autoRule.undoneChange"));
            track?.(false);
            show(t("autoRule.undoFailed"), undefined, "error");
          });
        },
        "success",
      ),
    [api, t, show, ruleText],
  );
  /**
   * BUD-14@poc FR 20: the rule made for a card whose confirmation failed, by transaction — the «Відмінити» of the card's
   * later confirmation takes it back too. Kept until the card is confirmed or the rule is undone.
   */
  const carriedRules = useRef(new Map<string, MadeRule>());
  // CMP-20 keyboard (#1273): Ctrl/Cmd+Z and F6 reach «Відмінити» of the toast, as for «Транзакцію видалено».
  const { actionRef, giveFocusBack } = useUndoToastKeys(toast?.undo !== undefined);

  if (base.kind === "loading")
    return (
      <div className="review" aria-busy="true">
        <div className="ws-card review-card">
          <Skeleton variant="row" lines={4} />
        </div>
      </div>
    );
  if (base.kind === "off" || base.kind === "error")
    return (
      <section className="ws-card tx-state">
        <ErrorState
          placement="area"
          role="status"
          text={t("review.error.body")}
          code={base.kind === "error" ? base.supportId : undefined}
          onRetry={() => {
            setBase({ kind: "loading" });
            setAttempt((n) => n + 1);
          }}
        />
      </section>
    );

  const { groups, categories } = base.data;
  const left = count ?? groups?.transactionCount ?? 0;
  const total = done + left;
  // FR 14: the transactions without a merchant (`ungrouped`) are no group: they follow the groups as cards.
  const ungrouped = groups && groups.ungrouped.count > 0 ? groups.ungrouped : null;
  const merchantGroups = groups;
  // FR 14: «Мерчанти» by default when a merchant has more than one transaction in the queue.
  const mode: Mode =
    merchantGroups === null
      ? "cards"
      : (chosen ?? (merchantGroups.items.some((g) => g.count > 1) ? "groups" : "cards"));
  const confirmed = (n: number) => setDone((d) => Math.max(0, d + n));

  const toastView = toast ? (
    <AppToast
      key={toast.key}
      text={toast.text}
      tone={toast.tone}
      closeLabel={t("shell.close")}
      onDismiss={() => {
        giveFocusBack();
        setToast(null);
      }}
      action={
        toast.undo
          ? {
              label: t(toast.undoLabel ?? "review.undo"),
              onAction: () => {
                giveFocusBack();
                setToast(null);
                toast.undo?.();
              },
            }
          : undefined
      }
      actionRef={actionRef}
      actionKeys={toast.undo ? UNDO_KEYS : undefined}
    />
  ) : null;

  /** FR 13: the question stays under the queue — and under «Усе розібрано» when the decided row was the last one. */
  const questionView = decided ? (
    <RuleQuestion
      key={decided.id}
      transactionId={decided.id}
      question={decided.question}
      categories={categories}
      onClose={() => setDecided(null)}
    />
  ) : null;

  // BUD-12@PoC FR 13: nothing is «розібрано» while a doubtful pair still waits above.
  if (left === 0 && doubtful > 0)
    return (
      <div className="review">
        {questionView}
        {toastView}
      </div>
    );

  if (left === 0)
    return (
      <div className="review">
        {done > 0 ? (
          <Progress label={t("review.progress.label")} value={done} max={done} state="done" />
        ) : null}
        <section className="ws-card review-done" aria-labelledby="review-done-title">
          <span className="review-done-icon" aria-hidden="true">
            <Icon name="check" size={32} />
          </span>
          <h2 id="review-done-title" className="ws-text-heading-3">
            {t("review.empty.title")}
          </h2>
          <p className="ws-muted">
            {done > 0 ? plural(t, locale, "review.empty.done", done) : t("review.empty.none")}
          </p>
          <Button label={t("review.empty.back")} href={hrefFor(TRANSACTIONS.path)} />
        </section>
        {questionView}
        {toastView}
      </div>
    );

  return (
    <div className="review">
      <div className="review-head">
        <Progress
          label={t("review.progress.label")}
          value={done}
          max={total}
          text={
            sum ? (
              <>
                <b className="ws-progress-count">
                  {t("progress.count", {
                    done: formatNumber(locale, String(done)),
                    total: formatNumber(locale, String(total)),
                  })}
                </b>{" "}
                {t("progress.left", { left: formatNumber(locale, String(total - done)) })}{" "}
                {t("review.progress.onSum")}{" "}
                <Amount
                  value={formatMoney(locale, sum.amount, sum.currency)}
                  spoken={speakMoney(locale, sum.amount, sum.currency)}
                />
              </>
            ) : undefined
          }
        />
        {groups !== null ? (
          <fieldset className="ws-segmented review-mode">
            <legend className="ws-visually-hidden">{t("review.mode.label")}</legend>
            <div className="ws-segmented-options">
              {(["groups", "cards"] as const).map((m) => (
                <label key={m} className="ws-segmented-option">
                  <input
                    type="radio"
                    name={modeId}
                    value={m}
                    checked={mode === m}
                    onChange={() => setChosen(m)}
                  />
                  {t(m === "groups" ? "review.mode.groups" : "review.mode.cards")}
                </label>
              ))}
            </div>
          </fieldset>
        ) : null}
      </div>
      {mode === "groups" && merchantGroups ? (
        <GroupsView
          groups={merchantGroups}
          ungrouped={ungrouped}
          categories={categories}
          onCardConfirmed={confirmed}
          onDecided={decide}
          show={show}
          reloadCount={reloadCount}
          onRule={showRule}
          ruleText={ruleText}
          carriedRules={carriedRules}
          reloadGroups={reloadGroups}
          onActing={(row) => {
            // The person works in this list: it does not turn into cards when the last group of several is gone.
            setChosen("groups");
            leaving.current = row;
          }}
          onConfirmed={async (n, reports, limit, leftUncategorised) => {
            confirmed(n);
            // FR 6, AC12: «Відмінити» only while the API says `undo.available`, and not after its `undo.until`.
            const undoable = undoableReports(reports);
            const text = [
              leftUncategorised
                ? t("review.toast.groupLeft", { transactions: plural(t, locale, "review.count", n) })
                : t("review.toast.group", { transactions: plural(t, locale, "bulk.tx", n) }),
              ...(limit ? [t("autoRule.limit")] : []),
            ].join(". ");
            const undoGroup = undoable
              ? async () => {
                  if (Date.now() >= undoable.until) return show(t("bulk.error.title"), undefined, "error");
                  const back = await undoBulk(api, undoable.ids);
                  if (back.restored > 0) confirmed(-back.restored);
                  await reloadGroups();
                  // The first undo passed and a later one failed: the group is back, its category is not.
                  if (back.failure && back.undone > 0)
                    show(
                      back.notRestored > 0
                        ? t("review.undo.partialCount", { notRestored: back.notRestored })
                        : t("review.undo.partial"),
                      undefined,
                      "error",
                    );
                  else if (back.failure) show(failureText(t, back.failure), undefined, "error");
                }
              : null;
            if (undoGroup) show(text, () => void undoGroup(), "success");
            else show(text);
            await reloadGroups();
          }}
          reloadCategories={reloadCategories}
          onRemembered={async (text, run) => {
            confirmed(run.confirmed);
            // FR 6, AC12: «Скасувати» only while the API says `undo.available`, and not after its `undo.until`.
            const undo = run.undo.available
              ? () => {
                  void (async () => {
                    if (Date.now() >= Date.parse(run.undo.until))
                      return show(t("bulk.error.title"), undefined, "error");
                    const back = await undoRuleRun(api, run.id);
                    if (!back.ok) return show(failureText(t, back), undefined, "error");
                    if (back.data.rule.removed) rulesChanged();
                    const restored = back.data.restored ?? run.confirmed;
                    confirmed(-restored);
                    await reloadGroups();
                    const transactions = plural(t, locale, "bulk.tx", restored);
                    const notRestored = back.data.notRestored ?? 0;
                    const done =
                      notRestored > 0
                        ? t("review.remember.undonePartial", { transactions, notRestored })
                        : t(
                            back.data.rule.removed === false
                              ? "review.remember.undoneKept"
                              : "review.remember.undone",
                            { transactions },
                          );
                    // BUD-14 AC31: a rule this action made and could not take back is told, not passed over.
                    const stayed = back.data.rule.created && back.data.rule.removed === false;
                    show(stayed ? `${done}. ${t("autoRule.undoFailed")}` : done);
                  })();
                }
              : undefined;
            show(text, undo, "success", "review.remember.undo");
            await reloadGroups();
          }}
        />
      ) : (
        <CardsView
          categories={categories}
          onConfirmed={confirmed}
          onDecided={decide}
          show={show}
          ruleText={ruleText}
          onRule={showRule}
          carriedRules={carriedRules}
          reloadCategories={reloadCategories}
          reloadCount={reloadCount}
        />
      )}
      {questionView}
      {toastView}
    </div>
  );
}

/** The circle tone and icon of a category for the picker (the chart palette of its group). */
export function choicesOf(
  categories: Categories,
  kind: "expense" | "income" | null,
): { id: string; title: string; categories: CategoryChoice[] }[] {
  return categories.groups
    .filter((g) => g.kind !== "service" && (kind === null || g.kind === kind))
    .map((g) => ({
      id: g.id,
      title: g.name,
      categories: g.categories
        .filter((c) => !c.hidden)
        .map((c) => ({ value: c.id, label: c.name, card: cardOf(c) })),
    }));
}

/**
 * FR 16: the pencil «Змінити категорію» — search, «Часто для <мерчанта>» first, every category by group, «Нова
 * категорія» last. The choice is the action: it is applied (to the whole group in «Мерчанти») and confirmed.
 */
function CategoryDialog({
  merchant,
  counterparty,
  kind,
  categories,
  onChoose,
  onClose,
  reloadCategories,
}: {
  merchant: string;
  counterparty: string | null;
  kind: "expense" | "income" | null;
  categories: Categories;
  onChoose: (categoryId: string) => void;
  onClose: () => void;
  reloadCategories: () => Promise<void>;
}) {
  const t = useT();
  const api = useAuthApi();
  const [frequent, setFrequent] = useState<string[]>([]);
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    let live = true;
    void frequentFor(api, counterparty).then((ids) => live && setFrequent(ids));
    return () => {
      live = false;
    };
  }, [api, counterparty]);
  const groups = useMemo(() => choicesOf(categories, kind), [categories, kind]);
  const top = useMemo(() => {
    const all = new Map(groups.flatMap((g) => g.categories.map((c) => [c.value, c] as const)));
    return frequent.flatMap((id) => {
      const c = all.get(id);
      return c ? [c] : [];
    });
  }, [groups, frequent]);

  if (creating)
    return (
      <QuickCategory
        groups={categories.groups.filter((g) => g.kind !== "service" && (kind === null || g.kind === kind))}
        onCancel={() => setCreating(false)}
        onCreated={async (id) => {
          await reloadCategories();
          onChoose(id);
        }}
      />
    );
  return (
    <Dialog
      open
      onClose={onClose}
      title={t("review.edit")}
      align="start"
      closeLabel={t("shell.close")}
      actions={[{ label: t("newTx.cancel"), onClick: onClose }]}
    >
      <CategorySelect
        label={t("review.dialog.label")}
        value=""
        onChange={onChoose}
        merchant={merchant}
        top={top}
        groups={groups}
        onCreate={() => setCreating(true)}
        placeholder={t("transactionRow.uncategorized")}
      />
    </Dialog>
  );
}

/** «−74,60 €» or «−74,60 € · −1 200,00 ₴»: the group's signed sum in each of its currencies, never converted. */
function totalsText(locale: Locale, totals: ReviewGroup["totals"]): string {
  return totals.map((x) => formatMoney(locale, x.amount, x.currency, { signed: true })).join(" · ");
}

function failureText(t: Translate, o: Exclude<Outcome<unknown>, { ok: true }>): string {
  const code = o.kind === "problem" ? o.supportId : undefined;
  return code ? `${t("bulk.error.title")} · ${t("tx.error.code", { code })}` : t("bulk.error.title");
}

/** FR 14: the groups by merchant as the rows of a table; one row opens under itself (canvas ScreenReview, sections 1–3). */
function GroupsView({
  groups,
  ungrouped,
  categories,
  onConfirmed,
  onRule,
  ruleText,
  carriedRules,
  onCardConfirmed,
  onDecided,
  show,
  reloadCount,
  reloadGroups,
  reloadCategories,
  onRemembered,
  onActing,
}: {
  groups: ReviewGroups;
  /** The transactions without a merchant: no group, the cards one by one after the groups. */
  ungrouped: ReviewGroups["ungrouped"] | null;
  categories: Categories;
  onConfirmed: (
    count: number,
    reports: BulkReport[],
    limit: boolean,
    leftUncategorised: boolean,
  ) => Promise<void>;
  onRule: (made: MadeRule, track?: RuleTrack) => void;
  ruleText: (made: MadeRule) => string;
  carriedRules: CarriedRules;
  onCardConfirmed: (n: number) => void;
  onDecided: (transactionId: string, question: Question | null) => void;
  show: (text: string, undo?: () => void, tone?: ToastTone) => void;
  reloadCount: () => void;
  reloadGroups: () => Promise<void>;
  reloadCategories: () => Promise<void>;
  onRemembered: (toastText: string, run: RuleRun) => Promise<void>;
  /** A press on a row started: where the row stands, for the focus after it leaves. */
  onActing: (row: { id: string; index: number }) => void;
}) {
  const { t, locale } = useI18n();
  const [openId, setOpenId] = useState<string | null>(null);
  /** One action of a group at a time: a second press, on this row or another, starts nothing. */
  const acting = useRef(false);
  const [actingNow, setActingNow] = useState(false);
  return (
    <>
      {groups.items.length > 0 ? (
        <section className="ws-card review-group-list" aria-labelledby="review-queue-title">
          <p className="review-group-list-head">
            <span id="review-queue-title" className="review-eyebrow">
              {t("review.queue.title")}
            </span>{" "}
            <span className="ws-muted">
              {t("review.queue.byMerchant", {
                transactions: plural(t, locale, "review.count", groups.transactionCount),
              })}
            </span>
          </p>
          <div className="review-group-columns" aria-hidden="true">
            <span />
            <span>{t("review.col.merchant")}</span>
            <span className="review-col-amount">{t("review.col.amount")}</span>
          </div>
          <ul className="review-group-rows" aria-label={t("review.groups.label")}>
            {groups.items.map((g, index) => (
              <GroupItem
                key={g.id}
                group={g}
                open={openId === g.id}
                onToggle={() => setOpenId((id) => (id === g.id ? null : g.id))}
                truncated={groups.truncated}
                categories={categories}
                waiting={actingNow}
                start={() => {
                  if (acting.current) return false;
                  acting.current = true;
                  setActingNow(true);
                  onActing({ id: g.id, index });
                  return true;
                }}
                end={() => {
                  acting.current = false;
                  setActingNow(false);
                }}
                show={show}
                reloadGroups={reloadGroups}
                onConfirmed={onConfirmed}
                onDecided={onDecided}
                reloadCategories={reloadCategories}
                onRemembered={onRemembered}
              />
            ))}
          </ul>
          {groups.count > groups.items.length ? (
            <p className="ws-muted review-more">
              {t("review.groups.more", { count: groups.count, shown: groups.items.length })}
            </p>
          ) : null}
        </section>
      ) : null}
      {ungrouped ? (
        <section className="review-nomerchant" aria-labelledby="review-nomerchant-title">
          <h2 id="review-nomerchant-title" className="review-eyebrow">
            {t("review.noMerchant.title")}
          </h2>
          <p className="ws-muted review-more">
            {t("review.noMerchant.hint", {
              transactions: plural(t, locale, "review.count", ungrouped.count),
            })}
          </p>
          <CardsView
            source={{ count: ungrouped.count }}
            categories={categories}
            onConfirmed={onCardConfirmed}
            onDecided={onDecided}
            show={show}
            ruleText={ruleText}
            onRule={onRule}
            carriedRules={carriedRules}
            reloadCategories={reloadCategories}
            reloadCount={reloadCount}
          />
        </section>
      ) : null}
    </>
  );
}

/** The most transactions of an opened group shown before «Показати всі N» (the canvas: the first 4). */
const GROUP_PREVIEW = 4;
/** The category buttons of a row. */
const ROW_CHOICES = 2;

/** True once the element has come into view (at once where the browser cannot tell). */
function useShown(ref: { readonly current: Element | null }): boolean {
  const [shown, setShown] = useState(typeof IntersectionObserver === "undefined");
  useEffect(() => {
    const el = ref.current;
    if (shown || !el) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setShown(true);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref, shown]);
  return shown;
}

/**
 * FR 14: the categories of a row's buttons — the group's suggestion first, then the most used ones with its
 * description. A button never changes its category: what is read later only comes after. Hidden and unknown ones
 * are not offered; a failed read leaves the suggestion alone.
 */
function useRowChoices(
  group: ReviewGroup,
  categories: Categories,
  shown: boolean,
): { id: string; name: string }[] {
  const api = useAuthApi();
  const [frequent, setFrequent] = useState<string[]>([]);
  const counterparty = group.counterparty;
  useEffect(() => {
    // Without a description the API answers with the categories used lately, which are not this merchant's.
    if (!shown || !counterparty) return;
    let live = true;
    void frequentFor(api, counterparty).then(
      (ids) => live && setFrequent(ids),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [api, counterparty, shown]);
  const offered = useMemo(
    () => new Map(choicesOf(categories, null).flatMap((g) => g.categories.map((c) => [c.value, c.label]))),
    [categories],
  );
  return [...new Set([group.suggestedCategoryId, ...frequent])]
    .flatMap((id) => {
      const name = id ? offered.get(id) : undefined;
      return id && name !== undefined ? [{ id, name }] : [];
    })
    .slice(0, ROW_CHOICES);
}

function GroupItem({
  group,
  open,
  onToggle,
  truncated,
  categories,
  waiting,
  start,
  end,
  show,
  reloadGroups,
  onConfirmed,
  onDecided,
  reloadCategories,
  onRemembered,
}: {
  group: ReviewGroup;
  open: boolean;
  onToggle: () => void;
  truncated: boolean;
  categories: Categories;
  /** An action of some group is in flight. */
  waiting: boolean;
  /** False when another action is in flight; `end` when this one is over. */
  start: () => boolean;
  end: () => void;
  show: (text: string, undo?: () => void, tone?: ToastTone) => void;
  reloadGroups: () => Promise<void>;
  onConfirmed: (
    count: number,
    reports: BulkReport[],
    limit: boolean,
    leftUncategorised: boolean,
  ) => Promise<void>;
  onDecided: (transactionId: string, question: Question | null) => void;
  reloadCategories: () => Promise<void>;
  onRemembered: (toastText: string, run: RuleRun) => Promise<void>;
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const panelId = useId();
  const row = useRef<HTMLLIElement>(null);
  /** The control whose action runs: a category id, `leave` or `other` (the dialog). */
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  /** FR 14: the transactions whose flag is off stay in the queue. */
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
  // A closed row says nothing of switched-off flags, so closing it clears them.
  if (!open && kept.size > 0) setKept(new Set());
  const name = group.merchant.name;
  const selected = group.count - kept.size;
  const choices = useRowChoices(group, categories, useShown(row));
  const blocked = (control: string) => selected === 0 || (waiting && busy !== control);

  /**
   * FR 14: a press on a category (`categoryId`) or «Лишити без категорії» (null). With every transaction flagged a
   * category makes the merchant's rule and confirms the group in one server action; with a flag off, or at the limit
   * of rules, the flagged ones are categorised and confirmed by bulk actions and no rule is made.
   */
  const decide = async (control: string, categoryId: string | null) => {
    if (selected === 0 || !start()) return;
    setBusy(control);
    setError(null);
    try {
      await run(categoryId);
    } finally {
      setBusy(null);
      end();
    }
  };

  const run = async (categoryId: string | null) => {
    const fail = async (o: Exclude<Outcome<unknown>, { ok: true }>, note?: string) => {
      setError(note ? `${failureText(t, o)}. ${note}` : failureText(t, o));
      await reloadGroups();
    };
    const label = categoryId
      ? (choicesOf(categories, null)
          .flatMap((g) => g.categories)
          .find((c) => c.value === categoryId)?.label ?? "—")
      : null;
    let limit = false;
    if (categoryId && kept.size === 0) {
      const made = await rememberGroup(api, group.id, categoryId);
      if (made.ok) {
        if (made.data.rule.created) rulesChanged();
        return onRemembered(
          t("review.remember.toast", {
            merchant: name,
            category: label!,
            transactions: plural(t, locale, "bulk.tx", made.data.confirmed),
          }),
          made.data,
        );
      }
      // The server changes nothing when it refuses: the category is still saved, without a rule.
      if (made.kind !== "problem" || made.problem.code !== "LIMIT_REACHED") return fail(made);
      limit = true;
    }
    const read = await groupIds(api, group.id);
    if (!read.ok) return fail(read);
    const ids = read.data.filter((id) => !kept.has(id));
    if (ids.length === 0) return;
    // The category goes to all of them first (lead decision 2026-11-17 in #491).
    let setReports: BulkReport[] = [];
    if (categoryId && (categoryId !== group.suggestedCategoryId || group.mixedCategories)) {
      const set = await runBulk(api, "transactions.set-category", ids, { categoryId });
      if (!set.ok) return fail(set);
      setReports = set.data;
    }
    // BUD-21 FR 13: the server answers only for a transaction still in the queue, so the question is read before
    // confirming. At the limit of rules there is no rule to offer.
    const question = limit ? null : await loadRuleQuestion(api, ids[0]!, categoryId);
    const confirmed = await runBulk(api, "transactions.confirm-category", ids, {});
    if (!confirmed.ok) {
      const note = limit ? t("autoRule.limit") : undefined;
      if (setReports.length === 0) return fail(confirmed, note);
      // Half done: the row may be gone or changed after the reload, so the message stands apart from it.
      const text = [t("review.group.setOnly", { category: label! }), failureText(t, confirmed)];
      show([...text, ...(note ? [note] : [])].join(". "), undefined, "error");
      return reloadGroups();
    }
    const changed = confirmed.data.reduce((n, r) => n + r.changed, 0);
    await onConfirmed(changed, [...setReports, ...confirmed.data], limit, categoryId === null);
    onDecided(ids[0]!, question);
  };

  return (
    <li ref={row} className="review-group-item ws-divided-item" data-open={open ? "true" : undefined}>
      <div
        className="review-group-row"
        onClick={(e) => {
          // A click on the row opens it; one on a button or a field inside it does its own work.
          if (!(e.target as HTMLElement).closest("button, a, input, label")) onToggle();
        }}
      >
        <IconButton
          icon={open ? "chevron-down" : "chevron-right"}
          label={t(open ? "review.group.collapse" : "review.group.expand", { merchant: name })}
          expanded={open}
          controls={panelId}
          onClick={onToggle}
        />
        <div className="review-group-main">
          {/* Takes the focus when the row above leaves: no control, so a second Enter decides nothing. */}
          <span className="review-group-name" tabIndex={-1}>
            <span className="review-group-title">
              <span className="review-initials" aria-hidden="true">
                {group.merchant.initials}
              </span>
              <span className="review-group-merchant">{name}</span>
            </span>
            <span className="ws-muted">{plural(t, locale, "review.count", group.count)}</span>
          </span>
          {truncated ? null : (
            <div className="review-group-actions">
              {choices.map((c) => (
                <Button
                  key={c.id}
                  className="review-choice"
                  label={c.name}
                  ariaLabel={t("review.group.choose", { category: c.name, merchant: name })}
                  loading={busy === c.id}
                  disabled={blocked(c.id)}
                  onClick={() => void decide(c.id, c.id)}
                />
              ))}
              {/* At the end of the line, so that it does not move when a category button is added. */}
              <button
                type="button"
                className="ws-link review-other"
                aria-label={t("review.group.otherFor", { merchant: name })}
                aria-disabled={blocked("other") || undefined}
                aria-busy={busy === "other" || undefined}
                onClick={() => {
                  if (!blocked("other") && busy === null) setEditing(true);
                }}
              >
                {t("review.group.other")}
              </button>
            </div>
          )}
        </div>
        <span className="ws-tabular review-amount review-group-total">
          <Amount value={totalsText(locale, group.totals)} />
        </span>
      </div>
      {error && !open ? (
        <p className="review-error review-group-error" role="alert">
          {error}
        </p>
      ) : null}
      {open ? (
        <GroupPanel
          id={panelId}
          group={group}
          truncated={truncated}
          kept={kept}
          setKept={setKept}
          error={error}
        >
          {!truncated && group.suggestedCategoryId === null ? (
            <Button
              // Rule 1.8: a button of a group says how many transactions it touches.
              label={group.count > 1 ? t("review.leave.count", { count: selected }) : t("review.leave")}
              loading={busy === "leave"}
              disabled={blocked("leave")}
              onClick={() => void decide("leave", null)}
            />
          ) : null}
        </GroupPanel>
      ) : null}
      {editing ? (
        <CategoryDialog
          merchant={name}
          counterparty={group.counterparty}
          kind={null}
          categories={categories}
          reloadCategories={reloadCategories}
          onClose={() => setEditing(false)}
          onChoose={(id) => {
            setEditing(false);
            void decide("other", id);
          }}
        />
      ) : null}
    </li>
  );
}

/** The part of the opened row: «Чому <мерчант>», the transactions and, without a suggestion, «Лишити без категорії». */
function GroupPanel({
  id,
  group,
  truncated,
  kept,
  setKept,
  error,
  children,
}: {
  id: string;
  group: ReviewGroup;
  truncated: boolean;
  kept: ReadonlySet<string>;
  setKept: (next: ReadonlySet<string>) => void;
  error: string | null;
  children: ReactNode;
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const name = group.merchant.name;
  const [attempt, setAttempt] = useState(0);
  const [why, setWhy] = useState<Loaded<GroupExplanation>>({ kind: "loading" });
  const [rows, setRows] = useState<Loaded<GroupRow[]>>({ kind: "loading" });
  const [all, setAll] = useState(false);

  useEffect(() => {
    let live = true;
    void loadExplanation(api, group.id).then(
      (o) => live && setWhy(o),
      () => live && setWhy({ kind: "error" }),
    );
    return () => {
      live = false;
    };
  }, [api, group.id, attempt]);
  useEffect(() => {
    let live = true;
    void loadGroupRows(api, group.id, all ? null : GROUP_PREVIEW).then(
      (o) => live && setRows(o),
      () => live && setRows({ kind: "error" }),
    );
    return () => {
      live = false;
    };
  }, [api, group.id, all, attempt]);

  const retry = () => {
    setWhy({ kind: "loading" });
    setRows({ kind: "loading" });
    setAttempt((n) => n + 1);
  };
  const flip = (txId: string, on: boolean) => {
    const next = new Set(kept);
    if (on) next.delete(txId);
    else next.add(txId);
    setKept(next);
  };

  return (
    <div id={id} className="review-group-panel">
      {truncated ? <p className="review-note">{t("review.group.truncated")}</p> : null}
      {kept.size > 0 ? (
        <p className="review-note" role="status">
          {t("review.group.partial", { count: group.count - kept.size, total: group.count })}
        </p>
      ) : null}
      {children ? <div className="review-group-leave">{children}</div> : null}
      {error ? (
        <p className="review-error" role="alert">
          {error}
        </p>
      ) : null}
      {why.kind === "error" || rows.kind === "error" ? (
        <div className="review-group-failed" role="alert">
          <p>{t("review.group.detailsError")}</p>
          <Button label={t("tx.error.retry")} onClick={retry} />
        </div>
      ) : null}
      {why.kind === "ready" ? (
        <section className="review-why" aria-label={t("review.why.title", { merchant: name })}>
          <h3 className="ws-text-heading-3">{t("review.why.title", { merchant: name })}</h3>
          <p className="ws-muted">{t(`review.why.source.${why.data.nameSource}` as MessageKey)}</p>
          <ul className="review-why-texts">
            {why.data.texts.map((x) => (
              <li key={x.text}>
                <span className="review-why-text">
                  {x.match ? (
                    <>
                      {x.text.slice(0, x.match.start)}
                      <b>{x.text.slice(x.match.start, x.match.end)}</b>
                      {x.text.slice(x.match.end)}
                    </>
                  ) : (
                    x.text
                  )}
                </span>
                <span className="ws-muted">{plural(t, locale, "review.count", x.count)}</span>
              </li>
            ))}
          </ul>
          {why.data.moreTexts ? <p className="ws-muted">{t("review.why.more")}</p> : null}
        </section>
      ) : null}
      {rows.kind === "ready" ? (
        <div className="review-group-rows-list">
          <ul className="review-tx-list" aria-label={t("review.group.transactions", { merchant: name })}>
            {rows.data.map((r) => {
              const text = r.item.description?.trim() || r.item.counterparty || "—";
              return (
                <li key={r.item.id} className="review-tx-row">
                  <Checkbox
                    label={t("review.group.include", { name: text })}
                    checked={!kept.has(r.item.id)}
                    onChange={(on) => flip(r.item.id, on)}
                  />
                  <span>{formatDate(locale, r.item.date)}</span>
                  <a className="review-card-link" href={hrefFor(transactionPath(r.item.id))}>
                    {text}
                  </a>
                  <span className="ws-muted">{r.account ?? "—"}</span>
                  <span className="ws-tabular review-amount">
                    <Amount
                      value={formatMoney(locale, r.item.amount.amount, r.item.amount.currency, {
                        signed: true,
                      })}
                    />
                  </span>
                </li>
              );
            })}
          </ul>
          {!all && group.count > rows.data.length ? (
            <Button label={t("review.group.showAll", { count: group.count })} onClick={() => setAll(true)} />
          ) : null}
        </div>
      ) : rows.kind === "loading" ? (
        <Skeleton variant="row" lines={3} />
      ) : null}
    </div>
  );
}

/** Told when the «Відмінити» of a rule's message is pressed (true) and when the server refused it (false). */
type RuleTrack = (undone: boolean) => void;
type CarriedRules = { readonly current: Map<string, MadeRule> };

/** FR 2–7: the cards one by one, the oldest first. */
function CardsView({
  source,
  categories,
  onConfirmed,
  onDecided,
  show,
  ruleText,
  onRule,
  carriedRules,
  reloadCategories,
  reloadCount,
}: {
  /** FR 14: only the transactions without a merchant (`ungrouped`); absent — the whole queue. */
  source?: { count: number };
  categories: Categories;
  onConfirmed: (n: number) => void;
  onDecided: (transactionId: string, question: Question | null) => void;
  show: (text: string, undo?: () => void, tone?: ToastTone, undoLabel?: MessageKey) => void;
  ruleText: (made: MadeRule) => string;
  onRule: (made: MadeRule, track?: RuleTrack) => void;
  carriedRules: CarriedRules;
  reloadCategories: () => Promise<void>;
  reloadCount: () => void;
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<Loaded<ReviewCard[]>>({ kind: "loading" });
  /** The queue had more than the cards read: when they are done, the next oldest ones are read. */
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  /** FR 14: the merchant the bank's text names, by transaction (null — the API names none). */
  const [named, setNamed] = useState<ReadonlyMap<string, string | null>>(new Map());
  const ungroupedOnly = source !== undefined;
  const groupCount = useRef(source?.count ?? 0);
  useEffect(() => {
    groupCount.current = source?.count ?? 0;
  }, [source?.count]);

  useEffect(() => {
    let live = true;
    void (ungroupedOnly ? loadUngroupedCards(api, groupCount.current) : loadCards(api)).then(
      (o) => {
        if (!live) return;
        setMore(o.kind === "ready" && o.data.count > o.data.cards.length);
        // Nothing left to read: the number of the queue is read again, so «Усе розібрано» follows.
        if (o.kind === "ready" && o.data.cards.length === 0) reloadCount();
        setState(o.kind === "ready" ? { kind: "ready", data: o.data.cards } : o);
      },
      () => live && setState({ kind: "error" }),
    );
    return () => {
      live = false;
    };
  }, [api, attempt, reloadCount, ungroupedOnly]);

  const cards = state.kind === "ready" ? state.data : null;
  const top = cards?.[0] ?? null;
  const topId = top?.item.id;
  const topText = top && top.item.counterparty === null ? (top.item.description?.trim() ?? "") : "";
  useEffect(() => {
    if (!topId || topText === "") return;
    let live = true;
    void merchantFromDescription(api, topText).then((m) => {
      if (live) setNamed((prev) => (prev.has(topId) ? prev : new Map(prev).set(topId, m)));
    });
    return () => {
      live = false;
    };
  }, [api, topId, topText]);

  if (state.kind === "loading" || (cards && cards.length === 0))
    return (
      <div className="ws-card review-card" aria-busy="true">
        <Skeleton variant="row" lines={4} />
      </div>
    );
  if (!cards)
    return (
      <section className="ws-card tx-state">
        <ErrorState
          placement="area"
          role="status"
          text={t("review.error.body")}
          code={state.kind === "error" ? state.supportId : undefined}
          onRetry={() => {
            setState({ kind: "loading" });
            setAttempt((n) => n + 1);
          }}
        />
      </section>
    );

  const card = cards[0]!;
  const rest = cards.slice(1);
  // The cards read so far are done while the queue had more: the next oldest ones are read.
  const put = (next: ReviewCard[]) => {
    if (next.length === 0 && more) {
      setState({ kind: "loading" });
      setAttempt((n) => n + 1);
    } else setState({ kind: "ready", data: next });
  };
  /** «Відмінити» brings the card back on top, as it was (FR 6). */
  const backOnTop = (back: ReviewCard) =>
    setState((s) =>
      s.kind === "ready"
        ? { kind: "ready", data: [back, ...s.data.filter((c) => c.item.id !== back.item.id)] }
        : s,
    );

  const confirm = async (categoryId: string | null, previous?: string | null) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    let made: MadeRule | null = null;
    let limit = false;
    if (previous !== undefined) {
      // BUD-14@poc FR 20: the pencil's other category is a manual change.
      const set = await setCategory(
        api,
        card.item.id,
        categoryId,
        categoryId !== previous ? "auto" : undefined,
      );
      if (!set.ok) {
        setBusy(false);
        return setError(failureText(t, set));
      }
      made = madeRule(set.data.autoRule);
      limit = set.data.autoRule?.result === "limit";
      if (made) rulesChanged();
    }
    const id = card.item.id;
    const carried = carriedRules.current;
    if (made) carried.set(id, made);
    // A rule made by an earlier try for the same category goes back with this decision too.
    const earlier = carried.get(id);
    const rule = made ?? (earlier?.change.categoryId === categoryId ? earlier : null);
    // FR 13: the server answers only for a transaction still in the queue, so the question is read before confirming.
    const question = await loadRuleQuestion(api, id, categoryId);
    const o = await confirmCard(api, card.item, categoryId);
    setBusy(false);
    if (o.ok) {
      carried.delete(id);
      put(rest);
      onConfirmed(1);
      onDecided(card.item.id, question);
      reloadCount();
      const after = o.data as TransactionItem;
      const was: ReviewCard = {
        item: card.item,
        categoryId: previous !== undefined ? previous : card.categoryId,
        account: card.account,
      };
      const text = [
        t(
          previous !== undefined
            ? "review.toast.changed"
            : categoryId === null
              ? "review.toast.left"
              : "review.toast.confirmed",
        ),
        ...(rule ? [ruleText(rule)] : limit ? [t("autoRule.limit")] : []),
      ].join(". ");
      // One message, one undo (FR 20): the decision and the rule it made go back together.
      show(
        text,
        () => {
          void (async () => {
            const back = await reopenCard(api, after);
            if (!back.ok) return show(failureText(t, back), undefined, "error");
            const set = previous !== undefined ? await setCategory(api, id, previous) : null;
            const failed = set && !set.ok ? set : null;
            // The category stays, so its rule stays too, as with the group.
            const ruleKept = !failed && rule !== null && !(await undoAutoRule(api, rule));
            if (failed && rule) carried.set(id, rule);
            backOnTop({ ...was, item: back.data as TransactionItem, ...(failed ? { categoryId } : {}) });
            onConfirmed(-1);
            reloadCount();
            if (failed) show(failureText(t, failed), undefined, "error");
            else if (ruleKept) show(t("autoRule.undoFailed"), undefined, "error");
          })();
        },
        "success",
      );
      return;
    }
    // The rule is already made (or refused at the limit) even when the confirmation is refused below.
    if (made) onRule(made, (undone) => (undone ? carried.delete(id) : carried.set(id, made)));
    else if (limit) show(t("autoRule.limit"));
    if (o.kind === "problem" && o.problem.code === "VERSION_CONFLICT") {
      // FR 7, AC5: refused; the card shows what the transaction is now, and «Транзакцію змінено, перевірте ще раз».
      const fresh = await reloadCard(api, card);
      if (fresh) put([fresh, ...rest]);
      else setError(failureText(t, o));
      return;
    }
    if (o.kind === "problem" && o.problem.code === "TRANSACTION_NOT_IN_REVIEW") {
      put(rest);
      reloadCount();
      return;
    }
    setError(failureText(t, o));
  };

  /** FR 5: «Пропустити» changes nothing on the server; the card goes to the end of the queue. */
  const skip = () => {
    if (busy) return;
    setError(null);
    put([...rest, card]);
    show(t("review.toast.skipped"), () => backOnTop(card));
  };

  const category = card.categoryId ? (categories.byId.get(card.categoryId) ?? null) : null;
  // FR 14: a card without a merchant shows the merchant its bank description names as a hint (nothing is saved).
  const suggested = card.item.counterparty === null ? (named.get(card.item.id) ?? null) : null;
  const merchant = card.item.counterparty ?? t("review.group.noMerchant");
  // The statement's own text under the title: always without a merchant; with one, only when it says more.
  const text = card.item.description?.trim() ?? "";
  const statement =
    text !== "" &&
    (card.item.counterparty === null || text.toLowerCase() !== card.item.counterparty.trim().toLowerCase())
      ? text
      : null;
  return (
    <section
      className="ws-card review-card"
      aria-labelledby="review-card-title"
      aria-busy={busy || undefined}
    >
      <p className="ws-visually-hidden">{t("review.card.label")}</p>
      <h2 id="review-card-title" className="ws-text-heading-3">
        <a className="review-card-link" href={hrefFor(transactionPath(card.item.id))}>
          {merchant}
        </a>
      </h2>
      {statement ? <p className="review-card-text ws-muted">{statement}</p> : null}
      {suggested !== null ? (
        <p className="review-card-suggest">
          <span className="ws-muted">{t("review.card.suggested")}</span> <strong>{suggested}</strong>
        </p>
      ) : null}
      <dl className="review-card-facts">
        <div>
          <dt className="ws-muted">{t("review.card.amount")}</dt>
          <dd className="ws-tabular review-amount">
            {formatMoney(locale, card.item.amount.amount, card.item.amount.currency, { signed: true })}
          </dd>
        </div>
        <div>
          <dt className="ws-muted">{t("review.card.date")}</dt>
          <dd>{formatDate(locale, card.item.date)}</dd>
        </div>
        <div>
          <dt className="ws-muted">{t("review.card.account")}</dt>
          <dd>{card.account ?? "—"}</dd>
        </div>
        <div>
          <dt className="ws-muted">{t("review.card.category")}</dt>
          <dd>
            <CategoryChip category={category} />
          </dd>
        </div>
      </dl>
      {card.changed ? (
        <p className="review-note" role="alert">
          {t("review.conflict")}
        </p>
      ) : null}
      {error ? (
        <p className="review-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="review-actions">
        <Button label={t("review.skip")} onClick={skip} />
        {card.categoryId === null ? (
          // BUD-01@poc AC25: never confirmed silently — a category is picked, or it is left without one on purpose.
          <>
            <Button label={t("review.leave")} disabled={busy} onClick={() => void confirm(null)} />
            <Button
              variant="primary"
              label={t("review.choose")}
              loading={busy}
              onClick={() => setEditing(true)}
            />
          </>
        ) : (
          <>
            <IconButton icon="edit" label={t("review.edit")} onClick={() => setEditing(true)} />
            <Button
              variant="primary"
              icon="check"
              label={t("review.confirm")}
              loading={busy}
              onClick={() => void confirm(card.categoryId)}
            />
          </>
        )}
      </div>
      {editing ? (
        <CategoryDialog
          merchant={card.item.counterparty === null ? (suggested ?? "") : merchant}
          counterparty={card.item.counterparty ?? (suggested !== null ? statement : null)}
          kind={card.item.type === "income" ? "income" : "expense"}
          categories={categories}
          reloadCategories={reloadCategories}
          onClose={() => setEditing(false)}
          onChoose={(id) => {
            setEditing(false);
            void confirm(id, card.categoryId);
          }}
        />
      ) : null}
    </section>
  );
}
