# 2026-12-14 · Зрізи BUD, FIN, IMP, AST, INV, FCS, VAL → ключі релізів (PRC-02)

**Створено:** 2026-12-14 · **Оновлено:** 2026-12-14

- Рішення ведучого (2026-12-14; власник не схвалював; вага: обсяг; PRC-02, BUD, FIN, IMP, AST, INV, FCS, VAL): зрізи BUD, FIN, IMP, AST, INV, FCS, VAL → релізи за docs/plans/releases.md; власник править постфактум.

Підстава: делегування власника 2026-12-12 ([журнал](2026-12-12-release-slices-delegation.md)): реліз кожного зрізу вирішує ведучий за docs/plans/releases.md; зрізи однієї вимоги в одному релізі зливаються в один (2а). Шість вимог (AST-01, AST-03, BUD-12, BUD-15, BUD-20, FIN-18) мають зрізи v1-mobile (mobile-apps) і v1 (billing); модель вимагає v1-mobile раніше за v1, тому v1 злито в v1-mobile, як ACC-08 у #1740; залежності на `@v1` інших вимог переведено на зріз, чинний у v1-mobile. Не вирішено (залишаються відкритими, план їх не називає — кандидати після останнього релізу): AST-15@v2, FIN-10@v2, FIN-15@v2, FIN-17@v2, FIN-19@v2.

| Старий зріз | Реліз | Чому |
| --- | --- | --- |
| AST-01@MVP | capital-1 | найближчий за змістом реліз (рядок «capital-1» releases.md) |
| AST-01@v1-mobile | mobile-apps | № 24: застосунок; v1 того ж вимоги злито в цей зріз (рішення 2а) |
| AST-02@MVP | capital-1 | найближчий за змістом реліз (рядок «capital-1» releases.md) |
| AST-02@v1 | billing | додає ліміти плану — billing |
| AST-03@MVP | capital-1 | найближчий за змістом реліз (рядок «capital-1» releases.md) |
| AST-03@v1-mobile | mobile-apps | № 24: застосунок; v1 того ж вимоги злито в цей зріз (рішення 2а) |
| AST-04@MVP | capital-1 | найближчий за змістом реліз (рядок «capital-1» releases.md) |
| AST-04@v1 | billing | додає ліміти плану — billing |
| AST-05@MVP | capital-1 | найближчий за змістом реліз (рядок «capital-1» releases.md) |
| AST-05@v1 | billing | додає ліміти плану — billing |
| AST-06@v1 | capital-2 | найближчий за змістом реліз (рядок «capital-2» releases.md) |
| AST-07@MVP | capital-2 | найближчий за змістом реліз (рядок «capital-2» releases.md) |
| AST-08@MVP | capital-2 | найближчий за змістом реліз (рядок «capital-2» releases.md) |
| AST-08@v1 | billing | додає ліміти плану — billing |
| AST-09@MVP | capital-2 | найближчий за змістом реліз (рядок «capital-2» releases.md) |
| AST-09@v1 | billing | додає ліміти плану — billing |
| AST-10@v1 | capital-1 | найближчий за змістом реліз (рядок «capital-1» releases.md) |
| AST-11@MVP | capital-2 | найближчий за змістом реліз (рядок «capital-2» releases.md) |
| AST-12@MVP | capital-2 | найближчий за змістом реліз (рядок «capital-2» releases.md) |
| AST-13@MVP | capital-2 | найближчий за змістом реліз (рядок «capital-2» releases.md) |
| AST-14@MVP | capital-2 | найближчий за змістом реліз (рядок «capital-2» releases.md) |
| AST-14a@MVP | capital-2 | найближчий за змістом реліз (рядок «capital-2» releases.md) |
| AST-14a@v1 | billing | додає ліміти плану — billing |
| AST-16@v1 | capital-2 | найближчий за змістом реліз (рядок «capital-2» releases.md) |
| BUD-01@PoC v2 | budget | перший реліз функції: budget |
| BUD-01@MVP | family | ролі, учасники, спільне — family |
| BUD-02@PoC v2 | budget | перший реліз функції: budget |
| BUD-02@MVP | family | ролі, учасники, спільне — family |
| BUD-02@v1 | billing | додає ліміти плану — billing |
| BUD-03@PoC v2 | budget | перший реліз функції: budget |
| BUD-03@MVP | family | ролі, учасники, спільне — family |
| BUD-03@v1-mobile | mobile-apps | № 24: мобільний застосунок |
| BUD-04@PoC v2 | budget | перший реліз функції: budget |
| BUD-04@MVP | family | ролі, учасники, спільне — family |
| BUD-04@v1 | billing | додає ліміти плану — billing |
| BUD-05@PoC v2 | budget | перший реліз функції: budget |
| BUD-05@MVP | family | ролі, учасники, спільне — family |
| BUD-05@v1 | billing | додає ліміти плану — billing |
| BUD-06@PoC v2 | budget | перший реліз функції: budget |
| BUD-06@MVP | family | ролі, учасники, спільне — family |
| BUD-07@PoC v2 | budget | перший реліз функції: budget |
| BUD-07@MVP | family | ролі, учасники, спільне — family |
| BUD-07@v1 | billing | додає ліміти плану — billing |
| BUD-08@PoC v2 | budget | перший реліз функції: budget |
| BUD-08@MVP | family | ролі, учасники, спільне — family |
| BUD-08@v1 | billing | додає ліміти плану — billing |
| BUD-09@MVP | family | ролі, учасники, спільне — family |
| BUD-09@v1 | billing | додає ліміти плану — billing |
| BUD-10@MVP | family | ролі, учасники, спільне — family |
| BUD-10@v1-mobile | mobile-apps | № 24: мобільний застосунок |
| BUD-11@PoC v2 | budget | перший реліз функції: budget |
| BUD-11@MVP | beta | онбординг — beta |
| BUD-11@v1-mobile | mobile-apps | № 24: мобільний застосунок |
| BUD-12@PoC v2 | budget | перший реліз функції: budget |
| BUD-12@MVP | family | ролі, учасники, спільне — family |
| BUD-12@v1-mobile | mobile-apps | № 24: застосунок; v1 того ж вимоги злито в цей зріз (рішення 2а) |
| BUD-13@PoC v2 | import | картка імпорту: зріз BUD-13 належить до «Імпорт і чеки» |
| BUD-13@MVP | family | ролі, учасники, спільне — family |
| BUD-13@v1 | billing | додає ліміти плану — billing |
| BUD-14@PoC v2 | budget | перший реліз функції: budget |
| BUD-14@MVP | family | ролі, учасники, спільне — family |
| BUD-14@v1 | billing | додає ліміти плану — billing |
| BUD-14@v2 | mobile-apps | після останнього рішеного зрізу вимоги далі лише mobile-apps (прецедент ACC-12@v2) |
| BUD-15@PoC v2 | cloud | рядок «cloud» і картка імпорту (Q-024): чеки з файлу через хмару |
| BUD-15@MVP | family | ролі, учасники, спільне — family |
| BUD-15@v1-mobile | mobile-apps | № 24: застосунок; v1 того ж вимоги злито в цей зріз (рішення 2а) |
| BUD-16@PoC v2 | budget | перший реліз функції: budget |
| BUD-16@MVP | family | ролі, учасники, спільне — family |
| BUD-16@v1 | billing | додає ліміти плану — billing |
| BUD-17@PoC v2 | budget | перший реліз функції: budget |
| BUD-17@MVP | family | ролі, учасники, спільне — family |
| BUD-17@v1 | billing | додає ліміти плану — billing |
| BUD-18@PoC v2 | budget | перший реліз функції: budget |
| BUD-18@MVP | family | ролі, учасники, спільне — family |
| BUD-18@v1 | billing | додає ліміти плану — billing |
| BUD-19@MVP | budget | найближчий за змістом реліз (рядок «budget» releases.md) |
| BUD-19@v1 | billing | додає ліміти плану — billing |
| BUD-19@v2 | mobile-apps | після останнього рішеного зрізу вимоги далі лише mobile-apps (прецедент ACC-12@v2) |
| BUD-20@MVP | budget | найближчий за змістом реліз (рядок «budget» releases.md) |
| BUD-20@v1-mobile | mobile-apps | № 24: застосунок; v1 того ж вимоги злито в цей зріз (рішення 2а) |
| FCS-01@PoC v2 | budget | картка accounts: прогноз PoC v2 — budget |
| FCS-01@MVP | family | ролі, учасники, спільне — family |
| FCS-02@PoC v2 | budget | картка accounts: прогноз PoC v2 — budget |
| FCS-02@MVP | family | ролі, учасники, спільне — family |
| FCS-03@PoC v2 | budget | картка accounts: прогноз PoC v2 — budget |
| FCS-03@MVP | family | ролі, учасники, спільне — family |
| FIN-01@PoC v2 | accounts | перший реліз функції: accounts |
| FIN-01@MVP | family | ролі, учасники, спільне — family |
| FIN-01@v1 | billing | додає ліміти плану — billing |
| FIN-02@PoC v2 | family | releases.md, «Зовнішні умови»: до Enable Banking лише рахунки тестувальників — family |
| FIN-02@MVP | aggregators | провайдери для всіх користувачів — aggregators |
| FIN-02@v1 | billing | додає ліміти плану — billing |
| FIN-03@PoC v2 | accounts | перший реліз функції: accounts |
| FIN-03@MVP | family | ролі, учасники, спільне — family |
| FIN-03@v1 | billing | додає ліміти плану — billing |
| FIN-04@PoC v2 | family | підключення рахунків тестувальників — family |
| FIN-04@MVP | capital-1 | факти вартості активів — capital-1 |
| FIN-05@MVP | capital-3 | найближчий за змістом реліз (рядок «capital-3» releases.md) |
| FIN-05@v1 | billing | додає ліміти плану — billing |
| FIN-05@v2 | mobile-apps | після останнього рішеного зрізу вимоги далі лише mobile-apps (прецедент ACC-12@v2) |
| FIN-06@MVP | capital-3 | найближчий за змістом реліз (рядок «capital-3» releases.md) |
| FIN-06@v1 | billing | додає ліміти плану — billing |
| FIN-07@v1 | capital-5 | найближчий за змістом реліз (рядок «capital-5» releases.md) |
| FIN-07@v2 | billing | найближчий за змістом реліз (рядок «billing» releases.md) |
| FIN-08@v1 | capital-5 | найближчий за змістом реліз (рядок «capital-5» releases.md) |
| FIN-09@v1 | capital-4 | найближчий за змістом реліз (рядок «capital-4» releases.md) |
| FIN-11@PoC v2 | family | як FIN-02: підключення банків тестувальників — family |
| FIN-11@MVP | aggregators | провайдери для всіх користувачів — aggregators |
| FIN-11@v1 | billing | додає ліміти плану — billing |
| FIN-11@v2 | mobile-apps | після останнього рішеного зрізу вимоги далі лише mobile-apps (прецедент ACC-12@v2) |
| FIN-12@PoC v2 | accounts | перший реліз функції: accounts |
| FIN-12@MVP | family | ролі, учасники, спільне — family |
| FIN-12@v1 | billing | додає ліміти плану — billing |
| FIN-13@v1 | family | найближчий за змістом реліз (рядок «family» releases.md) |
| FIN-14@v1 | accounts | найближчий за змістом реліз (рядок «accounts» releases.md) |
| FIN-16@v1 | capital-3 | найближчий за змістом реліз (рядок «capital-3» releases.md) |
| FIN-16@v2 | mobile-apps | після останнього рішеного зрізу вимоги далі лише mobile-apps (прецедент ACC-12@v2) |
| FIN-18@MVP | aggregators | провайдери для всіх користувачів — aggregators |
| FIN-18@v1-mobile | mobile-apps | № 24: застосунок; v1 того ж вимоги злито в цей зріз (рішення 2а) |
| IMP-01@MVP | import | імпорт — картка import |
| IMP-02@PoC v2 | import | імпорт — картка import |
| IMP-02@MVP | family | ролі, учасники, спільне — family |
| IMP-03@PoC v2 | import | імпорт — картка import |
| IMP-03@MVP | family | ролі, учасники, спільне — family |
| IMP-04@PoC v2 | import | імпорт — картка import |
| IMP-04@MVP | family | ролі, учасники, спільне — family |
| IMP-05@MVP | import | імпорт — картка import |
| IMP-06@PoC v2 | import | імпорт — картка import |
| IMP-06@MVP | family | ролі, учасники, спільне — family |
| IMP-07@MVP | import | імпорт — картка import |
| IMP-08@PoC v2 | import | імпорт — картка import |
| IMP-08@MVP | family | ролі, учасники, спільне — family |
| IMP-09@PoC v2 | import | імпорт — картка import |
| IMP-09@MVP | family | ролі, учасники, спільне — family |
| IMP-10@PoC v2 | import | імпорт — картка import |
| IMP-10@MVP | beta | Q-023: шаблони банків перевіряють до закриття beta |
| IMP-11@MVP | import | імпорт — картка import |
| IMP-12@MVP | import | імпорт — картка import |
| IMP-13@MVP | import | імпорт — картка import |
| IMP-14@PoC v2 | import | імпорт — картка import |
| IMP-14@MVP | family | ролі, учасники, спільне — family |
| IMP-15@MVP | import | імпорт — картка import |
| IMP-16@MVP | import | імпорт — картка import |
| IMP-17@MVP | import | імпорт — картка import |
| IMP-18@MVP | import | імпорт — картка import |
| IMP-19@PoC v2 | import | імпорт — картка import |
| IMP-19@MVP | family | ролі, учасники, спільне — family |
| INV-01@v1 | capital-3 | найближчий за змістом реліз (рядок «capital-3» releases.md) |
| INV-02@MVP | accounts | курси — accounts |
| INV-02@v1 | capital-3 | найближчий за змістом реліз (рядок «capital-3» releases.md) |
| INV-03@v1 | capital-3 | найближчий за змістом реліз (рядок «capital-3» releases.md) |
| VAL-01@MVP | capital-1 | найближчий за змістом реліз (рядок «capital-1» releases.md) |
| VAL-02@MVP | capital-1 | найближчий за змістом реліз (рядок «capital-1» releases.md) |
| VAL-03@MVP | capital-1 | найближчий за змістом реліз (рядок «capital-1» releases.md) |
| VAL-03@v1 | billing | додає ліміти плану — billing |
| VAL-04@MVP | capital-1 | найближчий за змістом реліз (рядок «capital-1» releases.md) |
| VAL-05@PoC v2 | accounts | перший реліз функції: accounts |
| VAL-05@MVP | capital-1 | найближчий за змістом реліз (рядок «capital-1» releases.md) |
| VAL-05@v1 | billing | додає ліміти плану — billing |
| VAL-06@v1 | capital-2 | найближчий за змістом реліз (рядок «capital-2» releases.md) |
| VAL-06@v2 | mobile-apps | після останнього рішеного зрізу вимоги далі лише mobile-apps (прецедент ACC-12@v2) |
| VAL-07@MVP | family | ролі, учасники, спільне — family |
| VAL-08@v1 | capital-1 | найближчий за змістом реліз (рядок «capital-1» releases.md) |
| VAL-09@MVP | capital-1 | найближчий за змістом реліз (рядок «capital-1» releases.md) |
| VAL-09@v1 | billing | додає ліміти плану — billing |
| VAL-10@v1 | capital-1 | найближчий за змістом реліз (рядок «capital-1» releases.md) |
| VAL-11@MVP | capital-2 | найближчий за змістом реліз (рядок «capital-2» releases.md) |
| VAL-11@v1-mobile | mobile-apps | № 24: мобільний застосунок |
