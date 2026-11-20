# Mountain Wanderer (mountain-wanderer) · full

> make a girl stand in the middle of a misty landscape like this reference image uploaded. and a helical motion around the subject, where the subject would move slightly to look around like a wanderer. make it cinematic.

- 9:16, 10s, reference mountain-wanderer.jpg (location-composition)
- locks 3/13 · duplicate keyframes 3 · main-subject stills 1 · cost $0.37 · 9.8 min

## Ledger

| | check | detail |
|---|---|---|
| FAIL | Keyframes are 9:16 | s1 1024x576, s2 1024x576, s3 1024x576 |
| FAIL | Film is 9:16 | 832x480 |
| FAIL | Film at 720x1280 (modal:wan22) | film 832x480; clips s1 832x480, s2 1280x720, s3 1280x720 |
| PASS | Plan is 10s | 10s planned |
| PASS | Film is 10s | 10.17s |
| FAIL | No duplicate keyframes | s1~s2 0.98 DUPLICATE, s1~s3 0.98 DUPLICATE, s2~s3 0.99 DUPLICATE |
| FAIL | Main subject never a still | still: s1 (c1) |
| FAIL | Live shots at the model's native length (5 s on Wan 2.2) | s1 4.0s@24fps, s2 3.1s@16fps, s3 3.1s@16fps |
| FAIL | Camera &quot;helical&quot; carried verbatim | plan: no; video prompt: no |
| PASS | Action &quot;look around&quot; in the plan |  |
| FAIL | Reference photo used as an image (location-composition) | reference reached the pipeline as text only |
| FAIL | Every location/keyframe outdoor | refs/location_ref-l1.png: indoor, keyframes/s1.png: indoor, keyframes/s2.png: indoor, keyframes/s3.png: indoor |
| FAIL | Image judge green | shot_keyframe amber: realism 5/10 · Character is awkwardly composited onto windowsill instead of looking into canyon |

## Plan

- s1 · 4s · wide · ambient · The traveler stands motionless in the center of the frame, gazing out over the foggy expanse.
- s2 · 3s · medium · live · The traveler slowly turns her head to the left to inspect the distant ridge.
- s3 · 3s · close · live · The traveler shifts her weight and looks down into the deep canyon below.

## Prompts (every image/video job)

- **character_sheet** (cf:@cf/black-forest-labs/flux-2-klein-4b, 0 input images): Full-body 35mm photograph of one person standing alone, facing the camera, centred. Wanderer: A young female traveler standing on a cliff edge. Face: Oval face with sharp features and a neutral expression. Hair: Dark brown hair tied back in a messy low ponytail. Build: Slim build, medium height. Outfit: Dark grey waterproof hooded jacket zipped to the collar, black cargo trousers. Footwear: Brown leather hiking boots with thick rubber soles. Plain light-grey studio backdrop. one motivated key light with a contrasting cooler fill from a window or ambient source, soft natural shadows. natural skin texture with pores and small imperfections, stray hairs, fabric creases, a lived-in place with small everyday clutter, subtle film grain. The whole body is visible from head to shoes, arms relaxed at the sides. Exactly one person, shown once. No text, no labels, no other views or poses.
- **location_ref** (cf:@cf/black-forest-labs/flux-2-klein-4b, 0 input images): Candid 35mm film photograph of an empty place. Rocky Cliff: A high, jagged rock formation overlooking a vast, misty mountain canyon under an overcast, cool-toned sky. one motivated key light with a contrasting cooler fill from a window or ambient source, soft natural shadows. 35mm lens, deep but natural depth of field, off-centre framing on the rule of thirds with a slightly out-of-focus foreground element for depth. natural skin texture with pores and small imperfections, stray hairs, fabric creases, a lived-in place with small everyday clutter, subtle film grain. No people in the frame.
- **shot_keyframe** (cf:@cf/black-forest-labs/flux-2-klein-4b, 2 input images): Candid 35mm film photograph. wide shot. The traveler stands motionless in the center of the frame, gazing out over the foggy expanse. The person: Wanderer: A young female traveler standing on a cliff edge. Face: Oval face with sharp features and a neutral expression. Hair: Dark brown hair tied back in a messy low ponytail. Build: Slim build, medium height. Outfit: Dark grey waterproof hooded jacket zipped to the collar, black cargo trousers. Footwear: Brown leather hiking boots with thick rubber soles. Setting: Rocky Cliff: A high, jagged rock formation overlooking a vast, misty mountain canyon under an overcast, cool-toned sky. one motivated key light with a contrasting cooler fill from a window or ambient source, soft natural shadows. 35mm lens, deep but natural depth of field, off-centre framing on the rule of thirds with a slightly out-of-focus foreground element for depth. natural skin texture with pores and small imperfections, stray hairs, fabric creases, a lived-in place with small everyday clutter, subtle film grain. everyday behaviour as if filmed by a hidden camera, not looking into the lens.
- **shot_keyframe** (cf:@cf/black-forest-labs/flux-2-klein-4b, 2 input images): Candid 35mm film photograph. medium shot. The traveler slowly turns her head to the left to inspect the distant ridge. The person: Wanderer: A young female traveler standing on a cliff edge. Face: Oval face with sharp features and a neutral expression. Hair: Dark brown hair tied back in a messy low ponytail. Build: Slim build, medium height. Outfit: Dark grey waterproof hooded jacket zipped to the collar, black cargo trousers. Footwear: Brown leather hiking boots with thick rubber soles. Setting: Rocky Cliff: A high, jagged rock formation overlooking a vast, misty mountain canyon under an overcast, cool-toned sky. one motivated key light with a contrasting cooler fill from a window or ambient source, soft natural shadows. 50mm lens, shallow depth of field, off-centre framing on the rule of thirds with a slightly out-of-focus foreground element for depth. natural skin texture with pores and small imperfections, stray hairs, fabric creases, a lived-in place with small everyday clutter, subtle film grain. everyday behaviour as if filmed by a hidden camera, not looking into the lens.
- **shot_keyframe** (cf:@cf/black-forest-labs/flux-2-klein-4b, 2 input images): Candid 35mm film photograph. close shot. The traveler shifts her weight and looks down into the deep canyon below. The person: Wanderer: A young female traveler standing on a cliff edge. Face: Oval face with sharp features and a neutral expression. Hair: Dark brown hair tied back in a messy low ponytail. Build: Slim build, medium height. Outfit: Dark grey waterproof hooded jacket zipped to the collar, black cargo trousers. Footwear: Brown leather hiking boots with thick rubber soles. Setting: Rocky Cliff: A high, jagged rock formation overlooking a vast, misty mountain canyon under an overcast, cool-toned sky. one motivated key light with a contrasting cooler fill from a window or ambient source, soft natural shadows. 85mm lens, shallow depth of field, eyes in focus, off-centre framing on the rule of thirds with a slightly out-of-focus foreground element for depth. natural skin texture with pores and small imperfections, stray hairs, fabric creases, a lived-in place with small everyday clutter, subtle film grain. everyday behaviour as if filmed by a hidden camera, not looking into the lens.
- **shot_video** (still:ffmpeg, 1 input images): The traveler stands motionless in the center of the frame, gazing out over the foggy expanse. Natural, unhurried movement, realistic physics. Camera: slow steady dolly. Live-action footage, natural light.
- **shot_video** (modal:wan22, 1 input images): The traveler slowly turns her head to the left to inspect the distant ridge. Natural, unhurried movement, realistic physics. Camera: gentle handheld drift. Live-action footage, natural light.
- **shot_video** (modal:wan22, 1 input images): The traveler shifts her weight and looks down into the deep canyon below. Natural, unhurried movement, realistic physics. Camera: slow subtle push-in. Live-action footage, natural light.
