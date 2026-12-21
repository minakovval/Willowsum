import type { Hypothesis, Role, StatementAnalysis } from "./analysis.ts";
import { findAccountColumn, inferHints } from "./multi-account.ts";

/**
 * Columns of labels in a table that names its accounts and kinds in columns of their own (IMP-06@main-flows FR 1,
 * IMP-15@main-flows FR 1): the engine finds them by what the cells hold, not only by a header word — a column of few
 * repeated words beside the column of the operation's own text is a label (a kind, a category's detail), no part of the
 * description; the column that names the account of a row is the role «рахунок». Pure; no cell is kept.
 */

type Rows = readonly (readonly string[])[];

/** A column of labels needs this many filled cells, and at most one distinct value in four of them. */
const LABEL_MIN_FILLED = 30;
const LABEL_REPEAT = 4;

function withRoles(analysis: StatementAnalysis, roles: ReadonlyMap<number, Role>): StatementAnalysis {
  if (roles.size === 0) return analysis;
  return {
    ...analysis,
    columns: analysis.columns.map((c) => {
      const role = roles.get(c.column);
      if (role === undefined || c.role.chosen.value === role) return c;
      const all = [c.role.chosen, ...c.role.alternatives];
      const chosen: Hypothesis<Role> = all.find((h) => h.value === role) ?? {
        value: role,
        label: role,
        score: 0.6,
        examples: c.role.chosen.examples.map((e) => ({ cell: e.cell, reads: e.cell })),
      };
      return {
        ...c,
        role: {
          ...c.role,
          chosen,
          alternatives: all.filter((h) => h.value !== role).slice(0, c.role.alternatives.length || 3),
          evidence: [...c.role.evidence.filter((e) => e.code !== "role-taken")],
        },
      };
    }),
  };
}

const textsOf = (rows: Rows, from: number, column: number): string[] => {
  const out: string[] = [];
  for (let i = from; i < rows.length; i++) {
    const t = (rows[i]![column - 1] ?? "").trim();
    if (t !== "") out.push(t);
  }
  return out;
};

/**
 * The analysis with the account role on the column that names the account of a row, when none has it (the recipe's
 * or the person's choice stands), and with the columns of labels no part of the description. Only while a column of
 * the operation's own text remains for the description.
 */
export function withLabelColumns(
  analysis: StatementAnalysis,
  rows: Rows,
  headerRow: number | null,
): StatementAnalysis {
  if (headerRow === null) return analysis;
  const roles = new Map<number, Role>();
  const from = headerRow + 1;
  if (!analysis.columns.some((c) => c.role.chosen.value === "account")) {
    const found = findAccountColumn(rows, headerRow, inferHints(rows, from));
    const column = found ? analysis.columns.find((c) => c.column === found.column + 1) : undefined;
    if (found && column && ["description", "counterparty", "ignore"].includes(column.role.chosen.value))
      roles.set(column.column, "account");
  }
  const describing = analysis.columns.filter(
    (c) => c.role.chosen.value === "description" && !roles.has(c.column),
  );
  const labels = describing.filter((c) => {
    const cells = textsOf(rows, from, c.column);
    return cells.length >= LABEL_MIN_FILLED && new Set(cells).size * LABEL_REPEAT <= cells.length;
  });
  if (labels.length > 0 && labels.length < describing.length)
    for (const c of labels) roles.set(c.column, "ignore");
  return withRoles(analysis, roles);
}
