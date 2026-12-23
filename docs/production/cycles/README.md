# СИНГУЛЯР-32 — профессиональные производственные циклы
Version: 1.0-draft | Branch: rumu

Эти документы детализируют три профессиональные функции внутри существующего производственного организма СИНГУЛЯР-32. Они не создают параллельный pipeline и не заменяют общий производственный каталог.

## Циклы
1. [Сценарное производство](SCENARIO-PRODUCTION-CYCLE.md) — содержание: что происходит.
2. [Драматургическое производство](DRAMATURGY-PRODUCTION-CYCLE.md) — внутреннее действие: почему и как развивается.
3. [Режиссёрское производство](DIRECTION-PRODUCTION-CYCLE.md) — художественное воплощение: как это показать и пережить.

## Единая рабочая схема
- Script и Dramaturgy включаются совместно с разработки концепции.
- Direction подключается на раннем этапе, не ожидая «идеально готового сценария».
- Script создаёт содержание и последовательность.
- Dramaturgy проверяет смысл, силы, причинность/ассоциативную структуру, изменение и эмоциональное действие.
- Direction проектирует художественную форму, композицию, сценографию, движение и временную партитуру.
- Все три функции обмениваются review и change requests; ни одна не подменяет остальные.
- После утверждения пакет передаётся в storyboard/animatic, asset production, layout, animation, sound и playback.

## Контракт взаимодействия
Каждый передаваемый артефакт содержит: ID, версию, владельца, исходные данные, основание решений, открытые вопросы, зависимости, статус проверки и историю изменений.

**Обязательные обратные петли**
- Dramaturgy → Script: если развитие, ставки, причинность или смысл не работают.
- Direction → Script: если содержание не воплощается выбранным медиумом или требует иной последовательности.
- Direction → Dramaturgy: если визуальная форма и смысл расходятся.
- Script → Dramaturgy/Direction: если постановочные предложения меняют содержание или авторский замысел.
- QC → минимальный затронутый этап; полный возврат только при изменении центрального замысла.

## Ворота согласования
- G0 Brief: единое понимание задачи, аудитории, формата и ограничений.
- G1 Concept: сценарная концепция, драматургическое основание и режиссёрская гипотеза согласованы.
- G2 Structure: содержание и принцип развития выдерживают взаимную проверку.
- G3 Direction: композиция, сценография и способ воплощения выражают смысл.
- G4 Production-ready: breakdown, cue sheet, зависимости и критерии QC готовы.
- G5 Runtime review: произведение проверено в фактическом воспроизведении; исправления зарегистрированы.

Ворота не означают однократное линейное прохождение: возврат разрешён через change request с impact analysis.

## Правило СИНГУЛЯР-32
Мировые практики — сравнительная планка и источник проверяемых закономерностей, но не шаблон и не ограничение. Система синтезирует собственные решения, сохраняет свою идентичность и модернизирует существующие механизмы без дублирования плееров, сцен или движков.

## Статус
Спецификации циклов созданы и сохранены в GitHub. Это производственные спецификации v1.0-draft, а не утверждение, что три программных движка уже интегрированы или исполнены в продукте. Следующий инженерный шаг — связать эти контракты с реестром существующих циклов/артефактов и реализовать маршрутизацию задач и review в текущем pipeline.


## First runtime integration — 2026-12-23
A first song-specific implementation is connected to the existing СИНГУЛЯР-32 stage (no replacement player or parallel scene):
- Runtime module: [`js/s32-production-engine.js`](../../../js/s32-production-engine.js)
- Existing stage integration: [`СИНГУЛЯР_32_СЦЕНА.html`](../../../СИНГУЛЯР_32_СЦЕНА.html)
- Initial authored production: RUVSON «А что если да» (`VfnGUIhaK2Y`).

The runtime stores three coordinated layers for this production:
1. Script beats: seven time-anchored changes in the musical meaning score.
2. Dramaturgy: thesis, progression and tension curve.
3. Direction: a distinct decorative interior skin with architecture, velvet drapery, stained glass, chandelier, carved consoles, bronze branch sculpture, patterned carpet and lanterns. No people or animals are auto-added; the listener remains the point of perception.

Measured live audio energy modulates intensity only; it is not misrepresented as semantic understanding. Timeline cues drive scene-state transitions. The existing karaoke player, lyrics and song selection remain the source of playback state.

**Verification boundary:** files and integration hook were fetched back from GitHub after commit. No browser E2E or GitHub Pages deployment run is claimed yet; this is the first integrated runtime slice, not proof of generalized automatic semantic interpretation for the full music catalogue.
