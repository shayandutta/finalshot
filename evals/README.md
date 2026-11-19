# Evals (SPEC §11)

| Command | What it measures |
|---|---|
| `pnpm eval:shotlist` | Quickstart on every `scripts/*.txt`: first-try schema pass rate, first-try referential-check pass rate, final success after the repair loop, repairs used |
| `pnpm eval:continuity` | The checker on labelled cases in `continuity/good/<case>/` and `continuity/drifted/<case>/`: precision and recall for **red**, confusion matrix, average sameFace per label |
| `pnpm compare -- --a <folder> --b <folder>` | The checker on two sets of clips (e.g. another tool vs frameloop): drifted shots per set and average sameFace |
| `pnpm eval:samples` | Writes a small **synthetic** smoke set (colour cards) so the commands run end to end |

A case / set folder holds `sheet*.png` (character sheet), optional `location.png`, optional
`meta.json` (`{ "characters": ["…"], "location": "…", "action": "…" }`) and the clip(s) as `.mp4`.

Results are printed and saved as JSON in `results/`. With `LLM_PROVIDER=fixture` the replies are canned and the
numbers mean nothing: set `LLM_PROVIDER=gemini` for real measurements. Use only fictional characters.
