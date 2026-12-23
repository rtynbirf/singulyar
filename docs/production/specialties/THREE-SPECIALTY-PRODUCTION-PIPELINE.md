# AAPS — интеграция трёх творческих производственных циклов v1.0

**Состав:** SCW-01 Screenwriter → DRAM-01 Dramaturgy → DIR-01 Directing.  
**Статус:** интеграционная спецификация; кодовая интеграция и CI ещё требуют реализации/проверки.  
**Эталон полноты:** «ПРОИЗВОДСТВО(4).txt» — полный производственный цикл от инициации до релиза, включая специализированные ветви, QC, архив, postmortem и улучшение. Этот документ переносит тот же принцип полноты на три специальности; не копирует буквально анимационные операции, неприменимые к ним.

## 1. Системная схема

`Project/Brief → SCW-01 → DRAM-01 → DIR-01 → downstream production`

Обратные связи не перепрыгивают владельцев:
- DRAM-01 → SCW-01: structural/story revision brief.
- DIR-01 → DRAM-01: вопрос о смысловой/причинной интерпретации.
- DIR-01 → SCW-01: изменение событий/реплик только через DRAM-01 и change control.
- Downstream → DIR-01: производственная обратная связь; далее по необходимости DRAM-01/SCW-01.

## 2. Общие правила взаимодействия

1. Каждый цикл имеет собственный ID, версию, владельца, входной/выходной контракт, состояние, QC и Definition of Done.
2. Артефакты immutable после approval; изменения создают новую версию.
3. Все артефакты имеют stable IDs, provenance, source refs и traceability.
4. Нельзя принять handoff по факту отправки: потребитель возвращает receipt.
5. Необязательные данные не превращаются в блокер; критические пробелы регистрируются явно.
6. Содержательный возврат запускает нужный upstream цикл, а не бесконечный повтор всего графа.
7. Независимая проверка отделена от производства результата.
8. Человеческое утверждение требуется на gates, обозначенных Human Approval; автоматическая оценка не подменяет художественное решение.
9. Никакая метрика не может автоматически отвергнуть оригинальное художественное решение без объяснимого дефекта.
10. Каждое решение сохраняет alternatives, rationale, reviewer и decision timestamp.

## 3. Межцикловые артефакты и интерфейсы

| Артефакт | Владелец | Потребитель | Назначение |
|---|---|---|---|
| Creative Brief | Project Intake | SCW-01 | Цель, аудитория, формат, ограничения |
| Research Dossier | Research | SCW-01 / DRAM-01 / DIR-01 | Источники и проверенные факты |
| Concept Package | SCW-01 | DRAM-01 | Замысел и авторское обещание |
| Approved Script | SCW-01 | DRAM-01 | Базовый текст |
| Story/Causal Map | SCW-01 | DRAM-01 | Событийная гипотеза |
| Dramaturgical Blueprint | DRAM-01 | DIR-01 | Смысл, конфликт, причинность, развитие |
| Director's Bible | DIR-01 | downstream | Режиссёрская интерпретация |
| Scene World Bible | DIR-01 | visual development / scene engine | Природа и правила сценического мира |
| Composition/Timing Score | DIR-01 | storyboard / animatic / runtime | Композиция и временное развитие |
| Production Handoff | DIR-01 | downstream production | Выполнимые постановочные задачи |
| QC & Approval Record | Каждый цикл | следующий цикл | Подтверждение gate |

## 4. Gate protocol

- SCW G0–G6: intake → concept → story architecture → draft → review → approved script → dramaturgy receipt.
- DRAM G0–G7: intake/version → analysis → maps → diagnostics → revision → approved blueprint → director receipt.
- DIR G0–G7: input lock → thesis → scene world → direction score → storyboard/animatic → production handoff → final direction approval.

Статусы handoff: ACCEPTED, ACCEPTED_WITH_NOTES, RETURNED, BLOCKED. Каждый RETURNED содержит defect IDs, доказательства, affected artifacts и владельца следующего действия.

## 5. Оркестрация и маршрутизация

- Новое задание → SCW-01.
- Новый сценарный baseline → DRAM-01.
- Утверждённый Dramaturgical Blueprint → DIR-01.
- Изменение текста → SCW-01, затем повторная DRAM-валидация затронутых узлов.
- Изменение смысла/конфликта → DRAM-01 и затем DIR-01.
- Изменение композиции без изменения смысла/событий → DIR-01.
- Ошибка факта/права → соответствующий профильный reviewer и владелец затронутого артефакта.
- Изменение формата/аудитории/длительности → impact analysis всех трёх циклов.

## 6. Сквозная машина состояний

PROJECT_INTAKE → SCRIPT_DEVELOPMENT → SCRIPT_APPROVAL → DRAMATURGY_REVIEW → DRAMATURGY_APPROVAL → DIRECTORIAL_DEVELOPMENT → DIRECTION_APPROVAL → DOWNSTREAM_HANDOFF → PRODUCTION → FINAL_QC → RELEASE → POSTMORTEM.

Ветки: RETURN_TO_SCRIPT, RETURN_TO_DRAMATURGY, RETURN_TO_DIRECTION, CHANGE_PENDING, BLOCKED, CANCELLED, SUPERSEDED.

## 7. Сквозные критерии готовности

Переход между циклами разрешён только при наличии:
- утверждённого входного baseline;
- обязательных артефактов;
- QC отчёта;
- закрытых блокеров или явно принятого риска;
- provenance и traceability;
- handoff receipt следующего владельца.

## 8. Интеграционные тесты

1. Новый brief создаёт ровно один SCW-01 job при повторной доставке события.
2. SCW approved script запускает DRAM-01 с правильной версией.
3. Изменение сценария инвалидирует только затронутые драматургические карты и downstream решения, но запускает обязательную revalidation.
4. DRAM-01 не может выдать approved blueprint без source evidence и version match.
5. DIR-01 не стартует на устаревшем blueprint.
6. Изменение режиссёрской композиции не переписывает сценарий.
7. Смысловой конфликт возвращается DRAM-01; текстовый — SCW-01.
8. Handoff не считается принятым без receipt.
9. Повторный запуск любого цикла идемпотентен.
10. Все decisions, approvals, overrides и версии отражаются в audit ledger.
11. Ошибка агента не теряет уже утверждённые артефакты.
12. End-to-end test проходит от brief до director handoff и postmortem.

## 9. План внедрения в существующую AAPS

1. Зарегистрировать SCW-01, DRAM-01, DIR-01 в master cycle registry без переопределения существующих C12/C14 и других циклов.
2. Сопоставить существующие C12 Composition Design Engine и C14 Storyboard/Animatic с DIR-01 как используемые специализированные циклы/подциклы, а не дублировать их.
3. Сопоставить существующие research, identity, continuity, QC и production management циклы как общие сервисы.
4. Добавить межцикловые contracts и artifact schemas.
5. Реализовать orchestration events и handoff receipts.
6. Добавить тесты контрактов, state transitions, idempotency и change impact.
7. Подключить UI статусов и ручного approval в существующий интерфейс AAPS.
8. Выполнить pilot на одном произведении, собрать postmortem и уточнить процессы.
9. Масштабировать после успешного end-to-end прохождения.

## 10. Definition of Done интеграции

Три спецификации зарегистрированы; нет конфликтующих ID; существующие циклы переиспользованы; контракты валидируются; события маршрутизируются; версии и receipts сохраняются; интеграционные тесты PASS; CI PASS; audit trail полон; пилот завершён. До этих доказательств нельзя называть систему реализованной.
