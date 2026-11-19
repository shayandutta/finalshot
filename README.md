# frameloop

A small AI filmmaking studio with a **verify-and-fix loop**: script → shot list → canvas (DAG) → generate → continuity check → fix drifted shots → final film. See [SPEC.md](SPEC.md), [SPEC_ADDENDUM.md](SPEC_ADDENDUM.md) (free stack) and [SPEC_ADDENDUM_2.md](SPEC_ADDENDUM_2.md) (Glass theme, CMS, live pipeline). Precedence: addendum 2 > addendum 1 > SPEC.

From Milestone 3 on, everything runs on free tiers: the claim is **fewer drifted shots thanks to the check-and-fix loop**, not better raw video than commercial tools.

## Status

| Milestone | What | State |
|---|---|---|
| 0 | Monorepo, docker-compose, Prisma schema + migration | done |
| 1 | `packages/shared`: DAG utils, stable JSON, content hash + tests | done |
| 2 | Graph API: projects, nodes, edges, PATCH with stale marking + cost preview | done |
| 3 | Credits ledger, jobs, outbox, BullMQ, mock adapters, generation worker, sweeper | done |
| 4 | SSE realtime + React Flow canvas (live status, previews, inspector, generate) | done |
| 5 | `packages/llm` (Gemini + fixture, repair loop, budget) + Quickstart | done |
| 6 | Continuity checker (frames, DAG references, cache, verdicts, badges) | done |
| 7 | Fix drifted shots (planner, cost preview, confirm, max 2 rounds) | done |
| 8 | Assembly + film player + run report | done |
| 9a | Cloudflare Workers AI images (FLUX.2 klein) + daily neuron budget | done |
| 9b | Kaggle video (Wan 2.2 TI2V-5B notebook), batches, GPU-minutes budget, one-run lock | done |
| 10 | Evals: `pnpm eval:shotlist`, `eval:continuity`, `compare -- --a --b`, `eval:samples` (see evals/README.md) | done |
| 12 | CMS backend + admin auth (argon2, sessions, roles, rate limit, audit log, presigned uploads + ffmpeg media processing); minimal /admin | done |
| 11 | Glass theme (tokens, 3 glass depths + fallbacks, X-ray toggle, quota chips) across all app screens | done |
| 14 (static) | Landing page at `/` per VISUAL_PASS.md (media slots + placeholders, copy in `apps/web/content/landing.ts`, Zod schemas in `packages/shared/src/cms.ts`); studio at `/studio` | done |

## Prerequisites

- Node ≥ 20.12, pnpm 10
- Docker (for Postgres, Redis, MinIO)
- ffmpeg on your PATH (used from Milestone 3)

## Run it

```bash
cp .env.example .env          # then fill in keys later (not needed for mock mode)
docker compose up -d          # postgres :5433, redis :6379, minio :9000 (console :9001)
pnpm install                  # also generates the Prisma client
pnpm db:migrate               # applies migrations
pnpm db:seed                  # dev user + 1000 credits
pnpm dev                      # builds packages, then starts web :3000, api :4000, worker
```

Check: `curl localhost:4000/health` → `{"ok":true}`; worker logs `worker ready`.

## Try it in the browser (mock mode, free)

**From a script (Quickstart):** name a film → **New film** → paste a script → tick *These characters are fictional* →
**Break down** → edit the storyboard cards (camera, cast chips, location, duration, order) → **Build canvas** → **Generate all**.
With `LLM_PROVIDER=fixture` (default) every script returns the same sample shot list, with zero API calls.

**By hand:**

1. Open http://localhost:3000, name a film, **New film**, then **Back to canvas**.
2. On the canvas, use the top-left bar to add **Character**, **Location**, two **Keyframes**, two **Shot videos**.
3. Drag from a node's right handle to another node's left handle: character → keyframe, location → keyframe, keyframe → shot video. Invalid links are refused.
4. Click a node to edit it in the inspector (right). Put `[fail]` in a keyframe action to see a failure + credit refund.
5. **Generate all**: watch statuses go queued → running → done live, with previews (hover a video to play it).
6. Edit the character and **Save**: its downstream nodes turn dashed amber (stale). **Regenerate stale** redoes only those.

Select a node or edge and press Backspace to delete it. Media files are also visible in MinIO at http://localhost:9001 (minioadmin / minioadmin).

> Postgres is mapped to **5433** on the host so it does not clash with a local Postgres on 5432.

## Test

```bash
pnpm test                              # all packages
pnpm --filter @frameloop/shared test   # DAG, stableJson, hash
pnpm --filter @frameloop/db test       # credits ledger
pnpm --filter @frameloop/api test      # graph integration test
pnpm --filter @frameloop/worker test   # outbox relay (SKIP LOCKED)
pnpm --filter @frameloop/llm test      # structured() repair loop, budget hook, redaction
pnpm --filter @frameloop/providers test  # Cloudflare adapter (fake fetch) + neuron budget (Redis)

# end to end, mock mode (start api + worker first: pnpm dev)
pnpm --filter @frameloop/api e2e:m3
```

DB tests (needs `docker compose up`) use a separate `frameloop_test` database, migrated automatically.

## API (so far)

Every request needs `Authorization: Bearer $DEV_API_TOKEN` (except `/health`).

```bash
A='Authorization: Bearer dev-token'; J='Content-Type: application/json'
curl -H "$A" -H "$J" -d '{"title":"My film"}' localhost:4000/projects
curl -H "$A" localhost:4000/projects/<projectId>
curl -H "$A" -H "$J" -d '{"type":"character_sheet","params":{"description":"red jacket"}}' localhost:4000/projects/<projectId>/nodes
curl -H "$A" -H "$J" -d '{"fromNodeId":"<a>","toNodeId":"<b>"}' localhost:4000/edges
curl -X PATCH -H "$A" -H "$J" -d '{"params":{"description":"blue jacket"}}' localhost:4000/nodes/<nodeId>
```

```bash
curl -X POST -H "$A" -H "Idempotency-Key: $(uuidgen)" localhost:4000/nodes/<nodeId>/generate          # 202 { jobId }
curl -X POST -H "$A" -H "Idempotency-Key: $(uuidgen)" "localhost:4000/projects/<id>/regenerate-stale"  # ?scope=all also does idle/failed
curl -H "$A" localhost:4000/credits
```

Also: `DELETE /nodes/:id`, `DELETE /edges/:id`, `GET /projects/:id/events` (SSE, `?token=`), `GET /media/<key>` (302 to MinIO).

`PATCH /nodes/:id` returns `{ node, newlyStale, staleNodeIds, estimatedCredits }`. A node becomes `stale` only if it
has an output whose hash no longer matches; undoing an edit flips it back to `succeeded` (output reused).

## Using Gemini (free tier) instead of fixtures

1. Create a key in Google AI Studio. Copy the exact model ids you want from AI Studio (don't guess them).
2. In `.env`: `LLM_PROVIDER=gemini`, `GEMINI_API_KEY=...`, `GEMINI_TEXT_MODEL=...`, `GEMINI_VISION_MODEL=...`
3. Restart `pnpm dev`. Only send fictional content: the free tier may use prompts to improve Google's products.

Rate limits (429) are retried with exponential backoff + jitter; if the quota is still exhausted the API answers
`429 { message: "Free daily limit reached, resumes after reset" }`. Every call is logged in the `LlmCall` table;
a project stops calling the LLM once it reaches `MAX_LLM_SPEND_USD` (free tier = $0, so this only matters with pricing set).

Fixtures live in `fixtures/llm/<purpose>/`. Put `[fixture:invalid-first]` in a script to watch the repair loop fix a broken reply.

## Continuity checks (Milestone 6)

Every shot video that finishes is checked automatically: ffmpeg grabs frames at 25% and 75%, the worker walks the
graph up to the shot's character sheet(s) and location, and one vision call per shot returns a verdict per frame.
The badge on the video node is **green** (face ≥ 8, outfit + setting match), **amber** (face 6–7.9 or one mismatch)
or **red**; hover it for the reason. The inspector shows the judged frames and a **Re-check** button.

Identical frames + references + prompt version hit the cache: no new LLM call. In fixture mode every shot is green;
put `[fixture:red]` or `[fixture:amber]` in a keyframe's action to simulate drift.
If the free Gemini quota runs out, the check waits (`waiting_quota`) and retries 30 minutes later.

## Fix drifted shots (Milestone 7)

**Fix drifted shots (N)** in the top bar: the planner rewrites the keyframe prompt of every red shot, and a dialog shows
old → new prompt, why, and the credit cost. **Regenerate** applies it: only those keyframes + videos regenerate and get
re-checked; green shots are untouched. Each shot gets at most 2 automatic fixes, then it shows **needs manual edit**
(editing the keyframe by hand resets the count). API: `POST /projects/:id/fix-drifted` (preview) and
`?confirm=true` with `Idempotency-Key` + `{ shots: [{ keyframeNodeId, newPrompt }] }`.
Fixtures: `[fixture:red]` gets fixed to green; `[fixture:stubborn]` stays red to show the round limit.

## Film and run report (Milestone 8)

**Assemble film** (top bar, or Generate on the Final film node) joins the shot videos in shot order: every clip is
normalised to 832×480, 24fps, H.264 + silent AAC, then concatenated. It costs 1 credit and waits for unfinished shots.
**Film** opens the player with a shot strip (continuity colour per shot, click to jump, "open on canvas").
**Report** (`GET /projects/:id/report`) shows every shot's attempts, continuity history, fix rounds and credits, plus
the north-star metric **regenerations per accepted shot** = (successful video generations − accepted shots) ÷ accepted
shots, where accepted = current verdict green or amber.

## Free mode: Cloudflare images (Milestone 9a)

Set in `.env`: `PROVIDER_MODE=free`, `CF_ACCOUNT_ID`, `CF_API_TOKEN` (Workers AI read+edit), optionally
`CF_DAILY_NEURON_BUDGET` (default 9000 of the free 10,000/day). Restart **every** worker (`pnpm dev`): workers share one
queue, so a worker still in mock mode will pick up and fail Cloudflare jobs.

- New image nodes (character, location, keyframe) use `cf:@cf/black-forest-labs/flux-2-klein-4b`; existing nodes keep
  their model. Videos stay mock until 9b.
- Keyframes send up to 4 reference images (characters first, then location), shrunk to ≤ 512×512, as multipart
  `input_image_0..3`.
- Each call reserves its estimated neurons in Redis first (26.05 per output 512² tile + 5.37 per reference; ~52 for a
  character sheet). Over the budget, or a Cloudflare 429 → `waiting_quota`, resumes after 00:05 UTC. `GET /usage` shows today's count.

## Free mode: Kaggle video (Milestone 9b)

One-time setup: Kaggle account → verify phone (GPU + internet) → Settings → API → **Generate New Token**. In `.env`:
`KAGGLE_USERNAME`, `KAGGLE_KEY` (or `KAGGLE_API_TOKEN`; new `KGAT_…` tokens and legacy keys both work),
`KAGGLE_DATASET_SLUG=<user>/frameloop-inputs` (a **private** dataset), `KAGGLE_KERNEL_SLUG=<user>/frameloop-video`.
Install the CLI locally (nothing global): `python3 -m venv .venv-kaggle && .venv-kaggle/bin/pip install kaggle six`.

How a run works: shot videos wait as "waiting for the next Kaggle run" → the worker's batcher (every
`KAGGLE_POLL_SECONDS`) takes up to `KAGGLE_MAX_SHOTS_PER_RUN` ready shots of one project → uploads `manifest.json` +
keyframes as a new dataset version → pushes `kaggle/frameloop_video.ipynb` (private, T4 GPU, internet) → polls → downloads
the clips into MinIO → jobs succeed (credits captured) and go to the continuity checker. One run per account (Redis lock);
GPU minutes per ISO week are counted and capped by `KAGGLE_WEEKLY_GPU_MINUTES_BUDGET` (`GET /usage`).

Expect it to be slow: each run downloads the 34 GB model and a T4 takes minutes per clip. `KAGGLE_SMOKE=true` makes
~0.7s clips with 12 steps for quick end-to-end tests; normal clips are capped at `KAGGLE_MAX_CLIP_SECONDS` (3).

## How generation works (Milestone 3)

1. API: job row + outbox row + credit **hold**, in one transaction → `202 { jobId }`. Same `Idempotency-Key` → same job.
2. Worker outbox relay moves rows into BullMQ (`FOR UPDATE SKIP LOCKED`, BullMQ jobId = DB job id).
3. Generation worker waits for parents, submits to the adapter, polls with backoff + jitter, copies the output into MinIO, **captures** credits.
4. Permanent error, or 3 failed attempts → `failed` + **release** (you never pay for a failure). Sweeper re-polls jobs running > 15 min.

Mock mode (`PROVIDER_MODE=mock`) renders placeholder PNG/MP4s with local ffmpeg (~3s). Put `[fail]` in a prompt to force a failure.
If your ffmpeg has `drawtext` (freetype), the prompt is written on the image too.

## Layout

```
apps/web       Next.js + React Flow canvas (Darkroom tokens in app/globals.css)
apps/api       NestJS HTTP API + SSE + webhooks
apps/worker    BullMQ workers
packages/db    Prisma schema + client, seed, .env loader, credits ledger, project hashes, MinIO storage
packages/shared  node-type rules, param schemas, cost table, request schemas, stableJson, DAG utils (browser-safe) + content hash ("@frameloop/shared/hash", Node only)
packages/providers  ProviderAdapter interface, mock + Cloudflare adapters, neuron budget, registry
packages/llm   LlmClient.structured(): JSON + Zod + repair loop; Gemini and fixture transports; prompts/
```

`packages/db` is an addition to the SPEC layout: both api and worker need the same Prisma client, so it lives in one package.
