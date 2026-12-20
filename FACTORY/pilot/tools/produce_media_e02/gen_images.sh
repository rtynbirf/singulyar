#!/bin/bash
# Стиллы Э02 «Почему идёт дождь?» по сценарию E02-script-g06 (15 планов).
# Канон: реальные предметы (М-1), без текста в изображениях (текст накладываем сами),
# без формул и надписей; персонажи: ПОЯ (девочка) и ВОПРОСИК (кот-робот с ушами-антеннами).
set -u
cd /home/z/my-project/scripts/e02_media/img

STYLE="soft 3D animated series still frame, warm cinematic lighting, gentle colors, cozy backyard workshop atmosphere, high quality render, no text, no letters, no captions"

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

gen p01 "rainy evening over a cozy backyard of a home workshop, grey-blue sky with soft rain clouds, rain drops falling from the roof edge, shiny puddles on the ground, a young girl with dark gathered hair holding a big umbrella on the veranda, a small cute robot cat with round antenna ears standing under the awning looking at the falling rain in wonder"
gen p02 "extreme close-up of a small cute robot cat face, two big round glossy lens-eyes reflecting falling rain drops and a grey-blue sky, curious amazed expression, antenna ears raised, soft rain bokeh in background"
gen p03 "bright sunny moment right after rain in the same backyard, a young girl with dark gathered hair closing a big umbrella, ground covered with sparkling puddles reflecting the blue sky and clouds, a small robot cat carefully peeking at a big puddle from a safe distance, wet leaves shining"
gen p04 "a small robot cat stepping into a big sparkling puddle frozen mid-step, beautiful ripple rings spreading around its paw, its antenna ears trembling, sky reflection broken by ripples, girl laughing softly in the background"
gen p05 "a small robot cat with its tail opened like a little hook catching a single falling water drop from the roof edge, the drop splashing into tiny glints, a girl placing a blank wooden signboard on a wooden workbench table with a magnifying glass, glass jars and a stack of ice cubes in a small plate, sunny wet backyard"
gen p06 "dreamy childlike imagination scene: a huge soft grey rain cloud in the sky above small houses being gently squeezed like a big sponge by two friendly oversized hands, drops of water falling down like rain, playful pastel illustration mood"
gen p07 "the girl pouring warm water from a kettle into a big clear glass jar standing on the workbench table, gentle wisps of steam rising from the jar, a small robot cat leaning very close to look, warm workshop light"
gen p08 "a big clear glass jar with warm water standing on the table, covered on top by a clear glass plate, no drops inside yet, tidy home experiment setup with a white paper sheet behind, calm focused mood"
gen p09 "the girl carefully placing a small metal plate with ice cubes on top of the glass jar, faint white mist forming inside the jar near the cold top, the robot cat watching very close with its nose almost touching the glass wall, warm dramatic light"
gen p10 "many small water drops sliding down the inner glass wall of the jar and falling from the cold plate like tiny rain, warm dramatic light through the glass, two curious faces of girl and robot cat watching the jar close, glowing droplets"
gen p11 "clean friendly science scheme on a soft wall shelf display: a small blue puddle at the bottom, smooth wispy arrows rising upward as invisible vapor, a cold zone at the top with tiny dust specks where small round droplets merge into bigger heavy drops, drops falling down as rain, playful small robot cat climbing into the scheme, abstract infographic, no words"
gen p12 "a wooden signboard standing on the workbench showing a glowing droplet symbol with smooth arrows rising on one side and heavy drops falling on the other side, soft blue glow, warm bokeh background"
gen p13a "close still life: a glass jar with tiny rain drops sliding on its inner wall on the table in the foreground, and a big real rain cloud sky seen through a large window in the background, matching grey-blue mood between the jar and the sky"
gen p13b "vast soft rain cloud sky filling most of the frame above the backyard right after rain, sun rays breaking through grey-blue clouds, sparkling wet drops everywhere, small silhouettes of the girl and the robot cat watching from below"
gen p14 "cozy evening backyard after rain: the robot cat nodding mechanically while telling a story, tiny digital glitch sparkles around its antenna ears, the girl listening kindly and nodding, wet leaves and puddles shining in warm evening light"
gen p15a "an open wooden drawer of a cabinet marked as special, inside lies a fluffy white mitten and a small clear glass vial with one round ice cube, through the window soft evening sky with first stars, gentle warm light, a wet umbrella hanging by the door"

echo "--- done ---"
ls *.png 2>/dev/null | wc -l
