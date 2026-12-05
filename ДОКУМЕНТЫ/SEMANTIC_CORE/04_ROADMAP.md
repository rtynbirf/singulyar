# Дорожная карта и критерии выхода

Приоритет задаётся блокером полного устройства, а не номером задачи. Потоки могут идти параллельно при стабильных контрактах.

| Этап | Результат | Выходной критерий |
|---|---|---|
| 0. Baseline | инвентаризация реального кода, зрелости, лицензий и gaps | код/тест/CI/данные подтверждают каждый статус |
| 1. Evidence kernel | byte-preserving artifacts, claims, spans, additions/omissions/mismatches, UNKNOWN | детерминированные тесты и контрпримеры |
| 2. Corpus | RUVSON adapter и coverage manifest | реальные произведения, hashes, точные источники |
| 3. Translation | production translation adapter | фактический inference на реальном корпусе, pinned revision |
| 4. Alignment & extraction | many-to-many spans, proposition annotations | golden set + adjudicated human references |
| 5. Evaluation | COMET/MetricX inference | воспроизводимые scores, scale/model/limits recorded |
| 6. Human & Discipline | D↔USE gateway, review UI, decisions | человек выбирает из evidence-backed alternatives |
| 7. Genealogy | Nemoy integration | end-to-end integrity and replayable lineage |
| 8. Experience | Singulyar PWA integration | интерактивный evidence view на реальном run |
| 9. Validation | cross-language end-to-end evaluation | preregistered dataset, challenge set, error analysis, release gate |

## Первые рабочие срезы
- Slice A: один оригинал, один перевод, байтовая генеалогия, ручные проверенные пропозиции, structural audit.
- Slice B: тот же оригинал, production translator, автоматическое предложение аннотаций, human adjudication.
- Slice C: независимые оценщики и сравнение с human judgements.
- Slice D: несколько языков и многие-ко-многим выравнивание.
- Slice E: timed lyrics/audio synchronization and user-facing evidence experience.

## Release gates
- G0 Evidence: исходные байты и provenance не теряются.
- G1 Structural: challenge suite ловит заранее определённые смысловые инверсии.
- G2 Real inference: переводчик и оценщики реально исполняются, версии закреплены.
- G3 Human: конфликтные случаи требуют решения человека.
- G4 Genealogy: все этапы связаны и воспроизводимы.
- G5 Product: реальный пользовательский поток доступен в Singulyar.

Нельзя объявлять более высокий gate пройденным на основании более низкого.
