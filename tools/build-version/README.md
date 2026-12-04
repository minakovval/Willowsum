# tools/build-version — версія збірки

**Створено:** 2026-12-03

Рішення власника 2026-12-03 (план передачі планування, §7 п. 3): версія в `/health/live` і в підвалі вебзастосунку —
`git describe --tags --match 'wave-*'` і коміт; їх обчислює збірка (крок CI з `fetch-depth: 0`) і передає як
`WS_VERSION` / `WS_COMMIT`, застосунок лише читає. Тегів `poc-*` немає.

```bash
node tools/build-version/index.mjs               # друкує WS_VERSION=… і WS_COMMIT=…
node tools/build-version/index.mjs --github-env  # у CI: дописує ці два рядки у файл $GITHUB_ENV
```

| Стан історії | `WS_VERSION` |
| --- | --- |
| HEAD на тезі `wave-3` | `wave-3` |
| 5 комітів після `wave-3` | `wave-3-5-g0123456789ab` (вивід `git describe`, `--abbrev=12`) |
| Тегу `wave-*` ще немає | `0.0.0-g0123456789ab` — версія кореневого `package.json` і 12 знаків коміту |

`WS_COMMIT` — повний хеш `HEAD`. Без змінних (локальна розробка, тести) застосунки показують версію `package.json` і «dev».

- Вхід не довіряється: git запускається без оболонки (`execFileSync` з масивом аргументів), обидва значення
  перевіряються суворими шаблонами до запису в `$GITHUB_ENV` (жодного переносу рядка); тег `wave-*` іншої форми
  (`wave-x`, `wave-$(id)`) зупиняє збірку, а не підміняється запасним значенням. Змінні `WS_VERSION` / `WS_COMMIT` з
  оточення скрипт ігнорує. Ті самі шаблони перевіряють застосунки (`apps/api/src/platform/config/build-info.ts`,
  `apps/web/build-info.ts`).
- Неглибокий клон (`fetch-depth: 1`) — помилка «check out with fetch-depth: 0», а не тиха версія без тегу.
- Кроки CI (`pr-checks.yml`): job `web` перед `pnpm build`; job `api checks` перед `docker build` (build args).
- Тести: `node --test 'tools/build-version/**/*.test.mjs'` (крок `requirements`); без мережі, тимчасовий git-репозиторій.
- Теги ставить власник або ведучий за рішенням власника; агенти тегів не створюють.
