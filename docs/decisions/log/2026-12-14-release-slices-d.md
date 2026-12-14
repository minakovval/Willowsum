# 2026-12-14 · Зрізи WGT, VLT, SUB, INS, CRY, DOC, ADV, INT, PLN → ключі релізів (PRC-02, група D)

**Створено:** 2026-12-14 · **Оновлено:** 2026-12-14

- Рішення ведучого (2026-12-14; власник не схвалював; вага: обсяг; PRC-02, WGT, VLT, SUB, INS, CRY, DOC, ADV, INT, PLN): зрізи WGT, VLT, SUB, INS, CRY, DOC, ADV, INT, PLN → релізи за docs/plans/releases.md; власник править постфактум.

Підстава: делегування власника 2026-12-12 ([журнал](2026-12-12-release-slices-delegation.md)); лише записи карти `docs/requirements/release-map.json`, текст вимог не змінено; міграцію не застосовуємо помодульно (рішення ведучого 2026-12-13, [журнал](2026-12-13-release-slices-acc.md)).

| Старий зріз | Реліз | Чому (рядок плану) |
| --- | --- | --- |
| CRY-01@v1 | capital-5 | № 16: «Криптоактиви (FIN-07, CRY-*)» |
| CRY-02@v1 | capital-5 | № 16: «Криптоактиви (FIN-07, CRY-*)» |
| DOC-01@MVP | capital-4 | № 15: «документи (DOC-*)» |
| DOC-01@v1-mobile | mobile-apps | № 24: критерії з позначкою «(v1-mobile)» (сканування камерою, продовження завантаження) |
| DOC-02@MVP | capital-4 | № 15: «документи (DOC-*)» |
| DOC-03@v2 | capital-4 | № 15: «документи (DOC-*)»; міграція зі звичайних документів — документи |
| INS-01@MVP | capital-4 | № 15: «Страхування (INS-*)» |
| INS-02@MVP | capital-4 | № 15: «Страхування (INS-*)» |
| SUB-01@MVP | family | ACC-08@MVP (family) залежить від SUB-02@MVP (SUB-01, SUB-07 — його основа: права плану); не пізніше family |
| SUB-01@v1-mobile | mobile-apps | № 24: критерії з позначкою «(v1-mobile)» (App Store, Google Play) |
| SUB-02@MVP | family | ACC-08@MVP (family) залежить від SUB-02@MVP (SUB-01, SUB-07 — його основа: права плану); не пізніше family |
| SUB-02@v1-mobile | mobile-apps | № 24: критерії з позначкою «(v1-mobile)» (App Store, Google Play) |
| SUB-03@MVP | billing | № 22: «Плани, ліміти, оплата» — самообслуговування підписки |
| SUB-03@v1-mobile | mobile-apps | № 24: критерії з позначкою «(v1-mobile)» (App Store, Google Play) |
| SUB-05@MVP | beta | № 18: «підтримка» — доступ підтримки до даних простору |
| SUB-05@v1 | billing | № 22: «Плани, ліміти, оплата» — back office, ліміти і пропозиції апгрейду |
| SUB-06@v2 | billing | № 22: «Плани, ліміти, оплата» — промо-механіки, подарунки (за темою; після-mobile-apps релізу в плані немає) |
| SUB-07@MVP | family | ACC-08@MVP (family) залежить від SUB-02@MVP (SUB-01, SUB-07 — його основа: права плану); не пізніше family |
| SUB-07@v1 | billing | № 22: «Плани, ліміти, оплата» — back office, ліміти і пропозиції апгрейду |
| SUB-08@v2 | billing | № 22: «Плани, ліміти, оплата» — промо-механіки, подарунки (за темою; після-mobile-apps релізу в плані немає) |
| VLT-01@MVP | vault | № 23: «Сейф» |
| VLT-01@v1-mobile | mobile-apps | № 24: критерії з позначкою «(v1-mobile)» |
| VLT-02@MVP | vault | № 23: «Сейф» |
| VLT-02@v1 | mobile-apps | після vault у плані лише mobile-apps (№ 24); ліміти/функції плану Сейфу — як ACC-09@v1 |
| VLT-03@MVP | vault | № 23: «Сейф» |
| VLT-03@v1-mobile | mobile-apps | № 24: критерії з позначкою «(v1-mobile)» |
| VLT-04@MVP | vault | № 23: «Сейф» |
| VLT-04@v1-mobile | mobile-apps | № 24: критерії з позначкою «(v1-mobile)» |
| VLT-05@MVP | vault | № 23: «Сейф» |
| VLT-05@v1-mobile | mobile-apps | № 24: критерії з позначкою «(v1-mobile)» |
| VLT-06@MVP | vault | № 23: «Сейф» |
| VLT-06@v1-mobile | mobile-apps | № 24: критерії з позначкою «(v1-mobile)» |
| VLT-07@MVP | vault | № 23: «Сейф» |
| VLT-07@v1-mobile | mobile-apps | № 24: критерії з позначкою «(v1-mobile)» |
| VLT-08@MVP | vault | № 23: «Сейф» |
| VLT-08@v1-mobile | mobile-apps | № 24: критерії з позначкою «(v1-mobile)» |
| VLT-09@MVP | vault | № 23: «Сейф» |
| VLT-09@v1-mobile | mobile-apps | № 24: критерії з позначкою «(v1-mobile)» |
| VLT-10@MVP | vault | № 23: «Сейф» |
| VLT-11@MVP | vault | № 23: «Сейф» |
| VLT-11@v1-mobile | mobile-apps | № 24: критерії з позначкою «(v1-mobile)» |
| VLT-12@MVP | vault | № 23: «Сейф» |
| VLT-12@v1-mobile | mobile-apps | № 24: критерії з позначкою «(v1-mobile)» |
| VLT-13@MVP | vault | № 23: «Сейф» |
| VLT-13@v1-mobile | mobile-apps | № 24: критерії з позначкою «(v1-mobile)» |
| VLT-14@MVP | vault | № 23: «Сейф» |
| VLT-15@MVP | vault | № 23: «Сейф» |
| VLT-15@v1 | mobile-apps | після vault у плані лише mobile-apps (№ 24); ліміти/функції плану Сейфу — як ACC-09@v1 |
| VLT-16@MVP | vault | № 23: «Сейф» |
| VLT-17@MVP | vault | № 23: «Сейф» |
| VLT-17@v1-mobile | mobile-apps | № 24: критерії з позначкою «(v1-mobile)» |
| VLT-18@MVP | vault | № 23: «Сейф» |
| VLT-19@v2 | vault | № 23: «Сейф» (картка в гаманці, перевірка особи, автозаповнення — функції Сейфу; пізнішого релізу в плані немає) |
| VLT-20@v2 | vault | № 23: «Сейф» (картка в гаманці, перевірка особи, автозаповнення — функції Сейфу; пізнішого релізу в плані немає) |
| VLT-21@v2 | vault | № 23: «Сейф» (картка в гаманці, перевірка особи, автозаповнення — функції Сейфу; пізнішого релізу в плані немає) |
| WGT-00@MVP, WGT-01@MVP, WGT-02@MVP, WGT-10@MVP, WGT-11@MVP, WGT-12@MVP, WGT-13@MVP, WGT-14@MVP, WGT-15@MVP, WGT-16@MVP, WGT-17@MVP, WGT-18@MVP, WGT-19@MVP, WGT-20@MVP, WGT-21@MVP, WGT-22@MVP, WGT-24@MVP, WGT-26@MVP, WGT-27@MVP, WGT-29@MVP, WGT-30@MVP, WGT-31@MVP | capital-1 | за темою: каркас і базові віджети, net worth, рахунки, бюджет, транзакції → capital-1 «Основа» (базові віджети) |
| WGT-00@v1, WGT-01@v1, WGT-02@v1, WGT-10@v1, WGT-11@v1, WGT-12@v1, WGT-13@v1, WGT-14@v1, WGT-15@v1, WGT-16@v1, WGT-17@v1, WGT-18@v1, WGT-19@v1, WGT-20@v1, WGT-21@v1, WGT-22@v1, WGT-23@v1, WGT-24@v1, WGT-25@v1, WGT-26@v1, WGT-27@v1, WGT-28@v1, WGT-29@v1, WGT-30@v1, WGT-31@v1 | billing | стан «Вимкнено планом» (ліміти плану) — № 22 «Плани, ліміти, оплата» |
| WGT-23@MVP | capital-2 | за темою (releases.md: «віджети WGT-10–31 розподілено між capital-1…capital-5 за темою»): колекції, фізичні активи → capital-2 |
| WGT-25@MVP | capital-3 | за темою (releases.md: «віджети WGT-10–31 розподілено між capital-1…capital-5 за темою»): публічні інвестиції → capital-3 |
| WGT-28@MVP | capital-2 | за темою (releases.md: «віджети WGT-10–31 розподілено між capital-1…capital-5 за темою»): мапа активів (нерухомість, місця) → capital-2 |

Лишаються відкритими (22) — у карті, у розділі «open», з приміткою:

| Зріз | Чому |
| --- | --- |
| VLT-01, 03, 11, 12, 17 @v1; SUB-01, 02 @v1; DOC-01 @v1 | ключі зрізів однієї вимоги зростають, а v1-mobile → mobile-apps (№ 24, за планом), після якого релізу немає; потрібне злиття v1 у v1-mobile (рішення 2а) ручною правкою джерела, як ACC-08@v1; окремим PR |
| INS-02@v1 | MVP → capital-4, а v1 (аналіз покриття, PDF за планом) не має власного релізу; потрібне злиття в MVP (2а) або рішення власника |
| SUB-01@v2, SUB-04@v2 | після mobile-apps релізу в плані немає; SUB-04 (план радника) — разом з радниками |
| ADV-01…07@v2, INT-01@v2, PLN-01…03@v2 | plan не називає їх: радники — «серед кандидатів після релізу mobile-apps» (RPT-02, releases.md), відкритий API й планування (INT, PLN) у плані відсутні |
