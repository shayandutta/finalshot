# finalshot

An AI filmmaking studio that turns a script or an idea into a finished short film, and **checks its own work**:
every keyframe and clip is judged against the characters and places it should match, and drifted shots are
rewritten and regenerated automatically before the film is assembled.

```
idea / script ─► plan (LLM agents) ─► shot graph (DAG) ─► keyframes ─► gate ─► video clips ─► clip check
                                                              ▲                                  │
                                                              └──── fix drifted shots (≤ 2 rounds) ◄┘
                                                       ─► edit ─► sound ─► finish (24 fps, grade) ─► film
```

**Result on the golden set (12 fixed ideas, saved runs):** shot checks passed went from **37% to 88%**
(30/82 → 112/127), plans that failed from 6 of 12 to 0 of 12, duplicate keyframes and frozen "still" shots to zero.

## What's interesting in here

- **Typed LLM pipeline.** `packages/llm`: every model call goes through `LlmClient.structured()`: JSON output,
  validated with Zod, an automatic repair loop on invalid replies, response cache, call log, per-project budget,
  quota handling with backoff, and secret redaction. Gemini and Claude transports, plus a fixture transport so
  the whole app runs offline at $0.
- **LLM-as-judge quality gates.** Vision judges score every frame for face, outfit and setting continuity
  (green / amber / red), plus checks for on-screen text, product shots, realism and camera moves. A planner
  rewrites the prompts of red shots; each shot gets at most two automatic fixes.
- **Reliable job system.** A job row, an outbox row and a credit hold are written in one transaction; a relay moves
  them into BullMQ (`FOR UPDATE SKIP LOCKED`); idempotency keys, retries with backoff, a sweeper for stuck jobs,
  and credits released on any failure.
- **Incremental regeneration.** The film is a graph of character, location, keyframe and video nodes with content
  hashes. Editing a node marks only its downstream nodes stale; undoing the edit reuses the old output.
- **Many model providers behind one interface.** `packages/providers`: Cloudflare Workers AI (FLUX.2 klein),
  fal (Seedance, Kling, MiniMax, lip sync), self-hosted GPU functions on Modal (Wan 2.2 video, camera control,
  audio, finishing), and a mock adapter that renders placeholder media with ffmpeg. Spend guards and circuit
  breakers on every paid call.
- **Evals.** A golden set of ideas with saved baselines, labelled continuity cases for judge precision/recall, and
  a deterministic CI gate (typecheck + unit tests in fixture mode) on every push. ~240 test files.

## Stack

TypeScript monorepo (pnpm): **Next.js** + React Flow canvas (`apps/web`), **NestJS** API with SSE
(`apps/api`), **BullMQ** workers (`apps/worker`), **Postgres** + Prisma, **Redis**, **MinIO** / R2 object storage,
**ffmpeg**. GPU functions in Python on **Modal** (`modal/`). Landing page on Cloudflare Pages (`apps/site`).

```
apps/web            Next.js studio: chat quickstart, storyboard, node canvas, film player, run report
apps/api            NestJS HTTP API, SSE events, admin/CMS
apps/worker         generation, continuity checks, assembly, sound, golden-set evals
apps/site           static landing page (Cloudflare Pages + D1 waitlist)
packages/llm        LlmClient (structured output, repair loop, budget), prompts, judges
packages/providers  image/video/audio adapters (Cloudflare, fal, Modal, mock)
packages/shared     node-type rules, param schemas, DAG utils, content hashing (browser-safe)
packages/db         Prisma schema, credits ledger, storage
modal/              GPU apps (Wan 2.2, camera control, audio, finishing) with a spend guard
evals/              golden ideas, judge calibration cases, eval scripts
```

Architecture diagrams (layers, database, AI agents, film pipeline, job lifecycle):
[`docs/architecture`](docs/architecture/README.md).

## Run it locally (mock mode, free, no API keys)

Needs Node ≥ 20.12, pnpm 10, Docker and ffmpeg.

```bash
cp .env.example .env          # then set PROVIDER_MODE=mock (LLM_PROVIDER=fixture is the default): fully offline
docker compose up -d          # postgres :5433, redis :6379, minio :9000
pnpm install
pnpm db:migrate && pnpm db:seed
pnpm dev                      # web :3000, api :4000, worker
```

Open http://localhost:3000, start a film, paste a script, **Break down** → edit the storyboard → **Build canvas** →
**Generate all**. Statuses update live; edit a character and only its downstream shots turn stale.
Put `[fixture:red]` in a keyframe action to watch a shot get flagged and fixed.

For real models, set `LLM_PROVIDER=gemini` and `PROVIDER_MODE=free` (Cloudflare) or `paid` (fal) with the keys
listed in `.env.example`.

## Test

```bash
pnpm test        # all packages
pnpm typecheck
```

## Credits

Planner prompt structure partly adapted from [ViMax](https://github.com/HKUDS/ViMax) (MIT); see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Only fictional characters are generated.
