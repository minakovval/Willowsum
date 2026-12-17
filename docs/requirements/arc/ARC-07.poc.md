# ARC-07@poc · API і клієнти
> Згенеровано з [ARC-07.md](ARC-07.md) командою `node tools/req-check/index.mjs --views`. Не редагувати: змінюйте джерело.

**Реліз:** poc · **Пріоритет:** M

**Зв'язки**
- Розширює: —
- Залежить від: —
- Дизайн: —
- Спільні правила: П-21, П-24, ARC-01
- Сценарії: —
- Модуль: —
- Перевіряється: apps/api/src/platform/http/api.test.ts, apps/api/src/platform/http/openapi.test.ts, apps/api/scripts/lib/contract-compat.test.ts, apps/api/test/api-routes.test.ts, apps/api/test/contract.test.ts, apps/api/test/api-security.test.ts, apps/api/test/api-security-r2.test.ts, apps/api/test/api-security-r3.test.ts, apps/api/test/api-security-r4.test.ts, apps/api/test/idempotency.it.test.ts, apps/api/test/process.it.test.ts, apps/api/src/modules/access-scope/domain/permissions.test.ts, apps/api/src/modules/plan-catalog/index.test.ts, packages/api-contract/src/index.test.ts, apps/api/test/arc07-clients.test.ts, apps/web/src/rules/arc07-unknown-values.test.ts

1. Усі клієнти (веб, адмін-панель, мобільний застосунок, зовнішній API) працюють через один задокументований HTTP API. Прямого доступу клієнтів до БД немає.
2. Контракт API описаний у форматі OpenAPI 3.1 і генерується з тих самих схем, що перевіряють запити. Клієнтський пакет генерується з контракту.
3. Версія в шляху (/v1). Зміни в межах версії — лише сумісні (додавання полів і маршрутів). Видалення — лише після позначки «застаріле» і щонайменше 6 місяців (для мобільних клієнтів — поки частка старих версій не стане < 1 %).
4. Помилки — у єдиному форматі «problem details» із машинним кодом. Запити на створення приймають ключ ідемпотентності. Списки — із серверною пагінацією.
5. Клієнти: веб-застосунок на React; мобільний — React Native. Адмін-панелі в PoC немає (рішення власника 2026-11-12); її окремий застосунок з'являється разом із нею. Спільні пакети: доменна логіка (гроші, формули), клієнт API, переклади, дизайн-токени.
6. Адмін-панелі в PoC немає (рішення власника 2026-11-12), тож окремого домену, автентифікації персоналу і списку дозволених IP для неї в цьому релізі немає.

| Критерій | Поріг | Перевірка |
| --- | --- | --- |
| Розбіжність між контрактом і реалізацією | 0 | Контрактні тести у CI |
| Несумісна зміна контракту в межах версії | 0 | Порівняння контракту з основною гілкою у CI |
| Маршрут без перевірки прав і плану | 0 | Автоматичний тест прав для кожної ролі на кожний маршрут |
