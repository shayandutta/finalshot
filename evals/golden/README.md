# Golden set (ROADMAP.md §3)

`ideas.json`: the fixed ideas the pipeline is judged on (fictional people only, no minors).
Each idea: prompt text, aspect, duration, optional reference image (+ its role), and the
**locks**: instructions the film must honour (camera words verbatim, indoor/outdoor, actions,
wardrobe, main subject live).

`kind: "gallery"` ideas describe, in our own words, the same kind of scene as a video Shayan
uploaded by hand from a public gallery (Keyframe / Higgsfield) to /admin/golden. Those uploads
are private to /admin/golden.

- `pnpm golden` (default `--keyframes-only`, $0): plan + references + keyframes for every idea.
- `pnpm golden --full --yes`: films too (paid, Modal). Only at phase gates, with Shayan's yes.
- `pnpm golden --only paratha,candle`, `--save-baseline`, `--analyze <projectId> --idea <id>`.

Output: `out/golden/<run>/` (index.html, one folder per idea: run.json, ledger, keyframes,
clips, contact sheets). `fixtures/`: saved runs used as regression tests.
