# ADR-EHC-001 — канонические границы EHC

- **Статус:** ACCEPTED для проектирования; implementation validation pending.
- **Дата:** 2026-12-12.
- **Контекст:** EHC v3.2 должен объединить существующие модули СИНГУЛЯР без параллельного транспорта, реестра адаптеров, message format или identity stack.

## Решение

1. **Meaning:** единственный канонический смысловой конверт — SNG-MSG/1 из `БИБЛИОТЕКИ/ткань/сообщение.mjs`. EHC хранит ссылку/digest сообщения, не копирует его тело в transport/representation plan.
2. **Object transfer:** SNG-P2P/1 остаётся контрактом передачи объектных байтов, с манифестом и целостностью. Он не объявляется сетевым/криптографическим транспортом.
3. **Representation/capability:** Adapter OS `CapabilityModel`, `AdapterRegistry`, `MeaningRouter` из `БИБЛИОТЕКИ/adapter-os/src/core.mjs` — канонический реестр и маршрутизатор способностей. Адаптеры из `adapters/basic.mjs` и `adapters/contracts.mjs` объявляют конкретные возможности. EHC может собирать граф маршрутов поверх их snapshots, но не создавать второй registry.
4. **User-facing representation:** ·21 остаётся точкой выбора и отображения представления; доступность и явный выбор человека важнее автоматического score. PR #212 — кандидат на интеграцию SNG-MSG bridge, но не часть main.
5. **Network/session transport:** для межустройственной передачи EHC вызывает существующий LINK/SUCP boundary в ·22. Локальный `БИБЛИОТЕКИ/ткань/транспорт.mjs` (BroadcastChannel, `сеть:false`) не используется для межустройственной доставки.
6. **Orchestration:** EHC отвечает за plan → policy/consent checks → human confirmation → execute request → receipt verification. EHC не шифрует сам и не реализует свой mailbox.
7. **Identity:** EHC потребляет проверяемый identity/device trust result от канонического SUCP/Gate 2 provider. PR #174 — PR-only work; до его интеграции неизвестный identity = fail closed.
8. **Consent:** consent authority не назначается ·53 автоматически. ·53/PR #162 проверяет DataChannel recovery. Consent provider остаётся отдельной недостающей capability и должен иметь отдельный ADR/owner/API.
9. **Evidence:** receipt, fidelity and deletion layers сохраняют происхождение и проверяемые proof references. Не выводить delivered из local execution, perceived из delivery, understood из perceived, fidelity из отсутствия найденных ошибок.

## Последствия

- PR #221 route planner/receipt model можно интегрировать после review, но его local prototype executor не считается сетевым executor.
- Любой новый EHC код должен импортировать канонические модули; дублирующие registry/message/transport запрещены.
- Между EHC и LINK/SUCP нужен versioned adapter contract, а не прямое чтение внутреннего IndexedDB/Rust storage из planner.
- Пока consent provider, verified human-action proof и adapter publisher trust не подключены, cross-device EHC route execution остаётся заблокированным.

## Альтернативы, отклонённые

- Новый EHC message format — отклонён: дублирует SNG-MSG/1.
- Новый EHC network transport/mailbox — отклонён: дублирует LINK/SUCP.
- Использовать BroadcastChannel как delivery — отклонено: local-only.
- Считать AdapterRegistry membership доверенным — отклонено: registry описывает наличие, не подпись издателя/целостность.
- Использовать ·53 как consent store — отклонено: проверенный scope ·53 иной.
