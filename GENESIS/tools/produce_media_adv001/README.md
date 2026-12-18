# produce_media_adv001 — производственный конвейер видео №001

Видео приключения `adv-001-rainbow` собирается из канонических данных (`adventures/adv-001-rainbow.json`): содержание не дублируется вручную. Готовый продукт: `adventures/media/adv-001-rainbow.mp4` (1280x720, 25 fps, H.264+AAC, 197.6 с). Приёмка: `python3 GENESIS/tools/media_acceptance.py` (26/26).

## Состав

| Скрипт | Что делает | Детерминированность |
| --- | --- | --- |
| `sfx_synth.py` | эмбиент-подложка + SFX всех сцен по полям `sound` (numpy → WAV) | да (seed 20261218) |
| `waves_and_cards.py` | анимация волн сцены 4 (700 кадров numpy/PIL, без букв и формул) + титульная и финальная карточки | да |
| `assemble.py` | сегменты (Ken Burns из стиллов), микс голос+SFX+подложка, фейды, concat, loudnorm, измерения ffprobe | да (при готовых входах) |

Стиллы (`adventures/media/stills/`) и голос (`adventures/media/voice/`) хранятся в складе как канонические активы: генерация изображений недетерминирована, поэтому результат зафиксирован в манифесте.

## Как воспроизвести (из готовых стиллов и голоса)

```bash
cd tools/produce_media_adv001
python3 sfx_synth.py            # стемы в ../adv001_media/sfx (пути задаются в скрипте)
python3 waves_and_cards.py      # кадры анимации + карточки
python3 assemble.py seg title sc1 sc2 sc3   # сегменты (кэшируются)
python3 assemble.py seg sc4 sc5 sc6 sc7 end
python3 assemble.py faded       # фейды + concat
python3 assemble.py final       # loudnorm + faststart → GENESIS/adventures/media/
```

## Зависимости

- ffmpeg 7.x (`ffmpeg`, `ffprobe`), Python 3.11+, `numpy`, `Pillow`.
- Голос: `piper-tts` с моделью `ru_RU-irina-medium` (rhasspy/piper-voices; лицензию модели сверить при публикации — ручной врата, см. свидетельство).
- Изображения: ИИ-генерация проекта (входы — поля `visual` данных; промпты и запреты — в свидетельстве производства).
- Реплики дословно из данных; проверка речи — обратная ASR-расшифровка (`media/voice/voice_verification.json`).

## Хронометраж (принятый план редакции, этап 4)

титул 4.5 · сцены 25/25/27/28/25/26/29 (каждая в ориентире раскадровки 20–40 с) · финал 8 → **197.5 с**; факт по ffprobe — 197.559 с (±59 мс).
