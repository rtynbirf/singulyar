# Приёмка, испытания и измерения

## Наборы
1. Unit: byte preservation, schema validation, deterministic comparison.
2. Challenge: negation flips, agent swaps, relation inversion, modality shifts, quantity/time changes, addition/omission.
3. Alignment: 1:1, 1:N, N:1, N:M, discontinuous spans, unmatched fragments.
4. Language: разные письменности, Unicode combining marks, emoji, RTL, mixed scripts.
5. Human adjudication: disagreement, alternative hypotheses, insufficient context.
6. End-to-end: real RUVSON source → real translation → annotation → alignment → evaluator → human decision → Nemoy.

## Метрики
- Span precision/recall/F1 на adjudicated reference.
- Proposition/participant/relation error rates.
- Addition/omission/inversion detection recall and false-positive rate.
- Alignment coverage and unmatched-span rate.
- UNKNOWN rate and calibration, separately by language/domain.
- COMET/MetricX correlations against human judgements, not replacement of them.
- Provenance completeness and replay success.
- Latency/cost measured by stage and language.

## Правила
- Не объединять разные измерения в один opaque score.
- Публиковать размер набора, sampling, language/domain coverage, confidence intervals.
- Разделять development и held-out challenge sets.
- Не подгонять пороги на финальном тестовом наборе.
- Ошибки и регрессии не удалять из истории; добавлять новые версии.
- Каждый production claim должен иметь воспроизводимый run artifact.
