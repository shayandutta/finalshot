# Handoff for Claude Code on another machine

Read this first if you are working on a clone made **before 2026-11-30**.

## What changed (2026-11-30)

The repo is now **public** (recruiters read it), so it was cleaned up:

- `main` history was **rewritten** and force-pushed. Every commit has a new hash.
- All other branches and tags on GitHub were **deleted**. Only `main` exists.
- Internal notes were removed from the tree and from history: `CLAUDE.md`, `ROADMAP.md`, `SPEC*.md`,
  `VISUAL_PASS.md`, `PAID_MODELS.md`, `QUICKSTART_*.md`, `PRIVATE_BETA.md`, `docs/*.md` (status, plans,
  research, devlogs, old handoff), `out/spend/ledger.jsonl`, `infra/env/`, `scripts/auto-resume.sh`.
- Code comments no longer carry dated decision notes or links to those docs.
- The README was rewritten as a project overview.

A full backup of the old repo (every branch, tag and deleted file) is a git bundle on the owner's Mac.
Ask the owner if you need something from it; do not recreate the deleted docs in this repo.

## Sync an old clone (do this before anything else)

Do **not** push from an old clone: it would bring the deleted files and old branches back.

```bash
# simplest: fresh clone
git clone https://github.com/shayandutta/finalshot.git

# or, inside the old clone (throws away local commits and old branches; copy anything you need first)
git fetch origin --prune --prune-tags
git checkout main
git reset --hard origin/main
git branch | grep -v '^\* main$' | xargs -r git branch -D
git worktree prune
```

Unpushed work on an old branch: export it as a patch first (`git format-patch origin/main..<branch>`) and
apply it on the new `main` with `git am`.

## Keep it public-clean from now on

- Private notes, plans, status, spend logs and your own `CLAUDE.md` go in files that git ignores:
  `CLAUDE.md`, `notes/`, `docs/private/` and `out/` are in `.gitignore`.
- No personal emails, names in comments, account or project IDs, keys, or spend numbers in commits.
  Comments explain the code, not who decided it or when.
- Commit with the same author email as the existing commits (`git log -1 --format=%ae`).
- Work on short-lived branches and delete them after merging; keep `main` the only long-lived branch.
- Same rules as before: never edit `.env`, paid runs need the owner's explicit yes, fictional people only.
