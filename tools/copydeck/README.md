# tools/copydeck — копідек

**Створено:** 2027-01-02

Вебсторінка з усіма текстами інтерфейсу uk/en поруч, за екранами. Дані збираються з каталогів
`packages/i18n/src/messages/{uk,en}.ts`; назви екранів і їхній порядок — у [`sections.mjs`](sections.mjs).

```bash
node tools/copydeck/index.mjs build --out <каталог>   # texts.json, meta.json, index.html (--commit <sha>: інший коміт)
node tools/copydeck/index.mjs check                   # префікси без назви і розділи без текстів; код виходу 1
node tools/copydeck/index.mjs changes --base origin/main  # які тексти змінено відносно спільної основи з <ref>
```

- Новий префікс ключів без рядка в `sections.mjs` (і рядок без жодного ключа) ловить
  `packages/i18n/src/copydeck.test.ts` у job `web`.
- Сторінку <https://claude.ai/artifact/Loa5c5oa4zcbavYmUEeMsk> оновлює щоденна запланована задача проєкту.
- Зібрані JSON не комітяться: вони конфліктували б у кожному PR з текстами.
