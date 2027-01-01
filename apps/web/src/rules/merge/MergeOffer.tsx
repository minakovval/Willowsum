import { useEffect, useRef, useState } from "react";
import { useI18n, type MessageKey } from "@willowsum/i18n";
import { Badge, Button, Dialog, FieldError, IconButton } from "@willowsum/ui";
import { outcome, useAuthApi } from "../../auth/api.ts";
import { UNDO_KEYS, useUndoToastKeys } from "../../toast/useUndoToastKeys.ts";
import { categoryOf, codeOf, conditionText, counted, fieldName, type Refs, type Rule } from "../api.ts";
import { useMergeGroups, type MergeGroup } from "./api.ts";
import { conditionId, markDiffering, splitConditions } from "./differences.ts";
import { AppToast } from "../../toast/AppToast.tsx";

/**
 * BUD-14@main-flows FR 4–FR 6 (AC2, AC4–AC8): above the table of «Правила категорій» the line «Можна об'єднати: N груп
 * правил» with «Переглянути»; the dialog is one list of groups — the rule they become, what differs between the rules
 * (marked, ux-guide 1.11) and how many transactions they touch — with «Об'єднати» and «×»; a duplicate keeps one rule,
 * a conflict asks which rule stays (the other is deleted). «Об'єднано N правил» has «Відмінити». The texts are the agent's variant (the board has none).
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
  /** The refusal, and the group whose button was pressed: it is said there. */
  const [error, setError] = useState<{ groupId: string; key: MessageKey } | null>(null);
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
      const stale = codeOf(o) === "RULE_MERGE_CHANGED";
      setError({ groupId: group.id, key: stale ? "rules.merge.stale" : "rules.merge.error" });
      if (stale) onChanged();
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
    } else {
      setError({ groupId: group.id, key: "rules.merge.dismissError" });
      if (codeOf(o) === "RULE_MERGE_CHANGED") onChanged();
    }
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

  const ifText = (conditions: readonly string[]) =>
    t("rules.cond.if", { conditions: conditions.join(" · ") });
  const resultText = (g: MergeGroup) =>
    ifText(g.resultConditions.map((c, i) => conditionText(t, locale, c, refs.accounts, i === 0)));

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
        // The group may be gone on re-reading the rules: then the refusal is said for the whole dialog.
        error={
          error && !groups.some((g) => g.id === error.groupId) ? (
            <FieldError>{t(error.key)}</FieldError>
          ) : undefined
        }
      >
        <ul className="rules-merge-groups">
          {groups.map((g, index) => {
            const members = g.ruleIds.map(byId).filter((r): r is Rule => r !== undefined);
            const parts = g.kind === "mergeable" ? splitConditions(members) : null;
            // What the merged rule says: a condition the rules share in full, the merged one by its count only.
            const heading =
              g.kind === "conflict"
                ? resultText(g)
                : t(g.kind === "duplicate" ? "rules.merge.resultDuplicate" : "rules.merge.result", {
                    rule: parts
                      ? ifText(
                          g.resultConditions.map((c, i) =>
                            !parts.shared.has(conditionId(c)) && "values" in c && c.values
                              ? t("rules.cond.oneOfCount", {
                                  field: fieldName(t, locale, c.field, i === 0),
                                  count: c.values.length,
                                })
                              : conditionText(t, locale, c, refs.accounts, i === 0),
                          ),
                        )
                      : resultText(g),
                  });
            const own = parts ? markDiffering(members.map(parts.own)) : [];
            return (
              <li
                key={g.id}
                // The divider between groups is the shared one of a list item.
                className={`rules-merge-group${index < groups.length - 1 ? " ws-divided-item" : ""}`}
                data-kind={g.kind}
              >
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
                <h3 className="rules-merge-title">
                  {heading}
                  {g.kind === "conflict" ? "" : ` → ${categoryName(g.categoryId)}`}
                </h3>
                {g.kind === "duplicate" ? (
                  <p className="rules-merge-identical">
                    {counted(t, locale, "rules.merge.identical", members.length)}
                    {": "}
                    {members.map((r) => t("rules.merge.number", { position: r.position })).join(", ")}
                  </p>
                ) : (
                  <ul className="rules-merge-rules">
                    {members.map((r, member) => (
                      <li key={r.id}>
                        <span>
                          <span className="rules-merge-number">
                            {t("rules.merge.number", { position: r.position })}
                          </span>{" "}
                          {g.kind === "conflict" ? (
                            <>
                              → <mark className="rules-merge-diff">{categoryName(r.categoryId)}</mark>
                            </>
                          ) : (
                            own[member]!.map((part, i) =>
                              part.differs ? (
                                <mark key={i} className="rules-merge-diff">
                                  {part.text}
                                </mark>
                              ) : (
                                <span key={i} className="rules-merge-same">
                                  {part.text}
                                </span>
                              ),
                            )
                          )}
                        </span>
                        {g.kind === "conflict" && canWrite ? (
                          <Button
                            label={t("rules.merge.keep")}
                            ariaLabel={t("rules.merge.keepLabel", {
                              position: r.position,
                              category: categoryName(r.categoryId),
                            })}
                            onClick={() => void merge(g, r.id)}
                          />
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
                {g.kind === "conflict" && canWrite ? (
                  <p className="ws-muted rules-merge-deleted">
                    {t(members.length > 2 ? "rules.merge.deletesOthers" : "rules.merge.deletesOther")}
                  </p>
                ) : null}
                <div className="rules-merge-foot">
                  <p className="ws-muted rules-merge-affects">
                    {counted(t, locale, "rules.merge.affects", g.transactionCount)}
                    {read?.truncated ? ` ${t("rules.merge.truncated")}` : ""}
                  </p>
                  {g.kind !== "conflict" && canWrite ? (
                    <Button
                      label={t("rules.merge.do")}
                      ariaLabel={`${t("rules.merge.do")}: ${resultText(g)}`}
                      onClick={() => void merge(g)}
                    />
                  ) : null}
                </div>
                {error?.groupId === g.id ? <FieldError alert>{t(error.key)}</FieldError> : null}
              </li>
            );
          })}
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
