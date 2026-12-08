# СИНГУЛЯР ·22 СВЯЗЬ & GENESIS LFS — v0.2, интеграция с OHCA

Доработка пачки `singulyar_genesis_lfs_full_pack` (скелет v0.1, 6 файлов / 9977 б) до v0.2
и интеграция с исполнительным харнессом честности `OHCA_HARNESS_v0.1` (E0–E18+N1/N2).

## Что доработано (v0.1 → v0.2)
| Слой | v0.1 | v0.2 |
|---|---|---|
| `src/singulyar_p2p_engine.py` | 1290 б: intent+receipt, леджер без цепочки | inv-automat (IDLE→BOOT→VERIFY→LEDGER→PUBLISH→DONE, запрещённые переходы отклоняются), каскад 9 каналов с честными пробами, леджер prev-hash, PBKDF2-SHA-256 600 000 итераций, подпись чека ECDSA P-256, журнал в формате OHCA |
| `src/singulyar_22_p2p.js` | 1972 б: один «активный канал», леджер-массив без цепочки | каскад CH_1→CH_9 с реальными транспортами CH_4/CH_7/CH_9 и честными UNAVAILABLE у остальных, леджер prev-hash через crypto.subtle, персистентность localStorage |
| `src/singulyar_22_embed.html` | 1437 б: хеш + канал | панель каскада (таблица попыток CH_1..CH_9), хвост леджера с цепочкой |
| `src/invariants.lean` | 370 б, 1 теорема | 4 инварианта ТЗ §2 + контракт автомата (спека-уровень; **НЕ СКОМПИЛИРОВАНО** — тулчейна Lean 4 в среде нет) |
| `ohca/` | — | харнесс OHCA v0.1 БЕЗ ИЗМЕНЕНИЙ + `bridge/` (сценарии S1–S5 + интегратор) |

## Запуск
```bash
# базовая линия OHCA (нетронутый харнесс): 22/22 PASS, 27/27 мутантов убито
cd ohca && python3 run_tests.py

# интеграция СИНГУЛЯР ↔ OHCA: 6/6 PASS
cd ohca && python3 bridge/integrate.py

# самопроверка движка (PBKDF2, ECDSA, MEANING≠TRANSPORT)
python3 src/singulyar_p2p_engine.py --self-test
```

## Факты последнего прогона (не декларация)
- Базовая линия OHCA: **22/22** испытаний PASS, **27/27** мутантов верификатора убито
  (`ohca/out/RESULTS.md`, `ohca/out/results.json`).
- Интеграция: **6/6** PASS — честный цикл 0 ложных тревог; S1→R_E0, S2→R_E4, S3→R_E3,
  S4→R_E12, S5→R_E18 — каждый дефект пойман ИМЕННО своим правилом
  (`ohca/out/integration/RESULTS_INTEGRATION.md`).
- Движок: PBKDF2 **600000** итераций, бэкенд подписи **ECDSA_P256_cryptography**,
  подпись чека верифицирована; MEANING ≠ TRANSPORT positive: один payload через
  CH_7 и CH_9 → одинаковый хеш приёмника.

## Границы (NOT_RUN — не декларация)
- `invariants.lean` не компилировался: Lean 4 в среде сборки нет.
- Каналы CH_1..CH_6 и CH_8 в headless-среде недоступны (пробы вернули UNAVAILABLE
  с причиной); реальная доставка — CH_7/CH_9 (файловые бэкенды) и в браузере CH_4/CH_7/CH_9.
- AES-GCM-256 не реализован (в stdlib Python отсутствует); целостность чека — SHA-256 + ECDSA.
- Пять BLOCKING пунктов OHCA v0.1 (авторство верификатора, композиция параллельности,
  полнота мутаций, провенанс inputs, параллельные отзывы) остаются NOT_RUN.

## Связь с SINGULYAR-LINK-0.7.0
0.7.0 — link-сервер (Node.js relay). 0.7.1 — слой genesis (движок + каскад + OHCA):
журнал движка совместим с OHCA-верификатором, леджер чеков — с `INV_LEDGER.jsonl` дома.
