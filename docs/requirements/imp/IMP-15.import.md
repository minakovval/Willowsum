# IMP-15@import · Кілька рахунків в одному файлі
> Згенеровано з [IMP-15.md](IMP-15.md) командою `node tools/req-check/index.mjs --views`. Не редагувати: змінюйте джерело.

**Реліз:** import · **Пріоритет:** S

**Зв'язки**
- Розширює: IMP-15@main-flows
- Залежить від: IMP-01@import, IMP-03@import, IMP-05@import
- Дизайн: S-170, S-171
- Спільні правила: —
- Сценарії: UC-IMP-06, UC-IMP-30
- Модуль: import-sessions, file-parsers
- Перевіряється: apps/api/src/modules/file-parsers/domain/imp15-multi-account.test.ts, apps/api/src/modules/file-parsers/application/imp15-workbook-accounts.test.ts, apps/api/src/modules/file-parsers/application/imp15-file-accounts.test.ts, apps/api/src/modules/import-sessions/application/imp15-file-accounts.test.ts, apps/api/test/imp15-file-accounts.it.test.ts, apps/api/src/modules/import-sessions/application/imp15-wide-confirm.test.ts, apps/api/test/imp15-file-accounts-apply.it.test.ts, apps/api/src/modules/import-sessions/application/imp15-account-balances.test.ts, apps/api/test/imp15-batch-apply.it.test.ts, `apps/api/test/imp08-created-accounts.it.test.ts`, `apps/api/src/modules/import-sessions/application/imp08-created-accounts.test.ts`, apps/api/src/modules/file-parsers/application/imp15-sheets-per-account.test.ts, apps/web/e2e/acc-main-flows-02-one-file-all-accounts.spec.ts, apps/api/src/modules/import-sessions/adapters/imp15-account-ceiling.test.ts, apps/api/src/modules/file-parsers/application/sec1611-block-head.test.ts, apps/api/src/modules/import-sessions/application/imp15-iban-tail.test.ts, apps/api/test/imp15-pinned-iban-tail.it.test.ts, apps/web/src/import/imp08b-review.test.tsx, apps/web/src/import/imp15-accounts-step.test.tsx

**Мета.** Як учасник, я хочу імпортувати виписку, що містить кілька рахунків або карток, щоб не ділити її вручну.

**Функціональні вимоги**
1. Система повинна визначати розділи файлу з різними ідентифікаторами рахунку: кілька полів `:25:` у MT940, кілька виписок у CAMT, кілька рахунків у OFX, колонка рахунку в рядку, аркуш або блок на рахунок у таблиці, розділ на картку в PDF.

**Критерії приймання**
1. **Given** MT940 із двома рахунками, обидва IBAN є в просторі **When** файл розібрано **Then** створено одну партію з двома рахунками зі своєю звіркою залишку для кожного.
