# GENESIS — «А ПОЧЕМУ?»

GENESIS — дверь в живой мир познания: детские научные приключения, лаборатория открытий и сеть знаний.

## Рабочие документы

- [Проектный фундамент v1.0](01_BIBLE/PROJECT_FOUNDATION_V1.md)
- [Пилот AP-MATH-001: формула Эйлера на кубе](03_EPISODES/AP-MATH-001_EULER_CUBE_PILOT.md)
- [Визуальный стандарт и asset manifest](04_VISUALS/VISUAL_STANDARD_AND_ASSET_MANIFEST.md)
- [GENESIS Production Runtime — исполняемое ядро MVP](ENGINE/README.md)
- [Пример задания runtime](ENGINE/examples/minimal-job.json)

## Принцип производства

Не запускаем массовую генерацию до полного прохождения одного пилота. Сценарий, промпт, изображение, техническая проверка и утверждённый мастер — разные состояния. Научные утверждения требуют источника и редакторской приёмки.

## Исполняемый механизм

Production Runtime принимает manifest `genesis.job.v1`, строит DAG, запускает независимые задачи параллельно, проверяет выходные файлы, фиксирует SHA-256 и происхождение, блокирует зависимые задачи при сбоях и формирует delivery report. Внешние генераторы изображения, видео, речи и композитинга подключаются как зарегистрированные tool adapters.

Запуск:

```bash
python3 GENESIS/ENGINE/genesis_runtime.py GENESIS/ENGINE/examples/minimal-job.json
python3 -m unittest discover -s GENESIS/ENGINE/tests -v
```

MVP — исполняемый оркестратор, а не заявление о наличии генеративных моделей или готового мультфильма. Мастер считается выпущенным только при наличии всех объявленных deliverables и успешном завершении графа.

## Текущая приёмка

| Объект | Статус |
|---|---|
| Проектный фундамент | WRITTEN |
| Сценарий AP-MATH-001 | DRAFT |
| Концепт-арт куба | GENERATED IN CHAT; NOT APPROVED |
| Геометрическая проверка кадра | PENDING |
| Научная и педагогическая редактура | PENDING |
| Production Runtime MVP | IMPLEMENTED ON BRANCH; TEST EXECUTION PENDING |
| Animatic / master video | NOT CREATED |

Не считать этот документ подтверждением публикации или готовности выпуска.
