# Завдання для локальної сесії Claude з браузером: токен GitHub для автоматичного PR з відповідями власника

**Створено:** 2026-12-12 · **Оновлено:** 2026-12-13

**Стан (2026-12-13):** виконано. Fine-grained токен `willowsum-owner-answers-pr` (лише `minakovval/Willowsum`; Contents і Pull requests — read/write, Metadata — лише читання) діє до 2027-03-13 (90 днів); секрет репозиторію `OWNER_ANSWERS_PR_TOKEN` збережено 2026-12-13. Пробний запуск «Owner answers PR» (`owner-answers-pr.yml`) на `main` — зелений, run 49087102818, «no simple answer to carry over», PR не створено. Заміна токена до 2027-03-13: нагадування в [реєстрі питань](../../plans/owner-questions-later.md), розділ «Нагадування за датою».

**Рішення власника (2026-12-12):** схвалено — «роби всі автоматизації» (автоматизація 4: прості відповіді власника з issues потрапляють у реєстр автоматичним PR). Створення токена і секрету — дія облікового запису власника.

## Для кого цей текст

Ти — локальна сесія Claude, яка керує браузером власника продукту Willowsum і вже має відкриту сторінку GitHub власника. Цей документ дав тобі власник. Виконуй кроки по черзі сам. Зупиняйся лише там, де написано «ЗУПИНКА». Говори з власником українською, коротко.

## Що вже є

- Репозиторій `minakovval/Willowsum` (публічний). Workflow [`.github/workflows/owner-answers-pr.yml`](../../../.github/workflows/owner-answers-pr.yml) раз на день (і за запитом) переносить прості відповіді власника в `docs/plans/owner-questions-later.md` і відкриває один PR з гілки `bot/owner-answers`. Опис: [`tools/owner-answers/README.md`](../../../tools/owner-answers/README.md).
- PR, створений стандартним `GITHUB_TOKEN`, не запускає обов'язкових перевірок, тому потрібен окремий fine-grained токен. Без секрету `OWNER_ANSWERS_PR_TOKEN` workflow лише пише повідомлення і нічого не створює.
- Перелік інтеграцій: [docs/ops/integrations.md](../integrations.md). Вимога: [CICD-07](../../requirements/cicd/CICD-07.md).
- Секрет `OWNER_ANSWERS_PR_TOKEN` ще не існує (перевір на кроці 4). **Інші секрети й токени не чіпай.**

## Мета

Існують: fine-grained personal access token `willowsum-owner-answers-pr` для одного репозиторію `minakovval/Willowsum` з правами лише Contents і Pull requests (Read and write), строком дії до 1 року; його значення збережене як секрет репозиторію `OWNER_ANSWERS_PR_TOKEN` і в менеджері паролів власника.

## Жорсткі правила

- **Жодних** ключів, токенів, паролів у чаті, звіті, файлах, GitHub-коментарях чи деінде. Значення токена GitHub показує один раз: його копіює власник **сам** (у секрет репозиторію й менеджер паролів). Ти його не бачиш і не читаєш: на кроках 3–4 не роби знімків екрана й не читай сторінки.
- Лише один репозиторій (`Only select repositories` → `minakovval/Willowsum`), лише дозволи з кроку 3, без `Administration`, `Workflows`, `Actions`, `Secrets`, `Issues` та інших; строк не довший за 1 рік; не класичний токен (PAT classic) і не токен із доступом до всіх репозиторіїв.
- Без платежів, без зміни тарифу; юридичні умови приймає власник.
- Не змінюй і не видаляй нічого іншого (інші токени, секрети, налаштування захисту гілок).
- Інтерфейс не такий, як описано — розберись сам; не виходить за 2 спроби — ЗУПИНКА.

## Кроки

### Крок 0. Вхід

Відкрий https://github.com і перевір, що ти під обліковим записом власника репозиторію `minakovval/Willowsum`. Немає входу, 2FA чи підтвердження пароля — **ЗУПИНКА** (робить власник).

### Крок 1. Новий токен

https://github.com/settings/personal-access-tokens/new (Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token).

### Крок 2. Основні поля

1. Token name: `willowsum-owner-answers-pr`.
2. Resource owner: власник `minakovval`.
3. Expiration: Custom → дата **не пізніше ніж за 1 рік** від сьогодні (рекомендовано 90 днів; запиши дату в звіт).
4. Description: `Автоматичний PR з відповідями власника (owner-answers-pr.yml). Лише Willowsum.`
5. Repository access: **Only select repositories** → `minakovval/Willowsum`.

### Крок 3. Права

Repository permissions: **Contents → Read and write**; **Pull requests → Read and write**. Metadata (Read-only) додається сама. Решту лиши `No access`. Account permissions: нічого. Перевір у зведенні внизу сторінки: один репозиторій і ці три дозволи. Generate token.

### Крок 4. Секрет — ЗУПИНКА, робить власник

1. Попроси власника: «Скопіюй значення токена кнопкою, одразу збережи в менеджері паролів (запис `willowsum-owner-answers-pr`, з датою закінчення) і не закривай вкладку, доки я не відкрию форму секрету».
2. Відкрий https://github.com/minakovval/Willowsum/settings/secrets/actions/new (Settings → Secrets and variables → Actions → New repository secret). Перевір, що секрету `OWNER_ANSWERS_PR_TOKEN` ще немає (інакше **ЗУПИНКА**: питай власника, чи замінювати).
3. Name: `OWNER_ANSWERS_PR_TOKEN` (саме repository secret, не environment). Значення вставляє **власник сам**. Add secret.
4. Попроси власника написати «готово» і закрити вкладку з токеном.

### Крок 5. Нагадування про строк

Скажи власнику: токен діє до дати з кроку 2 (не довше 1 року). За 2 тижні до неї потрібно створити новий токен тими ж кроками й замінити секрет (Update secret), а старий видалити (Settings → Developer settings → Fine-grained tokens → Delete). Після закінчення workflow стає червоним на кроці push/PR (перевірка лише наявності секрету не бачить, що токен прострочений) і PR не створює: це безпечна відмова, токен потрібно замінити. Попроси ведучого (чат) поставити нагадування в реєстр відкритих питань на цю дату.

### Крок 6. Перевірка

Actions → «Owner answers PR» → Run workflow (гілка `main`). Очікування: зелений запуск; повідомлення «opened PR #N» або «no simple answer to carry over». Якщо запуск червоний — **не** показуй вміст логів, лише назву кроку, що впав.

## Звіт власнику

```
browser-task-10 виконано / частково (на якому кроці зупинилось: <…>).
Токен willowsum-owner-answers-pr: один репозиторій minakovval/Willowsum, дозволи Contents і Pull requests (Read and write), діє до <дата> (не довше 1 року) — так/ні.
Секрет репозиторію OWNER_ANSWERS_PR_TOKEN додано (значення лише в GitHub і менеджері паролів власника, не в чаті) — так/ні.
Пробний запуск «Owner answers PR»: зелений / червоний (крок <…>) / не запускали.
Нагадування про заміну токена до <дата − 2 тижні>: власника попереджено — так/ні.
Непідтверджене: <…>.
```
