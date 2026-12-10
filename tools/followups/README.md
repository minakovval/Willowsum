# tools/followups — «Follow-ups» PR як issues (огляд 57, пункт 20)

`node tools/followups/index.mjs <PR> [--apply]` читає розділ «Follow-ups» тіла PR (пункти під заголовком або рядок
`Follow-ups: a; b.`) і планує записи:

- по одному issue «Доробки: <модуль>» на модуль (модуль — префікс `шлях: …` пункту, інакше найчастіший `tools|apps|packages|docs/<ім'я>` з файлів PR);
  якщо відкрите issue з такою назвою і міткою `follow-up` є, дописується коментар;
- пункти про гроші, дані чи безпеку — кожен окремим issue «Доробка (money|data|security): …»;
- маркер `<!-- followups:PR-N -->` у тілі чи коментарі робить повторний запуск порожнім.

Без `--apply` лише друкує план (dry-run). Лише REST через `gh api`. Перевірка: `node --test tools/followups`.

**Лише ведучий.** `--apply` запускає тільки ведучий ([рішення 2026-11-13](../../docs/decisions/log/2026-11-13-lead-opens-issues.md)): агенти issues не заводять, жоден хук чи workflow цього скрипта не викликає. Агент може запустити лише dry-run.
