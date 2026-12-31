# Перелік сторонніх ліцензій: шрифти, іконки й дані

**Створено:** 2026-12-20 · **Оновлено:** 2026-12-31

Що інтерфейс Willowsum роздає користувачам разом зі своїм кодом: шрифти (з власного домену, CSP `font-src 'self'`) та
іконки. Ліцензії перевірено за файлами ліцензій самих встановлених пакетів (`node_modules/<пакет>/LICENSE`), не з
пам'яті (реліз ds, рядок C1). Ліцензії JS-залежностей перевіряє CICD-02@cloud за списком дозволених.

| Пакет | Версія | Що роздаємо | Ліцензія | Правовласник (з файлу ліцензії) |
| --- | --- | --- | --- | --- |
| `@fontsource/inter` | 5.3.0 | шрифт Inter 400, 500, 600 (дизайн v1) | SIL OFL 1.1 | Copyright 2016 The Inter Project Authors (https://github.com/rsms/inter) |
| `@fontsource/inter-tight` | 5.3.0 | шрифт Inter Tight 600 (дизайн v1; словесний знак логотипа в обох версіях) | SIL OFL 1.1 | Copyright 2022 The Inter Project Authors (https://github.com/rsms/inter-tight) |
| `@fontsource/onest` | 5.3.2 | шрифт Onest 400, 500, 600 (дизайн v2, DS-08@ds) | SIL OFL 1.1 | Copyright 2021 The Onest Project Authors (https://github.com/simpals/onest) |
| `lucide` (пакет прибрано, рядок C2b) | 1.59.0 | геометрія гліфів дизайну v1, скопійована в репозиторій: `packages/ui/src/icons/svg-v1/` і категорії `svg-category-v1/` | ISC; іконки, похідні від Feather, — MIT | Copyright (c) 2026 Lucide Icons and Contributors; Feather: Copyright (c) 2013-present Cole Bemis |
| name-suggestion-index (не npm-залежність) | 9.0.20261121 | назви відомих брендів, перетворені на `known-shops.json` на сервері (BUD-14) | BSD-3-Clause | Copyright 2026 name-suggestion-index contributors |

Умови, що стосуються продукту:

- **OFL 1.1.** Шрифт можна вільно використовувати й роздавати разом із продуктом, але не продавати окремо; кожна копія
  шрифту — з повідомленням про авторські права і текстом ліцензії (нижче). Файли Onest, які роздає сервер, несуть
  повідомлення про авторські права і посилання на ліцензію у своїх метаданих (таблиця `name`, записи 0 і 14,
  перевірено в `onest-latin-400-normal.woff`), як OFL дозволяє. Зарезервованих назв шрифтів (Reserved Font
  Name) ці три файли ліцензій не мають. Змінений шрифт (зокрема власні підмножини гліфів) — лише під OFL 1.1.
- **ISC і MIT.** Повідомлення про авторські права і дозвіл зберігаються в усіх копіях.
- Пакет `lucide` прибрано із залежностей (рядок C2b картки ds, частина 1); набір із 96 гліфів дошки — власна робота.
  Але гліфи дизайну v1 (`svg-v1/`) і гліфи категорій (`svg-category-v1/`) — це скопійована геометрія Lucide, тож
  повідомлення ISC і MIT нижче лишається, доки ці файли роздаються: до власних гліфів категорій (C2b, частина 2) і
  вилучення дизайну v1 (Q-096).

## База місць (`tools/places`, BUD-14)

По файлу на країну. У базі лише хеші згорнутих назв, клітинки 0,1° і коди категорій —
ні назв, ні адрес, ні точних координат.

| Джерело | Випуск | Ліцензія | Атрибуція |
| --- | --- | --- | --- |
| Overture Maps Places (публічний S3) | 2026-12-16.0 | CDLA-Permissive-2.0; усередині теми є записи Foursquare (Apache-2.0) і AllThePlaces (CC0-1.0) | Overture Maps Foundation, overturemaps.org |
| Foursquare OS Places (відкрита копія source.coop/fused) | 2025-02-06 | Apache-2.0 | © Foursquare Labs, Inc.; повний NOTICE іде з базою |

Разом із файлами бази поширюються [`places-base-NOTICE.txt`](places-base-NOTICE.txt) (NOTICE Foursquare, повідомлення про
зміни, текст CDLA-Permissive-2.0) і повний текст [`Apache-2.0.txt`](Apache-2.0.txt): `tools/places publish` додає обидва
в кожен реліз. Застосунок читає базу лише з диска; атрибуцію показує «Про застосунок».

Міста (`categorization/adapters/cities.json`, у репозиторії й образі API): GeoNames `cities15000`, дамп 2026-12-31,
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), атрибуція «GeoNames», geonames.org; дані змінені (див.
[`tools/places/README.md`](../../tools/places/README.md)).

Міста (`categorization/adapters/cities.json`, у репозиторії й образі API): GeoNames `cities15000`, дамп 2026-12-31,
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), атрибуція «GeoNames», geonames.org; дані змінені (див.
[`tools/places/README.md`](../../tools/places/README.md)).

## SIL Open Font License 1.1 (Inter, Inter Tight, Onest)

Текст однаковий у трьох пакетах шрифтів (перевірено порівнянням файлів).

```text
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, embed, modify,
redistribute, and sell modified and unmodified copies of the Font
Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT
OF COPYRIGHT, PATENT, TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL THE
COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY,
INCLUDING ANY GENERAL, SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL
DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR FROM
OTHER DEALINGS IN THE FONT SOFTWARE.
```

## ISC License і MIT License (lucide)

```text
ISC License

Copyright (c) 2026 Lucide Icons and Contributors

Permission to use, copy, modify, and/or distribute this software for any
purpose with or without fee is hereby granted, provided that the above
copyright notice and this permission notice appear in all copies.

THE SOFTWARE IS PROVIDED "AS IS" AND THE AUTHOR DISCLAIMS ALL WARRANTIES
WITH REGARD TO THIS SOFTWARE INCLUDING ALL IMPLIED WARRANTIES OF
MERCHANTABILITY AND FITNESS. IN NO EVENT SHALL THE AUTHOR BE LIABLE FOR
ANY SPECIAL, DIRECT, INDIRECT, OR CONSEQUENTIAL DAMAGES OR ANY DAMAGES
WHATSOEVER RESULTING FROM LOSS OF USE, DATA OR PROFITS, WHETHER IN AN
ACTION OF CONTRACT, NEGLIGENCE OR OTHER TORTIOUS ACTION, ARISING OUT OF
OR IN CONNECTION WITH THE USE OR PERFORMANCE OF THIS SOFTWARE.

---

The following Lucide icons are derived from the Feather project:

airplay, alert-circle, alert-octagon, alert-triangle, aperture, arrow-down-circle, arrow-down-left, arrow-down-right, arrow-down, arrow-left-circle, arrow-left, arrow-right-circle, arrow-right, arrow-up-circle, arrow-up-left, arrow-up-right, arrow-up, at-sign, calendar, cast, check, chevron-down, chevron-left, chevron-right, chevron-up, chevrons-down, chevrons-left, chevrons-right, chevrons-up, circle, clipboard, clock, code, columns, command, compass, corner-down-left, corner-down-right, corner-left-down, corner-left-up, corner-right-down, corner-right-up, corner-up-left, corner-up-right, crosshair, database, divide-circle, divide-square, dollar-sign, download, external-link, feather, frown, hash, headphones, help-circle, info, italic, key, layout, life-buoy, link-2, link, loader, lock, log-in, log-out, maximize, meh, minimize, minimize-2, minus-circle, minus-square, minus, monitor, moon, more-horizontal, more-vertical, move, music, navigation-2, navigation, octagon, pause-circle, percent, plus-circle, plus-square, plus, power, radio, rss, search, server, share, shopping-bag, sidebar, smartphone, smile, square, table-2, tablet, target, terminal, trash-2, trash, triangle, tv, type, upload, x-circle, x-octagon, x-square, x, zoom-in, zoom-out

The MIT License (MIT) (for the icons listed above)

Copyright (c) 2013-present Cole Bemis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## BSD 3-Clause License (name-suggestion-index)

З `LICENSE.md` пакета `name-suggestion-index@9.0.20261121`.

```text
Copyright 2026, name-suggestion-index contributors

Redistribution and use in source and binary forms, with or without modification, are permitted
provided that the following conditions are met:

1. Redistributions of source code must retain the above copyright notice, this list of conditions
and the following disclaimer.

2. Redistributions in binary form must reproduce the above copyright notice, this list of conditions
and the following disclaimer in the documentation and/or other materials provided with the
distribution.

3. Neither the name of the copyright holder nor the names of its contributors may be used to endorse
or promote products derived from this software without specific prior written permission.

THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS" AND ANY EXPRESS OR
IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND
FITNESS FOR A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR
CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER
IN CONTRACT, STRICT LIABILITY, OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF
THE USE OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
```
