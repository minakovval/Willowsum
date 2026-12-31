import { useEffect, useRef, useState } from "react";
import { useI18n, type MessageKey } from "@willowsum/i18n";
import { Badge, Button, Dialog, IconButton } from "@willowsum/ui";
import { outcome, useAuthApi } from "../../auth/api.ts";
import { UNDO_KEYS, useUndoToastKeys } from "../../toast/useUndoToastKeys.ts";
import { categoryOf, codeOf, conditionText, counted, ruleText, type Refs, type Rule } from "../api.ts";
import { useMergeGroups, type MergeGroup } from "./api.ts";
import { AppToast } from "../../toast/AppToast.tsx";

/**
 * BUD-14@main-flows FR 4–FR 6 (AC2, AC4–AC8): above the table of «Правила категорій» the line «Можна об'єднати: N груп
 * правил» with «Переглянути»; the dialog shows each group — the rules, the rule they become and how many transactions
 * they touch — with «Об'єднати» and «×»; a duplicate keeps one rule, a conflict asks which rule stays (the other is
 * deleted). «Об'єднано N правил» has «Відмінити». The texts are the agent's variant (the board has none).
 */
export function MergeOffer({
  rules,
  refs,
  canWrite = true,
  onChanged,
}: {
  rules: readonly Rule[];
  refs: Refs;
  canWrite?: boolean;
  onChanged: () => void;
}) {
  const { t, locale } = useI18n();
  const api = useAuthApi();
  const read = useMergeGroups(rules);
  const [open, setOpen] = useState(false);
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<MessageKey | null>(null);
  const [notice, setNotice] = useState<{
    key: number;
    text: string;
    mergeId: string | null;
    error?: boolean;
  } | null>(null);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const { actionRef, giveFocusBack } = useUndoToastKeys(notice?.mergeId != null);

  const groups = (read?.items ?? []).filter((g) => !gone.has(g.id));
  // The last group done or closed: the dialog has nothing left to show.
  const settle = () => {
    if (groups.length <= 1) setOpen(false);
  };

  const say = (text: string, mergeId: string | null, failed = false) =>
    setNotice((prev) => ({ key: (prev?.key ?? 0) + 1, text, mergeId, error: failed }));

  const refused = (code: string | undefined): MessageKey =>
    code === "RULE_MERGE_CHANGED" ? "rules.merge.stale" : "rules.merge.error";

  const merge = async (group: MergeGroup, keepRuleId?: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const o = await outcome(
      api.POST("/v1/category-rules/merge", {
        body: { ruleIds: group.ruleIds, ...(keepRuleId ? { keepRuleId } : {}) },
      }),
    );
    if (!live.current) return;
    setBusy(false);
    if (o.ok) {
      settle();
      setGone((s) => new Set(s).add(group.id));
      say(counted(t, locale, "rules.merge.done", o.data.mergedCount), o.data.mergeId);
      onChanged();
    } else {
      setError(refused(codeOf(o)));
      if (codeOf(o) === "RULE_MERGE_CHANGED") onChanged();
    }
  };

  const dismiss = async (group: MergeGroup) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    const o = await outcome(
      api.POST("/v1/category-rules/merge-groups/dismiss", { body: { ruleIds: group.ruleIds } }),
    );
    if (!live.current) return;
    setBusy(false);
    if (o.ok) {
      settle();
      setGone((s) => new Set(s).add(group.id));
    } else setError(refused(codeOf(o)));
  };

  const undo = (mergeId: string) => {
    giveFocusBack();
    void outcome(
      api.POST("/v1/category-rules/merges/{mergeId}/undo", { params: { path: { mergeId } } }),
    ).then((o) => {
      if (!live.current) return;
      if (o.ok) {
        setGone(new Set());
        say(t("rules.merge.undone"), null);
        onChanged();
      } else {
        say(
          t(codeOf(o) === "RULE_MERGE_CHANGED" ? "rules.merge.undoStale" : "rules.merge.undoError"),
          null,
          true,
        );
      }
    });
  };

  const byId = (id: string) => rules.find((r) => r.id === id);
  const categoryName = (id: string | null) => (id ? (categoryOf(refs, id)?.name ?? "—") : "—");

  const resultText = (g: MergeGroup) =>
    t("rules.cond.if", {
      conditions: g.resultConditions
        .map((c, i) => conditionText(t, locale, c, refs.accounts, i === 0))
        .join(" · "),
    });

  return (
    <>
      {groups.length > 0 ? (
        <p className="rules-merge-line" role="status">
          <span>{counted(t, locale, "rules.merge.line", groups.length)}</span>
          <Button label={t("rules.merge.review")} onClick={() => setOpen(true)} />
        </p>
      ) : null}
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={t("rules.merge.title")}
        text={t("rules.merge.text")}
        align="start"
        size="wide"
        closeLabel={t("shell.close")}
        actions={[{ label: t("rules.merge.close"), onClick: () => setOpen(false), variant: "secondary" }]}
        error={error ? t(error) : undefined}
      >
        <ul className="rules-merge-groups">
          {groups.map((g) => (
            <li key={g.id} className="ws-card rules-merge-group" data-kind={g.kind}>
              <div className="rules-merge-head">
                <Badge
                  tone={g.kind === "conflict" ? "attention" : "info"}
                  label={t(`rules.merge.kind.${g.kind}` as MessageKey)}
                />
                {canWrite ? (
                  <IconButton
                    icon="close"
                    label={`${t("rules.merge.dismiss")}: ${resultText(g)}`}
                    onClick={() => void dismiss(g)}
                  />
                ) : null}
              </div>
              <ul className="rules-merge-rules">
                {g.ruleIds.map((id) => {
                  const r = byId(id);
                  if (!r) return null;
                  return (
                    <li key={id}>
                      <span>
                        {t("rules.merge.rule", {
                          position: r.position,
                          rule: ruleText(t, locale, r, refs.accounts),
                        })}
                        {g.kind === "conflict" ? ` → ${categoryName(r.categoryId)}` : ""}
                      </span>
                      {g.kind === "conflict" && canWrite ? (
                        <Button
                          label={t("rules.merge.keep")}
                          ariaLabel={t("rules.merge.keepLabel", { position: r.position })}
                          onClick={() => void merge(g, id)}
                        />
                      ) : null}
                    </li>
                  );
                })}
              </ul>
              {g.kind === "conflict" ? null : (
                <p className="rules-merge-result">
                  {t(g.kind === "duplicate" ? "rules.merge.resultDuplicate" : "rules.merge.result", {
                    rule: resultText(g),
                  })}{" "}
                  → {categoryName(g.categoryId)}
                </p>
              )}
              <p className="ws-muted rules-merge-affects">
                {counted(t, locale, "rules.merge.affects", g.transactionCount)}
                {read?.truncated ? ` ${t("rules.merge.truncated")}` : ""}
              </p>
              {g.kind !== "conflict" && canWrite ? (
                <Button
                  variant="primary"
                  label={t("rules.merge.do")}
                  ariaLabel={`${t("rules.merge.do")}: ${resultText(g)}`}
                  onClick={() => void merge(g)}
                />
              ) : null}
            </li>
          ))}
        </ul>
      </Dialog>
      {notice ? (
        <AppToast
          key={notice.key}
          text={notice.text}
          tone={notice.error ? "error" : "success"}
          closeLabel={t("shell.close")}
          onDismiss={() => {
            giveFocusBack();
            setNotice(null);
          }}
          actionRef={actionRef}
          actionKeys={notice.mergeId ? UNDO_KEYS : undefined}
          action={
            notice.mergeId ? { label: t("review.undo"), onAction: () => undo(notice.mergeId!) } : undefined
          }
        />
      ) : null}
    </>
  );
}
