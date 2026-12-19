# 2026-12-19 · PRC-02: підтвердження синхронізації і злиття в `tools/lead` (#2005, раунд 1)

**Створено:** 2026-12-19

Рішення ведучого (2026-12-19), де латки review-pr і security-review на #2005 розходились:

- Підтвердження синхронізації — лише `merge-ready.mjs N --sync-confirm` (merge checklist, «The lead confirms a sync
  itself»): `syncgo.sh` запускає `SC=1 go2.sh N NEW`, і `ml.sh` після CI на новому head викликає `--sync-confirm`;
  `sconf.sh N` — тонка обгортка над тим самим. Порівняння рядків `+`/`-` двох диффів прибрано повністю. Тести
  security-review для `sconf.sh` перенесено на цю схему: та сама властивість — зміна head, що не є механічним merge
  `main`, не отримує Ready.
- `ml.sh` зливає лише коли `merge-ready` завершився з кодом 0 і останній рядок `READY`; код 1 з останнім `NOT READY`
  ще проходить правила superseded і twin-cancelled; будь-що інше зупиняє без виклику злиття (латка security-review).
- Також у цьому раунді: `ml.sh` спершу переводить `$LEAD_WT` на `origin/main`; кожен скрипт перевіряє номер PR (лише
  цифри); `CLAUDE_MODEL_FAMILY` — лише літери, `CLAUDE_SESSION_URL` — `https://claude.ai/code/session_<id>`.
