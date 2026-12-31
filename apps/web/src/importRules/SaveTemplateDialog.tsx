import { useState } from "react";
import { useI18n } from "@willowsum/i18n";
import { Dialog, Field, overLimit, Segmented } from "@willowsum/ui";
import { useAuthApi } from "../auth/api.ts";
import type { Recipe, RecipeProblem } from "./recipeModel.ts";
import { saveTemplate, type Failed, type FormatSignature } from "./rulesApi.ts";
import { settled } from "./useRulesData.ts";

const NAME_MAX = 80;

/**
 * IMP-09@PoC FR 8, AC7, AC8 (S-172): «Зберегти як шаблон» — a name and the scope «рахунок» or «простір». The Owner has both
 * (the space has one user); «рахунок» is the file's account, «простір» binds the template to none. The file's format
 * signature goes with it, so the next file of the format is parsed with the template (AC5). Mounted only while open.
 */
export function SaveTemplateDialog(props: {
  recipe: Recipe;
  accountId: string | null;
  /** AC5: the file's format signature from the parse view; null — none known. */
  signature: FormatSignature | null;
  onClose: () => void;
  onInvalid: (problems: readonly RecipeProblem[]) => void;
  onSaved: (name: string) => void;
}) {
  const { t } = useI18n();
  const api = useAuthApi();
  const [name, setName] = useState("");
  const [scope, setScope] = useState<"account" | "space">(props.accountId ? "account" : "space");
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Failed | null>(null);
  const [empty, setEmpty] = useState(false);

  const save = async () => {
    const trimmed = name.trim();
    if (trimmed === "") return setEmpty(true);
    if (overLimit(trimmed, NAME_MAX) > 0) return;
    setBusy(true);
    setFailure(null);
    const o = await settled(
      saveTemplate(api, {
        name: trimmed,
        recipe: props.recipe,
        accountId: scope === "account" ? props.accountId : null,
        signature: props.signature,
      }),
    );
    setBusy(false);
    if (o.ok) return props.onSaved(trimmed);
    if (o.kind === "problem" && o.problem.code === "RECIPE_INVALID") {
      props.onInvalid(o.problem.recipeErrors ?? []);
      return props.onClose();
    }
    setFailure(o);
  };

  const refusal =
    failure === null
      ? null
      : failure.kind === "problem" && failure.problem.status === 409
        ? t("importRules.save.error.exists")
        : t("importRules.save.error");
  return (
    <Dialog
      open
      onClose={props.onClose}
      title={t("importRules.save.title")}
      text={t("importRules.save.text")}
      closeLabel={t("reparse.close")}
      align="start"
      busy={busy}
      error={
        refusal ? (
          <span>
            <b>{t("state.error.title")}</b> {refusal}
            {failure?.kind === "problem" && failure.supportId
              ? ` ${t("import.refused.code", { code: failure.supportId })}`
              : ""}
          </span>
        ) : undefined
      }
      actions={[
        { label: t("importRules.check.cancel"), onClick: props.onClose, variant: "secondary" },
        {
          label: t("importRules.save.action"),
          busyLabel: t("importRules.save.saving"),
          onClick: () => void save(),
          variant: "primary",
        },
      ]}
    >
      <div className="imr-save">
        <Field
          label={t("importRules.save.name")}
          value={name}
          maxLength={NAME_MAX}
          counter
          required
          error={empty && name.trim() === "" ? t("importRules.save.name.empty") : undefined}
          onChange={(v) => {
            setName(v);
            setEmpty(false);
          }}
        />
        <Segmented
          legend={t("importRules.save.scope")}
          legendVisible
          value={scope}
          onChange={(v) => setScope(v === "space" ? "space" : "account")}
          options={[
            { value: "account", label: t("importRules.save.scope.account") },
            { value: "space", label: t("importRules.save.scope.space") },
          ]}
        />
      </div>
    </Dialog>
  );
}
