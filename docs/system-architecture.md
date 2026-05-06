# System Architecture

Localhost VI→EN translation practice tool. Single-user, no auth.

## Module Map

```
writing/
├── server/                    # Bun.serve backend
│   ├── index.ts               # Routes, CORS, dispatch, request log
│   ├── zai.ts                 # z.ai chat client + DI seam
│   ├── store.ts               # Facade re-exporting db/repo functions
│   ├── types.ts               # Shared types (Sentence, Attempt, AiTiming, etc.)
│   ├── db/
│   │   ├── client.ts          # pg.Pool + Drizzle instance
│   │   ├── schema.ts          # sentences + attempts tables
│   │   └── repo.ts            # Query implementations + row→domain mappers
│   └── __tests__/
│       ├── setup.ts           # resetDb + test-DB safety guard
│       ├── repo.test.ts       # Repo integration tests
│       └── routes.test.ts     # HTTP-level tests with stubbed z.ai
├── web/                       # Vite React app (Tailwind v4 + shadcn/ui)
│   └── src/
│       ├── App.tsx            # State machine
│       ├── api.ts             # Typed fetch wrappers + roundtrip timing
│       ├── types.ts           # Mirror of server types
│       └── components/        # Controls, ChipBoard, FreeType, Feedback, TimingBadge
├── drizzle/                   # Generated SQL migrations (committed)
│   └── 0000_*.sql
├── drizzle.config.ts
└── data/                      # Legacy JSON store (no longer read; kept gitignored)
```

## Data Flow

### Generate

```
client → POST /api/generate {level, topic, length}
  ↓
zai.generateSentence (HTTP to z.ai, JSON-mode)
  ↓ {sentence draft, timing}
store.append → db/repo.appendSentence
  ↓ INSERT ... ON CONFLICT (vn_hash) DO NOTHING RETURNING
  ↓ (on conflict) SELECT existing row by vn_hash
  ↓ Sentence (with id, createdAt, persisted timing)
client receives JSON
```

### Grade

```
client → POST /api/grade {id, user_answer}
  ↓
store.findById → db/repo.findSentenceById
  ↓ (404 if missing)
zai.gradeAnswer (HTTP to z.ai, JSON-mode)
  ↓ {result, timing}
db/repo.recordAttempt (best-effort, async, errors logged)
  ↓ INSERT INTO attempts
client receives {score, verdict, mistakes, alternatives, reference, timing}
```

### Attempts query

```
client → GET /api/attempts?sentenceId=<uuid>&limit=N
  ↓
db/repo.recentAttempts → SELECT ... WHERE sentence_id = $1 ORDER BY created_at DESC LIMIT $2
  ↓
client receives Attempt[]
```

## Database Schema

### `sentences`

| Column | Type | Default | Notes |
|--------|------|---------|-------|
| id | uuid PK | `gen_random_uuid()` | |
| vn | text NOT NULL | – | Vietnamese sentence |
| vn_hash | text NOT NULL | – | sha1(lower(trim(vn))). UNIQUE INDEX `sentences_vn_hash_uq` |
| reference_en | text NOT NULL | – | Canonical EN translation |
| chips | text[] NOT NULL | – | Ordered phrase chunks |
| notes | text NOT NULL | `''` | Grammar note |
| level | text NOT NULL | – | A1–C1 (validated at app layer) |
| topic | text NOT NULL | `''` | |
| length | text NOT NULL | – | short/medium/long |
| timing | jsonb NULL | – | AI generation timing |
| created_at | timestamptz NOT NULL | `now()` | |

Indexes: `sentences_vn_hash_uq` (UNIQUE), `sentences_created_at_idx`.

### `attempts`

| Column | Type | Default | Notes |
|--------|------|---------|-------|
| id | uuid PK | `gen_random_uuid()` | |
| sentence_id | uuid NOT NULL | – | FK → `sentences(id)` ON DELETE CASCADE |
| user_answer | text NOT NULL | – | |
| score | integer NOT NULL | – | 0–100 |
| verdict | text NOT NULL | – | correct / close / wrong |
| mistakes | jsonb NOT NULL | `'[]'` | `[{span, issue, fix}]` |
| alternatives | text[] NOT NULL | `'{}'` | |
| timing | jsonb NULL | – | AI grading timing |
| created_at | timestamptz NOT NULL | `now()` | |

Indexes: `attempts_sentence_id_idx`, `attempts_created_at_idx`.
FK: `attempts.sentence_id → sentences.id` ON DELETE CASCADE.

## Connection / Pool Lifecycle

- `server/db/client.ts` exports a singleton `pg.Pool` (max=5) and Drizzle wrapper.
- Lazy: pool only opens a TCP socket on first query. Missing `DATABASE_URL` warns at import time.
- Single user, single process — no app-level shutdown hook; OS reclaims sockets when Bun exits.
- Tests share the same singleton across files; `afterAll` does NOT call `pool.end()` (would break the next file).

## Test DB Safety Guard

`server/__tests__/setup.ts` throws at import if `DATABASE_URL` does not contain `"test"`. Prevents accidentally truncating dev data when running `bun test`.

## AI Client Layer (z.ai)

- OpenAI-compatible chat completions endpoint (`ZAI_BASE_URL/chat/completions`)
- Uses `response_format: { type: "json_object" }` with regex fallback parser
- `chatJson` records `fetch_ms`, `parse_ms`, `total_ms`, and token counts (`usage.*`)
- DI seam: `export const zai` is mutable; `__setZaiForTests` swaps the implementation for offline tests
- Timeout configurable via `ZAI_TIMEOUT_MS` (default 60_000ms)

## Adding a Schema Change

1. Edit `server/db/schema.ts`
2. `bun run db:generate` — produces a new SQL file under `drizzle/`
3. Inspect the SQL, commit it
4. `bun run db:migrate` (and against `.env.test` for tests)
5. Update `docs/system-architecture.md` if columns/tables changed
