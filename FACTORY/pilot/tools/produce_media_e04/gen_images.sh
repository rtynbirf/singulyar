#!/bin/bash
# Стиллы Э04 «Почему мяч подпрыгивает?» по сценарию E04-script-g06 (15 планов).
# Канон: реальные предметы (М-1), без текста в изображениях (текст накладываем сами),
# без формул и надписей; персонажи: ПОЯ (девочка) и ВОПРОСИК (кот-робот с ушами-антеннами).
# Сезон Э04: оттепель после снегопада — проталины, талые лужи, капель с крыши.
set -u
cd /home/z/my-project/scripts/e04_media/img

STYLE="soft 3D animated series still frame, warm cinematic lighting, gentle colors, cozy backyard workshop atmosphere with melting snow and thaw puddles, high quality render, no text, no letters, no captions"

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

gen p01 "late winter morning over a cozy backyard of a home workshop with melting snow, green-grey grass showing through grey slush and shallow thaw puddles, water dripping from the roof edge, a young girl with dark gathered hair stepping out of the veranda holding a bright red rubber ball, a small cute robot cat with round antenna ears following her down the steps, a fluffy white mitten drying near the wooden workbench and a small clear glass vial with one ice cube standing beside it"
gen p02 "extreme close-up of a small cute robot cat face, two big round glossy lens-eyes reflecting a bright red ball flying up and down mid-air, curious amazed expression, antenna ears raised, soft melting-snow bokeh in background"
gen p03 "the young girl with dark gathered hair placing a bright red rubber ball on a wooden workbench table next to a fluffy white mitten and a small clear glass vial with an ice cube, through the open door a big shallow thaw puddle sparkling in morning sun with light steam rising above it, gentle late winter light"
gen p04 "a bright red rubber ball splashing into a shallow thaw puddle with crown-shaped water splashes, a small robot cat mid-jump behind it with both front paws knee-deep in the puddle, water drops flying in a fan shape, surprised funny expression, melting snow yard in background"
gen p05 "a small robot cat with its tail opened like a little hook catching a bright red ball flying down from the porch steps and tossing it back, the ball bouncing along a trodden path, a girl placing a blank wooden signboard on a wooden workbench table with a tennis ball, a crumpled paper ball and a grey plasticine ball lined up on the edge, melting snow backyard"
gen p06 "dreamy childlike imagination scene: inside a big transparent red-tinted ball a tiny cheerful green grasshopper made of a coiled spring is kicking the ball from inside like a football player, the ball bouncing high above small houses, playful pastel illustration mood"
gen p07 "the girl squeezing a bright red rubber ball between both palms, a visible dent under her fingers on the ball surface, the ball slightly squished like soft rubber, determined kind expression, warm workshop light, wooden workbench with mitten and vial behind"
gen p08 "the girl dropping a bright red rubber ball from the same height above a wooden table, the ball bouncing up higher than a small metal ring marker standing on the table, a small robot cat measuring the bounce height with its raised paw, tidy home experiment setup, calm focused mood"
gen p09 "the girl in a determined pose with one finger pointing up, one arm bent like a hook, a small glow around her finger, on the table edge four items lined up: a bright red rubber ball, a small yellow-white tennis ball, a crumpled white paper ball and a grey plasticine ball, her other open palm hovering flat above them like a starter, warm dramatic workshop light"
gen p10 "drop test result on a wooden table: a bright red rubber ball caught mid-bounce high above the table, a small tennis ball bouncing lower, a crumpled paper ball lying flat where it fell, a grey plasticine ball squashed into a thick pancake shape, the girl and the small robot cat looking at each other with big surprised happy eyes"
gen p11 "clean friendly science scheme on a soft wall shelf display: on the left a bright red ball flattened on impact with arrows showing it squishing down and pushing back up, soft glow showing air inside like a little spring, on the right a grey plasticine pancake staying flat with a small dim arrow, a light ray going up from the ball, playful small robot cat climbing into the scheme, abstract infographic, no words"
gen p12 "a wooden signboard standing on the workbench showing a glowing bright red ball symbol with one arrow squishing down and one arrow bouncing up, gentle warm white glow, soft late winter bokeh background"
gen p13a "close still life: a thick grey plasticine pancake lying flat on the wooden table in the foreground next to a bright red rubber ball standing round and ready, a big window in the background showing a backyard with melting snow and thaw puddles, matching calm warm mood"
gen p13b "vast backyard filling most of the frame in gentle late afternoon light, melting snow with wide thaw patches and shallow puddles, a bright red rubber ball bouncing along a trodden path leaving small splash marks, soft grey-blue sky, small silhouettes of the girl and the robot cat watching from the veranda"
gen p14 "cozy evening backyard: the robot cat nodding mechanically while telling a story, tiny digital glitch sparkles around its antenna ears, the girl listening kindly and nodding, melting snow and dripping roof in warm evening light, frosty window glowing behind them"
gen p15a "an open wooden drawer of a cabinet marked as special, a bright red rubber ball moved aside revealing a soft translucent air balloon with a thin string lying inside the drawer, through the window soft evening sky with last melting snow and roof dripping, gentle warm light, a fluffy white mitten lying by the door"

echo "--- done ---"
ls *.png 2>/dev/null | wc -l
