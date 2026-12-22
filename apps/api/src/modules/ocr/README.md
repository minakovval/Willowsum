# Модуль ocr

**Створено:** 2026-12-22 · **Оновлено:** 2026-12-22

Картка модуля (ARC-01). Робота з модулем починається з неї; оновлюйте її в тому ж PR, що й інтерфейс.

## Призначення

Власне розпізнавання сторінки-зображення: фото чи скан (JPG, PNG, TIFF, WebP; HEIC поки відхиляється) → підготовка →
визначення письма → рушій → слова з рамками на оригіналі й упевненістю. Без зовнішніх сервісів. Таблиць, колонок, сум і
станів рядків тут немає (наступні частини конвеєра); завантаження сканів у продукті закрите, модуль ще ніхто не викликає.

- Рушій: `tesseract.js-core` (WASM) напряму; мовні пакети `@tesseract.js-data/*` 1.0.0 (7 мов релізу), контрольні суми в
  `adapters/tesseract/models.ts`, під час роботи нічого не завантажується. Не більше 3 пакетів, англійський останній.
- Декодування (Leptonica всередині WASM) і рушій — лише в ізольованому потоці `platform/process/isolated.ts`; розмір
  сторінки перевіряє `domain/header.ts` із заголовка до розпакування. Підготовка — чисті функції над пікселями.
- Стелі `OCR_LIMITS`: 25 МіБ, 40 млн пікселів, сторона 10 000, 100 сторінок TIFF, 90 с, купа 512 МіБ, увесь процес 3 ГіБ;
  одна сторінка за раз.
- Коди відмов `OcrError`: `OCR_UNAVAILABLE`, `LANGUAGE_UNAVAILABLE`, `IMAGE_TOO_LARGE`, `FILE_TOO_LARGE`,
  `UNSUPPORTED_FORMAT`, `CORRUPTED`, `MEMORY`, `TIMEOUT`.
- Розпізнаний текст і зображення не журналюються.

## Вимоги

IMP-13@import (FR 1–3, FR 13, AC 2, AC 11, EC 1, EC 2 — у межах сторінки; FR 4–12 — ще ні).

## Публічний інтерфейс

`index.ts`: `ocrModule`; `isolatedOcrReader().recognize(source, { languages? })` → `OcrResult` (`OcrPage` і `pages`);
`OCR_LIMITS`, `OcrError`, `PACK_OF`, типи `OcrSource`, `OcrReader`, `OcrPage`, `OcrWord`, `GrayImage`.

## Залежності

Шар: subject. Модулі: — (`apps/api/module-rules.json`).

## Події

| Публікує | Версія | Коли |
| -------- | ------ | ---- |
| —        |        |      |

| Споживає | Версія | Навіщо |
| -------- | ------ | ------ |
| —        |        |        |

## Власні таблиці

Немає. Схема `ocr`; міграції — `adapters/db/migrations/NNNN_slug.sql`.

## Тести

`domain/imp13-header.test.ts`, `domain/imp13-prepare.test.ts`, `application/imp13-recognize.test.ts`,
`adapters/imp13-ocr.test.ts` (справжній рушій на сторінках, намальованих у коді: `test/fixtures/ocr/draw.ts`),
`imp13-ocr-worker-only.test.ts`.
