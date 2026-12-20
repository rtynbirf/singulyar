#!/bin/bash
# Стиллы Э01 «Почему небо голубое?» по сценарию E01-script-g06 (15 планов).
# Канон: реальные предметы (М-1), без текста в изображениях (текст накладываем сами),
# без формул и надписей; персонажи: ПОЯ (девочка) и ВОПРОСИК (кот-робот с ушами-антеннами).
set -u
cd /home/z/my-project/scripts/e01_media/img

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

gen p01 "sunset over a cozy backyard of a home workshop, deep red-orange sky with jam-like clouds, long shadow of an old tree over a wooden workbench veranda, a small cute robot cat with round antenna ears standing on the veranda looking up at the sky in wonder, gentle wind"
gen p02 "extreme close-up of a small cute robot cat face, two big round glossy lens-eyes reflecting the red-orange sunset sky, curious amazed expression, antenna ears raised"
gen p03 "bright sunny morning in the same backyard, a young girl with dark gathered hair in warm yellow overalls launching a fountain of iridescent soap bubbles from a bubble wand, rainbow bubbles rising toward the blue sky, a small robot cat running beneath them trying to catch bubbles with its antenna ears"
gen p04 "the biggest iridescent soap bubble bursting over a small puddle near a veranda, tiny rainbow film splashes in the air, a small robot cat stepping into the puddle frozen mid-step, its antenna ears trembling, girl laughing in soft background"
gen p05 "a small robot cat with its tail opened like a little hook catching the last floating soap bubble, the bubble popping into faint film glints, a girl placing a blank wooden signboard on a wooden workbench table with a magnifying glass, magnets and glass cups, sunny morning"
gen p06 "dreamy childlike imagination scene: the sky itself as a huge glass of lemonade standing above houses, a soft cloud shaped like a drinking straw, the sun as a lemon slice, playful pastel illustration mood"
gen p07 "the girl holding up a tall glass of clean water on the workbench table, sunlight passing through the glass making a soft light patch, a small robot cat leaning to look, warm workshop light"
gen p08 "a flashlight on a small stand shining a white beam of light through a glass of clean water onto a white paper sheet on the table, the light spot on paper stays white, tidy experiment setup, calm focused mood"
gen p09 "the girl carefully dripping one drop of milk from a small bottle into the glass of water, the water turning slightly cloudy, the robot cat watching very close with its nose almost touching the glass"
gen p10 "flashlight beam passing through the cloudy milky glass of water and landing on the white paper as a glowing red-orange sunset-colored spot, warm dramatic light, two curious faces of girl and robot cat close to the paper"
gen p11 "clean friendly science scheme on a soft wall shelf display: one sun beam fan-splitting into smooth rainbow-colored waves of different length, small round molecule balls scattering short blue waves sideways filling a patch of sky, playful small robot cat climbing into the scheme, abstract infographic, no words"
gen p12 "a wooden signboard standing on the workbench showing a glowing smooth wave symbol splitting into scattered arrows pointing sideways, soft blue glow, warm bokeh background"
gen p13a "close still life: a glass of milky water with a red-orange beam of light on a white paper beside it in the foreground, and the real red-orange sunset seen through a big window in the background, matching colors between the glass and the sky"
gen p13b "vast red-orange sunset sky filling most of the frame above the backyard, huge warm gradient of orange pink and gold, small silhouettes of the girl and the robot cat watching from below"
gen p14 "cozy evening backyard: the robot cat nodding mechanically while telling a story, tiny digital glitch sparkles around its antenna ears, the girl listening kindly and nodding, warm evening light"
gen p15a "an open wooden drawer of a cabinet marked as special, inside lies a bright umbrella decorated with round rain drops, through the window soft grey clouds gathering in the sky, a soap bubble fountain jug standing by the workbench, gentle evening light"

echo "--- done ---"
ls *.png 2>/dev/null | wc -l
