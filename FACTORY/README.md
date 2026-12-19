# FACTORY — производственный слой GENESIS (проект «А ПОЧЕМУ?», AP-S1)

Слой FACTORY превращает знание ATLAS в серийные продукты. Он не дублирует науку — он потребляет её из `GENESIS/atlas.json`, foundation-документов и FACTS.

Версия пакета: 1.0.0 · Дата подключения к контуру: 2026-12-20
Интеграционный контракт: [`integration/INTEGRATION_CONTRACT.md`](integration/INTEGRATION_CONTRACT.md)
Машинный маппинг сезона: [`integration/mapping_atlas_season1.json`](integration/mapping_atlas_season1.json)

## Структура

| Каталог | Содержимое | Статус |
|---|---|---|
| `db/` | GENESIS_ALGORITHMS_1585.json — 1585 операций, 71 этап, 16 ворот, 8 правил цикла | канон |
| `engine/` | genesis_engine.py — движок: --plan / --brief / --gates / --stats | рабочий |
| `catalog/` | ПРОИЗВОДСТВО.txt — исходный эталонный каталог (источник истины операций) | канон |
| `registry/` | registry.json (роли, ворота, темы, FACTS, артефакты) + QC-STD чек-листы 1585 операций (14 102 проверки) | APPROVED |
| `gates/` | протоколы ворот G01 (Project Approval, 2026-12-19) и G02 (Series Bible, 2026-12-20) | APPROVED |
| `charter/` | G01_Project_Charter (концепция, смета ~360 агенто-часов, риски) | LOCKED-параметры |
| `plan/` | план сезона AP-S1: 8 тем, 93 экземпляра ворот, календарь пилота Н1–Н6 | REVIEW → G03 |
| `bible/` | сериальная библия BIB-SER V1.0.0 (мир, герои, формула 6 блоков, гэги, QC-STD-BIB) | LOCKED |
| `algorithms/` | человекочитаемый экспорт DEV-фазы: 290 операций | APPROVED |
| `ups/` | UNIVERSAL_PRODUCTION_SYSTEM v0.1 (архитектура контрольной плоскости) | проектный стандарт |
| `integration/` | контракт ATLAS ↔ FACTORY + маппинг 24 узлов ↔ 8 тем сезона | ACTIVE |
| `pilot/` | Э01 «Почему небо голубое?»: аутлайн G05 (15 планов, 5:30), сценарий G06 (751 слово), независимый чекер e01_qa_check.py | 13/13 PASS |

## Как запускать движок

```bash
python3 FACTORY/engine/genesis_engine.py --stats                       # статистика базы
python3 FACTORY/engine/genesis_engine.py --profile AI-2D-SERIES --plan # план серийной линии (65 этапов, 1418 операций)
python3 FACTORY/engine/genesis_engine.py --brief 13                    # исполнительный бриф этапа 13
python3 FACTORY/engine/genesis_engine.py --gates                       # все ворота G01–G16
```

Движок ищет базу по пути `/home/z/my-project/download/GENESIS_ALGORITHMS_1585.json` (рабочее размещение вне репозитория); в репозитории канон — `FACTORY/db/`.

## Где мы на конвейере

- Закрыты: G01 (2026-12-19), G02 (2026-12-20).
- Открыты: G03 Season Plan, G04 Design Bible, Н1 пилота — аутлайн Э01 (G05) и сценарий Э01 (G06) уже выпущены в `pilot/` и прошли машинную приёмку 13/13.
- Мосты: E01 ↔ приключение 003-blue-sky (узел light); №001 «Куда спряталась радуга?» — первый медиа-продукт контура (197.559 с, приёмка 26/26).

## Правило интеграции

Одна наука — два формата: длинные приключения из данных (медиа-линия, `GENESIS/adventures/`) и серийные эпизоды 5:30 (FACTORY). Содержание не переписывается вручную: атлас — наука, библия — форма, движок — процесс.
