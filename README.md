# frameloop

A small AI filmmaking studio with a **verify-and-fix loop**: script → shot list → canvas (DAG) → generate → continuity check → fix drifted shots → final film. See [SPEC.md](SPEC.md).

## Status

| Milestone | What | State |
|---|---|---|
| 0 | Monorepo, docker-compose, Prisma schema + migration | done |
| 1 | `packages/shared`: DAG utils, stable JSON, content hash + tests | done |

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
```

## Layout

```
apps/web       Next.js + React Flow canvas
apps/api       NestJS HTTP API + SSE + webhooks
apps/worker    BullMQ workers
packages/db    Prisma schema, client, seed, .env loader
packages/shared  stableJson, DAG utils (browser-safe) + content hash ("@frameloop/shared/hash", Node only)
packages/providers, llm   (filled in later milestones)
```

`packages/db` is an addition to the SPEC layout: both api and worker need the same Prisma client, so it lives in one package.
