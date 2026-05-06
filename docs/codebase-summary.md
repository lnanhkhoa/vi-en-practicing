# Codebase Summary

Localhost Vietnamese → English translation practice tool. Single-user, no auth. Postgres-backed sentence pool fronts a z.ai LLM so "next sentence" is a sub-50ms DB lookup; the LLM only runs in batches when the pool drains.

## Top-Level Layout

```
writing/
├── server/                      # Bun.serve backend (TypeScript) on :3000
│   ├── index.ts                 # HTTP entrypoint: routes, CORS, dispatch, request log
│   ├── pool.ts                  # Pool manager: quickfill (cold) + background batch (warm)
│   ├── zai.ts                   # z.ai chat client (single + batch + streaming) + fast-grade
│   ├── store.ts                 # Thin facade re-exporting db/repo
│   ├── types.ts                 # Shared types (Sentence, Attempt, PoolKey, AiTiming, …)
│   ├── db/
│   │   ├── client.ts            # pg.Pool + Drizzle instance (singleton, lazy)
│   │   ├── schema.ts            # sentences + attempts + pool_locks tables
│   │   └── repo.ts              # Sentence/attempt + pool ops + advisory lock helpers
│   └── __tests__/               # routes.test.ts, repo.test.ts, pool.test.ts, setup.ts
├── web/                         # Vite + React + TS + Tailwind v4 + shadcn/ui on :5173
│   └── src/
│       ├── App.tsx              # State machine (idle → generating → answering → grading → graded)
│       ├── api.ts               # Typed fetch + SSE consumer + roundtrip timing
│       ├── types.ts             # Mirror of server types
│       └── components/          # Controls, SentenceCard, ChipBoard, FreeType, Feedback, TimingBadge, ThemeToggle, ui/*
├── drizzle/                     # Generated SQL migrations (committed)
├── plans/                       # Per-feature plan folders (one per dated initiative)
├── docs/                        # This documentation
├── data/                        # Legacy JSON store (no longer read; gitignored)
├── drizzle.config.ts
├── package.json                 # Bun runtime; deps: drizzle-orm, pg
└── tsconfig.json
```

## Runtime Flow

| Trigger | Path |
|---------|------|
| User clicks Generate | `App.handleGenerate` → `api.nextSentence` → `GET /api/next-sentence` → `pool.ensurePool` (refill if cold/low) → `repo.pickNextForPool` (atomic `FOR UPDATE SKIP LOCKED`) → JSON |
| User submits answer | `App.handleSubmit` → `api.gradeStream` → `POST /api/grade-stream` (SSE) → `tryFastGrade` (exact-match shortcut) ?? `zai.gradeAnswerStream` → `recordAttempt` + lifecycle update |
| Verdict applied | `correct` → `markPassed` (sentence drops out of pool); else → `bumpWrongAttempt` (recycles after 3 wrongs) |
| Pool refill | Cold key: `quickfillEmpty` streams 1 sentence, then bg batch fills `POOL_SIZE - 1`. Warm + below watermark: `refillBackground` runs detached. Both serialized by `pool_locks` advisory row with TTL reclaim. |

## HTTP API

| Method | Path | Purpose |
|--------|------|---------|
| GET  | `/api/health`         | Liveness `{ok:true}` |
| GET  | `/api/next-sentence`  | `?level=&topic=&length=` → next pickable sentence; blocks on cold-pool refill |
| POST | `/api/grade`          | `{id, user_answer}` → grade + mistakes + alternatives + reference + timing |
| POST | `/api/grade-stream`   | Same as `/api/grade` but SSE (`started` → `done` / `error`) |
| GET  | `/api/attempts`       | `?sentenceId=<uuid>&limit=N` → recent attempts for one sentence |

CORS allows only `http://localhost:5173`.

## Database (Postgres + Drizzle)

- **`sentences`** — `id`, `vn`, `vn_hash` (UNIQUE), `reference_en`, `chips text[]`, `notes`, `level`, `topic`, `topic_norm`, `length`, `status` (`pending|served|passed`), `wrong_attempts`, `served_at`, `timing jsonb`, `created_at`. Indexes: `vn_hash_uq`, `created_at_idx`, `pool_idx(level, topic_norm, length, status, created_at)`, `status_idx`.
- **`attempts`** — `id`, `sentence_id` (FK CASCADE), `user_answer`, `score`, `verdict`, `mistakes jsonb`, `alternatives text[]`, `timing jsonb`, `created_at`. Indexes: `sentence_id_idx`, `created_at_idx`.
- **`pool_locks`** — `key PK`, `acquired_at`. One row per `(level|topic_norm|length)` refill in flight; reclaimable after `POOL_LOCK_TTL_MS` (default 60s).

## Key Modules (file ▸ purpose ▸ size)

| File | Purpose | LOC |
|------|---------|-----|
| `server/index.ts` | Route dispatch, CORS, error mapping, SSE handler | 235 |
| `server/pool.ts` | Cold-pool quickfill + warm-pool background batch + lock handoff | 127 |
| `server/zai.ts` | z.ai chat (single/batch/stream), fast-grade, JSON-mode + regex fallback | 491 |
| `server/db/repo.ts` | Sentence + attempt CRUD, pool pick/recycle, advisory lock helpers | 281 |
| `server/db/schema.ts` | Drizzle table defs + indexes | 67 |
| `server/db/client.ts` | Singleton pg.Pool (max=5) + Drizzle wrapper | 15 |
| `web/src/App.tsx` | Top-level state machine + layout | 172 |
| `web/src/api.ts` | Fetch + SSE consumer + roundtrip timing | 109 |

`zai.ts` is the only file over the 200-LOC house guideline; it carries three model-call shapes plus shared parser/normalizer.

## Conventions

- **Runtime:** Bun (`bun --watch`, `bun test`, `bun run`). Don't introduce Node-only deps when a Bun primitive exists.
- **Files:** kebab-case TS modules; long-but-descriptive names preferred.
- **DB writes from request handlers:** persisted side-effects (e.g. `recordAttempt`, lifecycle updates) are fire-and-forget — failures are logged but never surface to the client.
- **Env-keyed knobs:** `POOL_SIZE` (10), `POOL_REFILL_WATERMARK` (3), `POOL_LOCK_TTL_MS` (60_000), `POOL_RECYCLE_AFTER_WRONG` (3), `POOL_POLL_INTERVAL_MS` (250), `ZAI_TIMEOUT_MS` (60_000).
- **Test safety:** `server/__tests__/setup.ts` throws unless `DATABASE_URL` contains the literal `"test"`.
- **AI client DI seam:** `__setZaiForTests` swaps the `zai` export with stubs for offline tests.

## Testing

`bun --env-file=.env.test test` runs:
- `repo.test.ts` — sentence + attempt persistence, recycle policy, atomic pick under concurrency
- `pool.test.ts` — refill lock serialization, quickfill→bg handoff, stale-lock reclaim
- `routes.test.ts` — HTTP contract for `/api/next-sentence`, `/api/grade(-stream)`, `/api/attempts` with stubbed z.ai

## Related Docs

- `system-architecture.md` — module map + DB schema + AI client details (currently lags the pool refactor; refresh pending)
- `project-roadmap.md` — phase status and what's next
- Per-initiative plan folders under `plans/` — frozen per-phase decisions
