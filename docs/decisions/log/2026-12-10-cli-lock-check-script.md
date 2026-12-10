# The CLI lock resolve lives in a script, not in the workflow text

**Дата:** 2026-12-10 · PR #1434

Рішення лідера: крок `infra` у `pr-checks.yml`, що перевіряє замок CLI, викликає лише `tools/infra-check/cli-lock-check.sh`; сама команда pip --dry-run лежить у скрипті. Захист CICD-12 FR 6 (`tools/pr-rules/test/cicd12-secrets.test.mjs`) не змінюється: пропозиція послабити його regex відхилена. Тест `pipeline.test.mjs` перевіряє прапорці (`--require-hashes --only-binary=:all:`, три `--platform`) у скрипті.
