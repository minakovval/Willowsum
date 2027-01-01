import { useState } from "react";
import { Decimal } from "@willowsum/domain-kernel";
import { formatMoney, useI18n } from "@willowsum/i18n";
import { Button, ChangedValue, Dialog, Icon } from "@willowsum/ui";
import type { AccountLabel } from "../../recurring/data.ts";
import type { Goal, Money } from "./model.ts";
import { GoalDialog } from "./GoalDialog.tsx";
import type { ReduceOption, Shortfall } from "./shortfall.ts";

/**
 * BUD-05@PoC EC1 (owner decision 2026-11-30, (а); board PocPlanGoalCardShortfall): on the card of an envelope goal whose
 * account's balance fell below the envelopes on it — the warning with the shortfall and «Зменшити конверт». The button
 * opens «Змінити ціль» with the start amount reduced by the shortfall (never below 0); when several goals on the account
 * can give, the user first picks the goal to take the difference from (this goal checked). Goals with no start amount
 * have nothing to reduce and are not offered; with none at all, only the warning shows.
 */
export function ShortfallNote({
  goal,
  goals,
  shortfall,
  accounts,
  today,
  onChanged,
}: {
  goal: Goal;
  goals: readonly Goal[];
  shortfall: Shortfall;
  accounts: ReadonlyMap<string, AccountLabel>;
  today: string;
  onChanged: () => void;
}) {
  const { t, locale } = useI18n();
  const [choosing, setChoosing] = useState(false);
  const [own, setPicked] = useState<string | null>(null);
  const [editing, setEditing] = useState<ReduceOption | null>(null);
  const money = (m: Money) => formatMoney(locale, m.amount, m.currency);
  const account = accounts.get(shortfall.accountId)?.label ?? "";
  const { options } = shortfall;
  // The first goal that covers the whole difference is offered first (owner 2027-01-01); the user's pick wins.
  const preferred = options.find((o) => new Decimal(o.left.amount).isZero()) ?? options[0];
  const picked = options.some((o) => o.goal.id === own) ? own : preferred?.goal.id;

  const reduce = () => {
    if (options.length === 1) setEditing(options[0]!);
    else setChoosing(true);
  };

  return (
    <>
      <div className="envelope-shortfall" role="note" aria-labelledby={`envelope-shortfall-${goal.id}`}>
        <Icon name="warning" size={16} />
        <p>
          <b id={`envelope-shortfall-${goal.id}`}>
            {t("planning.goals.shortfall.title", { amount: money(shortfall.amount) })}
          </b>{" "}
          {t(account ? "planning.goals.shortfall.text" : "planning.goals.shortfall.textNoName", {
            account,
          })}
        </p>
        {options.length > 0 ? (
          <Button variant="secondary" label={t("planning.goals.shortfall.reduce")} onClick={reduce} />
        ) : null}
      </div>
      {choosing ? (
        <Dialog
          open
          onClose={() => setChoosing(false)}
          title={t("planning.goals.shortfall.reduce")}
          text={t("planning.goals.shortfall.choose", { amount: money(shortfall.amount) })}
          align="start"
          closeLabel={t("planning.goals.dialog.close")}
          actions={[
            {
              label: t("planning.goals.dialog.cancel"),
              onClick: () => setChoosing(false),
              variant: "secondary",
            },
            {
              label: t("planning.goals.shortfall.next"),
              onClick: () => {
                const option = options.find((o) => o.goal.id === picked);
                setChoosing(false);
                if (option) setEditing(option);
              },
              variant: "primary",
            },
          ]}
        >
          <fieldset className="envelope-shortfall-choices">
            <legend className="ws-visually-hidden">
              {t("planning.goals.shortfall.choose", { amount: money(shortfall.amount) })}
            </legend>
            {options.map((o) => (
              <label key={o.goal.id} className="envelope-shortfall-choice">
                <input
                  type="radio"
                  name={`envelope-shortfall-${goal.id}`}
                  checked={picked === o.goal.id}
                  onChange={() => setPicked(o.goal.id)}
                />
                <span>
                  <b>{o.goal.name}</b>{" "}
                  <span className="ws-muted">
                    {t("planning.goals.shortfall.option")}{" "}
                    <ChangedValue before={money(o.start)} after={money(o.after)} />
                  </span>
                  {new Decimal(o.left.amount).isZero() ? null : (
                    <span>{t("planning.goals.shortfall.leftOther", { amount: money(o.left) })}</span>
                  )}
                </span>
              </label>
            ))}
          </fieldset>
        </Dialog>
      ) : null}
      {editing ? (
        <GoalDialog
          goal={editing.goal}
          reduce={editing}
          goals={goals}
          today={today}
          fallbackCurrency={editing.goal.target.currency}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            onChanged();
          }}
        />
      ) : null}
    </>
  );
}
