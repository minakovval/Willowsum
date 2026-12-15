# Рішення 2026-12-10: одне «сьогодні» на операцію, поза чужим замком; liabilities і курси на поясі простору (ARC-03@PoC FR 7)

**Створено:** 2026-12-10 · **Оновлено:** 2026-12-10

Дрібні рішення виконавця PR «ARC-03: today(space) once per operation, outside locks; liabilities and NBU reporting on
the space zone» (#1099, #1100, #1101 без import-recipes; гілка `claude/adoring-cray-feh4dh-arc03-today`).

- Рішення ведучого (2026-12-10; власник схвалив 2026-12-11, #1551): «сьогодні» читається один раз на початку операції до будь-якої
  транзакції чи блокування: `withTodayOnce(deps, householdId)` повертає залежності, чий `today` віддає вже прочитане;
  `servicesWithTodayOnce(ctx, services, householdId)` робить те саме на запит (`apps/api/src/platform/space-today.ts`).
  Підстава: пояс простору лежить у БД модуля household, читання в транзакції чужого модуля тримає її замок на
  зворотний рейс іншого з'єднання, а два читання біля опівночі дають різні дати. Рішення власника (2026-12-11): схвалено ([#1551](https://github.com/minakovval/Willowsum/issues/1551)).
- Рішення ведучого (2026-12-10; власник схвалив 2026-12-11, #1551): `category-limits` бюджету (`entries`, `release`), які модуль
  categories викликає під своїм замком рядка, читають «сьогодні» до `db.inHousehold`; хендоф `credit-kind` рахунків
  читає його до `accounts.whileLocked`; `createAccountStatements` — до `settlePending` і транзакції. Рішення власника (2026-12-11): схвалено ([#1551](https://github.com/minakovval/Willowsum/issues/1551)).
- Рішення ведучого (2026-12-10; власник схвалив 2026-12-11, #1551): `FxReporting.total` і `toReporting` не мають годинника
  (`createFxReportingReader({ fx })`): «сьогодні» простору приходить третім аргументом `{ today }`, без нього сума без
  дати — `InvalidRateError`, а не мовчазна київська дата. Так само `Liabilities.changeKind` отримує `today` від
  викликача (поза замком), а `createLiabilities(db, audit)` годинника не має; логіку «Діє з» не змінено (Q-038, #1326). Рішення власника (2026-12-11): схвалено ([#1551](https://github.com/minakovval/Willowsum/issues/1551)).
- Рішення ведучого (2026-12-10; власник схвалив 2026-12-11, #1551): `BudgetObligations.month`, `BudgetPlanSources.goals` і
  `extraPayments` отримують `today` аргументом, порт `debts.today` вилучено; для календаря recurring `report` також
  отримує `today`. Рішення власника (2026-12-11): схвалено ([#1551](https://github.com/minakovval/Willowsum/issues/1551)).
- Рішення ведучого (2026-12-10; власник схвалив 2026-12-11, #1551): задача оновлення курсів НБУ (`fx-rates/application/refresh.ts`)
  лишає `kyivDate`: це календарний день джерела (VAL-05), а не «сьогодні» простору, і глобальна задача не має простору.
  Перелік у `arc03-space-today-guard.test.ts` позначає її «лишається». Рішення власника (2026-12-11): схвалено ([#1551](https://github.com/minakovval/Willowsum/issues/1551)).
- Лишається ведучому: `import-recipes` ще рахує `kyivToday` (за завданням не чіпано; #1101 «Refs», не «Closes»).
