# tools/housekeeping — застарілі гілки

**Створено:** 2026-12-12

Рішення власника (2026-12-12): схвалено — «роби всі автоматизації» (прибирання застарілих гілок). Лише REST через
`gh api` (у CI `GITHUB_TOKEN`). Node 22, без залежностей, без LLM.

```bash
node tools/housekeeping/index.mjs --branches [--list]   # список застарілих гілок (за замовч.), нічого не видаляє
node tools/housekeeping/index.mjs --branches --delete   # видаляє їх (потрібен contents: write)
```

- **Застаріла гілка:** немає відкритого PR, не захищена, не `main`/типова/`release*`/`hotfix*`, останній коміт старший
  за 3 доби, і всі її коміти вже в `main` (`ahead_by` = 0) або закритий PR було злито саме на її голові (squash).
  Будь-яка помилка API або невідомий факт — гілка лишається (fail closed).
- **Запуск.** За розкладом (понеділок 04:23 UTC) лише список у підсумку job. Видалення — тільки `workflow_dispatch` з
  `mode=delete` і `confirm=delete`; лише цей job має `contents: write`; перед кожним видаленням перевіряється, що гілка
  на тому самому коміті, без відкритого PR і не захищена.
- Тести: `node --test tools/housekeeping/test/housekeeping.test.mjs`.
