#!/usr/bin/env python3
"""Рендерер приключений GENESIS: канонические данные (genesis-adventure/0.1)
-> несколько пользовательских форматов без ручного дублирования содержания.

    python3 GENESIS/tools/render_adventure.py GENESIS/adventures/adv-001-rainbow.json

Выходы (рядом с источником):
  - <id>.html  — самостоятельная интерактивная страница (портативная, без внешних ресурсов)
  - <id>-video-script.md — раскадровка для короткого видео

Content Portability Engine: содержание живёт в данных; площадки рендерят.
"""
import json
import sys
from html import escape
from pathlib import Path

STATUS_LABELS = {
    "observation": "наблюдение",
    "hypothesis": "гипотеза",
    "model": "модель",
    "confirmed": "подтверждённое знание",
    "historical": "историческое свидетельство",
}

def render_html(a: dict) -> str:
    title = escape(a["title"])
    wonder = escape(a["big_wonder"])
    scenes_html = []
    for i, sc in enumerate(a["story"]["scenes"], 1):
        scenes_html.append(
            f'<section class="scene" id="{escape(sc["id"])}" aria-label="Сцена {i}: {escape(sc["title"])}">'
            f'<div class="scene-no">Сцена {i} из {len(a["story"]["scenes"])} · {escape(sc["title"])}</div>'
            f'<p class="visual">{escape(sc["visual"])}</p>'
            f'<p class="sound"><span class="chip">звук</span> {escape(sc["sound"])}</p>'
            f'<p class="voice">«{escape(sc["voice"])}»</p>'
            f'</section>'
        )
    scenes_html = "\n".join(scenes_html)

    claims_html = []
    for c in a["science_core"]["claims"]:
        st = STATUS_LABELS.get(c["status"], c["status"])
        pend = " <em>(источник фиксируется до публикации)</em>" if c.get("sources_pending") else ""
        claims_html.append(f'<li><span class="chip st-{escape(c["status"])}">{escape(st)}</span> {escape(c["text"])}{pend}</li>')
    claims_html = "\n".join(claims_html)

    sources_html = "\n".join(
        f'<li><a href="{escape(s["url"])}" rel="noopener">{escape(s["title"])}</a><br>'
        f'<small>Подтверждает: {escape(s["confirms"])}</small></li>'
        for s in a["science_core"]["sources"]
    )
    rules_html = "\n".join(f"<li>{escape(r)}</li>" for r in a["safety"]["rules"])
    forbid_html = "\n".join(f"<li>{escape(f)}</li>" for f in a["safety"]["forbidden_depictions"])
    acc_html = "\n".join(f"<li>{escape(n)}</li>" for n in a["accessibility"]["notes"])
    next_door = a["next_door"]

    return f"""<!DOCTYPE html>
<html lang="{escape(a.get('language', 'ru'))}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>GENESIS · {title}</title>
<style>
  :root {{ --ink:#26303a; --soft:#5b6b7a; --line:#dfe6ec; --bg:#fbf8f4; --card:#ffffff; --accent:#c2571f; }}
  * {{ box-sizing:border-box; }}
  body {{ margin:0; background:var(--bg); color:var(--ink);
        font:18px/1.65 Georgia, 'Times New Roman', serif; }}
  main {{ max-width:760px; margin:0 auto; padding:24px 20px 80px; }}
  .banner {{ background:#fff4e8; border:1px solid #f2d9bd; border-radius:12px;
        padding:10px 16px; font-size:15px; color:#7a4a17; margin:0 0 20px; }}
  h1 {{ font-size:34px; line-height:1.2; margin:8px 0 6px; }}
  .wonder {{ font-size:21px; color:var(--accent); margin:0 0 22px; }}
  .scene {{ background:var(--card); border:1px solid var(--line); border-radius:14px;
        padding:18px 20px; margin:14px 0; }}
  .scene.hidden {{ display:none; }}
  .scene-no {{ font-size:14px; letter-spacing:.06em; text-transform:uppercase;
        color:var(--soft); margin-bottom:10px; }}
  .visual {{ margin:0 0 12px; }}
  .sound {{ margin:0 0 12px; color:var(--soft); font-size:16px; }}
  .voice {{ margin:0; font-size:22px; color:var(--accent); }}
  .chip {{ display:inline-block; border:1px solid var(--line); border-radius:999px;
        padding:1px 10px; font-size:13px; font-family:Arial, sans-serif; margin-right:6px;
        background:#f4f7fa; }}
  .st-confirmed {{ background:#e8f5ee; border-color:#bfe3cf; }}
  .st-model {{ background:#eef2fb; border-color:#c9d6f2; }}
  .st-historical {{ background:#f7eef8; border-color:#dfc6e4; }}
  nav.stepper {{ display:flex; gap:10px; margin:18px 0; }}
  nav.stepper button {{ font:16px Arial, sans-serif; padding:10px 18px; border-radius:10px;
        border:1px solid var(--line); background:var(--card); cursor:pointer; }}
  nav.stepper button:focus-visible {{ outline:3px solid var(--accent); }}
  h2 {{ font-size:22px; margin:34px 0 10px; border-top:1px solid var(--line); padding-top:18px; }}
  ul {{ padding-left:22px; }}
  a {{ color:#1a5276; }}
  small {{ color:var(--soft); }}
  .voice-big {{ font-size:19px; }}
</style>
</head>
<body>
<main>
  <div class="banner">Интерактивный протокол маршрута приключения. Финальные анимация, звук и
  видеоряд создаются на Этапе 4; содержание уже целиком живёт в данных
  ({escape(a["id"])}). Доступность: {escape("; ".join(a["accessibility"]["notes"][:1]))}.</div>

  <h1>{title}</h1>
  <p class="wonder">{wonder}</p>
  <p><em>{escape(a["story"]["format_note"])}</em></p>

  <nav class="stepper" aria-label="Сцены">
    <button id="prev" type="button">← Назад</button>
    <button id="next" type="button">Дальше →</button>
    <button id="all" type="button">Показать всю историю</button>
  </nav>
  <div aria-live="polite">
{scenes_html}
  </div>

  <h2>Научное ядро (для взрослого)</h2>
  <ul>
{claims_html}
  </ul>

  <h2>Источники</h2>
  <ul>
{sources_html}
  </ul>

  <h2>Безопасность</h2>
  <p>{escape(a["safety"]["voluntary"])}</p>
  <ul>
{rules_html}
  </ul>

  <h2>Запреты для иллюстрации</h2>
  <ul>
{forbid_html}
  </ul>

  <h2>Доступность</h2>
  <ul>
{acc_html}
  </ul>

  <h2>Следующая дверь</h2>
  <p class="voice-big">«{escape(next_door["title"])}» — {escape(next_door["ref"])}.</p>

  <h2>Маршрут в системе</h2>
  <ul>
    <li>Исследовательский диалог (СПМ): <a href="../scenarios/spm-001-soap-film-rainbow.html">{escape(a["outputs"]["scenario_dialog"]["id"])}</a></li>
    <li>Научная основа и раскадровка: {escape(a["outputs"]["editorial_source"]["id"])}</li>
    <li>Слой пути: блок <code>{escape(a["inquiry_blocks"][0])}</code> в <code>inquiry_blocks.json</code></li>
  </ul>
</main>
<script>
  const scenes = [...document.querySelectorAll('.scene')];
  let cur = 0;
  function show(i, one) {{
    scenes.forEach((s, k) => s.classList.toggle('hidden', one && k !== i));
  }}
  function step(d) {{ cur = Math.min(scenes.length - 1, Math.max(0, cur + d));
    show(cur, !document.body.classList.contains('all-shown'));
    scenes[cur].scrollIntoView({{ behavior: 'smooth', block: 'center' }}); }}
  document.getElementById('prev').onclick = () => step(-1);
  document.getElementById('next').onclick = () => step(1);
  document.getElementById('all').onclick = () => {{
    document.body.classList.toggle('all-shown'); show(0, !document.body.classList.contains('all-shown')); }};
  document.addEventListener('keydown', e => {{
    if (e.key === 'ArrowRight') step(1);
    if (e.key === 'ArrowLeft') step(-1);
  }});
  show(0, true);
</script>
</body>
</html>
"""

def render_video_script(a: dict) -> str:
    lines = [
        f"# GENESIS {a['id']} · раскадровка короткого видео",
        "",
        f"**Название:** {a['title']}",
        f"**Удивление:** {a['big_wonder']}",
        f"**Аудитория:** {a['age']}",
        f"**Формат:** совместный просмотр со взрослым; ребёнок не читает и не отвечает.",
        "",
        "Рендер из канонических данных (`genesis-adventure/0.1`) — содержание не дублируется вручную.",
        "",
        "| № | Сцена | Визуал | Звук | Реплика взрослого (за кадром) | Ориентир |",
        "| --- | --- | --- | --- | --- | --- |",
    ]
    for i, sc in enumerate(a["story"]["scenes"], 1):
        vis = sc["visual"].replace("|", "\\|")
        snd = sc["sound"].replace("|", "\\|")
        voi = sc["voice"].replace("|", "\\|")
        lines.append(f"| {i} | {sc['title']} | {vis} | {snd} | «{voi}» | 20–40 с |")
    lines += [
        "",
        "## Производственные заметки",
        "",
        "- Музыка камерная, любопытная, с тёплым чувством открытия; не шумный аттракцион.",
        "- Анимация волн нужна только в сценах 3–4, чтобы показать отражение и сложение.",
        "- Цветные переливы двигаются медленно и органично, без мигания; никаких быстрых вспышек, стробоскопа, резкого зума или громких хлопков.",
        "- В конце пузырь лопается тихо, без испуга.",
        "- Хронометраж фиксирует редакция на Этапе 4; ориентир — 20–40 с на сцену.",
        "",
        "## Безопасность производства",
        "",
        f"- {a['safety']['voluntary']}",
    ]
    lines += [f"- {r}" for r in a["safety"]["rules"]]
    lines += ["", "## Запреты для иллюстрации", ""]
    lines += [f"- {f}" for f in a["safety"]["forbidden_depictions"]]
    lines += [
        "",
        "## Научное ядро (титры/пояснение для взрослого)",
        "",
    ]
    lines += [f"- [{STATUS_LABELS.get(c['status'], c['status'])}] {c['text']}" for c in a["science_core"]["claims"]]
    lines += [
        "",
        "## Источники",
        "",
    ]
    lines += [f"- {s['title']} — {s['url']}" for s in a["science_core"]["sources"]]
    lines += [
        "",
        f"**Следующая дверь:** «{a['next_door']['title']}» ({a['next_door']['ref']}).",
        "",
    ]
    return "\n".join(lines)

def main() -> int:
    if len(sys.argv) != 2:
        print("использование: render_adventure.py <adventure.json>")
        return 2
    src = Path(sys.argv[1])
    a = json.loads(src.read_text(encoding="utf-8"))
    out_dir = src.parent
    html_path = out_dir / f"{a['id']}.html"
    video_path = out_dir / f"{a['id']}-video-script.md"
    html_path.write_text(render_html(a), encoding="utf-8")
    video_path.write_text(render_video_script(a), encoding="utf-8")
    print(f"OK: {html_path}")
    print(f"OK: {video_path}")
    return 0

if __name__ == "__main__":
    sys.exit(main())
