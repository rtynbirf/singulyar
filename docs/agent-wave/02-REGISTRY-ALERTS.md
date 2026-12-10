# РЕЕСТР АЛЕРТОВ singulyar — SSOT для волн W2/W3

> Источник: GitHub code-scanning API, снято 2026-12-11. Всего открыто: **120**, все на ветке `main`.
> Правило: **каждый алерт = 2 единицы работы** (1. СЛОВО — вердикт dismiss/рефактор; 2. ИСПОЛНЕНИЕ — закрытие).
> Статус ведётся в этом файле (колонки «СЛОВО»/«ИСПОЛНЕНО») и в [LEDGER.md](LEDGER.md).
> Предварительный класс — это подсказка размера работы, НЕ вердикт. Финальное слово — по [протоколу](03-PROTOCOL-VERDICTS.md).

Классы: **A** = конфиг/сертификационный, быстрый фикс или явный dismiss · **B** = вероятный dismiss-кандидат, требует проверки по байтам · **C** = реальный рефактор.

## Сводка

| Класс | Алертов | Правил |
|---|---|---|
| A | 52 | см. таблицы |
| B | 45 | см. таблицы |
| C | 23 | см. таблицы |

## Класс A

### `BinaryArtifactsID` — 1 шт. — severity: high
Подсказка: найти и убрать бинарные артефакты из репо или dismiss с обоснованием

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#4](https://github.com/rtynbirf/singulyar/security/code-scanning/4) | `БИБЛИОТЕКИ/wllama/wasm/wllama.wasm:1` | — | — | — |

### `BranchProtectionID` — 1 шт. — severity: high
Подсказка: включить защиту main или задокументировать сознательный отказ

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#1](https://github.com/rtynbirf/singulyar/security/code-scanning/1) | `no file associated with this alert:1` | — | — | — |

### `CIIBestPracticesID` — 1 шт. — severity: low
Подсказка: заполнить бейдж/политики или dismiss won't fix с обоснованием

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#13](https://github.com/rtynbirf/singulyar/security/code-scanning/13) | `no file associated with this alert:1` | — | — | — |

### `CodeReviewID` — 1 шт. — severity: high
Подсказка: включить требование ревью в защите ветки или dismiss с обоснованием

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#11](https://github.com/rtynbirf/singulyar/security/code-scanning/11) | `no file associated with this alert:1` | — | — | — |

### `MaintainedID` — 1 шт. — severity: high
Подсказка: признак поддержки: свежие коммиты уже есть — dismiss false positive или обновить метрики

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#12](https://github.com/rtynbirf/singulyar/security/code-scanning/12) | `no file associated with this alert:1` | — | — | — |

### `PinnedDependenciesID` — 5 шт. — severity: medium
Подсказка: пиннуть actions по полному SHA

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#6](https://github.com/rtynbirf/singulyar/security/code-scanning/6) | `ДОКУМЕНТЫ/ОМНИСПИКЕР/Dockerfile:1` | — | — | — |
| [#7](https://github.com/rtynbirf/singulyar/security/code-scanning/7) | `ДОКУМЕНТЫ/ПОЛИМАТ_ВИТОК_2/iac_v2/Dockerfile:1` | — | — | — |
| [#8](https://github.com/rtynbirf/singulyar/security/code-scanning/8) | `ДОКУМЕНТЫ/ПОЛИМАТ_ВИТОК_2/iac_v3/Dockerfile:1` | — | — | — |
| [#9](https://github.com/rtynbirf/singulyar/security/code-scanning/9) | `ДОКУМЕНТЫ/ТРЕКИ/OMNISPEAKER-1/reference/agent_core/Dockerfile:1` | — | — | — |
| [#10](https://github.com/rtynbirf/singulyar/security/code-scanning/10) | `.github/workflows/lighthouse.yml:33` | — | — | — |

### `SASTID` — 1 шт. — severity: medium
Подсказка: CodeQL уже включён — dismiss false positive (инфраструктурный бейдж)

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#3](https://github.com/rtynbirf/singulyar/security/code-scanning/3) | `no file associated with this alert:1` | — | — | — |

### `SecurityPolicyID` — 1 шт. — severity: medium
Подсказка: добавить SECURITY.md

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#2](https://github.com/rtynbirf/singulyar/security/code-scanning/2) | `no file associated with this alert:1` | — | — | — |

### `js/bad-tag-filter` — 20 шт. — severity: high
Подсказка: уточнить фильтр тегов (экранирование/валидация паттерна) — обычно точечный фикс

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#45](https://github.com/rtynbirf/singulyar/security/code-scanning/45) | `ДОКУМЕНТЫ/ТРЕКИ/МЕТАШАНСОН/tests/test_takt_11.32_pir.mjs:140` | — | — | — |
| [#46](https://github.com/rtynbirf/singulyar/security/code-scanning/46) | `ДОКУМЕНТЫ/ТРЕКИ/МЕТАШАНСОН/tests/test_takt_11.35_lico.mjs:155` | — | — | — |
| [#47](https://github.com/rtynbirf/singulyar/security/code-scanning/47) | `ДОКУМЕНТЫ/ТРЕКИ/МЕТАШАНСОН/tests/test_takt_11.38_sverka.mjs:30` | — | — | — |
| [#48](https://github.com/rtynbirf/singulyar/security/code-scanning/48) | `ДОКУМЕНТЫ/ТРЕКИ/МЕТАШАНСОН/tests/test_takt_11.41_dostupno.mjs:34` | — | — | — |
| [#49](https://github.com/rtynbirf/singulyar/security/code-scanning/49) | `ДОКУМЕНТЫ/ТРЕКИ/МЕТАШАНСОН/tests/test_takt_11.41_dostupno.mjs:59` | — | — | — |
| [#50](https://github.com/rtynbirf/singulyar/security/code-scanning/50) | `ИНСТРУМЕНТЫ/check_tv76.js:135` | — | — | — |
| [#51](https://github.com/rtynbirf/singulyar/security/code-scanning/51) | `ИНСТРУМЕНТЫ/test_s16_logic.js:8` | — | — | — |
| [#52](https://github.com/rtynbirf/singulyar/security/code-scanning/52) | `ИНСТРУМЕНТЫ/test_s16_logic.js:9` | — | — | — |
| [#53](https://github.com/rtynbirf/singulyar/security/code-scanning/53) | `ИНСТРУМЕНТЫ/test_s18_logic.js:15` | — | — | — |
| [#54](https://github.com/rtynbirf/singulyar/security/code-scanning/54) | `ИНСТРУМЕНТЫ/test_s20_logic.js:20` | — | — | — |
| [#55](https://github.com/rtynbirf/singulyar/security/code-scanning/55) | `ИНСТРУМЕНТЫ/test_s19_human.js:23` | — | — | — |
| [#56](https://github.com/rtynbirf/singulyar/security/code-scanning/56) | `ИНСТРУМЕНТЫ/test_s21_logic.js:66` | — | — | — |
| [#57](https://github.com/rtynbirf/singulyar/security/code-scanning/57) | `ИНСТРУМЕНТЫ/test_s21_logic.js:67` | — | — | — |
| [#58](https://github.com/rtynbirf/singulyar/security/code-scanning/58) | `ИНСТРУМЕНТЫ/test_s19_human.js:52` | — | — | — |
| [#59](https://github.com/rtynbirf/singulyar/security/code-scanning/59) | `ИНСТРУМЕНТЫ/test_s31_slog.js:45` | — | — | — |
| [#60](https://github.com/rtynbirf/singulyar/security/code-scanning/60) | `ИНСТРУМЕНТЫ/test_s31_slovo.js:39` | — | — | — |
| [#61](https://github.com/rtynbirf/singulyar/security/code-scanning/61) | `ИНСТРУМЕНТЫ/test_s31_slog.js:130` | — | — | — |
| [#62](https://github.com/rtynbirf/singulyar/security/code-scanning/62) | `СИНГУЛЯР_15_ОРКЕСТРАТОР.html:743` | — | — | — |
| [#63](https://github.com/rtynbirf/singulyar/security/code-scanning/63) | `СИНГУЛЯР_31_ЛАДОМ.html:3503` | — | — | — |
| [#137](https://github.com/rtynbirf/singulyar/security/code-scanning/137) | `ИНСТРУМЕНТЫ/test_контракты.mjs:255` | — | — | — |

### `js/log-injection` — 6 шт. — severity: medium
Подсказка: санитизация лог-строк или структурный логгер; малый рефактор

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#191](https://github.com/rtynbirf/singulyar/security/code-scanning/191) | `СИНГУЛЯР_31_ЛАДОМ.html:12044` | — | — | — |
| [#192](https://github.com/rtynbirf/singulyar/security/code-scanning/192) | `СИНГУЛЯР_31_ЛАДОМ.html:12044` | — | — | — |
| [#193](https://github.com/rtynbirf/singulyar/security/code-scanning/193) | `СИНГУЛЯР_31_ЛАДОМ.html:12044` | — | — | — |
| [#290](https://github.com/rtynbirf/singulyar/security/code-scanning/290) | `СВЯЗЬ/SINGULYAR-LINK-0.5.3/public/app.js:255` | — | — | — |
| [#291](https://github.com/rtynbirf/singulyar/security/code-scanning/291) | `СВЯЗЬ/SINGULYAR-LINK-0.5.3/public/app.js:262` | — | — | — |
| [#292](https://github.com/rtynbirf/singulyar/security/code-scanning/292) | `СВЯЗЬ/SINGULYAR-LINK-0.5.3/public/app.js:263` | — | — | — |

### `js/useless-regexp-character-escape` — 2 шт. — severity: high
Подсказка: убрать лишний escape

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#90](https://github.com/rtynbirf/singulyar/security/code-scanning/90) | `ИНСТРУМЕНТЫ/test_sustainability_logic.mjs:245` | — | — | — |
| [#91](https://github.com/rtynbirf/singulyar/security/code-scanning/91) | `ИНСТРУМЕНТЫ/test_sustainability_logic.mjs:245` | — | — | — |

### `py/bad-tag-filter` — 3 шт. — severity: high
Подсказка: уточнить фильтр тегов — точечный фикс

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#34](https://github.com/rtynbirf/singulyar/security/code-scanning/34) | `ИНСТРУМЕНТЫ/room1_classify.py:68` | — | — | — |
| [#35](https://github.com/rtynbirf/singulyar/security/code-scanning/35) | `ИНСТРУМЕНТЫ/герметик_csp.py:66` | — | — | — |
| [#36](https://github.com/rtynbirf/singulyar/security/code-scanning/36) | `ИНСТРУМЕНТЫ/аудит_статика_дома.py:40` | — | — | — |

### `py/overly-permissive-file` — 2 шт. — severity: high
Подсказка: chmod 0o600/0o700 на создаваемых файлах

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#207](https://github.com/rtynbirf/singulyar/security/code-scanning/207) | `ДОКУМЕНТЫ/ОМНИСПИКЕР/generate_node_passport.py:181` | — | — | — |
| [#208](https://github.com/rtynbirf/singulyar/security/code-scanning/208) | `ДОКУМЕНТЫ/ПОЛИМАТ_ВИТОК_2/iac_v3/generate_node_passport.py:181` | — | — | — |

### `zizmor/adhoc-packages` — 4 шт. — severity: note
Подсказка: зафиксировать версии/хэши ad-hoc пакетов

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#142](https://github.com/rtynbirf/singulyar/security/code-scanning/142) | `.github/workflows/lighthouse.yml:35` | — | — | — |
| [#145](https://github.com/rtynbirf/singulyar/security/code-scanning/145) | `.github/workflows/link-e2e.yml:40` | — | — | — |
| [#232](https://github.com/rtynbirf/singulyar/security/code-scanning/232) | `.github/workflows/progonnaya-palata.yml:78` | — | — | — |
| [#233](https://github.com/rtynbirf/singulyar/security/code-scanning/233) | `.github/workflows/progonnaya-palata.yml:141` | — | — | — |

### `zizmor/dangerous-triggers` — 1 шт. — severity: error
Подсказка: ограничить pull_request_target/push-runs триггеры

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#154](https://github.com/rtynbirf/singulyar/security/code-scanning/154) | `.github/workflows/self-heal.yml:19` | — | — | — |

### `zizmor/dependabot-cooldown` — 1 шт. — severity: warning
Подсказка: добавить cooldown в dependabot.yml

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#174](https://github.com/rtynbirf/singulyar/security/code-scanning/174) | `.github/dependabot.yml:5` | — | — | — |

### `zizmor/excessive-permissions` — 1 шт. — severity: warning
Подсказка: сузить permissions: в workflow до минимума

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#281](https://github.com/rtynbirf/singulyar/security/code-scanning/281) | `.github/workflows/use-translation-bridge.yml:21` | — | — | — |

## Класс B

### `FuzzingID` — 1 шт. — severity: medium
Подсказка: fuzzing не применим к статическому сайту — dismiss won't fix

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#5](https://github.com/rtynbirf/singulyar/security/code-scanning/5) | `no file associated with this alert:1` | — | — | — |

### `js/file-access-to-http` — 1 шт. — severity: medium
Подсказка: проверить поток данных файл→HTTP; ограничить или dismiss

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#176](https://github.com/rtynbirf/singulyar/security/code-scanning/176) | `ДОКУМЕНТЫ/ЕДИНОЕ_ОКНО/EMERGENT/tests/e2e.chromium.cjs:32` | — | — | — |

### `js/identity-replacement` — 1 шт. — severity: medium
Подсказка: проверить логику идентификации; вероятно, реальный рефактор

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#41](https://github.com/rtynbirf/singulyar/security/code-scanning/41) | `ИНСТРУМЕНТЫ/test_s31_edino.js:25` | — | — | — |

### `js/incomplete-multi-character-sanitization` — 6 шт. — severity: high
Подсказка: проверить семантику: замена-цепочка vs экранирование; вероятен рефактор

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#64](https://github.com/rtynbirf/singulyar/security/code-scanning/64) | `ДОКУМЕНТЫ/ТРЕКИ/LADOM_SINGULAR/tests/test_a11y_static.mjs:35` | — | — | — |
| [#65](https://github.com/rtynbirf/singulyar/security/code-scanning/65) | `ДОКУМЕНТЫ/ТРЕКИ/МЕТАШАНСОН/tests/test_takt_11.32_pir.mjs:113` | — | — | — |
| [#66](https://github.com/rtynbirf/singulyar/security/code-scanning/66) | `ИНСТРУМЕНТЫ/test_s21_logic.js:67` | — | — | — |
| [#67](https://github.com/rtynbirf/singulyar/security/code-scanning/67) | `СИНГУЛЯР_15_ОРКЕСТРАТОР.html:749` | — | — | — |
| [#136](https://github.com/rtynbirf/singulyar/security/code-scanning/136) | `ИНСТРУМЕНТЫ/test_контракты.mjs:255` | — | — | — |
| [#138](https://github.com/rtynbirf/singulyar/security/code-scanning/138) | `ИНСТРУМЕНТЫ/test_at_матрица.mjs:152` | — | — | — |

### `js/incomplete-sanitization` — 1 шт. — severity: high
Подсказка: полнота санитизации по контексту вывода

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#44](https://github.com/rtynbirf/singulyar/security/code-scanning/44) | `ДОКУМЕНТЫ/ТРЕКИ/LADOM_SINGULAR/tests/test_autosave_static.mjs:45` | — | — | — |

### `js/insecure-randomness` — 1 шт. — severity: high
Подсказка: crypto.getRandomValues если нужна криптостойкость, иначе dismiss с обоснованием

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#92](https://github.com/rtynbirf/singulyar/security/code-scanning/92) | `СИНГУЛЯР_22_СВЯЗЬ.html:1021` | — | — | — |

### `js/regex/missing-regexp-anchor` — 10 шт. — severity: high
Подсказка: якорь ^/$ или явный эквивалент; проверить, валиден ли частичный матч по смыслу

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#197](https://github.com/rtynbirf/singulyar/security/code-scanning/197) | `ДОКУМЕНТЫ/ПОДДЕРЖАТЬ.html:92` | — | — | — |
| [#198](https://github.com/rtynbirf/singulyar/security/code-scanning/198) | `ИНСТРУМЕНТЫ/test_s22_logic.js:227` | — | — | — |
| [#199](https://github.com/rtynbirf/singulyar/security/code-scanning/199) | `ИНСТРУМЕНТЫ/test_s33_fond_logic.js:105` | — | — | — |
| [#200](https://github.com/rtynbirf/singulyar/security/code-scanning/200) | `ИНСТРУМЕНТЫ/test_s33_fond_logic.js:106` | — | — | — |
| [#201](https://github.com/rtynbirf/singulyar/security/code-scanning/201) | `ИНСТРУМЕНТЫ/test_s34_dom_fonda_logic.js:59` | — | — | — |
| [#202](https://github.com/rtynbirf/singulyar/security/code-scanning/202) | `ИНСТРУМЕНТЫ/test_s34_dom_fonda_logic.js:59` | — | — | — |
| [#203](https://github.com/rtynbirf/singulyar/security/code-scanning/203) | `ИНСТРУМЕНТЫ/test_s34_dom_fonda_logic.js:120` | — | — | — |
| [#204](https://github.com/rtynbirf/singulyar/security/code-scanning/204) | `ИНСТРУМЕНТЫ/test_s34_dom_fonda_logic.js:121` | — | — | — |
| [#205](https://github.com/rtynbirf/singulyar/security/code-scanning/205) | `ИНСТРУМЕНТЫ/test_sustainability_logic.mjs:245` | — | — | — |
| [#206](https://github.com/rtynbirf/singulyar/security/code-scanning/206) | `ИНСТРУМЕНТЫ/test_sustainability_logic.mjs:245` | — | — | — |

### `js/xss-through-dom` — 20 шт. — severity: high
Подсказка: статический самодостаточный сайт: контент — константы репо; проверить байт-уровень каждой точки, вероятен dismiss=false positive, но слово даётся по каждой точке

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#71](https://github.com/rtynbirf/singulyar/security/code-scanning/71) | `cinema.html:423` | — | — | — |
| [#72](https://github.com/rtynbirf/singulyar/security/code-scanning/72) | `cinema.html:443` | — | — | — |
| [#73](https://github.com/rtynbirf/singulyar/security/code-scanning/73) | `cinema.html:485` | — | — | — |
| [#74](https://github.com/rtynbirf/singulyar/security/code-scanning/74) | `cinema.html:515` | — | — | — |
| [#75](https://github.com/rtynbirf/singulyar/security/code-scanning/75) | `cinema.html:592` | — | — | — |
| [#76](https://github.com/rtynbirf/singulyar/security/code-scanning/76) | `kino.html:421` | — | — | — |
| [#77](https://github.com/rtynbirf/singulyar/security/code-scanning/77) | `kino.html:441` | — | — | — |
| [#78](https://github.com/rtynbirf/singulyar/security/code-scanning/78) | `kino.html:483` | — | — | — |
| [#79](https://github.com/rtynbirf/singulyar/security/code-scanning/79) | `kino.html:513` | — | — | — |
| [#80](https://github.com/rtynbirf/singulyar/security/code-scanning/80) | `kino.html:590` | — | — | — |
| [#81](https://github.com/rtynbirf/singulyar/security/code-scanning/81) | `streaming.html:470` | — | — | — |
| [#82](https://github.com/rtynbirf/singulyar/security/code-scanning/82) | `streaming.html:490` | — | — | — |
| [#83](https://github.com/rtynbirf/singulyar/security/code-scanning/83) | `streaming.html:532` | — | — | — |
| [#84](https://github.com/rtynbirf/singulyar/security/code-scanning/84) | `streaming.html:562` | — | — | — |
| [#85](https://github.com/rtynbirf/singulyar/security/code-scanning/85) | `streaming.html:647` | — | — | — |
| [#86](https://github.com/rtynbirf/singulyar/security/code-scanning/86) | `title.html:879` | — | — | — |
| [#87](https://github.com/rtynbirf/singulyar/security/code-scanning/87) | `title.html:912` | — | — | — |
| [#89](https://github.com/rtynbirf/singulyar/security/code-scanning/89) | `СИНГУЛЯР_31_ЛАДОМ.html:1922` | — | — | — |
| [#130](https://github.com/rtynbirf/singulyar/security/code-scanning/130) | `GALEREYA_MUZ.html:88` | — | — | — |
| [#131](https://github.com/rtynbirf/singulyar/security/code-scanning/131) | `GALEREYA_MUZ.html:108` | — | — | — |

### `py/incomplete-url-substring-sanitization` — 2 шт. — severity: high
Подсказка: parse URL и явная проверка origin, не substring

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#39](https://github.com/rtynbirf/singulyar/security/code-scanning/39) | `ИНСТРУМЕНТЫ/герметик_csp.py:88` | — | — | — |
| [#40](https://github.com/rtynbirf/singulyar/security/code-scanning/40) | `ИНСТРУМЕНТЫ/герметик_csp.py:185` | — | — | — |

### `py/insecure-protocol` — 1 шт. — severity: high
Подсказка: https/tls или dismiss для локального стенда с обоснованием

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#37](https://github.com/rtynbirf/singulyar/security/code-scanning/37) | `ДОКУМЕНТЫ/СВЯЗЬ_ЧЕЛОВЕКА/serve_p2p.py:72` | — | — | — |

### `py/polynomial-redos` — 1 шт. — severity: high
Подсказка: линейный разбор вместо катастрофического бэктрекинга

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#38](https://github.com/rtynbirf/singulyar/security/code-scanning/38) | `scripts/tracker_proxy.py:384` | — | — | — |

## Класс C

### `js/bad-code-sanitization` — 2 шт. — severity: medium
Подсказка: перестать склеивать код строками; явный белый список

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#42](https://github.com/rtynbirf/singulyar/security/code-scanning/42) | `ДОКУМЕНТЫ/ЕДИНОЕ_ОКНО/EMERGENT/tests/e2e.chromium.cjs:36` | — | — | — |
| [#43](https://github.com/rtynbirf/singulyar/security/code-scanning/43) | `ДОКУМЕНТЫ/ЕДИНОЕ_ОКНО/EMERGENT/tests/e2e.chromium.cjs:54` | — | — | — |

### `js/biased-cryptographic-random` — 1 шт. — severity: high
Подсказка: reject-sampling/равномерное преобразование

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#68](https://github.com/rtynbirf/singulyar/security/code-scanning/68) | `СИНГУЛЯР_26_ЛИНИЯ.html:478` | — | — | — |

### `js/file-system-race` — 1 шт. — severity: high
Подсказка: устранить TOCTOU: открыть/проверить атомарно

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#186](https://github.com/rtynbirf/singulyar/security/code-scanning/186) | `ИНСТРУМЕНТЫ/test_приглашение_22.mjs:62` | — | — | — |

### `js/insecure-temporary-file` — 7 шт. — severity: high
Подсказка: рефактор на безопасные временные файлы (mkstemp/NamedTemporaryFile-аналог для JS-сценария)

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#177](https://github.com/rtynbirf/singulyar/security/code-scanning/177) | `ИНСТРУМЕНТЫ/test_s16_logic.js:16` | — | — | — |
| [#178](https://github.com/rtynbirf/singulyar/security/code-scanning/178) | `ИНСТРУМЕНТЫ/test_s16_logic.js:45` | — | — | — |
| [#179](https://github.com/rtynbirf/singulyar/security/code-scanning/179) | `ИНСТРУМЕНТЫ/test_s17_fusion.js:15` | — | — | — |
| [#180](https://github.com/rtynbirf/singulyar/security/code-scanning/180) | `ИНСТРУМЕНТЫ/test_s17_fusion.js:51` | — | — | — |
| [#181](https://github.com/rtynbirf/singulyar/security/code-scanning/181) | `ИНСТРУМЕНТЫ/test_s17_fusion.js:75` | — | — | — |
| [#182](https://github.com/rtynbirf/singulyar/security/code-scanning/182) | `ИНСТРУМЕНТЫ/test_s20_logic.js:25` | — | — | — |
| [#183](https://github.com/rtynbirf/singulyar/security/code-scanning/183) | `ИНСТРУМЕНТЫ/test_s20_logic.js:34` | — | — | — |

### `js/missing-origin-check` — 1 шт. — severity: medium
Подсказка: добавить проверку event.origin в postMessage-обработчик

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#297](https://github.com/rtynbirf/singulyar/security/code-scanning/297) | `sw15.js:955` | — | — | — |

### `js/prototype-pollution-utility` — 1 шт. — severity: medium
Подсказка: защита __proto__/constructor в утилите слияния

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#69](https://github.com/rtynbirf/singulyar/security/code-scanning/69) | `БИБЛИОТЕКИ/adapter-os/src/core.mjs:76` | — | — | — |

### `js/remote-property-injection` — 4 шт. — severity: high
Подсказка: белый список свойств/ключей; рефактор доступа к свойствам

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#187](https://github.com/rtynbirf/singulyar/security/code-scanning/187) | `СИНГУЛЯР_01_Когда_теряем_157_голосов.html:1426` | — | — | — |
| [#188](https://github.com/rtynbirf/singulyar/security/code-scanning/188) | `СИНГУЛЯР_15_ОРКЕСТРАТОР.html:1988` | — | — | — |
| [#189](https://github.com/rtynbirf/singulyar/security/code-scanning/189) | `СИНГУЛЯР_15_ОРКЕСТРАТОР.html:2203` | — | — | — |
| [#190](https://github.com/rtynbirf/singulyar/security/code-scanning/190) | `СИНГУЛЯР_31_ЛАДОМ.html:12044` | — | — | — |

### `js/user-controlled-bypass` — 3 шт. — severity: high
Подсказка: рефактор контрольной точки: проверка до использования, не после

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#293](https://github.com/rtynbirf/singulyar/security/code-scanning/293) | `СВЯЗЬ/SINGULYAR-LINK-0.7.0/public/sucp-client.js:144` | — | — | — |
| [#294](https://github.com/rtynbirf/singulyar/security/code-scanning/294) | `СВЯЗЬ/SINGULYAR-LINK-0.7.0/public/sucp-client.js:208` | — | — | — |
| [#295](https://github.com/rtynbirf/singulyar/security/code-scanning/295) | `СВЯЗЬ/SINGULYAR-LINK-0.7.0/public/sucp-client.js:217` | — | — | — |

### `js/weak-cryptographic-algorithm` — 2 шт. — severity: high
Подсказка: замена алгоритма на современный (sha256+, AES-GCM) или dismiss если не крипто-назначение

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#288](https://github.com/rtynbirf/singulyar/security/code-scanning/288) | `СВЯЗЬ/SINGULYAR-LINK-0.5.3/server/index.mjs:35` | — | — | — |
| [#289](https://github.com/rtynbirf/singulyar/security/code-scanning/289) | `СВЯЗЬ/SINGULYAR-LINK-0.5.3/tests/lab.test.mjs:100` | — | — | — |

### `zizmor/template-injection` — 1 шт. — severity: note
Подсказка: env-передача вместо прямой подстановки ${{ }} в run:

| Alert # | Где (path:line) | СЛОВО | ИСПОЛНЕНО | Агент |
|---|---|---|---|---|
| [#234](https://github.com/rtynbirf/singulyar/security/code-scanning/234) | `.github/workflows/oracle-rumu.yml:46` | — | — | — |

## Правила ведения реестра

1. Запрещено менять числа/пути/номера алертов — этот файл порождён скриптом из живого API.
2. Вердикт фиксируется в колонке «СЛОВО»: ровно `dismiss` или `рефактор` + 1 строка причины.
3. Исполнение фиксируется в «ИСПОЛНЕНО»: sha коммита (рефактор) или sha dismiss-коммита/ссылка на dismiss.
4. После каждой порции работ агент обновляет счётчики в [LEDGER.md](LEDGER.md) и запускает `python3 progress_calc.py`.
5. Если алерт уже закрыт GitHub-ом сам (fixed) — ставим `fixed(сам)` и не трогаем.
