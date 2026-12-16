#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Сборка самостоятельной страницы приключения из канонических источников.

Content Portability Engine, шаг вертикального среза: один и тот же материал
работает как раскадровка (.md), исследовательский СПМ-сценарий (.json + .html)
и самостоятельная страница (.html) — без ручного копирования содержания.

Источники страницы (только они):
  1. atlas.json        — узел: детский вопрос, слои, двери, связи, сценарий;
  2. adventures/<id>.md — раскадровка: удивление, научное ядро, сцены,
                          источник-слой, границы, безопасность;
  3. scenarios/*.json  — ссылка на СПМ-сцену того же узла (если есть).

Правила безопасности (урок CodeQL по СПМ-001):
  - в href попадают только https-адреса источников, извлечённые при СБОРКЕ;
  - никаких URL не строится в браузере; страница статическая, без скриптов;
  - весь текст проходит html.escape.

Использование:
  python3 tools/build_adventure_page.py 001-soap-bubble-rainbow
"""
import html, json, os, re, sys

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # GENESIS/

def kv(k, v):
    print(f"{k}={v}")

def fail(msg):
    print("FAIL:", msg)
    sys.exit(1)

adventure_id = sys.argv[1] if len(sys.argv) > 1 else "001-soap-bubble-rainbow"

atlas = json.load(open(os.path.join(BASE, "atlas.json"), encoding="utf-8"))
node = next((n for n in atlas["nodes"]
             if any(a.get("id") == adventure_id for a in n.get("adventures", []))), None)
if node is None:
    fail(f"приключение {adventure_id} не найдено в атласе")
record = next(a for a in node["adventures"] if a["id"] == adventure_id)
# номер приключения — из префикса id (001, 002, ...); тексты — из записи атласа
adv_num = adventure_id.split("-")[0]
# подпись типа связи — общая для всех приключений, без веток под конкретный сценарий
CONNECTION_CHIPS = {
    "documented_biomimicry": "скопировано у природы, есть документальное подтверждение",
    "shared_principle": "человек не копирует природу — общий принцип",
    "independent_similarity": "сходство функциональное — устройства различаются",
    "research_application": "научное знание применено в технологии",
}
connection_chip = CONNECTION_CHIPS.get(record.get("connection_type", ""),
                                       "тип связи: " + record.get("connection_type", ""))

story_path = os.path.join(BASE, record["path"])
if not os.path.isfile(story_path):
    fail(f"раскадровка отсутствует: {record['path']}")

story = open(story_path, encoding="utf-8").read()

# --- разбор раскадровки по секциям второго уровня ---
def section(title_re):
    m = re.search(rf"^## {title_re}[^\n]*\n(.*?)(?=^## |\Z)", story, re.M | re.S)
    return m.group(1).strip() if m else ""

wonder = section(r"Одно большое удивление")
core = section(r"Научное ядро")
human_link = section(r"Связь с человеческим миром")
sources_raw = section(r"Источники")
sound = section(r"Звук и движение")
observe = section(r"Добровольное наблюдение")
layers = section(r"Детский и взрослый слои")
limits = section(r"Границы и запреты")
scenes_raw = re.findall(r"^### ([^\n]+)\n(.*?)(?=^### |^## |\Z)", story, re.M | re.S)

# --- источники: только https, статически вписываются в href ---
src_items = re.findall(r"(\d+)\.\s+(.+?)\s*\n", sources_raw)
sources = []
for num, line in src_items:
    m = re.search(r"(https://[^\s\)]+)", line)
    if not m:
        continue
    url = m.group(1)
    title = html.escape(line[:m.start()].strip().rstrip(' :'))
    sources.append((num, title, html.escape(url, quote=True)))
if len(sources) < 3:
    fail(f"источников с https меньше трёх: {len(sources)}")

# --- СПМ-сцены того же узла (одна или несколько) ---
raw_scen = node.get("scenario")
scen_blocks = raw_scen if isinstance(raw_scen, list) else ([raw_scen] if raw_scen else [])
scen_link = ""
for scen in scen_blocks:
    sp = os.path.join(BASE, scen["path"])
    if os.path.isfile(sp):
        scen_link += (f'    <li><a href="../{html.escape(scen["path"])}">СПМ-сцена «{html.escape(scen["title"])}» — '
                      f'полный исследовательский цикл из 9 шагов</a></li>\n')

doors = node.get("doors", {})
doors_html = "\n".join(
    f'    <li><span class="door-cap">{html.escape(cap)}</span>'
    f'<span class="door-note">дверь «{html.escape(next(n["name"] for n in atlas["nodes"] if n["id"] == tid))}»</span></li>'
    for tid, cap in doors.items())

scenes_html = "\n".join(
    f'    <section class="scene"><h4>{i}. {html.escape(t)}</h4><p>{html.escape(b.strip())}</p></section>'
    for i, (t, b) in enumerate(scenes_raw, 1))

sources_html = "\n".join(
    f'    <li>{num}. <a href="{url}" rel="noopener noreferrer" target="_blank">{title}</a></li>'
    for num, title, url in sources)

child_layer = adult_layer = ""
m = re.search(r"\*\*Ребёнку:\*\*(.+?)(?:\n\n|\Z)", layers, re.S)
if m: child_layer = m.group(1).strip()
m = re.search(r"\*\*Взрослому:\*\*(.+?)(?:\n\n|\Z)", layers, re.S)
if m: adult_layer = m.group(1).strip()

page = f"""<!DOCTYPE html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>GENESIS №{adv_num} · {html.escape(record.get('title', ''))}</title>
<style>
:root{{--ink:#22252a;--paper:#fffdf7;--accent:#3b6ea5;--soft:#f0e9db;--line:#d8d2c2}}
*{{box-sizing:border-box}}
body{{margin:0;background:var(--paper);color:var(--ink);font:17px/1.65 Georgia,'Times New Roman',serif}}
main{{max-width:46rem;margin:0 auto;padding:1.2rem 1rem 3rem}}
header{{border-bottom:3px solid var(--accent);padding-bottom:1rem;margin-bottom:1.4rem}}
.kicker{{color:var(--accent);font:600 .85rem/1.4 system-ui,sans-serif;letter-spacing:.06em;text-transform:uppercase}}
h1{{font-size:1.9rem;line-height:1.25;margin:.3rem 0 .4rem}}
.question{{font-style:italic;color:#555}}
.status{{display:inline-block;background:var(--soft);border:1px solid var(--line);border-radius:.4rem;
padding:.25rem .6rem;font:.8rem/1.5 system-ui,sans-serif;margin-top:.5rem}}
h2{{font-size:1.25rem;margin:2rem 0 .5rem;color:var(--accent)}}
h4{{margin:0 0 .3rem;font-size:1.02rem}}
.child{{background:var(--soft);border-left:4px solid var(--accent);padding:.8rem 1rem;border-radius:0 .5rem .5rem 0;font-size:1.05rem}}
details{{border:1px solid var(--line);border-radius:.5rem;padding:.6rem .9rem;margin:.7rem 0;background:#fff}}
summary{{cursor:pointer;font:600 .95rem/1.5 system-ui,sans-serif}}
.scene{{border-top:1px dashed var(--line);padding-top:.6rem;margin-top:.6rem}}
ul{{padding-left:1.2rem}}
a{{color:var(--accent)}}
.footer{{margin-top:2.5rem;border-top:1px solid var(--line);padding-top:1rem;
font:.82rem/1.6 system-ui,sans-serif;color:#666}}
.chip{{display:inline-block;background:var(--soft);border:1px solid var(--line);border-radius:1rem;
padding:.15rem .7rem;font:.85rem/1.6 system-ui,sans-serif;margin:.2rem .3rem .2rem 0}}
@media (prefers-reduced-motion: reduce){{*{{transition:none!important}}}}
</style>
</head>
<body>
<main>
<header>
<p class="kicker">GENESIS · приключение №{adv_num}</p>
<h1>{html.escape(record.get('title', ''))}</h1>
<p class="question">{html.escape(node['child'])}</p>
<p class="status">статус: {html.escape(record.get('status', 'draft'))} — готов к проверке с детьми; мультимедийная сборка впереди</p>
</header>

<section>
<h2>Одно большое удивление</h2>
<p>{html.escape(wonder)}</p>
</section>

<section>
<h2>Ребёнку</h2>
<p class="child">{html.escape(child_layer)}</p>
</section>

<section>
<h2>Взрослому — научное ядро</h2>
<p>{html.escape(core)}</p>
</section>

<section>
<h2>Раскадровка — {len(scenes_raw)} сцен</h2>
{scenes_html}
</section>

<section>
<h2>Звук и движение</h2>
<p>{html.escape(sound)}</p>
</section>

<section>
<h2>Связь с человеческим миром</h2>
<p>{html.escape(human_link)}</p>
<p><span class="chip">тип связи: {html.escape(record.get('connection_type', ''))}</span>
<span class="chip">{html.escape(connection_chip)}</span></p>
</section>

<section>
<h2>Добровольное наблюдение</h2>
<p>{html.escape(observe)}</p>
</section>

<section>
<h2>Границы и запреты</h2>
<p>{html.escape(limits)}</p>
</section>

<section>
<h2>Источники — что они подтверждают</h2>
<ul>
{sources_html}
</ul>
</section>

<section>
<h2>Продолжить исследование</h2>
<ul>
{scen_link}    <li><a href="../atlas.html">Карта GENESIS — выбрать следующую дверь</a></li>
</ul>
<h3>Двери из узла «{html.escape(node['name'])}»</h3>
<ul>
{doors_html}
</ul>
</section>

<div class="footer">
<p>Страница собрана автоматически из канонических источников GENESIS: <code>atlas.json</code> (узел <code>{html.escape(node['id'])}</code>), раскадровка <code>{html.escape(record['path'])}</code>, СПМ-сцена узла. Ручное копирование содержания запрещено: правки вносятся в источники, страница пересобирается.</p>
<p>Без трекинга и аналитики: страница статическая, не отправляет данные и не хранит путь ребёнка. Наблюдение добровольное.</p>
</div>
</main>
</body>
</html>
"""

out_path = os.path.join(BASE, "adventures", f"{adventure_id}.html")
open(out_path, "w", encoding="utf-8").write(page)
kv("adventure_id", adventure_id)
kv("page", os.path.relpath(out_path, BASE))
kv("sources", len(sources))
kv("scenes", len(scenes_raw))
kv("doors", len(doors))
kv("result", "ok")
