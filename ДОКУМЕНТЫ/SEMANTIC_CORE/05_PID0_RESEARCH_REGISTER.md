# PID0 Research Register

Реестр — живой: каждая запись должна иметь первоисточник, версию/дату, область применимости, ограничения и статус проверки. Наличие названия стандарта не означает соответствия реализации.

| Область | Базовый источник/практика | Что использовать | Ограничение / проверка |
|---|---|---|---|
| Provenance | W3C PROV-DM / PROV-O | Entity, Activity, Agent, derivation, attribution | локальная схема не называется PROV-conformant без проверки |
| Observability | OpenTelemetry | trace/span context, correlation IDs | telemetry не заменяет доказательство корректности |
| Text encoding | Unicode Standard, UAX #29 | grapheme/word segmentation, normalization policy | byte offsets ≠ code points ≠ grapheme offsets |
| Interchange | XLIFF 2.1, TMX 1.4b, TBX | translation units, segments, terminology | формат не гарантирует semantic alignment |
| Content identity | SHA-256 / content-addressed artifacts | immutable source and output identity | hash доказывает идентичность байтов, не авторство/истину |
| Translation evaluation | COMET, MetricX | complementary quality measurements | model/domain/language dependent; not semantic proof |
| Retrieval | BEIR, MTEB; BM25 + dense + RRF | retrieval evaluation and fusion | benchmark gains do not guarantee domain gains |
| API contracts | JSON Schema / OpenAPI | versioned payload validation | schema validity ≠ semantic correctness |
| Reliability | idempotency, transactional outbox/inbox | retries, dedupe, recovery | distributed exactly-once generally not assumed |
| Security | OWASP LLM Top 10 | untrusted corpus isolation, prompt injection controls | retrieved content is data, never trusted instructions |

## Проверка PID0 перед принятием
Для каждой технологии агент записывает: первичный URL, точную версию, дату обращения, лицензию, тестовую среду, применимость к нашему корпусу, известные failure modes и решение adopt/adapt/reject. Если источник или применимость не подтверждены — статус UNVERIFIED.
