# Рішення 2026-12-10: правило довіри OCI під незмінний sub GitHub OIDC

**Створено:** 2026-12-10 · **Оновлено:** 2026-12-10

- Контекст: обмін токена GitHub на UPST в OCI у workflow `infra` дає 401 `unauthorized_client`, «No rules matched from
  given token to find impersonation user». Репозиторій використовує незмінний (immutable) `sub` GitHub OIDC:
  `repo:minakovval@228886988/Willowsum@1442070009:environment:production`, а правило довіри OCI вимагає
  `sub eq repo:minakovval/Willowsum:environment:production`.
- Питання власнику: 1. Оновити правило довіри в OCI під незмінний формат sub (рекомендовано); 2. Вимкнути незмінний формат sub у налаштуваннях репозиторію GitHub.
- Рішення власника (2026-12-10): схвалено варіант 1.
- Виконано: у документах і коментарі workflow `sub` замінено на незмінний формат; у `docs/ops/browser-tasks/04-oci-wif-setup.md`
  додано, як прочитати значення, і крок «Оновлення наявної довіри». Команду оновлення довіри власник виконує в Cloud Shell.
