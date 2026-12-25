# tools/release-build — збірка образів для випуску

**Створено:** 2026-12-19 · **Оновлено:** 2026-12-25 (сховище образу в корені власника; раніше 2026-12-20: дія `rollback`, команда `journal`)

Правила збірки випуску (CICD-05 FR1, NFR-11 FR1, CICD-12; рядок C5b плану хвилі 9). Чисті функції `lib.mjs` і тонка
обгортка `index.mjs`; нічого не пише в хмару.

```bash
node tools/release-build/index.mjs verify     # у CI: HEAD на origin/main, запуск з main, обов'язкові завдання PR зелені; друкує sha= і tag=
node tools/release-build/index.mjs captcha-key  # у job web до встановлення: VITE_CAPTCHA_SITE_KEY задана і має правильну форму
node tools/release-build/index.mjs web-site <dir>  # у job api-image: артефакт web — збірка саме цього коміту (index.html, version.json, без посилань і source maps)
node tools/release-build/index.mjs image-ref  # REGISTRY_HOST, REGISTRY_PATH, TAG → <host>/<path>/api:<tag>
node tools/release-build/index.mjs approve [file]  # у delivery.yml: ініціатор — власник, CONFIRM = 7 символів хешу, DIGEST; запис схвалення в опис запуску і file
node tools/release-build/index.mjs journal         # у delivery.yml, задача journal: запис журналу випусків (journal.mjs) в опис запуску і розгортання GitHub
```

- Теґ образу — перші 7 символів хеша коміту (це ж 7 символів, які вводить власник, і перший аргумент сценарію `deploy` на сервері, другий — дайджест, ADR-0016).
- Запуск: `.github/workflows/image-build.yml`, лише вручну з `main`. Задачі збирання — без секретів, середовища і
  входу в реєстр; `api-image` передає задачі пушу дайджест образу, хеш tar-архіву і перевірене `image-ref` посилання
  (`OCI_REGISTRY_HOST`, `OCI_REGISTRY_PATH` — змінні репозиторію). Пушить лише задача `api-push` у середовищі `registry`
  (CICD-12@cloud FR 11, C5c), без коду репозиторію; без `OCI_REGISTRY_HOST` вона пропускається. Реєстр —
  `infra/start-owner/registry.tf`: приватне сховище `willowsum-production/api`, його створює власник своїм `apply`; CI права
  створювати сховища не має.
- Доставка: `.github/workflows/delivery.yml`, лише вручну з `main`. Задача `approve` (без секретів і середовища) перевіряє
  `verify`, ініціатора і ввід і пише запис схвалення (правило власника 2026-12-19 «Лише при запуску»: ручний запуск
  власника і є схваленням). Виклик Run Command (`sudo /opt/willowsum/deploy <тег> <дайджест>`) додається після рішення
  власника про облікові дані ([журнал](../../docs/decisions/log/2026-12-19-c5c-part2-delivery.md)).
- Образ API збирається `linux/arm64` з `apps/api/Dockerfile`; веб — `pnpm --filter @willowsum/web build:production` з `VITE_CAPTCHA_SITE_KEY` (змінна репозиторію).
- Доказ зеленого CI — лише PR, який злив саме цей коміт (`merged_at` задано, `merge_commit_sha` = коміт), і лише check runs
  застосунку `github-actions`. CI доведено на голові злитого PR, а не на squash-коміті в `main`: це одне й те саме, доки
  ввімкнено «require branches up to date» (перевірити до C5c).
- Привілейовані контейнери (`tonistiigi/binfmt`, BuildKit для `docker buildx create`) запускаються лише за дайджестом.
- Відкат (C5e частина 2; CICD-05 FR5, CICD-08 FR3): `delivery.yml` з `action` = `rollback`, `confirm` — 7 символів
  коміту main, на який повертаються, `digest` порожній; сервер виконує `deploy rollback <тег>` лише на випуск перед живим.
- Журнал випусків (C5e частина 2; CICD-05 FR6, CICD-08 FR4; рішення власника 2026-12-20 «Розгортання в GitHub»):
  `journal.mjs` збирає запис із виходів `approve`, рядка журналу сервера і результату `deploy`; PR і ID вимог — з тем
  комітів main від попереднього живого випуску. Пише лише `writeJournal`: розгортання в середовищі `production` зі
  статусом; щоб змінити місце, міняється лише вона.
