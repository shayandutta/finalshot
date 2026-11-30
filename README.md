# finalshot

**An AI filmmaking studio that checks its own work.** Give it a script or an idea and it plans the shots, generates
keyframes and video clips, then judges every shot against the characters and places it is supposed to show. Shots
that drift are rewritten and regenerated automatically before the film is cut, scored and finished.

![Four shots from one generated film: the same character, outfit and rainy night street across every shot](docs/images/shots.jpg)
<sub>Four shots from one generated film. The character, her coat and the street stay consistent from shot to shot.</sub>

![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Next.js](https://img.shields.io/badge/Next.js_15-000000?logo=nextdotjs&logoColor=white)
![NestJS](https://img.shields.io/badge/NestJS_11-E0234E?logo=nestjs&logoColor=white)
![PostgreSQL](https://img.shields.io/badge/PostgreSQL-4169E1?logo=postgresql&logoColor=white)
![Redis](https://img.shields.io/badge/BullMQ_+_Redis-DC382D?logo=redis&logoColor=white)
![Python](https://img.shields.io/badge/Python_(Modal_GPUs)-3776AB?logo=python&logoColor=white)

## Results

Measured on a fixed golden set of 12 film ideas, comparing saved runs before and after the pipeline work:

| Metric | Before | After |
|---|---|---|
| Shot checks passed | 30 / 82 (**37%**) | 112 / 127 (**88%**) |
| Plans that failed | 6 of 12 | **0 of 12** |
| Frozen "still" shots | 7 | **0** |
| Duplicate keyframes | 1 | **0** |
| Camera move kept as written | 3 / 10 | 6 / 10 |

## How it works

```
 idea / script
      │
      ▼
 ┌───────────┐   ┌──────────────┐   ┌───────────┐   ┌─────────┐   ┌─────────────┐   ┌────────────┐
 │ LLM plan  │──►│ shot graph   │──►│ keyframes │──►│  gate   │──►│ video clips │──►│ clip check │
 │ (agents)  │   │ (DAG, hashed)│   │           │   │ (judge) │   │             │   │  (judge)   │
 └───────────┘   └──────────────┘   └───────────┘   └─────────┘   └─────────────┘   └─────┬──────┘
                                          ▲                                                │ red
                                          └──────── rewrite prompt + regenerate (≤ 2) ◄────┘
      ▼ green / amber
 edit ─► sound ─► finish (24 fps, grade) ─► film + run report
```

1. **Plan.** LLM agents turn the script into characters, places and a shot list: camera, blocking, action,
   duration. Every reply is typed and validated; invalid replies are repaired automatically.
2. **Graph.** The film becomes a graph of character, location, keyframe and video nodes. Each node's output is
   content-hashed, so editing one character marks only its downstream shots stale, and undoing the edit reuses the
   old output.
3. **Generate.** Keyframes and clips are produced through whichever provider fits the budget, from free tiers to
   premium video models.
4. **Judge.** Vision models score frames for face, outfit and setting continuity (green / amber / red), plus
   on-screen text, product shots, realism and camera motion.
5. **Fix.** A planner rewrites the prompts of red shots and regenerates only those. Each shot gets at most two
   automatic fixes, then it is flagged for a human.
6. **Finish.** Clips are edited in shot order, scored with sound, interpolated to 24 fps and graded. The run report
   shows every shot's attempts, verdicts and cost.

## Engineering highlights

- **Typed LLM client** (`packages/llm`). Every call goes through `LlmClient.structured()`: JSON output validated with
  Zod, a repair loop on invalid replies, response cache, call log, per-project budget, quota backoff and secret
  redaction. Gemini and Claude transports, plus a fixture transport that runs the whole app offline.
- **Reliable job system.** The job row, an outbox row and a credit hold are written in one transaction. A relay moves
  them into BullMQ with `FOR UPDATE SKIP LOCKED`. Idempotency keys, retries with backoff and jitter, a sweeper for
  stuck jobs, and credits released on every failure.
- **Provider layer** (`packages/providers`). One adapter interface over Cloudflare Workers AI (FLUX.2 klein), fal
  (Seedance, Kling, MiniMax, lip sync), self-hosted GPU functions on Modal (Wan 2.2 video, camera control, audio,
  finishing) and a mock adapter that renders placeholder media with ffmpeg. Spend guards and circuit breakers on
  every paid call.
- **Live studio UI.** Next.js and React Flow canvas with live job status over Server-Sent Events, a chat-style
  quickstart, an editable storyboard, a film player and the run report.
- **Evals.** A golden set with saved baselines, labelled continuity cases to measure judge precision and recall, and
  a deterministic CI gate (typecheck plus unit tests in fixture mode) on every push. About 240 test files.

## Tech stack

| Layer | Tech |
|---|---|
| Web | Next.js 15, React 19, React Flow, Tailwind |
| API | NestJS 11, Server-Sent Events, Zod |
| Jobs | BullMQ workers on Redis, transactional outbox |
| Data | PostgreSQL with Prisma, MinIO / Cloudflare R2 object storage |
| AI | Gemini and Claude (planning, judging), FLUX.2, Seedance, Kling, MiniMax, Wan 2.2 |
| GPU | Python functions on Modal with a spend guard |
| Media | ffmpeg (assembly, frames, finishing) |
| Landing page | Next.js static export on Cloudflare Pages, D1 waitlist |

## Project structure

```
apps/web            studio: quickstart chat, storyboard, node canvas, film player, run report
apps/api            HTTP API, SSE events, admin and CMS
apps/worker         generation, continuity checks, assembly, sound, golden-set evals
apps/site           landing page (Cloudflare Pages)
packages/llm        LlmClient, prompts, judges
packages/providers  image, video and audio adapters
packages/shared     node-type rules, param schemas, DAG utils, content hashing
packages/db         Prisma schema, credits ledger, storage
modal/              GPU apps (Python)
evals/              golden ideas, judge calibration cases, eval scripts
docs/architecture   architecture diagrams (Excalidraw)
```

## Run it locally

Mock mode is free and needs no API keys. Requires Node 20.12+, pnpm 10, Docker and ffmpeg.

```bash
cp .env.example .env          # set PROVIDER_MODE=mock (LLM_PROVIDER=fixture is already the default)
docker compose up -d          # postgres :5433, redis :6379, minio :9000
pnpm install
pnpm db:migrate && pnpm db:seed
pnpm dev                      # web :3000, api :4000, worker
```

Open http://localhost:3000 → start a film → paste a script → **Break down** → edit the storyboard →
**Build canvas** → **Generate all**. Statuses update live. Edit a character and only its downstream shots turn stale.
Put `[fixture:red]` in a keyframe's action to watch a shot get flagged and fixed.

For real models, set `LLM_PROVIDER=gemini` and `PROVIDER_MODE=free` (Cloudflare and Modal) or `paid` (fal), with the
keys listed in `.env.example`.

## Tests

```bash
pnpm test         # all packages
pnpm typecheck
```

## Architecture

Diagrams for the system layers, database, AI agents, the film pipeline, the job lifecycle and uploads are in
[`docs/architecture`](docs/architecture/README.md). Open the `.excalidraw` file at excalidraw.com.

## Credits

The planner's prompt structure is partly adapted from [ViMax](https://github.com/HKUDS/ViMax) (MIT); see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). Only fictional characters are generated.
