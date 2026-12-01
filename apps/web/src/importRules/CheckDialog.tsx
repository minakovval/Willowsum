import { useEffect, useRef, useState } from "react";
import { useI18n } from "@willowsum/i18n";
import { Dialog, Skeleton } from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import { PreviewView, reparseError } from "../importTemplates/ReparseDialog.tsx";
import type { ReparsePreview as Preview, Reparsed } from "../importTemplates/templatesApi.ts";
import type { Recipe, RecipeProblem } from "./recipeModel.ts";
import { applyRecipe, checkWholeFile, type Failed } from "./rulesApi.ts";
import { settled } from "./useRulesData.ts";

/**
 * IMP-09@PoC FR 7, AC4, EC3 (S-172): «Перевірити на всьому файлі». The whole file is read with the unsaved recipe through
 * IMP-07's preview — the counts of changed, added and removed rows, the decisions at risk and up to 200 row changes —
 * and nothing is written: the batch changes only after the confirmation and «Застосувати до партії». Opened only while
 * the check is wanted, so each opening starts a new check.
 */
export function CheckDialog(props: {
  batchId: string;
  fileId: string;
  recipe: Recipe;
  formatChanged: boolean;
  onClose: () => void;
  onInvalid: (problems: readonly RecipeProblem[]) => void;
  onDone: (result: Reparsed) => void;
}) {
  const { batchId, fileId, recipe, onClose } = props;
  const { t } = useI18n();
  const api = useAuthApi();
  const [data, setData] = useState<Preview | null>(null);
  const [failure, setFailure] = useState<Failed | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [formatReviewed, setFormatReviewed] = useState(false);
  const [applying, setApplying] = useState(false);
  const [round, setRound] = useState(0);
  const alive = useRef(true);
  const recipeRef = useRef(recipe);
  const onInvalid = useRef(props.onInvalid);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    let live = true;
    void settled(checkWholeFile(api, batchId, fileId, recipeRef.current)).then((o) => {
      if (!live) return;
      if (o.ok) return setData(o.data);
      if (o.kind === "problem" && o.problem.code === "RECIPE_INVALID") {
        onInvalid.current(o.problem.recipeErrors ?? []);
        return onClose();
      }
      setFailure(o);
    });
    return () => {
      live = false;
    };
  }, [api, batchId, fileId, round, onClose]);

  const needsFormat = props.formatChanged || data?.formatChanged === true;
  const why =
    data === null
      ? null
      : !confirmed
        ? t("reparse.why.confirm")
        : needsFormat && !formatReviewed
          ? t("reparse.why.format")
          : null;
  const error = failure ? reparseError(t, failure) : null;

  const apply = async () => {
    if (why !== null || data === null) return;
    setFailure(null);
    setApplying(true);
    const o = await settled(applyRecipe(api, batchId, fileId, recipe, formatReviewed));
    if (!alive.current) return;
    setApplying(false);
    if (o.ok) return props.onDone(o.data);
    if (o.kind === "problem" && o.problem.code === "RECIPE_INVALID") {
      props.onInvalid(o.problem.recipeErrors ?? []);
      return onClose();
    }
    setFailure(o);
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={t("importRules.check.title")}
      text={t("importRules.check.text")}
      closeLabel={t("reparse.close")}
      align="start"
      busy={applying}
      note={data !== null ? (why ?? undefined) : undefined}
      error={
        error ? (
          <span>
            <b>{t("state.error.title")}</b> {error.text}
            {error.code ? ` ${t("import.refused.code", { code: error.code })}` : ""}
          </span>
        ) : undefined
      }
      actions={[
        { label: t("importRules.check.cancel"), onClick: onClose, variant: "secondary" },
        ...(failure && data === null
          ? [
              {
                label: t("state.error.retry"),
                onClick: () => {
                  setFailure(null);
                  setRound((n) => n + 1);
                },
                variant: "primary" as const,
              },
            ]
          : [
              {
                label: t("importRules.check.apply"),
                busyLabel: t("reparse.applying"),
                onClick: () => void apply(),
                variant: "primary" as const,
                disabled: data === null || why !== null,
              },
            ]),
      ]}
    >
      <div className="rep">
        {data === null && failure === null ? (
          <div role="status" aria-busy="true" aria-label={t("importRules.check.loading")}>
            <Skeleton variant="row" lines={4} />
          </div>
        ) : null}
        {data ? <PreviewView data={data} /> : null}
        {data ? (
          <>
            <label className="rep-check">
              <input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} />
              <span>{t("importRules.check.confirm")}</span>
            </label>
            {needsFormat ? (
              <label className="rep-check">
                <input
                  type="checkbox"
                  checked={formatReviewed}
                  onChange={(e) => setFormatReviewed(e.target.checked)}
                />
                <span>{t("reparse.formatReviewed")}</span>
              </label>
            ) : null}
          </>
        ) : null}
      </div>
    </Dialog>
  );
}
