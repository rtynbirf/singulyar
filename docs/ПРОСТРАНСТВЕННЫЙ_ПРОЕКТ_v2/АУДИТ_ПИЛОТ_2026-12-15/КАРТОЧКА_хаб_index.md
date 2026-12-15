# Карточка аудита · index.html — ХАБ ·00

**Партия:** пилот ТЗ v2, 2026-12-15 · **Метод:** STATIC · **Статус аудита:** карточка заполнена статически; RUNTIME-приёмка UNKNOWN (за владельцем).

## Идентификация (OBSERVED)

| Поле | Значение |
|---|---|
| Точный путь | `index.html` |
| Blob-SHA на HEAD | `c9aa1133748c8a554dba90378a39ebd528b69765` |
| Статус в versions.json | `·00 ХАБ` (реестр, запись 1) |
| Публичный URL | `https://rtynbirf.github.io/singulyar/` (маршрут хаба) |
| Размер | 99 976 байт |
| `<title>` | «СИНГУЛЯР — пространство человеческих возможностей» |
| lang | `ru` (OBSERVED) |

## Входящие ссылки (STATIC, OBSERVED via git grep по дереву rumu)

`404.html`, `data/versions.json`, `harmonia-prototype.html`, `hir-prototype.html`, `lighthouserc.json`, `noo-manifest.json`, самофайл. Входящих ≥ 6 значимых — хаб узловой, тупиков нет.

## Функция и доказательство из кода (OBSERVED/INFERRED)

- Реестр дверей: тянет `data/versions.json` + `singulyar-modules.js` (versions_nav=True) — единая точка истины дома, закон №2 ТЗ соблюдён (OBSERVED).
- 70 внутренних навигационных ссылок на двери (`href` на `СИНГУЛЯР_*.html`/двери) — карта пространства (OBSERVED, счёт по регэкспу).
- 13 кнопок, 40 aria-атрибутов, `role=` присутствует — семантическая навигация (STATIC).
- Service worker регистрируется (`serviceWorker` присутствует) — офлайн-слои дома (STATIC; регистрация какая — sw15.js по versions.json дом.воркер — INFERRED).

## Входы/выходы/данные/consent/локальность (STATIC)

- localStorage используется (OBSERVED); indexedDB в хабе не найден.
- Внешние запросы: только собственный домен `https://rtynbirf.github.io` (OBSERVED, уникальные внешние домены = 1) — закон №5 (офлайн/приватность) статически не нарушен.
- CSP присутствует (OBSERVED: Content-Security-Policy в разметке).

## Модальности (STATIC)

Слово/навигация (70 ссылок); голос/звук не найдены в хабе (`speechSynthesis|AudioContext|getUserMedia` = 0) — хаб вербально-тихий, модальности живут в дверях (INFERRED).

## Доступность (STATIC)

- `<meta viewport width=device-width,initial-scale=1,viewport-fit=cover>` (OBSERVED).
- `prefers-reduced-motion` есть; `prefers-contrast|forced-colors` есть (OBSERVED).
- `img` без `alt`: 0 (OBSERVED).

## Дефекты/риски (OBSERVED/INFERRED)

- Дефектов в статике не найдено. Риск уровня дома: hub_links-счёт (70) — периодическая сверка «ссылка существует» уже покрыта палатой/регрессией дома (INFERRED, UNKNOWN детально).

## Решение

**KEEP** (PROPOSED, потребитель проверен: узловая функция подтверждена входящими ≥6 и живой загрузкой реестра). Роль в пространстве: «хаб/карта». RUNTIME-приёмка Chromium/SR/физическое устройство — за владельцем (UNKNOWN).
