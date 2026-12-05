# Архитектура Semantic Core

## 1. Принцип
Одно логическое устройство, несколько автономных органов. Не объединять репозитории и базы данных ради видимости единства. Единство обеспечивается общим run lifecycle, версионируемыми контрактами, ArtifactRef, TransformationReceipt, EvaluationRecord и append-only genealogy.

## 2. Слои
1. Human & Discipline: цель, контекст, правила мышления, интерпретация, выбор.
2. Corpus & Ingestion: RUVSON, текстовые источники, точные байты, сегменты.
3. Semantic Representation: claims/propositions, entities, relations, modality, polarity, quantity, time, competing hypotheses.
4. Transformation: translation, transliteration, normalization, segmentation, alignment.
5. Verification: structural checks, contradiction discovery, coverage, UNKNOWN.
6. Evaluation: COMET, MetricX и независимые измерения.
7. Coordination: USE Coordinator, run state, retries, idempotency, outbox/inbox.
8. Genealogy: Nemoy, receipts, provenance, decisions and revisions.
9. Experience: Singulyar PWA, search, karaoke, timed alignment and human review.

## 3. Контракты
- ArtifactRef: artifact_id, sha256, byte_length, media_type, encoding, immutable_locator.
- RunContext: run_id, goal_ref, actor_ref, created_at, schema_version, policy_ref.
- TransformationReceipt: receipt_id, run_id, processor_id, processor_version, config_digest, input_refs[], output_refs[], started_at, completed_at, status, limitations[].
- SegmentRef: artifact_ref, segment_id, coordinate_system, start, end, quote_digest, optional time_start/time_end.
- MeaningPositionLink: source_segment_ref, target_segment_ref, relation_type, evidence_refs[], status, alternatives[].
- Claim: claim_id, predicate, participants[], relations[], polarity, modality, quantity, time, spans[], annotation_agent, annotation_version, status.
- EvaluationRecord: evaluator_id, evaluator_version, model_revision, input_refs[], score, scale, raw_output_ref, limitations[], license_ref.
- HumanDecision: decision_id, reviewer_ref, alternatives_considered[], selected_option, rationale, timestamp; cannot erase prior evidence.
- GenealogyEvent: event_id, run_id, sequence, event_type, entity_refs[], activity_ref, agent_ref, previous_event_digest, event_digest.

## 4. Связи органов
- Discipline of Thinking ↔ USE: human-goal/context/decision gateway; no silent authority escalation.
- RUVSON ↔ USE: corpus adapter; source texts and corpus identity remain owned by RUVSON.
- Translation engines ↔ USE: processor adapters; engines remain independently versioned/licensed.
- Semantic Core ↔ Singulyar Search: retrieval of candidate claims/evidence, not automatic truth.
- Singulyar timed sync ↔ Semantic Core: timed SegmentRef, many-to-many alignment.
- COMET/MetricX ↔ Evaluation: measurements only.
- Nemoy ↔ all nodes: genealogy and integrity audit.
- Singulyar PWA ↔ Human: evidence presentation and explicit decision capture.

## 5. Failure and uncertainty
Partial failure is a first-class state. Missing adapter, unsupported language, absent model, unavailable corpus, ambiguous alignment or conflicting annotations must be explicit. No synthetic fallback may masquerade as real inference. Unknown relation stays unknown.
