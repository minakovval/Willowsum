# 2026-12-12 · підпис комітів агентів — як в AGENTS.md, з перевіркою в CI

**Створено:** 2026-12-12

## Питання ведучого (дослівно)

«Підпис комітів агентів: а) як в AGENTS.md («Claude Opus», без версії та e-mail) + перевірка в CI; б) змінити AGENTS.md на формат платформи»

## Відповідь власника (2026-12-12, чат ведучому)

«1. а»

**Рішення власника (2026-12-12):** підпис лишається за AGENTS.md, «Process», п. 4: два рядки в кінці кожного коміту агента — `Co-Authored-By: Claude <родина>` (лише родина моделі, без версії та e-mail) і `Claude-Session: <URL сесії>`. Формат платформи (`Claude Opus 5.5 <noreply@anthropic.com>`) не приймається. Аудит: близько 29 % комітів `main` порушували правило. Додається перевірка в CI: крок `Agent commits end with the two trailer lines` у задачі `requirements` (`tools/pr-rules/commit-trailers.mjs`) перевіряє коміти PR (`origin/<база>..голова`); пропускає лише службові коміти злиття GitHub («Merge branch … into …») і коміти власника без жодного рядка Claude.

Змінено: `tools/pr-rules/commit-trailers.mjs`, `tools/pr-rules/lib/commit-trailers.mjs`, `.github/workflows/pr-checks.yml`, `AGENTS.md` (п. 4), `docs/requirements/README.md` (перелік задач CI). Вимоги `docs/requirements/` без змін: процесне правило, не вимога продукту.
