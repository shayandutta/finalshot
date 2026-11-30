# Judge calibration set (QUICKSTART_MASTERPLAN §5.7)

`bad/<case>/` and `good/<case>/`: `sheet.png` (character reference), `location.png`,
`shot*.mp4` and `meta.json` (labels, descriptions, actions, why it is good/bad).

- `bad/paratha`: the first real free-tier run. Outfit changes between shots (shorts → trousers),
  shot 2 has an anime face, flat one-colour light. The v1 judge passed all three as green.
  The v2 judge must never mark these green (`LIVE_TESTS=1` test in apps/worker).

## Live tests
Tests that call real Gemini or any real provider only run with `LIVE_TESTS=1` (plus the key).
`pnpm test` uses fixtures and never spends quota.

## Regressions (Phase 3 review, 2026-11-22)
`regressions/<idea>/`: real keyframes from the 2026-11-21 storyboard run (our own generated, fictional
images, downscaled to 768 px wide), their references and the previous shot the gate would attach.
`regressions/meta.json`: each case's plan params, refs, and what it must fail and why:
- gaze (a stare into the lens): ridge-dawn s3, gallery-anywhere-door sh7, paratha sh3 (DISPUTED: at
  full size Arthur's pupils point upward, as his plan asks; recorded, not asserted, until the owner decides)
- hero-object count (two red doors, one planned): gallery-anywhere-door sh2, sh4
- ground under a wide keyframe (a flat ice slab under "a steep, jagged mountain ridge"): ridge-dawn s1
- sameLight vs the previous shot: ridge-dawn s1->s2 (blue dusk -> day), s2->s3 (cool -> warm golden;
  note the s3 plan itself asks for the sunlight to reach her face)

LIVE only (free Gemini, 14 calls a run): `LIVE_TESTS=1 GEMINI_API_KEY=... pnpm --filter @frameloop/worker exec
vitest run src/continuity/regressions.real.test.ts` (unset ANTHROPIC_API_KEY). Results land in
`out/judge-regressions/<time>.json`. Gaze is asserted on gemini-3.5-flash and -lite, the rest on flash.
