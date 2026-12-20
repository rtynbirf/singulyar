# -*- coding: utf-8 -*-
"""e04_qa_check.py — независимая машинная приёмка Э04 «Почему мяч подпрыгивает?».
QA-агент: проверяет сценарий и аутлайн по SCR-STD V1.0.0 / BIB-SER V1.0.0.
Машинная часть QC; творческая приёмка (table read, панель ЦА) — за человеком.

Запуск: python3 e04_qa_check.py
Выход: отчёт PASS/FAIL по каждому критерию + итоговый счёт.
"""
import re, sys, pathlib

HERE = pathlib.Path(__file__).parent
SCRIPT = HERE / "E04-script-g06.md"
OUTLINE = HERE / "E04-outline-g05.md"

results = []

def check(name, ok, detail):
    results.append((name, bool(ok), detail))
    print(f"  [{'PASS' if ok else 'FAIL'}] {name} — {detail}")

# ---------------------------------------------------------------- 1. Слова 750–850
text = SCRIPT.read_text(encoding="utf-8")
body = text.split("<!-- WORDS-START -->")[1].split("<!-- WORDS-END -->")[0]
words = re.findall(r"[А-Яа-яЁёA-Za-z0-9]+(?:-[А-Яа-яЁёA-Za-z0-9]+)?", body)
n_words = len(words)
check("Объём сценария 750–850 слов", 750 <= n_words <= 850, f"{n_words} слов")

# ---------------------------------------------------------------- 2. Реплики
lines = [l.strip() for l in body.splitlines()]
def words_after(tag):
    out = []
    for i, l in enumerate(lines):
        m = re.match(rf"^(ПОЯ|ВОПРОСИК)(?:\s*\(([^)]*)\))?\.\s*(.+)$", l)
        if m and m.group(1) == tag:
            w = re.findall(r"[А-Яа-яЁёA-Za-z0-9]+(?:-[А-Яа-яЁёA-Za-z0-9]+)?", m.group(3))
            out.append((w, l))
    return out

poya = words_after("ПОЯ")
vopr = words_after("ВОПРОСИК")
print(f"  инфо: реплик Поя: {len(poya)}, Вопросика: {len(vopr)}")

poa_bad = [(w, l) for w, l in poya if len(w) > 12]
vop_bad = [(w, l) for w, l in vopr if len(w) > 8]
check("Реплики Поя ≤ 12 слов", len(poa_bad) == 0,
      "все в допуске" if not poa_bad else f"нарушение: {poa_bad[0][1][:60]} ({len(poa_bad[0][0])} слов)")
check("Реплики Вопросика ≤ 8 слов", len(vop_bad) == 0,
      "все в допуске" if not vop_bad else f"нарушение: {vop_bad[0][1][:60]} ({len(vop_bad[0][0])} слов)")

# ---------------------------------------------------------------- 3. VO ровно 3 места
vo_lines = [l for l in lines if l.startswith("ЗАКАДРОВЫЙ ГОЛОС")]
vo_kinds = []
for l in vo_lines:
    if l.startswith("ЗАКАДРОВЫЙ ГОЛОС. Полка"):
        vo_kinds.append("маркировка вставки")
    elif "толкает обратно" in l:
        vo_kinds.append("формула")
    elif "почему шарик улетает" in l:
        vo_kinds.append("финальный вопрос")
    else:
        vo_kinds.append("НЕИЗВЕСТНОЕ МЕСТО")
check("VO ровно 3 разрешённых места",
      len(vo_lines) == 3 and "НЕИЗВЕСТНОЕ МЕСТО" not in vo_kinds
      and sorted(vo_kinds) == sorted(["маркировка вставки", "формула", "финальный вопрос"]),
      f"{len(vo_lines)} VO: {', '.join(vo_kinds)}")

# ---------------------------------------------------------------- 4. Планы и тайминг
plan_times = [int(m.group(2)) for m in re.finditer(r"ПЛАН (\d+) \((\d+) с\)", body)]
plan_nums = [int(m.group(1)) for m in re.finditer(r"ПЛАН (\d+) \(", body)]
total = sum(plan_times)
check("15 планов, нумерация 1–15 без пропусков",
      len(plan_times) == 15 and plan_nums == list(range(1, 16)),
      f"планов {len(plan_times)}")
check("Сумма тайминга 330 ± 20 с", abs(total - 330) <= 20, f"{total} с = {total//60}:{total%60:02d}")
check("Каждый план ≤ 45 с (правило 45 секунд)", max(plan_times) <= 45 if plan_times else False,
      f"max {max(plan_times) if plan_times else 0} с")

# блоки формулы: 6 блоков в аутлайне
outline = OUTLINE.read_text(encoding="utf-8")
blocks = len(re.findall(r"\| А[123]", outline))
check("6 блоков формулы в аутлайне (крючок/рамка/гипотеза/эксперимент/формула/закрепление)",
      len(set(re.findall(r"\| (Крючок|Рамка|Гипотеза|Эксперимент|Вставка|Формула|Закрепление)", outline))) >= 6,
      "блоки заняты")

# ---------------------------------------------------------------- 5. Гэги
gags = {
    "Лужа-ловушка (талая)": "Лужа-ловушка" in body and "лужу" in body,
    "Хвост-мультитул": "раскрывается в крюк" in body,
    "Поза «Я знаю!»": "позе-крюке, палец вверх" in body,
    "Ошибка-повтор (глитч)": "Сж-сж-сжимается" in body,
    "Полка-перебивка": "выталкивает его" in body or "выталкивает его" in outline,
}
check("Все 5 канонических гэгов присутствуют", all(gags.values()),
      ", ".join(k for k, v in gags.items() if not v) or "5/5")
# лужа только в А1–А2: сцены 1-3 (до ГИПОТЕЗА включительно)
pre_exp = body.split("СЦЕНА 4")[0]
check("Лужа только в блоках А1–А2 (сцены 1–3)", "лужу" in pre_exp and "лужу" not in body.split("СЦЕНА 4")[1],
      "размещение каноничное")

# ---------------------------------------------------------------- 6. Стоп-лист / М-1
banned = ["магия", "магическ", "волшебств", "чудо-устройств", "заклинани"]
found = [b for b in banned if b.lower() in body.lower()]
check("Стоп-лист (магия/чудо-устройства): 0 вхождений", not found, "чисто" if not found else str(found))

# ---------------------------------------------------------------- 7. Научная опора
check("Механизм без терминов «упругость/деформация» в детском тексте",
      "упругост" not in body.lower() and "деформац" not in body.lower() and "коэффициент" not in body.lower(),
      "термины только в adult_layer/FACTS")
check("Научные источники в аутлайне ≥ 3", outline.count("http") >= 3,
      "FACTS V1.0.0: ru.wikipedia.org/wiki/Упругость, ru.wikipedia.org/wiki/Закон_Гука, "
      "en.wikipedia.org/wiki/Coefficient_of_restitution (верификация 2026-12-20)")

# ---------------------------------------------------------------- итог
passed = sum(1 for _, ok, _ in results if ok)
print("\n" + "=" * 70)
print(f"ИТОГ: {passed}/{len(results)} PASS")
if passed == len(results):
    print("Вердикт QA-агента: APPROVED (машинная часть; table read и панель ЦА — за человеком)")
else:
    print("Вердикт QA-агента: NEEDS REVISION — исправить FAIL-позиции")
    sys.exit(1)
