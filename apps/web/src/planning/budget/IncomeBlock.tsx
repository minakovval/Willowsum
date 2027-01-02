import { useEffect, useState } from "react";
import { useT } from "@willowsum/i18n";
import { Decimal } from "@willowsum/domain-kernel";
import { AmountField, Button, IconButton, Select } from "@willowsum/ui";
import { NameButton, useCategoryActions } from "./CategoryActions.tsx";
import { incomeCategories, type IncomeRow, type Money, type Tree, type Wizard } from "./wizard.ts";

/** BUD-02@PoC FR 21: «План доходу» by income categories on the limits step of the wizard. */
export function IncomeBlock({
  wizard,
  currency,
  tree,
  refresh,
  spending,
  incomes,
  onIncomes,
  onIncomeProblem,
  onAdding,
  money,
}: {
  wizard: Wizard;
  currency: string;
  tree: Tree;
  refresh: () => Promise<void>;
  /** «Створити за моїми витратами»: the averages are shown. */
  spending: boolean;
  incomes: readonly IncomeRow[];
  onIncomes: (rows: readonly IncomeRow[]) => void;
  onIncomeProblem: (id: string, problem: boolean) => void;
  /** A row of «План доходу» is being filled and is not in the list yet. */
  onAdding: (filled: boolean) => void;
  money: (m: Money) => string;
}) {
  const t = useT();
  // The row being added under the list of income categories: the chosen category and its plan (FR 21).
  const [adding, setAdding] = useState<{ category: string; amount: string | null } | null>(null);
  const [addProblem, setAddProblem] = useState(false);
  const filled = adding !== null && (adding.category !== "" || adding.amount !== null);
  useEffect(() => {
    onAdding(filled);
    return () => onAdding(false);
  }, [filled, onAdding]);
  const actions = useCategoryActions({
    tree,
    onChanged: () => void refresh(),
    // «Нова категорія доходу» fills the row being added.
    onCreated: (id) =>
      void refresh().then(() => setAdding((a) => ({ category: id, amount: a?.amount ?? null }))),
  });
  const averages = new Map(wizard.fromSpending.incomes.map((i) => [i.categoryId, i.average]));
  const names = new Map(incomeCategories(tree).map((c) => [c.id, c.name]));
  const free = incomeCategories(tree).filter((c) => !incomes.some((r) => r.id === c.id));
  const total = incomes.reduce((sum, r) => (r.amount === null ? sum : sum.plus(r.amount)), new Decimal("0"));
  const confirmAdd = () => {
    if (adding === null || adding.category === "" || addProblem) return;
    onIncomes([...incomes, { id: adding.category, amount: adding.amount }]);
    setAdding(null);
    setAddProblem(false);
  };
  const cancelAdd = () => {
    setAdding(null);
    setAddProblem(false);
  };
  const NEW_INCOME = "__new";
  // FR 21 (owner, 2026-11-26): on the step of limits the row to add is the first of the list, above the categories.
  const addBlock =
    adding !== null ? (
      <div className="bud-wiz-income-add">
        <Select
          label={t("planning.budget.wizard.income.category")}
          value={adding.category}
          onChange={(v) => {
            if (v === NEW_INCOME) actions.addIncome();
            else setAdding({ ...adding, category: v });
          }}
          options={[
            ...free.map((c) => ({ value: c.id, label: c.name })),
            { value: NEW_INCOME, label: t("planning.budget.wizard.income.new") },
          ]}
        />
        <AmountField
          label={t("planning.budget.wizard.income.col.plan")}
          currency={currency}
          value={adding.amount}
          onChange={(v, problem) => {
            setAddProblem(problem !== null);
            if (problem === null) setAdding({ ...adding, amount: v });
          }}
        />
        <IconButton icon="check" label={t("planning.budget.wizard.income.confirm")} onClick={confirmAdd} />
        <IconButton icon="close" label={t("planning.budget.wizard.cancel")} onClick={cancelAdd} />
      </div>
    ) : (
      <div className="bud-wiz-income-new">
        <Button
          variant="secondary"
          onClick={() => setAdding({ category: "", amount: null })}
          label={t("planning.budget.wizard.income.add")}
        />
        <span className="ws-muted">{t("planning.budget.wizard.income.add.hint")}</span>
      </div>
    );
  return (
    <div className="bud-wiz-income">
      <div className="bud-wiz-income-head">
        <h3 className="ws-text-heading-3">{t("planning.budget.wizard.income.title")}</h3>
        <p className="bud-wiz-income-sum">
          <span className="ws-muted">{t("planning.budget.wizard.income.sum")}</span>{" "}
          <strong>{money({ amount: total.toFixed(), currency })}</strong>
        </p>
      </div>
      {spending && wizard.fromSpending.incomeIrregular ? (
        <p className="ws-muted">{t("planning.budget.wizard.limits.income.irregular")}</p>
      ) : null}
      {addBlock}
      {incomes.length > 0 ? (
        <table className="bud-wiz-table ws-sticky-head">
          <thead>
            <tr>
              <th scope="col">{t("planning.budget.wizard.limits.col.category")}</th>
              {spending ? <th scope="col">{t("planning.budget.wizard.limits.col.average")}</th> : null}
              <th scope="col">{t("planning.budget.wizard.income.col.plan")}</th>
              <th scope="col">
                <span className="ws-visually-hidden">{t("planning.budget.wizard.income.remove")}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {incomes.map((r) => {
              const name = names.get(r.id) ?? "";
              const incomeCategory = tree.groups.flatMap((g) => g.categories).find((c) => c.id === r.id);
              const average = averages.get(r.id);
              return (
                <tr key={r.id}>
                  <th scope="row" aria-label={name}>
                    {incomeCategory ? (
                      <NameButton name={name} onRename={() => actions.rename(incomeCategory)} />
                    ) : (
                      name
                    )}
                  </th>
                  {spending ? <td className="bud-num">{average ? money(average) : "—"}</td> : null}
                  <td>
                    <AmountField
                      label={t("planning.budget.wizard.income.of", { category: name })}
                      labelHidden
                      currency={currency}
                      value={r.amount}
                      onChange={(v, problem) => {
                        onIncomeProblem(r.id, problem !== null);
                        if (problem === null)
                          onIncomes(incomes.map((x) => (x.id === r.id ? { ...x, amount: v } : x)));
                      }}
                    />
                  </td>
                  <td className="bud-menu">
                    <span className="bud-row-actions">
                      <IconButton
                        icon="close"
                        label={t("planning.budget.wizard.income.removeOf", { name })}
                        onClick={() => {
                          onIncomeProblem(r.id, false);
                          onIncomes(incomes.filter((x) => x.id !== r.id));
                        }}
                      />
                    </span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : null}
      {actions.dialogs}
    </div>
  );
}
