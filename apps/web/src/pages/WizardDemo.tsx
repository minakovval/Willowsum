import { useState } from "react";
import { useT } from "@willowsum/i18n";
import {
  DecisionList,
  StepMarker,
  Stepper,
  WizardBar,
  type DecisionItem,
  type StepperStep,
} from "@willowsum/ui";

/** CMP-14@main-flows, SCR-02, DS-14@main-flows: the step row, the bottom bar and the decision list, synthetic values. */
export function WizardDemo() {
  const t = useT();
  const [row, setRow] = useState(1);
  const steps: StepperStep[] = [
    { label: t("gallery.wizard.step.files"), state: row === 0 ? "current" : "done" },
    {
      label: t("gallery.wizard.step.categories"),
      state: row === 1 ? "current" : row > 1 ? "done" : "available",
    },
    { label: t("gallery.wizard.step.review"), state: row === 2 ? "current" : "available" },
    { label: t("gallery.wizard.step.accounts"), state: "unavailable" },
  ];
  const withNew: StepperStep[] = [
    { label: t("gallery.wizard.step.files"), state: "done" },
    { label: t("gallery.wizard.step.categories"), state: "error", reason: "new" },
    { label: t("gallery.wizard.step.review"), state: "current" },
    { label: t("gallery.wizard.step.longName"), state: "available" },
  ];
  const locked: StepperStep[] = [
    { label: t("gallery.wizard.step.connect"), state: "done", locked: true },
    { label: t("gallery.wizard.step.accounts"), state: "current" },
  ];
  const items: DecisionItem[] = [
    ["accounts", "done", "3"],
    ["categories", "current", "12"],
    ["duplicates", "pending", "9"],
    ["long", "pending", "1 240"],
    ["dates", "error", "2"],
  ].map(([id, state, count]) => ({
    id: id as string,
    state: state as DecisionItem["state"],
    count: count as string,
    title: t(`gallery.wizard.item.${id}` as "gallery.wizard.item.accounts"),
    description: t(`gallery.wizard.item.${id}.text` as "gallery.wizard.item.accounts.text"),
    actionLabel: t(state === "done" ? "gallery.wizard.change" : "gallery.wizard.decide"),
  }));
  const noop = () => undefined;
  return (
    <div className="gallery-wizard" style={{ display: "grid", gap: "var(--ws-space-5)" }}>
      <p className="ws-muted">{t("gallery.wizard.intro")}</p>

      <figure data-case="stepper" style={{ display: "grid", gap: "var(--ws-space-3)", margin: 0 }}>
        <figcaption className="ws-text-label ws-muted">{t("gallery.wizard.stepper")}</figcaption>
        <Stepper steps={steps} size="page" label={t("gallery.wizard.label")} onSelect={setRow} />
        <Stepper steps={withNew} size="page" label={t("gallery.wizard.label")} onSelect={noop} />
        <Stepper steps={locked} size="page" label={t("gallery.wizard.label")} onSelect={noop} />
      </figure>

      <figure data-case="marker">
        <figcaption className="ws-text-label ws-muted">{t("gallery.wizard.marker")}</figcaption>
        <div style={{ display: "flex", gap: "var(--ws-space-3)", alignItems: "center" }}>
          <StepMarker state="done" size="page" />
          <StepMarker state="current" number="2" size="page" />
          <StepMarker state="pending" number="3" size="page" />
          <StepMarker state="error" size="page" />
          <StepMarker state="done" size="dialog" />
          <StepMarker state="current" number="2" size="dialog" />
          <StepMarker state="pending" number="3" size="dialog" />
          <StepMarker state="error" size="dialog" />
        </div>
      </figure>

      <figure data-case="bar" style={{ display: "grid", gap: "var(--ws-space-2)", margin: 0 }}>
        <figcaption className="ws-text-label ws-muted">{t("gallery.wizard.bar")}</figcaption>
        {/* Each bar in its own box: a pinned bar stays inside its parent, so the examples do not stack. */}
        <div>
          <WizardBar
            onBack={noop}
            status={t("gallery.wizard.status.categories")}
            quiet={{ label: t("gallery.wizard.quiet"), onClick: noop }}
            primary={{ label: t("gallery.wizard.next"), onClick: noop }}
          />
        </div>
        <div>
          <WizardBar
            onBack={noop}
            status={t("gallery.wizard.status.accounts")}
            primary={{ label: t("gallery.wizard.finish"), onClick: noop }}
          />
        </div>
        <div>
          <WizardBar
            onBack={noop}
            status={t("gallery.wizard.status.long")}
            primary={{
              label: t("gallery.wizard.finish"),
              onClick: noop,
              disabled: true,
              reason: t("gallery.wizard.reason"),
            }}
          />
        </div>
        <div>
          <WizardBar
            status={t("gallery.wizard.status.accounts")}
            primary={{ label: t("gallery.wizard.next"), onClick: noop, loading: true }}
          />
        </div>
      </figure>

      <figure data-case="decisions" style={{ display: "grid", gap: "var(--ws-space-5)", margin: 0 }}>
        <figcaption className="ws-text-label ws-muted">{t("gallery.wizard.decisions")}</figcaption>
        <DecisionList items={items} onAction={noop} />
        <DecisionList items={[]} loading />
        <DecisionList items={[]} />
      </figure>
    </div>
  );
}
