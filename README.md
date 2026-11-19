# frameloop

A small AI filmmaking studio with a **verify-and-fix loop**: script → shot list → canvas (DAG) → generate → continuity check → fix drifted shots → final film. See [SPEC.md](SPEC.md).

## Status

| Milestone | What | State |
|---|---|---|
| 0 | Monorepo, docker-compose, Prisma schema + migration | done |
| 1 | `packages/shared`: DAG utils, stable JSON, content hash + tests | done |
| 2 | Graph API: projects, nodes, edges, PATCH with stale marking + cost preview | done |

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

Check: `curl localhost:4000/health` → `{"ok":true}`; open http://localhost:3000; worker logs `worker ready`.

> Postgres is mapped to **5433** on the host so it does not clash with a local Postgres on 5432.

## Test

```bash
pnpm test                              # all packages
pnpm --filter @frameloop/shared test   # DAG, stableJson, hash
pnpm --filter @frameloop/api test      # graph integration test (needs docker compose up)
```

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

`PATCH /nodes/:id` returns `{ node, newlyStale, staleNodeIds, estimatedCredits }`. A node becomes `stale` only if it
has an output whose hash no longer matches; undoing an edit flips it back to `succeeded` (output reused).

## Layout

```
apps/web       Next.js + React Flow canvas
apps/api       NestJS HTTP API + SSE + webhooks
apps/worker    BullMQ workers
packages/db    Prisma schema, client, seed, .env loader
packages/shared  node-type rules, param schemas, cost table, request schemas, stableJson, DAG utils (browser-safe) + content hash ("@frameloop/shared/hash", Node only)
packages/providers, llm   (filled in later milestones)
```

`packages/db` is an addition to the SPEC layout: both api and worker need the same Prisma client, so it lives in one package.
