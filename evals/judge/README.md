# Judge calibration set (QUICKSTART_MASTERPLAN §5.7)

`bad/<case>/` and `good/<case>/`: `sheet.png` (character reference), `location.png`,
`shot*.mp4` and `meta.json` (labels, descriptions, actions, why it is good/bad).

- `bad/paratha`: the first real free-tier run. Outfit changes between shots (shorts → trousers),
  shot 2 has an anime face, flat one-colour light. The v1 judge passed all three as green.
  The v2 judge must never mark these green (`LIVE_TESTS=1` test in apps/worker).

## Live tests
Tests that call real Gemini or any real provider only run with `LIVE_TESTS=1` (plus the key).
`pnpm test` uses fixtures and never spends quota.
