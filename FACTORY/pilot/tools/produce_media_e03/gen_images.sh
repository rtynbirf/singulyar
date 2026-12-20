#!/bin/bash
# Стиллы Э03 «Почему снег белый, если лёд прозрачный?» по сценарию E03-script-g06 (15 планов).
# Канон: реальные предметы (М-1), без текста в изображениях (текст накладываем сами),
# без формул и надписей; персонажи: ПОЯ (девочка) и ВОПРОСИК (кот-робот с ушами-антеннами).
set -u
cd /home/z/my-project/scripts/e03_media/img

STYLE="soft 3D animated series still frame, warm cinematic lighting, gentle colors, cozy snowy backyard workshop atmosphere, high quality render, no text, no letters, no captions"

gen() {
  local name="$1"; local prompt="$2"
  if [ -s "$name.png" ]; then echo "skip $name"; return; fi
  for attempt in 1 2 3 4; do
    z-ai image -p "$prompt, $STYLE" -o "./$name.png" -s 1344x768 >/dev/null 2>&1
    if [ -s "$name.png" ]; then echo "OK $name ($(stat -c%s "$name.png") bytes)"; return; fi
    echo "  attempt $attempt failed: $name"; sleep 3
  done
  echo "FAIL $name"
}

gen p01 "winter morning over a cozy backyard of a home workshop covered in a soft white snow blanket, gentle snowflakes falling from a grey-blue sky, a young girl with dark gathered hair opening the veranda door, a small cute robot cat with round antenna ears standing under the awning watching falling snowflakes in wonder, a big wet umbrella drying near the wooden workbench, a fluffy white mitten and a small clear glass vial with one ice cube lying on the workbench"
gen p02 "extreme close-up of a small cute robot cat face, two big round glossy lens-eyes reflecting falling white snowflakes and a snowy yard, curious amazed expression, antenna ears raised, soft snow bokeh in background"
gen p03 "the young girl with dark gathered hair taking a fluffy white mitten and a small clear glass vial with one round ice cube out of an open wooden drawer of a cabinet, placing them carefully on a wooden workbench table, through the open door a frozen puddle sparkling in the morning sun in the snowy backyard, gentle winter light"
gen p04 "a small robot cat slipping on a frozen puddle covered with ice, legs spread wide mid-slip, antenna ears trembling, milky white frosty traces spreading under its paws, the sky reflection on the ice looks milky and blurry instead of clear, girl laughing softly in the background, snowy backyard morning"
gen p05 "a small robot cat with its tail opened like a little hook catching a single falling snowflake from the roof edge, the snowflake melting into a tiny water drop inside the hook, a girl placing a blank wooden signboard on a wooden workbench table with a magnifying glass, a coarse metal grater, glass cups and a white bowl, snowy backyard with soft falling snow"
gen p06 "dreamy childlike imagination scene: a soft round white cloud in the sky above snowy small houses painting falling snowflakes with a big white paint brush like a house painter, snowflakes turning bright white below the brush, playful pastel illustration mood"
gen p07 "the girl holding a completely transparent clear ice cube on her open palm up to the window light, the ice cube is crystal clear like glass, a fluffy white mitten visible through the ice, a small robot cat leaning very close to look, warm workshop light, snowy window behind"
gen p08 "the girl holding a large transparent clear ice cube right in front of a fluffy white mitten, every little loop of the mitten wool clearly visible through the ice cube, a small robot cat pressing its nose to the ice cube from the other side, tidy home experiment setup on a wooden workbench, calm focused mood"
gen p09 "the girl in a determined pose with one finger pointing up, one arm bent like a hook, a small glow around her finger, grating a clear ice cube on a coarse metal grater over a white bowl, soft white icy shavings piling up in the bowl like fresh snow, the robot cat watching very close, warm dramatic workshop light"
gen p10 "a white bowl full of soft white ice shavings like fresh snow on the table, the girl pouring white ice shavings into a small clear glass cup and holding it in front of a fluffy white mitten, nothing visible through the cup full of shavings, two curious faces of girl and robot cat watching the cup close, warm dramatic light"
gen p11 "clean friendly science scheme on a soft wall shelf display: on the left one big smooth transparent pane with a light ray passing straight through, on the right a beautiful six-armed snowflake crystal made of many small flat facets with a light ray bouncing between the facets and leaving in all directions as soft white glow, playful small robot cat climbing into the scheme, abstract infographic, no words"
gen p12 "a wooden signboard standing on the workbench showing a glowing six-armed snowflake symbol with soft light rays bouncing between small facets, gentle warm white glow, soft blue winter bokeh background"
gen p13a "close still life: a small clear glass cup full of soft white ice shavings standing on the wooden table in the foreground, and a real snowy backyard covered with a thick white snow blanket seen through a large window in the background, matching soft white winter mood between the cup and the yard"
gen p13b "vast snowy backyard filling most of the frame under gentle falling snow right after noon, thick sparkling white snow blanket on roofs and ground, soft grey-blue winter sky, small silhouettes of the girl and the robot cat watching from the veranda"
gen p14 "cozy evening snowy backyard: the robot cat nodding mechanically while telling a story, tiny digital glitch sparkles around its antenna ears, the girl listening kindly and nodding, snowflakes falling softly in warm evening light, frosty window glowing behind them"
gen p15a "an open wooden drawer of a cabinet marked as special, a small clear glass vial with one round ice cube moved aside revealing a bright red rubber ball lying inside the drawer, through the window soft evening sky with gentle evening snowfall, gentle warm light, a fluffy white mitten lying by the door"

echo "--- done ---"
ls *.png 2>/dev/null | wc -l
