# tools/pr-rules

**Створено:** 2026-12-12 · **Оновлено:** 2026-12-12

Правила гілок і PR за CICD-01 (ADR-0008); без залежностей. Тести: `node --test tools/pr-rules`.

## merge-gate (PRC-02, автоматизація 5)

`node tools/pr-rules/merge-gate.mjs <PR> [--head <sha>]` — перевірка GitHub `merge-gate`
([`.github/workflows/merge-gate.yml`](../../.github/workflows/merge-gate.yml)). Робить видимими в GitHub ті умови
`merge-ready.mjs`, яким не потрібен доступ на запис, тож ручне «Merge» на негодному PR стає червоним:

- останній `Verdict: Ready` названий на точному head PR;
- для `sensitive` PR (за міткою або за шляхами) так само `Security verdict: Ready` на цьому head, і обидва вердикти на одному head;
- рядок «Рішення власника (» для PR з міткою `owner-decision`;
- ліміт розміру, рядок моделі та ліміт раундів рецензій — ті самі функції, що в `lib/merge-ready.mjs`.

Чого в перевірці немає: стану CI інших перевірок (вона чекала б сама на себе), `mergeable_state` і синхронізації з `main`
— їх і далі перевіряє `merge-ready.mjs` ведучого. Чернетка PR — не червона: код 0 і повідомлення `::notice::`.
Помилка API — червона (fail closed). Права: лише читання (`contents`, `pull-requests`).

Перевірку зроблено обов'язковою для `main` (шоста; власник у налаштуваннях GitHub, 2026-12-13):
[browser-task-11](../../docs/ops/browser-tasks/11-merge-gate-required-check.md).

## Довідник напрямів (АН-1, АН-15)

`lib/directions.mjs` читає єдиний довідник «тека → напрям → група» — `docs/process/directions.json` — для pr-rules, token-report і
дашборда: `directionOfPath` (найдовший збіг шляху), `groupOf`, `columnOf`, `unmappedFolders` (правило 7: тека без напряму — помилка
тесту `test/an01-directions.test.mjs`) і `mainDirection` (правила 3, 4, 6: супровідні файли, найбільше рядків без тестів і
згенерованих, поріг 60 %, інакше рядок автора). Списків тек чи категорій в інших інструментах немає. Нова тека — рядок у JSON.
