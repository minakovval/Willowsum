# 2026-12-19 · ds B1: решта тестів packages/ui на ролі (частина 4)

**Створено:** 2026-12-19 · **Оновлено:** 2026-12-19

Підстава: рядок B1 картки релізу ds ([release-ds.md](../../plans/release-ds.md), «Пункти релізу»; ознака 2 «Мети і
умови виходу»), рядок 2 «Порядок PR» [хвилі 15](../../plans/wave-15.md), issue #2032; бриф ведучого автору частини 4
(2026-12-19). Нового рішення власника тут немає: обсяг B1 затверджено в картці релізу (мету затвердив власник
2026-12-18, [журнал](2026-12-18-owner-ds-goal-approval.md)); нижче — лише деталі, які картка не називає. Частини 1–3 —
[журнал](2026-12-19-ds-b1-test-roles-guard.md), [журнал](2026-12-19-ds-b1-test-roles-part2.md),
[журнал](2026-12-19-ds-b1-test-roles-part3.md).

Рішення ведучого (2026-12-19; власник не схвалював; вага: дрібне; PRC-02) — деталі, які запропонував автор частини 4:

- **Повтор знімка вилучено, роль лишається.** Рядки `expect(colors.<роль>.light).toBe("#…")` у `Card`, `ToggleChip.css`,
  `Field.css`, `PageHeader`, `IconButton.css`, `Pagination.css`, `PeriodPicker.css`, `Progress.css`, `Select.css`,
  `Skeleton.css`, `ToastStack`, `ViewSwitch`, `Table.css` повторювали таблицю DS-06 у `tokens/tokens.test.ts`; роль
  `var(--ws-…)` у CSS лишилась у тому ж тесті. `Segmented` порівнює `brand` з іменованими Navy і Sand (`brandColors`,
  DS-06 FR 6). Шкала цілей (`ds01-items`, DS-01 FR 31) — шість окремих токенів різних кольорів, жоден не з шкали
  використання; значення — у тесті «canvas P0 tokens».
- **Змінна = токен коду.** `Card` — `radius-md`, `space-3`; `shell-css` — `sidebar-width`, `rail-width`,
  `touch-target`; `Table.css` і `DataList` — запит контейнера `table-stack-below − 1`.
- **Кільце фокуса — наявні токени.** CSS `.ws-text-link` і `.ws-column-picker-reset` тепер бере
  `var(--ws-focus-ring-width)` і `var(--ws-focus-ring-offset)` замість `3px` і `2px` (ті самі значення; так уже
  зроблено в решті компонентів); тести `Link.css` і `ColumnPicker` перевіряють роль.
- **Вхідні дані тесту — через відношення.** Висота графіка (`BarChart`, `SpendingVsBudgetChart`) — та, що передана;
  місце календаря (`DateField`) — від прямокутника поля; колір категорії (`CategoryIcon`) — `chart-cat-1`; вхідні рядки
  перевірок `ds06` — `thin` і ширина екрана `600px`. Це не значення дизайну, тож у знімок вони не переходять.
- **Тест самої функції контрасту** («NFR-08@poc FR 3: the contrast function itself is right …») перенесено з
  `nfr08-accessibility.test.tsx` у `tokens/contrast.test.ts` — тест контрасту, де значення дозволені; назва та сама,
  `contrast.test.ts` додано в «Перевіряється» NFR-08 (і `tokens.test.ts` — у DS-14).
- **Що переходить у знімок токенів** (`tokens/tokens.test.ts`): «DS-14@poc FR 3» — `focus-ring-width` 3 і
  `focus-ring-offset` 2; «DS-09@poc FR 8» — `rail-width` 64 і `sidebar-width` 212. Решта вилучених значень там уже
  закріплена (таблиця DS-06, FR 6, «canvas P0 tokens», DS-09 шкали; `table-stack-below` 520 — у `Table.css.test.ts`).
- **Список:** 25 файлів, 82 → 21 значення (`Card` 6 → 1, `BarChart` 1 → 0, `SpendingVsBudgetChart` 1 → 0,
  `ToggleChip.css` 3 → 1, `ColumnPicker` 2 → 0, `DataList` 1 → 0, `ds01-items` 7 → 0, `DateField` 2 → 0, `Field.css`
  6 → 2, `PageHeader` 1 → 0, `CategoryIcon` 1 → 0, `IconButton.css` 2 → 0, `Link.css` 3 → 1, `nfr08-accessibility`
  4 → 0, `Pagination.css` 4 → 1, `PeriodPicker.css` 5 → 3, `Progress.css` 5 → 1, `Segmented` 4 → 0, `Select.css`
  6 → 4, `shell-css` 4 → 1, `Skeleton.css` 1 → 0, `Table.css` 6 → 4, `ToastStack` 1 → 0, `ds06` 5 → 2, `ViewSwitch`
  1 → 0). Рядки `packages/ui` 127 → 66 значень, 50 → 36 файлів; увесь список 234 → 173 значення, 94 → 80 файлів.
  Запобіжник, `EXEMPT` і підрахунок не змінено.
- **Товщини ліній лишаються в списку (56 значень).** Ролі товщини немає ні у вимогах (DS-06, DS-07, DS-09, DS-14,
  DS-16 називають «рамка 1 px», «1,5 px», «2 px» значенням), ні в токенах (є лише `focus-ring-width` і
  `focus-ring-offset`). Токени `--ws-border-width-*` вимагали б вибору шкали ролей (які з 1 px, 1,5 px, 2 px разом:
  рамка прапорця і небезпечної кнопки, нульова лінія графіка, тире, підкреслення, внутрішнє кільце) і переписування
  CSS усіх компонентів, а правило A1 — назв цих ролей у текстах вимог; це вибір дизайну, тож рішення — питання власнику.
- **Ще 10 значень без ролі лишаються:** найбільша ширина підказки графіка `330px` (DS-16 FR 7, 2), запит контейнера
  `319px` (`Progress.css`), висота плитки `132px` (`KpiTile`, змінна компонента), висота меню `148px` (`MenuButton`:
  відступи 4 і 8 записані в коді компонента), ширина комірки-фікстури `64px` (`icons.criteria`), і 4 значення в назвах
  `it.each(…)(…)` (`Icon`, `icons.criteria`), яких запобіжник не впізнає як назву тесту.
