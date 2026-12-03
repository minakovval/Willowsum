<!-- Створено: 2026-12-03 -->

# Рішення власника 2026-12-03 (б): розклад щотижневого рев'ю, Sonnet у підтвердженнях чутливих PR, розмова з рецензентом

Джерело: чат власника з ведучим, 2026-12-03; цитати дослівно, як їх передав ведучий. PR «PRC-02: process decisions
2026-12-03 (b) — rounds-override, Sonnet confirmations, pr-cycle workflow, weekly review schedule».

## Рішення власника

1. **Розклад щотижневого об'єднаного рев'ю на Fable** — задача за розкладом щочетверга о 09:00 за часом
   Europe/Madrid. Відповідь власника: «ні, щочетверга о 9й ранку за мадридом».
   Де: `.claude/references/weekly-review.md`, «Коли і хто запускає».
2. **«Ніколи не на Sonnet» — лише перше рев'ю безпеки.** Питання ведучого: «Чи стосується «ніколи не на Sonnet»
   підтверджень у чутливих PR, коли змінились лише тести чи тексти? а) підтвердження лишаємо на Sonnet, «ніколи» —
   лише перше рев'ю безпеки (раджу); б) теж лише Opus.» Відповідь власника: «а».
   Де: `.claude/skills/pr-pipeline/references/token-economy.md` (таблиця моделей і правило 95 % ліміту),
   `.claude/references/weekly-review.md`, пункт 12.
3. **Власник говорить із щотижневим рецензентом безпосередньо.** Власник: «на майбутнє хочу спілкуватись з ним
   безпосередньо також». Сесія рев'ю лишається відкритою для запитань власника.
   Де: `.claude/references/weekly-review.md`, «Коли і хто запускає».

## Рішення ведучого

- Рішення ведучого (2026-12-03; власник не схвалював; #914): вихід із ліміту раундів — мітка `rounds-override`.
  Після третього раунду «Changes requested» одного виду `merge-ready.mjs` пропускає ліміт лише тоді, коли мітку
  додав ведучий (з облікового запису власника, як і його рев'ю) і останній `Verdict: Ready` (а для `sensitive` і
  останній `Security verdict: Ready`) називає поточну голову. Де: `tools/pr-rules/lib/merge-ready.mjs`,
  `tools/pr-rules/test/rounds-override.test.mjs`, `.claude/skills/pr-pipeline/references/merge-checklist.md`.
- Рішення ведучого (2026-12-03; власник не схвалював; #914): скрипт циклу PR збережено як
  `.claude/workflows/pr-cycle.js`; шлях до scratchpad — обов'язковий аргумент `scratchpad`, решта без змін.
  Де: `.claude/skills/pr-pipeline/SKILL.md`, «Workflow trial».
- Рішення ведучого (2026-12-03; власник не схвалював; #914): з рядка про `tools/pipeline-status` у merge-checklist
  прибрано застарілий `--ledger keep/ledger.tsv` (журнал більше не ведеться, див.
  [2026-12-03-owner-token-report-without-ledger.md](2026-12-03-owner-token-report-without-ledger.md)).
