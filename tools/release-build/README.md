# tools/release-build — збірка образів для випуску

**Створено:** 2026-12-19

Правила збірки випуску (CICD-05 FR1, NFR-11 FR1, CICD-12; рядок C5b плану хвилі 9). Чисті функції `lib.mjs` і тонка
обгортка `index.mjs`; нічого не пише в хмару.

```bash
node tools/release-build/index.mjs verify     # у CI: HEAD на origin/main, запуск з main, обов'язкові завдання PR зелені; друкує sha= і tag=
node tools/release-build/index.mjs image-ref  # REGISTRY_HOST, REGISTRY_PATH, TAG → <host>/<path>/api:<tag>
```

- Теґ образу — перші 7 символів хеша коміту (це ж 7 символів, які вводить власник, і єдиний аргумент сценарію `deploy` на сервері, ADR-0016).
- Запуск: `.github/workflows/image-build.yml`, лише вручну з `main`; без секретів, без входу в реєстр, без пушу. Реєстр —
  `infra/start/registry.tf` (вимкнений, доки `registry_enabled` = false).
- Образ API збирається `linux/arm64` з `apps/api/Dockerfile`; веб — `pnpm --filter @willowsum/web build:production` з `VITE_CAPTCHA_SITE_KEY` (змінна репозиторію).
