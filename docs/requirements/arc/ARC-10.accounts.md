# ARC-10@accounts · Масштаб і продуктивність
> Згенеровано з [ARC-10.md](ARC-10.md) командою `node tools/req-check/index.mjs --views`. Не редагувати: змінюйте джерело.

**Реліз:** accounts · **Пріоритет:** M

**Зв'язки**
- Розширює: —
- Залежить від: ARC-02@cloud, ARC-04@accounts
- Дизайн: —
- Спільні правила: П-24
- Сценарії: —
- Модуль: —
- Перевіряється: apps/api/test/arc10-snapshot-read.it.test.ts, apps/api/test/arc10-snapshot-read-sec.it.test.ts, apps/api/test/c11-snapshots.it.test.ts, apps/api/test/c11-snapshot-cas.it.test.ts, apps/api/test/c11-snapshots-sec.it.test.ts, apps/api/test/c11-snapshot-store.it.test.ts, apps/api/src/modules/reports/application/snapshot-pass.test.ts, apps/api/src/modules/reports/application/calculators.test.ts, apps/api/src/modules/reports/application/calculators-sec.test.ts, apps/api/src/modules/reports/application/summary-snapshots.test.ts, apps/api/src/modules/reports/domain/calculators.test.ts, apps/api/test/c11-networth.it.test.ts, apps/api/test/c11-wiring.test.ts, apps/api/src/modules/household/domain/spaces.test.ts

1. Архітектура розрахована на 10 000 просторів і ≤ 1 000 одночасних користувачів без змін архітектури; ресурси збільшуються за рахунок додавання екземплярів API і воркерів та потужності БД.
2. Важкі підсумки (net worth на дату, історія) беруться з попередньо розрахованих знімків, які перераховуються подією після зміни даних (≤ 5 хв). Знімок «звіти» в цей реліз не входить: його визначає випуск capital-1 разом зі стандартними звітами, і тоді звіти читаються з тих самих знімків за тим самим правилом (подія, ≤ 5 хв).


**Права доступу**
не стосується — вимога масштабу і продуктивності без власного екрана і без дій користувача; права задають вимоги модулів.
