/**
 * The arithmetic and the report of the API speed measurement (NFR-04@accounts FR 1, FR 2, FR 4, FR 5): percentiles,
 * thresholds, comparison with the previous run, the optimisation plan and the Markdown table. No I/O.
 */
export type Kind = "read" | "list-page" | "write";

export interface Statement {
  readonly sql: string;
  readonly ms: number;
}

export interface Sample {
  readonly ms: number;
  readonly status: number;
  readonly statements: readonly Statement[];
  /** Rows of a list answer (`items`), when the answer has them. */
  readonly items?: number;
}

export interface ScenarioResult {
  readonly name: string;
  readonly kind: Kind;
  readonly request: string;
  readonly runs: number;
  readonly errors: number;
  /** The distinct statuses of the failed requests. */
  readonly errorStatuses: readonly number[];
  readonly p50: number;
  readonly p95: number;
  readonly p99: number;
  readonly thresholdMs: number;
  readonly pass: boolean;
  /** Statements per request: the median and the most, transaction plumbing (BEGIN, bind, DISCARD …) included. */
  readonly queries: { readonly median: number; readonly max: number };
  readonly items: number | null;
  readonly slowest: readonly Statement[];
}

export interface Thresholds {
  readonly read: number;
  /** NFR-04@accounts FR 2: a page of 50 transactions with filters. */
  readonly "list-page": number;
  readonly write: number;
}

export interface Report {
  readonly label: string;
  readonly startedAt: string;
  readonly commit: string;
  readonly environment: Readonly<Record<string, string>>;
  readonly differencesFromProduction: readonly string[];
  readonly dataSet: Readonly<Record<string, number | string>>;
  readonly scenarios: readonly ScenarioResult[];
}

/** Nearest-rank percentile: the smallest sample with at least `p` percent of the samples at or below it. */
export function percentile(samples: readonly number[], p: number): number {
  if (samples.length === 0) throw new Error("No samples");
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

/** The statement's shape: comments dropped, every literal replaced by «?», placeholders `$n` kept, one line. */
export function normaliseSql(sql: string): string {
  return sql
    .replace(/--[^\n]*|\/\*[\s\S]*?\*\//g, " ")
    .replace(/\$([A-Za-z_]*)\$[\s\S]*?\$\1\$/g, "?")
    .replace(/\b[Ee]'(?:[^'\\]|\\.|'')*'|(?:\b[XxBb])?'(?:[^']|'')*'/g, "?")
    .replace(/(?<![\w$.])\d+(?:\.\d+)?(?![\w])/g, "?")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

const round = (ms: number) => Math.round(ms * 10) / 10;

export function summarise(
  scenario: { readonly name: string; readonly kind: Kind; readonly request: string },
  samples: readonly Sample[],
  thresholds: Thresholds,
): ScenarioResult {
  const times = samples.map((s) => s.ms);
  const counts = samples.map((s) => s.statements.length);
  const failed = samples.filter((s) => s.status < 200 || s.status > 299);
  const errors = failed.length;
  const slowestBySql = new Map<string, number>();
  for (const { sql, ms } of samples.flatMap((s) => s.statements))
    slowestBySql.set(sql, Math.max(ms, slowestBySql.get(sql) ?? 0));
  const p95 = percentile(times, 95);
  const thresholdMs = thresholds[scenario.kind];
  return {
    ...scenario,
    runs: samples.length,
    errors,
    errorStatuses: [...new Set(failed.map((s) => s.status))].sort((a, b) => a - b),
    p50: round(percentile(times, 50)),
    p95: round(p95),
    p99: round(percentile(times, 99)),
    thresholdMs,
    // A fast error answer is not a pass.
    pass: errors === 0 && p95 <= thresholdMs,
    queries: { median: percentile(counts, 50), max: Math.max(...counts) },
    items: samples.at(-1)!.items ?? null,
    slowest: [...slowestBySql]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([sql, ms]) => ({ sql, ms: round(ms) })),
  };
}

export interface Change {
  readonly name: string;
  /** p95 of the previous run; null: the scenario is new. */
  readonly before: number | null;
  /** p95 of this run; null: the scenario is gone. */
  readonly after: number | null;
  readonly queriesBefore: number | null;
  readonly queriesAfter: number | null;
}

export function compare(current: Report, previous: Report): Change[] {
  const names = [...new Set([...current.scenarios, ...previous.scenarios].map((s) => s.name))];
  return names.map((name) => {
    const now = current.scenarios.find((s) => s.name === name);
    const then = previous.scenarios.find((s) => s.name === name);
    return {
      name,
      before: then?.p95 ?? null,
      after: now?.p95 ?? null,
      queriesBefore: then?.queries.median ?? null,
      queriesAfter: now?.queries.median ?? null,
    };
  });
}

/** What to look at, from the numbers alone: failed scenarios, errors and statement counts that grow with the data. */
export function optimisationPlan(report: Report): string[] {
  const lines = report.scenarios.flatMap((s) => {
    const found: string[] = [];
    const slowest = s.slowest[0];
    if (s.errors > 0)
      found.push(
        `${s.name}: ${s.errors} з ${s.runs} запитів з помилкою (HTTP ${s.errorStatuses.join(", ")}) — вимір недійсний.`,
      );
    else if (!s.pass)
      found.push(
        `${s.name}: p95 ${s.p95} мс понад поріг ${s.thresholdMs} мс; запитів SQL ${s.queries.median}` +
          (slowest ? `; найповільніший (${slowest.ms} мс): \`${slowest.sql}\`.` : "."),
      );
    if (s.queries.median > 50)
      found.push(
        `${s.name}: ${s.queries.median} запитів SQL на один запит API — перевірити N+1 і пакетне читання.`,
      );
    return found;
  });
  return lines.length > 0 ? lines : ["Жоден сценарій не перевищив поріг: дій із цього прогону немає."];
}

export function renderMarkdown(report: Report, previous?: Report): string {
  const table = (head: readonly string[], rows: readonly (readonly (string | number)[])[]) => [
    `| ${head.join(" | ")} |`,
    `|${head.map(() => " --- ").join("|")}|`,
    ...rows.map((r) => `| ${r.join(" | ").replaceAll("\n", " ")} |`),
  ];
  const cell = (v: number | null) => v ?? "—";
  return [
    `# Вимір швидкодії API · ${report.startedAt.slice(0, 10)}`,
    "",
    `**${report.label}**`,
    "",
    `Коміт ${report.commit}; початок ${report.startedAt}. Час у мс (повна відповідь за HTTP). Приймання за NFR-04 — лише на тимчасовому середовищі форми production.`,
    "",
    "## Середовище",
    "",
    ...table(["Параметр", "Значення"], Object.entries(report.environment)),
    "",
    "Відмінності від production (FR 5):",
    ...report.differencesFromProduction.map((d) => `- ${d}`),
    "",
    "## Набір даних",
    "",
    ...table(["Що", "Скільки"], Object.entries(report.dataSet)),
    "",
    "## Сценарії",
    "",
    ...table(
      ["Сценарій", "p50", "p95", "p99", "SQL (мед./макс.)", "Поріг p95", "Підсумок", "Прогонів", "Рядків"],
      report.scenarios.map((s) => [
        s.name,
        s.p50,
        s.p95,
        s.p99,
        `${s.queries.median}/${s.queries.max}`,
        s.thresholdMs,
        s.pass ? "в межах" : s.errors > 0 ? "помилки" : "понад поріг",
        s.runs,
        cell(s.items),
      ]),
    ),
    "",
    "## Запити сценаріїв і найповільніші запити SQL",
    "",
    ...report.scenarios.flatMap((s) => [
      `### ${s.name}`,
      "",
      `\`${s.request}\``,
      "",
      ...s.slowest.map((q) => `- ${q.ms} мс: \`${q.sql}\``),
      "",
    ]),
    "## Порівняння з попереднім прогоном",
    "",
    ...(previous
      ? [
          `Попередній: ${previous.startedAt}, коміт ${previous.commit}.`,
          "",
          ...table(
            ["Сценарій", "p95 було", "p95 стало", "SQL було", "SQL стало"],
            compare(report, previous).map((c) => [
              c.name,
              cell(c.before),
              cell(c.after),
              cell(c.queriesBefore),
              cell(c.queriesAfter),
            ]),
          ),
        ]
      : ["Попереднього звіту немає: це перший прогін."]),
    "",
    "## План оптимізації",
    "",
    ...optimisationPlan(report).map((l) => `- ${l}`),
    "",
  ].join("\n");
}
